"""One bounded tick for one explicitly configured preview workspace. No external actions."""

import argparse
import os
from datetime import UTC, datetime
from uuid import UUID, uuid4

import psycopg
from psycopg.types.json import Jsonb

from api import agent_alerts
from api import agent_jobs as jobs
from api.core.db import Database


def authorized(conn):
    return bool(
        conn.execute("""SELECT 1 FROM biz.memberships m JOIN biz.users u ON u.id=m.user_id
        WHERE m.workspace_id=biz.current_workspace_id() AND m.user_id=biz.current_user_id()
        AND u.disabled_at IS NULL AND m.role IN ('editor','admin','owner') AND m.portal_role <> 'executive'
        FOR SHARE OF m,u""").fetchone()
    )


def outcomes(conn, task, now):
    if task["kind"] == "risk_brief":
        rows = conn.execute("""SELECT id,title,score,count(*) OVER() AS total FROM biz.risks WHERE workspace_id=biz.current_workspace_id() AND status='open'
                             ORDER BY score DESC,id LIMIT 5""").fetchall()
        return {
            "kind": "risk_brief",
            "as_of": now.isoformat(),
            "open_risk_records": rows[0]["total"] if rows else 0,
            "top_risk_records": [{"id": str(r["id"]), "title": r["title"], "score": r["score"]} for r in rows],
        }
    kind = task["kind"]
    prior = task["last_above"]
    if kind == "source_stale_watch":
        src = conn.execute(
            """SELECT id,name,status,last_synced_at,created_at FROM biz.sources WHERE id=%s
                            AND workspace_id=biz.current_workspace_id()""",
            (task["source_id"],),
        ).fetchone()
        if not src:
            return None
        marker = src["last_synced_at"]
        eligible = src["status"] in ("active", "error")
        age = max(0, (now - (marker or src["created_at"])).total_seconds())
        stale = eligible and age >= task["stale_after_hours"] * 3600
        if not eligible:
            reason = "not_active"
        elif not marker:
            reason = "never_synced"
        else:
            reason = "recorded_sync_old" if stale else "recorded_sync_recent"
        result = {
            "kind": kind,
            "as_of": now.isoformat(),
            "source_id": str(src["id"]),
            "source_name": src["name"],
            "source_status": src["status"],
            "state": reason,
            "stale": stale,
            "stale_after_hours": task["stale_after_hours"],
            "last_recorded_sync_at": marker.isoformat() if marker else None,
            "baseline": prior is None,
            "alert_triggered": stale and prior is not True,
        }
        above = stale
    else:
        entity_info = {}
        if kind == "score_watch":
            risk = conn.execute(
                """SELECT id,title,score FROM biz.risks WHERE workspace_id=biz.current_workspace_id()
                                 AND id=%s""",
                (task["risk_id"],),
            ).fetchone()
            if not risk:
                return None
        else:
            ent = conn.execute(
                """SELECT id,kind,name FROM biz.entities WHERE workspace_id=biz.current_workspace_id()
                                 AND id=%s AND kind=%s""",
                (task["entity_id"], {"supplier_watch": "supplier", "route_watch": "route"}[kind]),
            ).fetchone()
            if not ent:
                return None
            entity_info = {"entity_id": str(ent["id"]), "entity_kind": ent["kind"], "entity_name": ent["name"]}
            risk = conn.execute(
                """SELECT id,title,score FROM biz.risks WHERE workspace_id=biz.current_workspace_id()
                AND entity_id=%s AND status='open' ORDER BY score DESC,id LIMIT 1""",
                (ent["id"],),
            ).fetchone()
        above = bool(risk and risk["score"] >= task["threshold"])
        result = {
            "kind": kind,
            "as_of": now.isoformat(),
            **entity_info,
            "risk_id": str(risk["id"]) if risk else None,
            "title": risk["title"] if risk else None,
            "score": risk["score"] if risk else None,
            "threshold": task["threshold"],
            "baseline": prior is None,
            "above_threshold": above,
            "alert_triggered": prior is False and above,
        }
    conn.execute("UPDATE biz.agent_tasks SET last_above=%s WHERE id=%s", (above, task["id"]))
    return result


def finish(conn, task_id, run, result, code=None):
    status = "failed" if code else "completed"
    conn.execute(
        """UPDATE biz.agent_runs SET status=%s,result=%s,error_code=%s,finished_at=now(),lease=NULL,
                    lease_until=NULL WHERE id=%s""",
        (status, Jsonb(result) if result is not None else None, code, run),
    )
    jobs.event(conn, task_id, run, status)
    agent_alerts.alert_on_crossing(conn, task_id, run, result)


