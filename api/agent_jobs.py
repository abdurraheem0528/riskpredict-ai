"""Preview Agent tasks. No external effects: each completion is one fenced DB transaction."""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from api.core.errors import conflict, not_found

TASK_FIELDS = "id,title,kind,cadence,timezone,first_run_at,next_run_at,risk_id,threshold,entity_id,source_id,stale_after_hours,state,created_at"
RUN_FIELDS = "id,task_id,status,attempts,scheduled_for,created_at,finished_at,result,error_code"


def next_occurrence(first: datetime, cadence: str, timezone: str, after: datetime):
    """Next strict UTC instant, preserving local wall time; skip gaps and choose one fold."""
    first, after = first.astimezone(UTC), after.astimezone(UTC)
    if first > after:
        return first
    if cadence == "once":
        return None
    step = {"daily": 1, "weekly": 7}[cadence]
    zone = ZoneInfo(timezone)
    anchor = first.astimezone(zone)
    offset = max(0, (after.astimezone(zone).date() - anchor.date()).days // step)
    for i in range(offset, offset + 4):
        wall = datetime.combine(anchor.date() + timedelta(days=step * i), anchor.time().replace(tzinfo=None))
        instant = wall.replace(tzinfo=zone, fold=0).astimezone(UTC)
        if instant > after and instant.astimezone(zone).replace(tzinfo=None) == wall:
            return instant
    raise ValueError("No valid upcoming schedule.")


def task_row(conn, task_id, lock=False):
    row = conn.execute(
        "SELECT " + TASK_FIELDS + " FROM biz.agent_tasks WHERE id=%s" + (" FOR UPDATE" if lock else ""), (task_id,)
    ).fetchone()
    if not row:
        raise not_found("Task not found.")
    return row


def run_row(conn, task_id, run_id):
    row = conn.execute(
        "SELECT " + RUN_FIELDS + " FROM biz.agent_runs WHERE task_id=%s AND id=%s", (task_id, run_id)
    ).fetchone()
    if not row:
        raise not_found("Run not found.")
    return row


def event(conn, task_id, run_id, name):
    conn.execute(
        """INSERT INTO biz.agent_run_events(workspace_id,owner_id,task_id,run_id,event)
                    VALUES (biz.current_workspace_id(),biz.current_user_id(),%s,%s,%s)""",
        (task_id, run_id, name),
    )


def enqueue(conn, task_id, key, scheduled_for):
    row = conn.execute(
        """INSERT INTO biz.agent_runs(workspace_id,owner_id,task_id,occurrence_key,scheduled_for)
                       VALUES(biz.current_workspace_id(),biz.current_user_id(),%s,%s,%s)
                       ON CONFLICT(task_id,occurrence_key) DO NOTHING RETURNING id""",
        (task_id, key, scheduled_for),
    ).fetchone()
    if row:
        event(conn, task_id, row["id"], "queued")
    else:
        row = conn.execute(
            "SELECT id FROM biz.agent_runs WHERE task_id=%s AND occurrence_key=%s", (task_id, key)
        ).fetchone()
    return run_row(conn, task_id, row["id"])


def stop_pending(conn, task_id):
    rows = conn.execute(
        """UPDATE biz.agent_runs SET status='cancelled',lease=NULL,lease_until=NULL,finished_at=now()
                           WHERE task_id=%s AND status IN ('queued','running') RETURNING id""",
        (task_id,),
    ).fetchall()
    for row in rows:
        event(conn, task_id, row["id"], "cancelled")


def set_action(conn, task_id, action, now):
    task = task_row(conn, task_id, True)
    state = {"pause": "paused", "resume": "active", "cancel": "cancelled"}[action]
    if task["state"] == state:
        return task
    if task["state"] == "cancelled":
        raise conflict("A cancelled task cannot be restarted.")
    due = next_occurrence(task["first_run_at"], task["cadence"], task["timezone"], now) if action == "resume" else None
    if action == "resume" and due is None:
        raise conflict("The one-time schedule has expired. Create a new task.")
    if action != "resume":
        stop_pending(conn, task_id)
        conn.execute(
            """UPDATE biz.agent_alert_inbox SET dismissed_at=now() WHERE task_id=%s AND dismissed_at IS NULL
                        AND available_at>now()""",
            (task_id,),
        )
    conn.execute("UPDATE biz.agent_tasks SET state=%s,next_run_at=%s WHERE id=%s", (state, due, task_id))
    return task_row(conn, task_id)
