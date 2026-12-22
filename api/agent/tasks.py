"""Scheduled reports and watches: create, change, run, and the worker's pass (docs/agent.md).

**A report** makes one document, then adds a version to it on every run, at a wall-clock time in the person's zone.
A run is one short transaction that locks the task's row, so two passes can never run one occurrence twice, and a
crash leaves it due for the next pass. After downtime the missed occurrence runs once.

**A job** is work in the person's own words, and a watch may carry one for when it fires: ``api/agent/jobs.py``.

**A watch** follows one number: the highest open score (of everything, or of one risk, supplier or route), or the hours
since a source was updated. It records a result when the number reaches the limit, once per crossing; falling back
under it is silent.

Everything is private to its person (row-level security on the workspace and the user). Nothing here calls an outside
service or draws a file: a run stores data, and a download draws it. A job is only put in line here. The worker
imports this module too.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID

import psycopg

from api.agent import Who, jobs
from api.agent.schedule import DAYS, MONTHS, Schedule, ScheduleError, describe, moment, next_run, zone
from api.assistant.names import LEVEL_NAMES, join_words, level
from api.core import serialize as ser
from api.core.db import set_user
from api.core.errors import Problem, conflict, invalid, not_found

log = logging.getLogger("riskpredict.agent.tasks")

MAX_TASKS = 50
RESULTS_SHOWN = 30
RECHECK = timedelta(minutes=1)  # opening the Agent again within this time does not measure a watch again
LOCK_WAIT = "3s"  # opening the Agent while a due report is being made elsewhere waits for it

TARGETS = {  # what a watch can follow: how to ask for one, and what to call it when it has gone
    "any_risk": ("", ""),
    "risk": ("Choose a risk to watch.", "one of your risks"),
    "supplier": ("Choose a supplier to watch.", "in your data"),
    "route": ("Choose a route to watch.", "in your data"),
    "source": ("Choose a source to watch.", "one of your sources"),
}
# Reports about the open risks also say what moved since the last one.
ABOUT_RISKS = ("executive_brief", "board_deck", "risk_register", "mitigation_plan", "supplier_report")

_RESULT = ("id", "task_id", "status", "headline", "detail", "document_id", "document_version", "risk_id", "due_at",
           "created_at", "read_at")  # fmt: skip
_RUN = ("id", "state", "trigger", "steps", "error", "stop_asked", "document_id", "message_id", "created_at", "started_at",
        "finished_at", "waiting", "decided")  # fmt: skip
TASK_SELECT = f"""
SELECT t.*, (SELECT count(*) FROM biz.agent_results u WHERE u.task_id = t.id AND u.read_at IS NULL) AS unread,
       (SELECT c.name FROM biz.agent_channels c WHERE c.id = t.post_channel_id) AS post_channel,
       {", ".join(f"r.{c} AS r_{c}" for c in _RESULT)}, {", ".join(f"n.{c} AS n_{c}" for c in _RUN)}
FROM biz.agent_tasks t
LEFT JOIN LATERAL (SELECT * FROM biz.agent_results x WHERE x.task_id = t.id
                   ORDER BY x.created_at DESC, x.id DESC LIMIT 1) r ON true
