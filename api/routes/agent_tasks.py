"""The Agent's tasks (scheduled reports, watches and jobs), their results, what it tells people by itself, and what the
Agent opens with (docs/agent.md, openapi.yaml tag ``agent``). Private to the person; any member may have tasks, viewers
and executives included."""

from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from api import pagination
from api.agent import activity, autonomy, changes, jobs, naming, notices, opening, tasks
from api.agent.toolbase import path_to
from api.assistant.plain import BETWEEN
from api.context import Ctx, WsCtx
from api.core import serialize as ser
from api.core.errors import conflict, invalid

router = APIRouter(prefix="/v1/agent", tags=["agent"])

PER_HOUR = 60  # tasks made, and tasks run by hand, by one person
VISIT_GAP = "30 minutes"  # away this long, and the next look is a new visit
HOME_RESULTS = 3


class TaskInput(BaseModel):
    # What is inside is checked by api/agent/tasks.py, for the assistant's tools too.
    title: str | None = None
    report: dict | None = None
    watch: dict | None = None
    job: dict | None = None


class TaskPatch(BaseModel):
    title: str = ""
    state: str = ""
    report: dict | None = None
    watch: dict | None = None
    job: dict | None = None


class UpdatesPatch(BaseModel):
    critical: Literal["now", "daily", "weekly", "never"] | None = None
    high: Literal["now", "daily", "weekly", "never"] | None = None
    medium: Literal["now", "daily", "weekly", "never"] | None = None
    low: Literal["now", "daily", "weekly", "never"] | None = None


class ReadInput(BaseModel):
    ids: list[UUID] | None = Field(default=None, max_length=200)


def _up_to_date(ctx: Ctx, read: Callable[..., dict]) -> dict:
    """``read(conn)`` once whatever is due has run, so a 9:00 report is there when the person looks. A job that is due
    is put in line, and the page starts it."""
    with ctx.tx() as conn:  # checks the membership; usually nothing is due and this is the whole request
        jobs.reap(conn)
        if not tasks.due(conn):
            return read(conn)
    tasks.run_due(ctx.state.db, ctx)
    with ctx.tx() as conn:
        return read(conn)


# --- what the Agent opens with --------------------------------------------------------------------


@router.get("/home")
def get_home(ctx: WsCtx, timezone: str | None = Query(default=None, max_length=64)) -> dict:
    return _up_to_date(ctx, lambda conn: _home(conn, ctx, timezone))


def _home(conn, ctx: Ctx, timezone: str | None) -> dict:
    last = conn.execute(
        "INSERT INTO biz.agent_prefs AS p (workspace_id, user_id, seen_at) VALUES (%s, %s, now())"
        " ON CONFLICT (workspace_id, user_id) DO UPDATE SET seen_at = now(), prev_seen_at ="
        f" CASE WHEN p.seen_at <= now() - interval '{VISIT_GAP}' THEN p.seen_at ELSE p.prev_seen_at END"
        " RETURNING p.prev_seen_at", (ctx.workspace_id, ctx.user_id),
    ).fetchone()["prev_seen_at"]  # fmt: skip
    results, unread = tasks.unread(conn, HOME_RESULTS)
    waiting = conn.execute("SELECT count(*) AS n FROM biz.agent_approvals WHERE approver_id = %s AND decision IS NULL",
                           (ctx.user_id,)).fetchone()["n"]  # fmt: skip
    tz = changes.zone(timezone or tasks.person_zone(conn))
    moved = changes.measure(conn, ctx.workspace_id, last, timezone=tz.key) if last else None
    me = conn.execute("SELECT display_name FROM biz.users WHERE id = %s", (ctx.user_id,)).fetchone()
    said = opening.compose(conn, ctx, name=me and me["display_name"], now=datetime.now(tz), moved=moved, results=results, unread=unread)
    conn.execute("UPDATE biz.agent_prefs SET opening = %s WHERE user_id = %s",
                 (Jsonb({"text": BETWEEN.join(said["messages"]), "links": said["links"]}), ctx.user_id))  # fmt: skip
    since = moved and {k: v for k, v in moved.items() if k not in ("counts", "when")}
    return {"last_seen_at": ser.ts(last), "changes": since, "results": results, "unread": unread, "approvals": int(waiting),
            "opening": said, "mode": autonomy.mode(conn)}  # fmt: skip