def claim(db, ws, owner):
    with db.workspace_tx(ws, owner) as conn:
        conn.execute("SET LOCAL statement_timeout='5s'")
        permitted = authorized(conn)
        now = conn.execute("SELECT now() AS now").fetchone()["now"]
        task = conn.execute("""SELECT t.* FROM biz.agent_tasks t WHERE t.state='active' AND NOT EXISTS
           (SELECT 1 FROM biz.agent_runs busy WHERE busy.task_id=t.id AND busy.status='running'
                  AND busy.lease_until>now()) AND
           (t.next_run_at <= now() OR EXISTS(SELECT 1 FROM biz.agent_runs r WHERE r.task_id=t.id
                   AND (r.status='queued' OR (r.status='running' AND r.lease_until <= now()))))
           ORDER BY t.next_run_at NULLS LAST,t.id LIMIT 1 FOR UPDATE SKIP LOCKED""").fetchone()
        if not task:
            return None
        tid = task["id"]
        if not permitted:
            jobs.set_action(conn, tid, "pause", now)
            return ()
        if task["next_run_at"] and task["next_run_at"] <= now:
            due = task["next_run_at"].astimezone(UTC)
            jobs.enqueue(conn, tid, "s:" + due.isoformat(), due)
            next_at = jobs.next_occurrence(task["first_run_at"], task["cadence"], task["timezone"], now)
            conn.execute("UPDATE biz.agent_tasks SET next_run_at=%s WHERE id=%s", (next_at, tid))
        r = conn.execute(
            """SELECT id,attempts FROM biz.agent_runs WHERE task_id=%s AND
              (status='queued' OR (status='running' AND lease_until<=now())) ORDER BY scheduled_for,id
              LIMIT 1 FOR UPDATE""",
            (tid,),
        ).fetchone()
        if not r:
            return ()
        if r["attempts"] >= 3:
            finish(conn, tid, r["id"], None, "attempt_limit")
            return ()
        lease = uuid4()
        conn.execute(
            """UPDATE biz.agent_runs SET status='running',attempts=attempts+1,lease=%s,
                        lease_until=now()+interval '60 seconds' WHERE id=%s""",
            (lease, r["id"]),
        )
        jobs.event(conn, tid, r["id"], "started")
        return tid, r["id"], lease


def execute_claim(db, ws, owner, claim_data):
    """After a worker dies, a new lease fences a late result from the old worker."""
    tid, rid, lease = claim_data
    with db.workspace_tx(ws, owner) as conn:
        conn.execute("SET LOCAL statement_timeout='5s'")
        permitted = authorized(conn)
        task = conn.execute("SELECT * FROM biz.agent_tasks WHERE id=%s FOR UPDATE", (tid,)).fetchone()
        if not task or task["state"] != "active":
            return
        if not permitted:
            jobs.set_action(conn, tid, "pause", datetime.now(UTC))
            return
        valid = conn.execute(
            """SELECT 1 FROM biz.agent_runs WHERE id=%s AND status='running' AND lease=%s
                               AND lease_until>now() FOR UPDATE""",
            (rid, lease),
        ).fetchone()
        if not valid:
            return
        try:
            # A DB error rolls only the inner unit back; the public error code is bounded.
            with conn.transaction():
                result = outcomes(conn, task, datetime.now(UTC))
        except psycopg.Error:
            finish(conn, tid, rid, None, "read_failed")
            return
        missing = {
            "supplier_watch": "entity_unavailable",
            "route_watch": "entity_unavailable",
            "source_stale_watch": "source_unavailable",
        }.get(task["kind"], "risk_unavailable")
        finish(conn, tid, rid, result, None if result is not None else missing)


def tick(db, workspace_id, *, max_runs=50):
    """One sweep, at most max_runs claims across all members; no cross-workspace discovery."""
    ws = UUID(str(workspace_id))
    if not 1 <= max_runs <= 100:
        raise ValueError("max_runs must be between 1 and 100")
    # A database admin or bypass role defeats tenant/owner RLS; reject misbound preview credentials.
    with db.tx() as conn:
        role = conn.execute("""SELECT NOT rolsuper AND NOT rolbypassrls
            AND pg_has_role(current_user,'rp_app','USAGE') AS ok FROM pg_roles WHERE rolname=current_user""").fetchone()
        if not role or not role["ok"]:
            raise ValueError("The preview worker requires a non-privileged app login.")
    worked = 0
    cursor = None
    while worked < max_runs:
        with db.workspace_tx(ws) as conn:
            owners = conn.execute(
                """SELECT user_id FROM biz.memberships WHERE workspace_id=%s
                AND (%s::uuid IS NULL OR user_id>%s) ORDER BY user_id LIMIT 50""",
                (ws, cursor, cursor),
            ).fetchall()
        if not owners:
            break
        for row in owners:
            owner = cursor = row["user_id"]
            # Give other owners a chance in this tick.
            for _ in range(min(4, max_runs - worked)):
                c = claim(db, ws, owner)
                if c is None:
                    break
                worked += 1
                if c:
                    execute_claim(db, ws, owner, c)
            if worked >= max_runs:
                break
    return worked


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=UUID, required=True)
    parser.add_argument("--limit", type=int, default=50, choices=range(1, 101), metavar="1..100")
    parser.add_argument("--managed-identity-only", action="store_true", help="require the private Azure preview server")
    args = parser.parse_args()
    mode = os.environ.get("AGENT_PREVIEW_DB_MODE")
    dsn = os.environ.get("AGENT_PREVIEW_DATABASE_URL")
    if args.managed_identity_only or mode:
        if mode != "managed_identity" or any(os.getenv(k) for k in (
            "AGENT_PREVIEW_DATABASE_URL", "DATABASE_URL_APP", "DATABASE_URL_FEEDS", "DATABASE_URL_OWNER",
        )):
            parser.error("Managed preview jobs require isolated managed identity without any legacy DSNs.")
        from api.core.preview_postgres import PreviewPostgres

        identity = PreviewPostgres.from_env("jobs")
        try:
            db = Database("", max_size=1, application_name="riskpredict-preview-agent-jobs",
                          connection_class=identity.connection_class, close_credential=identity.close)
        except Exception:
            identity.close()
            raise
    else:
        if not dsn:
            parser.error("A disposable AGENT_PREVIEW_DATABASE_URL app-role binding is required.")
        db = Database(dsn, max_size=1, application_name="riskpredict-preview-agent-jobs")
    try:
        tick(db, args.workspace, max_runs=args.limit)
    finally:
        db.close()


if __name__ == "__main__":
    main()