LEFT JOIN LATERAL ({jobs.RUN_SELECT} WHERE r.task_id = t.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) n ON true
"""
RESULT_SELECT = "SELECT r.*, t.title FROM biz.agent_results r JOIN biz.agent_tasks t ON t.id = r.task_id"


def utcnow() -> datetime:
    return datetime.now(UTC)


def _bad(field: str, message: str) -> Problem:
    return invalid([{"field": field, "message": message}], message)


def _clip(text: str, n: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def _sentence(text: str) -> str:
    text = text.strip()
    return text if text.endswith((".", "!", "?")) else f"{text}."


# --- reading ------------------------------------------------------------------------------------


def _schedule(t: dict) -> Schedule:
    return Schedule(t["cadence"], t["local_time"], t["timezone"], t["weekday"], t["month_day"], t["on_date"])


def _hours(n: int) -> str:
    if n >= 48 and n % 24 == 0:
        return f"{n // 24} days"
    return f"{n} hour" + ("" if n == 1 else "s")


def person_zone(conn) -> str:
    """The time zone the person last used here, for words like "since Friday" where a request does not carry one."""
    row = conn.execute("SELECT coalesce((SELECT timezone FROM biz.agent_tasks WHERE timezone IS NOT NULL"
                       " ORDER BY updated_at DESC LIMIT 1), (SELECT snapshot->>'timezone' FROM biz.agent_document_versions"
                       " ORDER BY created_at DESC LIMIT 1), 'UTC') AS tz").fetchone()  # fmt: skip
    return row["tz"]


def _summary(t: dict) -> str:
    if t["kind"] == "report" or (t["kind"] == "job" and t["cadence"]):
        return describe(_schedule(t))
    if t["kind"] == "job":
        return "Once, right away"
    then = ", then your task runs" if t.get("instruction") else ""
    if t["target"] == "source":
        return f"When {t['target_name']} has no update for {_hours(t['stale_hours'])}{then}"
    return f"When {t['target_name'] or 'any risk'} reaches {t['threshold']}{then}"


def _own_title(t: dict) -> str:
    """The title a task gets when the person gives none."""
    if t["kind"] == "job":
        return jobs.title_from(t["instruction"])
    if t["kind"] == "watch":
        name = {"any_risk": "Watch all risks", "source": f"Watch for updates to {t['target_name']}"}
        return _clip(name.get(t["target"]) or f"Watch {t['target_name']}", 120)
    from api.agent.snapshot import KINDS

    name = KINDS[t["document_kind"]].name
    if t["cadence"] == "once":
        return f"{name} on {t['on_date'].day} {MONTHS[t['on_date'].month - 1]}"
    often = {"daily": "Daily", "weekdays": "Weekday", "monthly": "Monthly"}.get(t["cadence"]) or DAYS[t["weekday"]]
    return f"{often} {name[0].lower()}{name[1:]}"


def result_json(r: dict, title: str) -> dict:
    return {
        "id": str(r["id"]),
        "task_id": str(r["task_id"]),
        "task_title": title,
        "status": r["status"],
        "headline": r["headline"],
        "detail": r["detail"],
        "document_id": str(r["document_id"]) if r["document_id"] else None,
        "document_version": r["document_version"],
        "risk_id": str(r["risk_id"]) if r["risk_id"] else None,
        "due_at": ser.ts(r["due_at"]),
        "created_at": ser.ts(r["created_at"]),
        "read_at": ser.ts(r["read_at"]),
    }


def as_json(t: dict) -> dict:
    """A ``TASK_SELECT`` row as the contract's AgentTask."""
    report = watch = None
    if t["kind"] == "report":
        report = {"document": t["document_kind"], "cadence": t["cadence"], "time": f"{t['local_time']:%H:%M}",
                  "timezone": t["timezone"], "weekday": t["weekday"], "month_day": t["month_day"],
                  "date": t["on_date"].isoformat() if t["on_date"] else None}  # fmt: skip
    elif t["kind"] == "watch":
        watch = {"target": t["target"], "target_id": str(t["target_id"]) if t["target_id"] else None,
                 "target_name": t["target_name"], "threshold": t["threshold"], "stale_hours": t["stale_hours"],
                 "current": ser.r1(t["current_value"]), "above": t["above"], "checked_at": ser.ts(t["checked_at"])}  # fmt: skip
    return {
        "id": str(t["id"]),
        "title": t["title"],
        "kind": t["kind"],
        "state": t["state"],
        "summary": _summary(t),
        "report": report,
        "watch": watch,
        "job": jobs.as_json(t, t.get("post_channel")),
        "run": jobs.run_json({c: t[f"n_{c}"] for c in _RUN}) if t["n_id"] else None,
        "chat_id": str(t["chat_id"]) if t["chat_id"] else None,
        "next_run_at": ser.ts(t["next_run_at"]),
        "unread": int(t["unread"]),
        "last_result": result_json({c: t[f"r_{c}"] for c in _RESULT}, t["title"]) if t["r_id"] else None,
        "created_at": ser.ts(t["created_at"]),
        "updated_at": ser.ts(t["updated_at"]),
    }


def get(conn, task_id: UUID) -> dict:
    row = conn.execute(TASK_SELECT + " WHERE t.id = %s", (task_id,)).fetchone()
    if row is None:
        raise not_found("That task no longer exists.")
    return as_json(row)


def detail(conn, task_id: UUID) -> dict:
    """AgentTaskDetail: the task with its latest results."""
    task = get(conn, task_id)
    rows = conn.execute(RESULT_SELECT + " WHERE r.task_id = %s ORDER BY r.created_at DESC, r.id DESC LIMIT %s",
                        (task_id, RESULTS_SHOWN)).fetchall()  # fmt: skip
    return {**task, "results": [result_json(r, r["title"]) for r in rows], "runs": jobs.history(conn, task_id)}


def listing(conn) -> dict:
    """AgentTaskList: the person's tasks, newest first."""
    items = [as_json(t) for t in conn.execute(TASK_SELECT + " ORDER BY t.created_at DESC, t.id").fetchall()]
    return {"items": items, "unread": sum(t["unread"] for t in items)}