class ModeInput(BaseModel):
    mode: Literal["ask", "assist", "auto"]


@router.patch("/mode")
def set_mode(body: ModeInput, ctx: WsCtx) -> dict:
    """How much the Agent does by itself for this person. Their own choice: a viewer and an executive have one too."""
    with ctx.tx() as conn:
        return {"mode": autonomy.set_mode(conn, ctx, body.mode)}


@router.get("/activity")
def list_activity(ctx: WsCtx, limit: int = Query(default=30, ge=1, le=100), cursor: str | None = Query(default=None, max_length=2000)) -> dict:
    """What the Agent did for this person, newest first."""
    after = pagination.decode(cursor, 2)
    with ctx.tx() as conn:
        rows = activity.listing(conn, limit=limit, after=after)
    return pagination.page(rows, limit, ["created_at", "id"], activity.as_json)


# --- tasks ------------------------------------------------------------------------------------------


# What the person's team already has on its list: the app's own mitigation and compliance tasks, never copies of them.
_TEAM = """
SELECT *, count(*) OVER () AS total, count(*) FILTER (WHERE due_date < %(today)s) OVER () AS overdue FROM (
    SELECT 'risk' AS kind, id, title, assignee_name, due_date, status, risk_id FROM biz.mitigation_tasks
    WHERE status <> 'complete'
    UNION ALL
    SELECT 'compliance', id, title, assignee_name, due_date, status, NULL FROM biz.compliance_tasks
    WHERE status <> 'complete') t
ORDER BY due_date NULLS LAST, title, id LIMIT %(n)s
"""
_STATUS = {"not_started": "Not started", "in_progress": "In progress", "blocked": "Blocked"}
TEAM_SHOWN = 20
WAITING_SHOWN = 20


def _team(conn, ctx: Ctx, today: date) -> dict:
    rows = conn.execute(_TEAM, {"today": today, "n": TEAM_SHOWN}).fetchall()
    named: dict[str, str | None] = {}
    for risk_id in {r["risk_id"] for r in rows if r["risk_id"]}:
        found = conn.execute(ser.RISK_SELECT + " WHERE r.id::text = %s", (risk_id,)).fetchone()
        named[risk_id] = naming.story_name(ser.risk(found)) if found else None
    items = []
    for r in rows:
        risk = r["kind"] == "risk"
        items.append({
            "kind": r["kind"], "id": str(r["id"]), "title": r["title"],
            "about": named.get(r["risk_id"]) if risk else "Compliance",
            "assignee": r["assignee_name"], "due_date": r["due_date"].isoformat() if r["due_date"] else None,
            "status": _STATUS.get(r["status"], "Open"), "overdue": bool(r["due_date"] and r["due_date"] < today),
            "to": path_to(ctx, f"/risks/{r['risk_id']}" if risk and named.get(r["risk_id"]) else "/compliance" if not risk else "/register"),
        })  # fmt: skip
    return {"items": items, "total": int(rows[0]["total"]) if rows else 0, "overdue": int(rows[0]["overdue"]) if rows else 0}


def _approvals(conn, ctx: Ctx) -> dict:
    """What waits for this person's click: proposals in their chats and jobs, and documents a colleague asked about."""
    rows = conn.execute(
        "SELECT m.id, m.chat_id, m.cards, m.created_at, c.title, t.id AS task_id, t.title AS task_title"
        " FROM biz.chat_messages m JOIN biz.chats c ON c.id = m.chat_id"
        " LEFT JOIN biz.agent_tasks t ON t.chat_id = c.id"
        " WHERE m.cards @> '[{\"kind\": \"proposal\", \"state\": \"proposed\"}]'::jsonb"
        " ORDER BY m.created_at DESC, m.id LIMIT %s", (WAITING_SHOWN,)).fetchall()  # fmt: skip
    proposals = [
        {"message_id": str(r["id"]), "index": i, "card": card, "chat_id": str(r["chat_id"]),
         "task_id": str(r["task_id"]) if r["task_id"] else None, "from": r["task_title"] or r["title"],
         "created_at": ser.ts(r["created_at"])}
        for r in rows for i, card in enumerate(r["cards"]) if card["kind"] == "proposal" and card["state"] == "proposed"
    ]  # fmt: skip
    documents = conn.execute(
        "SELECT p.id, p.channel_id, p.author_name, p.document->>'title' AS title, c.name, a.created_at"
        " FROM biz.agent_approvals a JOIN biz.agent_posts p ON p.id = a.post_id"
        " JOIN biz.agent_channels c ON c.id = a.channel_id"
        " WHERE a.approver_id = %s AND a.decision IS NULL ORDER BY a.created_at DESC LIMIT %s",
        (ctx.user_id, WAITING_SHOWN)).fetchall()  # fmt: skip
    return {"proposals": proposals, "documents": [
        {"post_id": str(d["id"]), "channel_id": str(d["channel_id"]), "title": d["title"] or "A document", "from": d["author_name"],
         "channel": d["name"], "created_at": ser.ts(d["created_at"])} for d in documents]}  # fmt: skip


