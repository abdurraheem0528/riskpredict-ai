"""Private, in-app alert delivery only. A run is still inspectable while delivery is quiet."""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from api.core.errors import not_found

DEFAULTS = {"enabled": True, "timezone": "UTC", "quiet_start_minute": None, "quiet_end_minute": None}
FIELDS = "enabled,timezone,quiet_start_minute,quiet_end_minute"


def settings(conn):
    return conn.execute("SELECT " + FIELDS + " FROM biz.agent_alert_settings").fetchone() or DEFAULTS.copy()


def release_at(prefs, now):
    start, end = prefs["quiet_start_minute"], prefs["quiet_end_minute"]
    if start is None:
        return now
    zone = ZoneInfo(prefs["timezone"])
    local = now.astimezone(zone)
    minute = local.hour * 60 + local.minute
    quiet = (start <= minute < end) if start < end else (minute >= start or minute < end)
    if not quiet:
        return now
    day = local.date() + timedelta(days=1 if start > end and minute >= start else 0)
    wall = datetime.combine(day, time(end // 60, end % 60))
    # At an ambiguous end use its later occurrence; at a missing end release at the next real minute.
    for _ in range(26 * 60):
        target = wall.replace(tzinfo=zone, fold=1).astimezone(UTC)
        if target >= now and target.astimezone(zone).replace(tzinfo=None) == wall:
            return target
        wall += timedelta(minutes=1)
    raise ValueError("No real local time at quiet-hours end.")


def save_settings(conn, data):
    # Serialize with the worker: a concurrent opt-out cannot enqueue a new visible alert afterwards.
    conn.execute("""SELECT pg_advisory_xact_lock(hashtextextended('agent_alerts:'||
        biz.current_workspace_id()::text||':'||biz.current_user_id()::text,0))""")
    conn.execute(
        """INSERT INTO biz.agent_alert_settings(workspace_id,owner_id,enabled,timezone,
            quiet_start_minute,quiet_end_minute) VALUES (biz.current_workspace_id(),biz.current_user_id(),
            %(enabled)s,%(timezone)s,%(quiet_start_minute)s,%(quiet_end_minute)s)
            ON CONFLICT(workspace_id,owner_id) DO UPDATE SET enabled=EXCLUDED.enabled,timezone=EXCLUDED.timezone,
            quiet_start_minute=EXCLUDED.quiet_start_minute,quiet_end_minute=EXCLUDED.quiet_end_minute""",
        data,
    )
    now = datetime.now(UTC)
    if not data["enabled"]:
        conn.execute("""UPDATE biz.agent_alert_inbox SET dismissed_at=now()
                         WHERE dismissed_at IS NULL AND available_at>now()""")
    else:
        conn.execute(
            """UPDATE biz.agent_alert_inbox SET available_at=%s
            WHERE dismissed_at IS NULL AND read_at IS NULL AND available_at>now()""",
            (release_at(data, now),),
        )
    return settings(conn)


def alert_on_crossing(conn, task, run, result):
    if not result or not result.get("alert_triggered"):
        return
    conn.execute("""SELECT pg_advisory_xact_lock(hashtextextended('agent_alerts:'||
        biz.current_workspace_id()::text||':'||biz.current_user_id()::text,0))""")
    prefs = settings(conn)
    if prefs["enabled"]:
        conn.execute(
            """INSERT INTO biz.agent_alert_inbox(workspace_id,owner_id,task_id,run_id,available_at)
            VALUES (biz.current_workspace_id(),biz.current_user_id(),%s,%s,%s)
            ON CONFLICT(run_id) DO NOTHING""",
            (task, run, release_at(prefs, datetime.now(UTC))),
        )


def inbox(conn, limit, offset, unread):
    return conn.execute(
        """SELECT a.id,a.task_id,a.run_id,a.created_at,a.available_at,a.read_at,t.title,
        r.result FROM biz.agent_alert_inbox a JOIN biz.agent_runs r ON r.id=a.run_id
        JOIN biz.agent_tasks t ON t.id=a.task_id WHERE a.dismissed_at IS NULL AND a.available_at<=now()
        AND (NOT %s OR a.read_at IS NULL) ORDER BY a.available_at DESC,a.id LIMIT %s OFFSET %s""",
        (unread, limit, offset),
    ).fetchall()


def mark_read(conn, id):
    row = conn.execute(
        """UPDATE biz.agent_alert_inbox SET read_at=coalesce(read_at,now())
        WHERE id=%s AND dismissed_at IS NULL AND available_at<=now() RETURNING id,read_at""",
        (id,),
    ).fetchone()
    if not row:
        raise not_found("Alert not found.")
    return row