def unread(conn, limit: int) -> tuple[list[dict], int]:
    """The newest unread results, and how many there are."""
    rows = conn.execute(RESULT_SELECT + " WHERE r.read_at IS NULL ORDER BY r.created_at DESC, r.id DESC LIMIT %s",
                        (limit,)).fetchall()  # fmt: skip
    n = conn.execute("SELECT count(*) AS n FROM biz.agent_results WHERE read_at IS NULL").fetchone()["n"]
    return [result_json(r, r["title"]) for r in rows], int(n)


def mark_read(conn, ids: list[UUID] | None = None) -> None:
    """These results, or all of them, have been seen."""
    conn.execute("UPDATE biz.agent_results SET read_at = now() WHERE read_at IS NULL"
                 " AND (%(ids)s::uuid[] IS NULL OR id = ANY(%(ids)s))", {"ids": ids})  # fmt: skip


# --- what is asked for, checked -----------------------------------------------------------------------


def _title(value) -> str:
    title = " ".join(value.split()) if isinstance(value, str) else ""
    if not 1 <= len(title) <= 120:
        raise _bad("/title", "Give it a name of 1 to 120 characters.")
    return title


def _report_columns(report: dict, conn=None) -> dict:
    from api.agent.snapshot import KINDS

    kept = {}
    if report.get("document_id") and conn is not None:  # keep this document up to date: every run adds a version to it
        row = conn.execute("SELECT id, kind FROM biz.agent_documents WHERE id = %s", (_uuid(report["document_id"]),)).fetchone()
        if row is None:
            raise _bad("/report/document_id", "That document is no longer in your Documents.")
        report = {**report, "document": row["kind"]}
        kept = {"document_id": row["id"]}
    if not isinstance(report.get("document"), str) or report["document"] not in KINDS:
        raise _bad("/report/document", "Choose which document to make.")
    try:
        s = Schedule(*(report.get(k) for k in ("cadence", "time", "timezone", "weekday", "month_day", "date")))
    except ScheduleError as exc:
        raise _bad(f"/report/{exc.field}", str(exc)) from None
    return {"document_kind": report["document"], "cadence": s.cadence, "timezone": s.timezone, "local_time": s.time,
            "weekday": s.weekday, "month_day": s.month_day, "on_date": s.date, **kept}  # fmt: skip


def _uuid(value) -> UUID | None:
    try:
        return UUID(str(value))
    except ValueError:
        return None


def _first_run(columns: dict, now: datetime) -> datetime:
    s = _schedule(columns)
    at = next_run(s, now)
    if at is None:
        field = "date" if s.date < now.astimezone(zone(s.timezone)).date() else "time"
        raise _bad(f"/report/{field}", "That time has already passed. Choose a later one.")
    return at


def _watch_columns(conn, watch: dict) -> dict:
    target = watch.get("target")
    if not isinstance(target, str) or target not in TARGETS:
        raise _bad("/watch/target", "Choose what to watch.")
    field, top = ("stale_hours", 720) if target == "source" else ("threshold", 100)
    limit = watch.get(field)
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= top:
        raise _bad(f"/watch/{field}", "Choose a time from 1 to 720 hours." if target == "source" else
                   "Choose a limit from 1 to 100.")  # fmt: skip
    out = {"target": target, "target_id": None, "target_name": None, "threshold": None, "stale_hours": None, field: limit}
    if target != "any_risk":
        try:
            out["target_id"] = UUID(str(watch.get("target_id")))
        except ValueError:
            raise _bad("/watch/target_id", TARGETS[target][0]) from None
        name = _target_name(conn, target, out["target_id"])
        if name is None:
            raise _bad("/watch/target_id", f"That {target} is not {TARGETS[target][1]}.")
        out["target_name"] = _clip(name, 300)
    return out


# --- creating and changing ------------------------------------------------------------------------------


