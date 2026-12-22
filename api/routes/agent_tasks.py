"""The Agent's scheduled reports and watches, their results, and what the Agent opens with (docs/agent.md,
openapi.yaml tag ``agent``). Private to the person; any member may have tasks, viewers and executives included."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from api import pagination
from api.agent import activity, autonomy, changes, opening, tasks
from api.assistant.plain import BETWEEN
from api.context import Ctx, WsCtx
from api.core import serialize as ser
from api.core.errors import invalid

router = APIRouter(prefix="/v1/agent", tags=["agent"])

PER_HOUR = 60  # tasks made, and tasks run by hand, by one person
VISIT_GAP = "30 minutes"  # away this long, and the next look is a new visit
HOME_RESULTS = 3


class TaskInput(BaseModel):
    # What is inside is checked by api/agent/tasks.py, for the assistant's tools too.
    title: str | None = None
    report: dict | None = None
    watch: dict | None = None


class TaskPatch(BaseModel):
    title: str = ""
    state: str = ""
    report: dict | None = None
    watch: dict | None = None


class ReadInput(BaseModel):
    ids: list[UUID] | None = Field(default=None, max_length=200)


def _up_to_date(ctx: Ctx, read: Callable[..., dict]) -> dict:
    """``read(conn)`` once whatever is due has run, so a 9:00 report is there when the person looks."""
    with ctx.tx() as conn:  # checks the membership; usually nothing is due and this is the whole request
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


@router.get("/tasks")
def list_tasks(ctx: WsCtx) -> dict:
    return _up_to_date(ctx, tasks.listing)


@router.post("/tasks", status_code=201)
def create_task(body: TaskInput, ctx: WsCtx) -> dict:
    ctx.state.limiter.hit(f"agent-tasks:{ctx.user_id}", PER_HOUR, 3600, "You have made many tasks in the last hour. Try later.")
    with ctx.tx() as conn:
        return tasks.create(conn, ctx, title=body.title, report=body.report, watch=body.watch)


@router.get("/tasks/{task_id}")
def get_task(task_id: UUID, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return tasks.detail(conn, task_id)


@router.patch("/tasks/{task_id}")
def update_task(task_id: UUID, body: TaskPatch, ctx: WsCtx) -> dict:
    patch = body.model_dump(exclude_unset=True)
    if not patch:
        raise invalid([{"field": "", "message": "Nothing to change."}], "Nothing to change.")
    with ctx.tx() as conn:
        return tasks.update(conn, task_id, patch)


@router.delete("/tasks/{task_id}", status_code=204)
def delete_task(task_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        tasks.delete(conn, task_id)
    return Response(status_code=204)


@router.post("/tasks/{task_id}/run", status_code=201)
def run_task(task_id: UUID, ctx: WsCtx) -> dict:
    ctx.state.limiter.hit(f"agent-runs:{ctx.user_id}", PER_HOUR, 3600, "You have run many tasks in the last hour. Try later.")
    with ctx.tx():
        pass  # the membership check; the run opens its own transactions, one after the other
    return tasks.run_now(ctx.state.db, ctx, task_id)


@router.post("/results/read", status_code=204)
def read_results(body: ReadInput, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        tasks.mark_read(conn, body.ids)
    return Response(status_code=204)