@router.get("/tasks")
def list_tasks(ctx: WsCtx) -> dict:
    return _up_to_date(ctx, tasks.listing)


@router.get("/board")
def get_board(ctx: WsCtx) -> dict:
    """What the Tasks screen shows beside the tasks themselves."""
    with ctx.tx() as conn:
        today = datetime.now(changes.zone(tasks.person_zone(conn))).date()
        return {"approvals": _approvals(conn, ctx), "team": _team(conn, ctx, today), "mode": autonomy.mode(conn)}


@router.post("/tasks", status_code=201)
def create_task(body: TaskInput, ctx: WsCtx) -> dict:
    ctx.state.limiter.hit(f"agent-tasks:{ctx.user_id}", PER_HOUR, 3600, "You have made many tasks in the last hour. Try later.")
    with ctx.tx() as conn:
        return tasks.create(conn, ctx, title=body.title, report=body.report, watch=body.watch, job=body.job)


@router.get("/tasks/{task_id}")
def get_task(task_id: UUID, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        jobs.reap(conn)
        return tasks.detail(conn, task_id)


@router.patch("/tasks/{task_id}")
def update_task(task_id: UUID, body: TaskPatch, ctx: WsCtx) -> dict:
    patch = body.model_dump(exclude_unset=True)
    if not patch:
        raise invalid([{"field": "", "message": "Nothing to change."}], "Nothing to change.")
    with ctx.tx() as conn:
        return tasks.update(conn, task_id, patch, who=ctx)


@router.delete("/tasks/{task_id}", status_code=204)
def delete_task(task_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        tasks.delete(conn, task_id)
    return Response(status_code=204)


@router.post("/tasks/{task_id}/run", status_code=201)
def run_task(task_id: UUID, ctx: WsCtx, part: Literal["check", "work", "waiting"] | None = None) -> dict:
    """``work``: do the job (or a watch's "then do this"). ``check``: make the report or measure the watch.
    ``waiting``: start only a run that is already in line. Left out: the usual one for the kind of task."""
    ctx.state.limiter.hit(f"agent-runs:{ctx.user_id}", PER_HOUR, 3600, "You have run many tasks in the last hour. Try later.")
    with ctx.tx() as conn:  # the membership check; the run opens its own transactions, one after the other
        task = tasks.get(conn, task_id)
    waiting = (task["run"] or {}).get("state") == "waiting"
    if part == "waiting" and not waiting:
        raise conflict("There is nothing waiting to start.")
    if part in ("work", "waiting") or (part is None and (task["kind"] == "job" or waiting)):
        if not task["job"]:
            raise conflict("This task has nothing more to do than what it already does.")
        return jobs.start(ctx.state, ctx, task_id)
    if task["kind"] == "job":
        raise conflict("Use Run now for this task.")
    return tasks.run_now(ctx.state.db, ctx, task_id)


@router.post("/tasks/{task_id}/stop")
def stop_task(task_id: UUID, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        task = tasks.get(conn, task_id)
        if not jobs.stop(conn, task_id):
            raise conflict("Nothing is running.")
        if task["kind"] == "job" and not (task["job"] or {}).get("cadence"):
            conn.execute("UPDATE biz.agent_tasks SET state = 'done' WHERE id = %s", (task_id,))
        return tasks.get(conn, task_id)


@router.get("/updates")
def get_updates(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return notices.settings(conn)


@router.patch("/updates")
def update_updates(body: UpdatesPatch, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return notices.set_settings(conn, ctx, body.model_dump(exclude_none=True))


@router.post("/results/read", status_code=204)
def read_results(body: ReadInput, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        tasks.mark_read(conn, body.ids)
    return Response(status_code=204)