def create(conn, who, *, title: str | None = None, report: dict | None = None, watch: dict | None = None,
           job: dict | None = None, now: datetime | None = None) -> dict:  # fmt: skip
    """Schedule a report, start a watch or take on a job, in the contract's shape: one of the three, or a watch with the
    job to do when it fires. A job for now is put in line, and the caller starts it. AgentTask JSON."""
    now = now or utcnow()
    if (report is None and watch is None and job is None) or (report is not None and (watch is not None or job is not None)):
        raise _bad("/report", "Choose either a report or something to watch.")
    # A job that has been done is history, not something that is still going on.
    if conn.execute("SELECT count(*) AS n FROM biz.agent_tasks WHERE NOT (kind = 'job' AND state = 'done')").fetchone()["n"] >= MAX_TASKS:
        raise Problem(422, "validation_failed",
                      f"You have {MAX_TASKS} tasks, the most one person can have. Delete one you no longer need first.")  # fmt: skip
    if report is not None:
        cols = {"kind": "report", **_report_columns(report, conn)}
        cols["next_run_at"] = _first_run(cols, now)
    elif watch is not None:
        cols = {"kind": "watch", **_watch_columns(conn, watch)}
        if job is not None:
            cols |= jobs.columns(conn, who, job, scheduled=False) | {"timezone": job.get("timezone")}
    else:
        cols = {"kind": "job", **jobs.columns(conn, who, job)}
        cols["next_run_at"] = jobs.first_run(cols, now)
    cols["title"] = _own_title(cols) if title is None else _title(title)
    cols |= {"workspace_id": who.workspace_id, "user_id": who.user_id, "created_at": now, "updated_at": now}
    t = conn.execute(f"INSERT INTO biz.agent_tasks ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))})"
                     " RETURNING *", list(cols.values())).fetchone()  # fmt: skip
    if watch is not None:
        _check(conn, t, now)  # where it stands today
    elif job is not None and t["cadence"] is None:
        jobs.queue(conn, t, trigger="hand", now=now)
    return get(conn, t["id"])


def update(conn, task_id: UUID, patch: dict, now: datetime | None = None, who=None) -> dict:
    """Rename, pause, resume or change a task (AgentTaskPatch). AgentTask JSON."""
    now = now or utcnow()
    t = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %s FOR UPDATE", (task_id,)).fetchone()
    if t is None:
        raise not_found("That task no longer exists.")
    who = who or Who(t["workspace_id"], t["user_id"])
    new: dict = {}
    if "title" in patch:
        new["title"] = _title(patch["title"])
    for kind, other in (("report", "watch"), ("watch", "report")):
        if patch.get(kind) is None:
            continue
        if t["kind"] != kind:
            raise _bad(f"/{kind}", f"This task is a {other if t['kind'] == other else 'job'}. Make a new task for a {kind}.")
        cols = _report_columns(patch[kind], conn) if kind == "report" else _watch_columns(conn, patch[kind])
        if all(t[c] == v for c, v in cols.items() if c != "target_name"):
            continue  # sent along, but the same
        new |= cols
        if kind == "watch":
            new |= {"above": None, "current_value": None, "checked_at": None}
        else:
            new["next_run_at"] = _first_run(cols, now)
            if cols["document_kind"] != t["document_kind"] and "document_id" not in cols:
                new["document_id"] = None  # another kind of document: the one it made stays as it is
        if "title" not in patch and t["title"] == _own_title(t):
            new["title"] = _own_title({**t, **new})
    rescheduled = _job_change(conn, who, t, patch, new, now)
    changed = "cadence" in new or "target" in new or rescheduled
    state = patch.get("state") or ("active" if t["state"] == "done" and changed else t["state"])
    if state not in ("active", "paused"):
        if patch.get("state"):
            raise _bad("/state", "Choose active or paused.")
    elif state == "paused":
        if t["state"] == "done":
            raise conflict("This has already run, so there is nothing to pause.")
        new |= {"state": "paused", "next_run_at": None}
        conn.execute("UPDATE biz.agent_runs SET state = 'stopped', finished_at = %s WHERE task_id = %s AND state = 'queued'",
                     (now, task_id))  # fmt: skip
    elif t["state"] != "active":
        new["state"] = "active"
        if t["kind"] == "watch":
            if not changed and t["target_id"] and _target_name(conn, t["target"], t["target_id"]) is None:
                raise conflict(f"{t['target_name']} is no longer {TARGETS[t['target']][1]}. Choose something else to watch.")
            new["above"] = None  # it starts again from where things stand now
        elif not changed and {**t, **new}["cadence"] is not None:
            new["next_run_at"] = next_run(_schedule(t), now)
            if new["next_run_at"] is None:
                was = next_run(_schedule(t), datetime(1970, 1, 1, tzinfo=UTC))
                raise conflict(f"This was set for {moment(was, t['timezone'], now)}, which has passed."
                               " Choose a new date to run it again.")  # fmt: skip
    if new:
        new["updated_at"] = now
        t = conn.execute(f"UPDATE biz.agent_tasks SET {', '.join(f'{c} = %s' for c in new)} WHERE id = %s RETURNING *",
                         [*new.values(), task_id]).fetchone()  # fmt: skip
        if t["kind"] == "watch" and t["state"] == "active" and t["above"] is None:
            _check(conn, t, now)
    return get(conn, task_id)


