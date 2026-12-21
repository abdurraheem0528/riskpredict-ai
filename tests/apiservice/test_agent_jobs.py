"""Preview Agent Tasks contracts; synthetic users and a disposable local PostgreSQL only."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

pytest.importorskip("fastapi")
from apiservice_fixtures import *
from apiservice_helpers import hdr, sign_up

from api.agent_jobs import next_occurrence
from api.routes.agent_jobs import router
from worker.agent_jobs import tick

ROOT = "/v1/agent/tasks"


def test_calendar_skips_nonexistent_time_and_runs_once_in_fall():
    # Daily 02:30 New York; the spring gap is skipped, not silently moved.
    start = datetime(2026, 3, 7, 7, 30, tzinfo=UTC)
    assert next_occurrence(start, "daily", "America/New_York", start) == datetime(2026, 3, 9, 6, 30, tzinfo=UTC)
    fall = datetime(2026, 10, 31, 5, 30, tzinfo=UTC)
    first = next_occurrence(fall, "daily", "America/New_York", fall)
    assert first == datetime(2026, 11, 1, 5, 30, tzinfo=UTC)
    assert next_occurrence(fall, "daily", "America/New_York", first) == datetime(2026, 11, 2, 6, 30, tzinfo=UTC)


def mounted(client):
    # Integration branch registers the router once in api.main.
    if not any(getattr(r, "path", None) == ROOT for r in client.app.routes):
        client.app.include_router(router)
    return client


def make(client, account, **kw):
    payload = {
        "title": "Weekly risk brief",
        "kind": "risk_brief",
        "cadence": "weekly",
        "timezone": "Asia/Karachi",
        "first_run_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
        "request_id": str(uuid4()),
        **kw,
    }
    return client.post(ROOT, json=payload, headers=hdr(account)), payload


def test_schedule_idempotency_real_run_and_scope(client, owner_db):
    mounted(client)
    a, b = sign_up(client), sign_up(client)
    response, body = make(client, a)
    assert response.status_code == 201, response.text
    job_id = response.json()["id"]
    assert client.post(ROOT, json=body, headers=hdr(a)).json()["id"] == job_id
    assert client.post(ROOT, json={**body, "title": "Different"}, headers=hdr(a)).status_code == 409
    assert client.get(f"{ROOT}/{job_id}", headers=hdr(b)).status_code == 404
    assert client.get(ROOT, headers=hdr(b)).json()["items"] == []
    tick(client.rp.db, a["workspace_id"])
    tick(client.rp.db, a["workspace_id"])
    task = client.get(f"{ROOT}/{job_id}", headers=hdr(a)).json()
    assert len(task["runs"]) == 1
    run = task["runs"][0]
    assert run["status"] == "completed" and run["result"]["open_risk_records"] == 0
    path = f"{ROOT}/{job_id}/runs/{run['id']}/events"
    ev = client.get(path, headers=hdr(a)).json()["items"]
    assert [e["event"] for e in ev] == ["queued", "started", "completed"]
    assert client.get(path, params={"after": ev[0]["cursor"]}, headers=hdr(a)).json()["items"] == ev[1:]
    assert client.get(path, headers=hdr(b)).status_code == 404


def test_pause_replay_and_role_revocation(client, owner_db):
    mounted(client)
    a = sign_up(client)
    response, _ = make(client, a)
    job = response.json()["id"]
    url = f"{ROOT}/{job}"
    run_req = {"request_id": str(uuid4())}
    run = client.post(f"{url}/runs", headers=hdr(a), json=run_req).json()["id"]
    assert client.post(f"{url}/runs", headers=hdr(a), json=run_req).json()["id"] == run
    assert client.patch(url, headers=hdr(a), json={"action": "pause"}).status_code == 200
    tick(client.rp.db, a["workspace_id"])
    detail = client.get(url, headers=hdr(a)).json()
    assert detail["state"] == "paused" and detail["runs"][0]["status"] == "cancelled"
    assert client.patch(url, headers=hdr(a), json={"action": "resume"}).status_code == 200
    run2 = client.post(f"{url}/runs", headers=hdr(a), json={"request_id": str(uuid4())}).json()["id"]
    owner_db.execute("UPDATE biz.memberships SET role='viewer' WHERE workspace_id=%s", (a["workspace_id"],))
    tick(client.rp.db, a["workspace_id"])
    item = next(x for x in client.get(url, headers=hdr(a)).json()["runs"] if x["id"] == run2)
    assert item["status"] == "cancelled" and item["result"] is None
    assert client.post(f"{url}/runs", headers=hdr(a), json={"request_id": str(uuid4())}).status_code == 403


def test_threshold_is_workspace_scoped_and_edge_triggered(client, owner_db):
    from test_api_isolation import seed_workspace

    mounted(client)
    a, b = sign_up(client), sign_up(client)
    ra = seed_workspace(owner_db, a["workspace_id"], "joba")["risk"]
    rb = seed_workspace(owner_db, b["workspace_id"], "jobb")["risk"]
    assert make(client, a, kind="score_watch", risk_id=rb, threshold=75)[0].status_code == 404
    due = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    task = make(client, a, kind="score_watch", risk_id=ra, threshold=75, first_run_at=due)[0].json()["id"]
    path = f"{ROOT}/{task}"

    def sample(likelihood):
        owner_db.execute("UPDATE biz.risks SET likelihood=%s,impact=1 WHERE id=%s", (likelihood, ra))
        run_id = client.post(path + "/runs", headers=hdr(a), json={"request_id": str(uuid4())}).json()["id"]
        tick(client.rp.db, a["workspace_id"])
        return next(r for r in client.get(path, headers=hdr(a)).json()["runs"] if r["id"] == run_id)["result"]

    baseline = sample(0.5)
    assert baseline["baseline"] and not baseline["alert_triggered"]
    assert sample(0.75)["alert_triggered"] and not sample(0.9)["alert_triggered"]
    assert not sample(0.3)["above_threshold"] and sample(0.82)["alert_triggered"]


def test_expired_lease_fences_late_result_and_retry_is_bounded(client, owner_db):
    from worker.agent_jobs import claim, execute_claim

    mounted(client)
    a = sign_up(client)
    task = make(client, a, first_run_at=(datetime.now(UTC) + timedelta(days=2)).isoformat())[0].json()["id"]
    path = f"{ROOT}/{task}/runs"
    rid = client.post(path, headers=hdr(a), json={"request_id": str(uuid4())}).json()["id"]
    ws = a["workspace_id"]
    owner = owner_db.execute("SELECT owner_id FROM biz.agent_tasks WHERE id=%s", (task,)).fetchone()["owner_id"]
    for attempt in range(3):
        current = claim(client.rp.db, ws, owner)
        assert current and claim(client.rp.db, ws, owner) is None
        if attempt == 0:
            stale = current
        owner_db.execute("UPDATE biz.agent_runs SET lease_until=now()-interval '1 second' WHERE id=%s", (rid,))
    execute_claim(client.rp.db, ws, owner, stale)
    assert claim(client.rp.db, ws, owner) == ()
    row = owner_db.execute(
        "SELECT status,attempts,result,error_code FROM biz.agent_runs WHERE id=%s", (rid,)
    ).fetchone()
    assert row == {"status": "failed", "attempts": 3, "error_code": "attempt_limit", "result": None}
    assert client.post(f"{path}/{rid}/retry", headers=hdr(a)).status_code == 409


def test_concurrent_workers_and_same_workspace_peer(client, owner_db):
    from concurrent.futures import ThreadPoolExecutor

    mounted(client)
    a, b = sign_up(client), sign_up(client)
    ws = a["workspace_id"]
    peer = owner_db.execute(
        "SELECT user_id FROM biz.memberships WHERE workspace_id=%s", (b["workspace_id"],)
    ).fetchone()["user_id"]
    owner_db.execute("INSERT INTO biz.memberships(workspace_id,user_id,role) VALUES (%s,%s,'editor')", (ws, peer))
    job = make(client, a)[0].json()["id"]
    assert client.get(f"{ROOT}/{job}", headers=hdr(b, ws)).status_code == 404
    assert client.get(ROOT, headers=hdr(b, ws)).json()["items"] == []
    with ThreadPoolExecutor(max_workers=3) as workers:
        list(workers.map(lambda _: tick(client.rp.db, ws), range(3)))
    runs = client.get(f"{ROOT}/{job}", headers=hdr(a)).json()["runs"]
    assert len(runs) == 1 and runs[0]["attempts"] == 1 and runs[0]["status"] == "completed"


def test_quiet_window_dst_transitions_and_local_midnight():
    from api.agent_alerts import release_at

    p = {"timezone": "America/New_York", "quiet_start_minute": 22 * 60, "quiet_end_minute": 2 * 60 + 30}
    # Spring jumps from 01:59 to 03:00; non-existent 02:30 is not a delivery time.
    assert release_at(p, datetime(2026, 3, 8, 6, tzinfo=UTC)) == datetime(2026, 3, 8, 7, tzinfo=UTC)
    p["quiet_end_minute"] = 90
    # Fall 01:30 occurs twice; avoid disturbing the user during the repeated quiet hour.
    assert release_at(p, datetime(2026, 11, 1, 4, tzinfo=UTC)) == datetime(2026, 11, 1, 6, 30, tzinfo=UTC)
    day = datetime(2026, 3, 8, 14, tzinfo=UTC)
    assert release_at(p, day) == day


def test_stale_source_quiet_alert_release_dedup_and_optout(client, owner_db):
    from test_api_isolation import seed_workspace

    mounted(client)
    a, b = sign_up(client), sign_up(client)
    ws = a["workspace_id"]
    src = seed_workspace(owner_db, ws, "quiet")["source"]
    other = seed_workspace(owner_db, b["workspace_id"], "far")["source"]
    future = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    kw = {"kind": "source_stale_watch", "stale_after_hours": 12, "first_run_at": future}
    assert make(client, a, source_id=other, **kw)[0].status_code == 404
    job = make(client, a, source_id=src, **kw)[0].json()["id"]
    assert client.get(ROOT + "/alerts/settings", headers=hdr(a)).json()["enabled"] is True
    minutes = datetime.now(UTC).hour * 60 + datetime.now(UTC).minute
    quiet = {
        "enabled": True,
        "timezone": "UTC",
        "quiet_start_minute": (minutes - 5) % 1440,
        "quiet_end_minute": (minutes + 120) % 1440,
    }
    assert client.put(ROOT + "/alerts/settings", headers=hdr(a), json=quiet).status_code == 200

    def sample():
        path = f"{ROOT}/{job}"
        rid = client.post(path + "/runs", headers=hdr(a), json={"request_id": str(uuid4())}).json()["id"]
        tick(client.rp.db, ws)
        return next(r for r in client.get(path, headers=hdr(a)).json()["runs"] if r["id"] == rid)["result"]

    owner_db.execute(
        "UPDATE biz.sources SET created_at=now()-interval '2 days',last_synced_at=NULL WHERE id=%s", (src,)
    )
    first = sample()
    assert first["alert_triggered"] and first["last_recorded_sync_at"] is None and first["state"] == "never_synced"
    assert not sample()["alert_triggered"] and client.get(ROOT + "/alerts", headers=hdr(a)).json()["items"] == []
    assert (
        client.put(ROOT + "/alerts/settings", headers=hdr(a), json={"enabled": True, "timezone": "UTC"}).status_code
        == 200
    )
    rows = client.get(ROOT + "/alerts", headers=hdr(a)).json()["items"]
    assert len(rows) == 1 and rows[0]["task_id"] == job and rows[0]["result"]["source_id"] == src
    assert client.get(ROOT + "/alerts", headers=hdr(b)).json()["items"] == []
    assert client.post(f"{ROOT}/alerts/{rows[0]['id']}/read", headers=hdr(b)).status_code == 404
    assert client.post(f"{ROOT}/alerts/{rows[0]['id']}/read", headers=hdr(a)).status_code == 200
    assert client.get(ROOT + "/alerts?unread=true", headers=hdr(a)).json()["items"] == []
    owner_db.execute("UPDATE biz.sources SET last_synced_at=now() WHERE id=%s", (src,))
    assert sample()["state"] == "recorded_sync_recent"
    assert client.put(ROOT + "/alerts/settings", headers=hdr(a), json={"enabled": False}).status_code == 200
    owner_db.execute("UPDATE biz.sources SET last_synced_at=now()-interval '3 days' WHERE id=%s", (src,))
    assert (
        sample()["state"] == "recorded_sync_old"
        and len(client.get(ROOT + "/alerts", headers=hdr(a)).json()["items"]) == 1
    )
    owner_db.execute("UPDATE biz.sources SET status='paused' WHERE id=%s", (src,))
    assert sample()["state"] == "not_active"


@pytest.mark.parametrize("entity_kind", ["supplier", "route"])
def test_entity_score_is_an_observation_not_a_disruption(client, owner_db, entity_kind):
    from test_api_isolation import seed_workspace

    mounted(client)
    a = sign_up(client)
    ws = a["workspace_id"]
    ids = seed_workspace(owner_db, ws, entity_kind)
    owner_db.execute("UPDATE biz.entities SET kind=%s WHERE id=%s", (entity_kind, ids["entity"]))
    bad = "supplier_watch" if entity_kind == "route" else "route_watch"
    assert make(client, a, kind=bad, entity_id=ids["entity"], threshold=80)[0].status_code == 404
    res, _ = make(
        client,
        a,
        kind=entity_kind + "_watch",
        entity_id=ids["entity"],
        threshold=80,
        first_run_at=(datetime.now(UTC) + timedelta(days=5)).isoformat(),
    )
    path = f"{ROOT}/{res.json()['id']}"

    def sample():
        rid = client.post(path + "/runs", headers=hdr(a), json={"request_id": str(uuid4())}).json()["id"]
        tick(client.rp.db, ws)
        return next(r for r in client.get(path, headers=hdr(a)).json()["runs"] if r["id"] == rid)["result"]

    owner_db.execute("UPDATE biz.risks SET status='resolved' WHERE id=%s", (ids["risk"],))
    start = sample()
    assert start["score"] is None and not start["alert_triggered"]
    owner_db.execute("UPDATE biz.risks SET status='open',likelihood=1,impact=1 WHERE id=%s", (ids["risk"],))
    raised = sample()
    assert raised["alert_triggered"] and raised["risk_id"] == ids["risk"] and raised["entity_id"] == ids["entity"]
    assert not sample()["alert_triggered"] and len(client.get(ROOT + "/alerts", headers=hdr(a)).json()["items"]) == 1