def _job_change(conn, who, t: dict, patch: dict, new: dict, now: datetime) -> bool:
    """The ``job`` part of a patch, into ``new``. True when a job's times changed."""
    if "job" not in patch:
        return False
    job = patch["job"]
    if job is None:
        if t["kind"] != "watch":
            raise _bad("/job", "Say what to do.")
        new |= {"instruction": None, "research": False, "only_new": False, "post_channel_id": None, "give_tasks": False}
        return False
    if t["kind"] == "report":
        raise _bad("/job", "This task makes a document. Make a new task for other work.")
    if t["kind"] == "watch":
        new |= jobs.columns(conn, who, job, scheduled=False)
        return False
    cols = jobs.columns(conn, who, job)
    moved = any(t[c] != cols[c] for c in ("cadence", "local_time", "timezone", "weekday", "month_day", "on_date"))
    new |= cols
    if moved:
        new["next_run_at"] = jobs.first_run(cols, now)
    if "title" not in patch and t["title"] == _own_title(t):
        new["title"] = _own_title({**t, **cols})
    return moved


def set_state(conn, task_id: UUID, state: str, now: datetime | None = None) -> dict:
    """``active`` or ``paused``. 409 for a single report whose time has passed."""
    return update(conn, task_id, {"state": state}, now)


def delete(conn, task_id: UUID) -> dict:
    """Delete a task and its results; the documents it made stay. Returns the task as it was."""
    task = get(conn, task_id)
    conn.execute("DELETE FROM biz.agent_tasks WHERE id = %s", (task_id,))
    return task


# --- running ----------------------------------------------------------------------------------------------


def _add_result(conn, t: dict, now: datetime, headline: str, *, detail: str | None = None, due_at: datetime | None = None,
                status: str = "done", document: dict | None = None, risk_id: UUID | None = None, read: bool = False) -> dict:  # fmt: skip
    cols = {"workspace_id": t["workspace_id"], "user_id": t["user_id"], "task_id": t["id"], "due_at": due_at or now,
            "status": status, "headline": _clip(headline, 300), "detail": _clip(detail, 1000) if detail else None,
            "document_id": document["id"] if document else None, "document_version": document["version"] if document else None,
            "risk_id": risk_id, "created_at": now, "read_at": now if read else None}  # fmt: skip
    row = conn.execute(f"INSERT INTO biz.agent_results ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))})"
                       " RETURNING *", list(cols.values())).fetchone()  # fmt: skip
    return result_json(row, t["title"])


def _perform(conn, who, t: dict, now: datetime, *, manual: bool = False) -> dict | None:
    """Run a task whose row is locked. Returns its result; None when a watch has nothing to say, and for a job, which
    is only put in line here (running it takes minutes)."""
    if t["kind"] == "job":
        if t["next_run_at"] is not None:
            jobs.queue(conn, t, trigger="schedule", due_at=t["next_run_at"], now=now)
            _move_on_job(conn, t, now)
        return None
    return _make_report(conn, who, t, now, manual=manual) if t["kind"] == "report" else _check(conn, t, now, manual=manual)


def _make_report(conn, who, t: dict, now: datetime, *, manual: bool = False) -> dict:
    from api.agent import changes, documents

    before = conn.execute("SELECT max(created_at) AS at FROM biz.agent_results WHERE task_id = %s AND status = 'done'",
                          (t["id"],)).fetchone()["at"]  # fmt: skip
    if t["document_id"] is None:
        title = None if t["title"] == _own_title(t) else t["title"]
        doc = documents.create(conn, who, t["document_kind"], title=title, origin="task", timezone=t["timezone"], now=now)
    else:
        doc = documents.refresh(conn, who, t["document_id"], now=now)
    headline, detail = _sentence(doc["summary"]), None
    if before is not None and t["document_kind"] in ABOUT_RISKS:
        moved = changes.since(conn, who.workspace_id, before, now=now, timezone=t["timezone"])
        headline = f"{headline} {_sentence(moved['text'])}"
        lists = (("New", moved["new"]), ("Higher", moved["up"]), ("Lower", moved["down"]), ("Closed", moved["closed"]))
        detail = " ".join(f"{word}: {join_words([c['name'] for c in rows])}." for word, rows in lists if rows) or None
    conn.execute("UPDATE biz.agent_tasks SET document_id = %s WHERE id = %s", (doc["id"], t["id"]))
    if manual:
        return _add_result(conn, t, now, headline, detail=detail, document=doc, read=True)
    _move_on(conn, t, now)
    return _add_result(conn, t, now, headline, detail=detail, document=doc, due_at=t["next_run_at"])


def _move_on(conn, t: dict, now: datetime) -> datetime | None:
    """Set a report's next run, the first after ``now``: occurrences missed in between are not made up."""
    later = next_run(_schedule(t), now)
    conn.execute("UPDATE biz.agent_tasks SET next_run_at = %s, state = %s WHERE id = %s",
                 (later, "active" if later else "done", t["id"]))  # fmt: skip
    return later


def _move_on_job(conn, t: dict, now: datetime) -> None:
    """A job's next time. It stays active: a single one is done when its run is."""
    conn.execute("UPDATE biz.agent_tasks SET next_run_at = %s WHERE id = %s", (next_run(_schedule(t), now), t["id"]))


def run_now(db, who, task_id: UUID, now: datetime | None = None) -> dict:
    """Run a task in this request, whatever its state, and leave its schedule alone. AgentResult JSON, already read."""
    now, t = now or utcnow(), None
    try:
        with db.workspace_tx(who.workspace_id, who.user_id) as conn:
            t = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %s FOR UPDATE SKIP LOCKED", (task_id,)).fetchone()
            if t is None:
                get(conn, task_id)  # 404 when there is no such task
                raise conflict("This is running right now. Its result will be here in a moment.")
            return _perform(conn, who, t, now, manual=True)
    except psycopg.OperationalError:
        raise  # the database, not the task: nothing was done
    except Exception as exc:
        if t is None:
            raise
        log.warning("agent task failed when run by hand (%s)", type(exc).__name__)
        failed = _record_failure(db, who, task_id, exc, now)
    if failed is None:
        raise not_found("That task no longer exists.")
    return failed


_DUE = ("t.state = 'active' AND (t.next_run_at <= %(now)s"
        " OR (t.kind = 'watch' AND (t.checked_at IS NULL OR t.checked_at < %(before)s)))")  # fmt: skip


def due(conn, now: datetime | None = None, *, limit: int = 5, recheck: timedelta = RECHECK) -> list[UUID]:
    """The person's tasks to run now: reports first, then the watches that were measured longest ago."""
    now = now or utcnow()
    rows = conn.execute(f"SELECT t.id FROM biz.agent_tasks t WHERE {_DUE}"
                        " ORDER BY t.next_run_at NULLS LAST, t.checked_at NULLS FIRST, t.id LIMIT %(n)s",
                        {"now": now, "before": now - recheck, "n": limit}).fetchall()  # fmt: skip
    return [r["id"] for r in rows]


def run_due(db, who, *, limit: int = 5, now: datetime | None = None) -> int:
    """Run what is due for one person, one short transaction each. How many ran. Never raises: a page that asks for
    this must still open. A report being made elsewhere at this moment is waited for, so its result is there."""
    start = now or utcnow()
    try:
        with db.workspace_tx(who.workspace_id, who.user_id) as conn:
            ids = due(conn, start, limit=limit)
        return sum(_run_one(db, who, i, now or utcnow(), start - RECHECK, wait=True) for i in ids)
    except Exception as exc:
        log.warning("agent tasks could not run (%s)", type(exc).__name__)
        return 0


def worker_pass(db, workspace_id: UUID, budget) -> int:
    """Everything due in one workspace, for each member whose account is not disabled. How many tasks ran."""
    start = utcnow()
    with db.workspace_tx(workspace_id) as conn:  # with no person set, this reads who the members are and none of their tasks
        people = [r["user_id"] for r in conn.execute(
            "SELECT m.user_id FROM biz.memberships m JOIN biz.users u ON u.id = m.user_id"
            " WHERE u.disabled_at IS NULL ORDER BY m.created_at, m.user_id").fetchall()]  # fmt: skip
        todo = []
        for user_id in people:
            set_user(conn, user_id)
            todo += [(user_id, i) for i in due(conn, start, limit=MAX_TASKS, recheck=timedelta(0))]
    done = 0
    for user_id, task_id in todo:
        if budget.spent:
            break
        done += _run_one(db, Who(workspace_id, user_id), task_id, utcnow(), start)
    return done


def _run_one(db, who, task_id: UUID, now: datetime, before: datetime, *, wait: bool = False) -> bool:
    """One due task in a transaction of its own. False when it is not due any more (someone else ran it) or failed."""
    t = None
    try:
        with db.workspace_tx(who.workspace_id, who.user_id) as conn:
            if wait:
                conn.execute(f"SET LOCAL lock_timeout = '{LOCK_WAIT}'")
            t = conn.execute(f"SELECT t.* FROM biz.agent_tasks t WHERE t.id = %(id)s AND {_DUE} FOR UPDATE"
                             + ("" if wait else " SKIP LOCKED"),
                             {"id": task_id, "now": now, "before": before}).fetchone()  # fmt: skip
            if t is not None:
                _perform(conn, who, t, now)
        return t is not None
    except psycopg.OperationalError as exc:  # the database, not the task: it is still due, and the next pass tries again
        log.warning("agent task put off (%s)", type(exc).__name__)
    except Exception as exc:
        log.warning("agent task failed (%s)", type(exc).__name__)
        if t is not None and t["kind"] == "report":
            try:
                _record_failure(db, who, task_id, exc, now, due_at=t["next_run_at"])
            except Exception as again:  # still due then; the person's other tasks go on
                log.warning("agent task failure not recorded (%s)", type(again).__name__)
    return False


def _record_failure(db, who, task_id: UUID, exc: Exception, now: datetime, due_at: datetime | None = None) -> dict | None:
    """The run's own transaction was rolled back: say so in a new one, and move a schedule on."""
    with db.workspace_tx(who.workspace_id, who.user_id) as conn:
        t = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %(id)s"
                         " AND (%(due)s::timestamptz IS NULL OR next_run_at = %(due)s) FOR UPDATE",
                         {"id": task_id, "due": due_at}).fetchone()  # fmt: skip
        if t is None:
            return None
        why = _sentence(exc.detail) if isinstance(exc, Problem) and exc.detail else "Something went wrong on our side."
        if due_at is not None:
            later = _move_on(conn, t, now)
            why += f" The next one is due {moment(later, t['timezone'], now)}." if later else " Use Run now to try again."
        elif not isinstance(exc, Problem):
            why += " Try again in a minute."
        what = "This report could not be made." if t["kind"] == "report" else "This could not be checked."
        return _add_result(conn, t, now, what, detail=why, due_at=due_at, status="failed", read=due_at is None)


# --- watches -------------------------------------------------------------------------------------------------

_OPEN = ", ".join(f"'{s}'" for s in ser.OPEN_STATUSES)
_JOIN = "JOIN biz.entities {e} ON {e}.workspace_id = {r}.workspace_id AND {e}.id = {r}.entity_id"
_TOP = "ORDER BY r.score DESC, r.id DESC LIMIT 1"  # the risk the app lists for a story: serialize's order
# Each gives one row (name, risk_id, score) while the thing exists; risk_id and score are null when nothing is open.
MEASURE = {
    # any at all, as the Risks page lists them: not only the kinds the workspace follows
    "any_risk": f"""
        SELECT NULL AS name, x.id AS risk_id, x.score FROM biz.workspaces w LEFT JOIN LATERAL (
            SELECT r.id, r.score FROM biz.risks r WHERE r.workspace_id = w.id AND r.status IN ({_OPEN}) {_TOP}) x ON true
        WHERE w.id = %(ws)s""",
    # a risk as the app lists it: the highest open score in its story (one category at one place)
    "risk": f"""
        SELECT NULL AS name, x.id AS risk_id, x.score FROM biz.risks t {_JOIN.format(e="te", r="t")} LEFT JOIN LATERAL (
            SELECT r.id, r.score FROM biz.risks r {_JOIN.format(e="e", r="r")} WHERE r.status IN ({_OPEN})
                AND (r.id = t.id OR {ser.STORY_KEY} = {ser.place_key_sql("t", "te")}) {_TOP}) x ON true
        WHERE t.id = %(id)s""",
    "entity": f"""
        SELECT n.name, x.id AS risk_id, x.score FROM biz.entities n LEFT JOIN LATERAL (
            SELECT r.id, r.score FROM biz.risks r WHERE r.workspace_id = n.workspace_id AND r.entity_id = n.id
                AND r.status IN ({_OPEN}) {_TOP}) x ON true
        WHERE n.id = %(id)s AND n.kind = %(target)s""",
}  # fmt: skip


# A failed sync stamps last_synced_at too (worker/sync.py), so a source in error is as old as the rows it last wrote.
SOURCE_AGE = """
SELECT s.name, s.status, s.status_reason, coalesce(CASE WHEN s.status = 'error' THEN
           (SELECT max(e.updated_at) FROM biz.entities e WHERE e.workspace_id = s.workspace_id AND e.source_id = s.id)
       ELSE s.last_synced_at END, s.created_at) AS updated_at
FROM biz.sources s WHERE s.id = %s
"""


def _risk(conn, risk_id: UUID) -> dict | None:
    row = conn.execute(ser.RISK_SELECT + " WHERE r.id = %s", (risk_id,)).fetchone()
    return ser.risk(row) if row else None


def _target_name(conn, target: str, target_id: UUID) -> str | None:
    """What a watch follows, named as the app names it. None when it is not there (any more)."""
    if target == "risk":
        from api.agent.naming import story_name

        risk = _risk(conn, target_id)
        return story_name(risk) if risk else None
    if target == "source":
        row = conn.execute("SELECT name FROM biz.sources WHERE id = %s", (target_id,)).fetchone()
    else:
        row = conn.execute("SELECT name FROM biz.entities WHERE id = %s AND kind = %s", (target_id, target)).fetchone()
    return row["name"] if row else None


def _check(conn, t: dict, now: datetime, *, manual: bool = False) -> dict | None:
    """Measure a watch whose row is locked, and record a result when it has reached its limit since the last check.

    The first check (``above`` is null) only notes where it stands, unless it is over already: then it says so once.
    ``manual`` always answers."""
    source = t["target"] == "source"
    if source:
        m = conn.execute(SOURCE_AGE, (t["target_id"],)).fetchone()
        value = max(0.0, (now - m["updated_at"]).total_seconds() / 3600) if m else None
    else:
        sql = MEASURE.get(t["target"]) or MEASURE["entity"]
        m = conn.execute(sql, {"ws": t["workspace_id"], "id": t["target_id"], "target": t["target"]}).fetchone()
        value = ser.r1(m["score"]) if m else None
    if m is None:
        conn.execute("UPDATE biz.agent_tasks SET state = 'paused', current_value = NULL, above = NULL, checked_at = %s"
                     " WHERE id = %s", (now, t["id"]))  # fmt: skip
        gone = f"{t['target_name']} is no longer {TARGETS[t['target']][1]}, so this watch is paused."
        return _add_result(conn, t, now, gone, detail="Edit it to watch something else, or delete it.", read=manual)
    name = m["name"] or t["target_name"]
    limit = t["stale_hours"] if source else t["threshold"]
    above = value is not None and value >= limit
    conn.execute("UPDATE biz.agent_tasks SET current_value = %s, above = %s, checked_at = %s, target_name = %s WHERE id = %s",
                 (value, above, now, _clip(name, 300) if name else None, t["id"]))  # fmt: skip
    fires = above and not t["above"] and not manual and t.get("instruction")
    if not manual and (not above or t["above"]):
        return None
    how = "now" if manual else "already" if t["above"] is None else "reached"
    if source:
        headline, detail, risk_id = _source_words(name, value, limit, above, how), _source_state(m), None
    else:
        risk = _risk(conn, m["risk_id"]) if m["risk_id"] else None
        headline, detail = _score_words(t["target"], name, risk, value, limit, above, how)
        risk_id = m["risk_id"]
    result = _add_result(conn, t, now, headline, detail=detail, risk_id=risk_id, read=manual)
    if fires:  # "then do this": the run's own result comes later, so it gets a moment of its own
        jobs.queue(conn, t, trigger="watch", due_at=now + timedelta(milliseconds=1), cause=headline, now=now)
    return result


def _score_words(target: str, name: str | None, risk: dict | None, score: float | None, limit: int, above: bool,
                 how: str) -> tuple[str, str | None]:  # fmt: skip
    if risk is None:
        return {"any_risk": "There are no open risks right now.",
                "risk": f"{name} is not open right now."}.get(target, f"{name} has no open risks right now."), None  # fmt: skip
    from api.agent.naming import score_text, story_name

    story, shown = story_name(risk), score_text(score)
    if not above and int(shown) >= limit:
        shown = str(score)  # 59.6 is under a limit of 60, and "60" would not look it
    at = f"{shown} ({LEVEL_NAMES[level(score)]})"
    subject, why = (story, []) if target in ("any_risk", "risk") else (name, [f"Its highest risk is {story}."])
    detail = " ".join([*why, risk["reason"] or ""]).strip() or None
    if not above:
        stands = f"The highest is {subject} at" if target == "any_risk" else f"{subject} is at"
        return f"{stands} {at}, below your limit of {limit}.", detail
    verb = {"now": "is at", "already": "is already at", "reached": "reached"}[how]
    return f"{subject} {verb} {at}. Your limit is {limit}.", detail


def _source_words(name: str, hours: float, limit: int, above: bool, how: str) -> str:
    days = int(hours // 24)
    # whole days once they say enough: "3 days" never reads as less than a limit of 80 hours
    age = f"{days} days" if days >= 3 and (not above or days * 24 >= limit) else _hours(int(hours))
    if not above:
        return f"{name} was updated {age if hours >= 1 else 'less than an hour'} ago, within your limit of {_hours(limit)}."
    verb = "has already gone" if how == "already" else "has gone"
    return f"{name} {verb} {age} without an update. Your limit is {_hours(limit)}."


def _source_state(m: dict) -> str | None:
    if m["status"] == "error":
        return "It could not be read" + (f": {_sentence(m['status_reason'])}" if m["status_reason"] else ".")
    return "Updates from it are paused." if m["status"] == "paused" else None
