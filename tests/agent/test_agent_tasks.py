"""Scheduled reports and watches (api/agent/tasks.py, api/routes/agent_tasks.py) against the real app and engine."""

from __future__ import annotations

import dataclasses
import logging
import threading
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import psycopg
import pytest

pytest.importorskip("fastapi")

from agent_tasks_world import (  # noqa: E402
    KARACHI,
    MONDAY,
    TASKS,
    join,
    make,
    matches,
    overdue,
    person,
    results_of,
    set_score,
    tasks_of,
)
from apiservice_fixtures import *  # noqa: E402,F403
from apiservice_helpers import hdr, sign_up  # noqa: E402
from assistant_world import ATLAS_INTERESTS, add_atlas, add_feed_rows, score  # noqa: E402

from api.agent import documents, tasks  # noqa: E402
from api.core.db import Database  # noqa: E402
from api.core.errors import Problem  # noqa: E402
from worker.passes import Budget  # noqa: E402

DAILY = {"document": "risk_register", "cadence": "daily", "time": "09:00", "timezone": KARACHI}


@pytest.fixture
def atlas(client, owner_db, settings):
    """Atlas, scored by the real engine; it follows shipping, sanctions and trade policy."""
    auth = sign_up(client, workspace="Atlas")
    owner_db.execute("UPDATE biz.workspaces SET interests = %s WHERE id = %s", (ATLAS_INTERESTS, auth["workspace_id"]))
    auth["ids"] = add_atlas(owner_db, auth["workspace_id"])
    add_feed_rows(owner_db)
    score(settings)
    return auth


@pytest.fixture
def me(client):
    """Someone in an empty workspace: enough for everything about schedules."""
    return sign_up(client)


def next_monday_nine() -> datetime:
    """The next Monday, 9:00 in Karachi (04:00 UTC), worked out another way than schedule.py does."""
    day = datetime.now(UTC).replace(hour=4, minute=0, second=0, microsecond=0)
    while day.weekday() != 0 or day <= datetime.now(UTC):
        day += timedelta(days=1)
    return day


# --- making one ----------------------------------------------------------------------------------------


def test_every_monday_at_nine_make_me_a_brief(client, me):
    t = make(client, me, report=MONDAY)
    assert (t["title"], t["summary"]) == ("Monday executive brief", "Every Monday at 9:00 am")
    assert (t["kind"], t["state"], t["unread"], t["last_result"], t["watch"]) == ("report", "active", 0, None, None)
    assert t["report"] == {**MONDAY, "month_day": None, "date": None}
    assert datetime.fromisoformat(t["next_run_at"]) == next_monday_nine()
    assert tasks_of(client, me) == {"items": [t], "unread": 0}
    assert results_of(client, me, t["id"]) == []


def test_titles_say_what_the_task_does(client, me):
    later = (datetime.now(UTC) + timedelta(days=40)).date()
    for report, title in (
        ({"cadence": "daily"}, "Daily risk register"),
        ({"cadence": "weekdays"}, "Weekday risk register"),
        ({"cadence": "weekly", "weekday": 4}, "Friday risk register"),
        ({"cadence": "monthly", "month_day": 31}, "Monthly risk register"),
        ({"cadence": "once", "date": later.isoformat()}, f"Risk register on {later.day} {later:%B}"),
    ):
        assert make(client, me, report={**DAILY, **report})["title"] == title
    assert make(client, me, report=DAILY, title="  Morning   list ")["title"] == "Morning list"


@pytest.mark.parametrize("body, field, says", [
    ({}, "/report", "either a report or something to watch"),
    ({"report": DAILY, "watch": {"target": "any_risk", "threshold": 60}}, "/report", "either"),
    ({"report": {**DAILY, "document": "poem"}}, "/report/document", "which document"),
    ({"report": {**DAILY, "cadence": "hourly"}}, "/report/cadence", "how often"),
    ({"report": {**DAILY, "time": "9am"}}, "/report/time", "like 09:00"),
    ({"report": {**DAILY, "timezone": "Karachi"}}, "/report/timezone", "time zone"),
    ({"report": {**DAILY, "cadence": "weekly"}}, "/report/weekday", "day of the week"),
    ({"report": {**DAILY, "cadence": "monthly", "month_day": 32}}, "/report/month_day", "day of the month"),
    ({"report": {**DAILY, "cadence": "once"}}, "/report/date", "Choose a date"),
    ({"report": {**DAILY, "cadence": "once", "date": "2020-01-01"}}, "/report/date", "already passed"),
    ({"report": DAILY, "title": " "}, "/title", "name"),
    ({"report": DAILY, "title": "x" * 121}, "/title", "120"),
    ({"watch": {"target": "weather", "threshold": 60}}, "/watch/target", "what to watch"),
    ({"watch": {"target": "any_risk"}}, "/watch/threshold", "1 to 100"),
    ({"watch": {"target": "any_risk", "threshold": 0}}, "/watch/threshold", "1 to 100"),
    ({"watch": {"target": "any_risk", "threshold": True}}, "/watch/threshold", "1 to 100"),
    ({"watch": {"target": "source", "target_id": str(uuid4()), "stale_hours": 721}}, "/watch/stale_hours", "720"),
    ({"watch": {"target": "supplier", "threshold": 60}}, "/watch/target_id", "Choose a supplier"),
    ({"watch": {"target": "supplier", "target_id": str(uuid4()), "threshold": 60}}, "/watch/target_id", "not in your data"),
    ({"watch": {"target": "risk", "target_id": str(uuid4()), "threshold": 60}}, "/watch/target_id", "not one of your risks"),
    ({"watch": {"target": "source", "target_id": "7", "stale_hours": 24}}, "/watch/target_id", "Choose a source"),
])  # fmt: skip
def test_a_mistake_points_at_its_field_in_plain_words(client, me, body, field, says):
    r = client.post(TASKS, json=body, headers=hdr(me))
    assert r.status_code == 422 and r.json()["code"] == "validation_failed"
    assert [e["field"] for e in r.json()["errors"]] == [field] and says in r.json()["detail"]
    assert tasks_of(client, me)["items"] == []


def test_a_single_report_earlier_today_points_at_the_time(client, me):
    now = datetime.now(UTC)
    at = {"cadence": "once", "date": now.date().isoformat(), "time": "00:00", "timezone": "UTC"}
    r = client.post(TASKS, json={"report": {**DAILY, **at}}, headers=hdr(me))
    assert r.status_code == 422 and r.json()["errors"][0]["field"] == "/report/time"


def test_fifty_tasks_and_no_more(client, owner_db, me):
    owner_db.execute("INSERT INTO biz.agent_tasks (workspace_id, user_id, title, kind, target, threshold)"
                     " SELECT %s, %s, 'w', 'watch', 'any_risk', 60 FROM generate_series(1, 50)",
                     (me["workspace_id"], me["user"]["id"]))  # fmt: skip
    r = client.post(TASKS, json={"report": DAILY}, headers=hdr(me))
    assert r.status_code == 422 and "50 tasks" in r.json()["detail"]
    # The limit is each person's own.
    make(client, join(client, owner_db, me), report=DAILY)


def test_making_and_running_have_an_hourly_limit(client, me, monkeypatch):
    from api.routes import agent_tasks

    monkeypatch.setattr(agent_tasks, "PER_HOUR", 2)
    t = [make(client, me, report=DAILY) for _ in range(2)][0]
    r = client.post(TASKS, json={"report": DAILY}, headers=hdr(me))
    assert r.status_code == 429 and r.json()["code"] == "rate_limited" and int(r.headers["retry-after"]) > 0
    assert [client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me)).status_code for _ in range(3)] == [201, 201, 429]


def test_viewers_and_executives_have_tasks_and_nobody_sees_anothers(client, owner_db, me):
    mine = make(client, me, report=DAILY)
    stranger = sign_up(client, workspace="Other")
    for other in (join(client, owner_db, me), join(client, owner_db, me, portal="executive"), stranger):
        theirs = make(client, other, report=MONDAY)
        assert client.post(f"{TASKS}/{theirs['id']}/run", headers=hdr(other)).status_code == 201
        assert [t["id"] for t in tasks_of(client, other)["items"]] == [theirs["id"]]
        for r in (client.get(f"{TASKS}/{mine['id']}", headers=hdr(other)),
                  client.patch(f"{TASKS}/{mine['id']}", json={"state": "paused"}, headers=hdr(other)),
                  client.post(f"{TASKS}/{mine['id']}/run", headers=hdr(other)),
                  client.delete(f"{TASKS}/{mine['id']}", headers=hdr(other))):  # fmt: skip
            assert r.status_code == 404 and r.json()["code"] == "not_found"
    assert tasks_of(client, me)["items"] == [mine]
    assert client.get(TASKS, headers=hdr(stranger, workspace=me["workspace_id"])).status_code == 404


# --- reports -----------------------------------------------------------------------------------------------


def test_a_due_report_is_there_when_the_person_looks(client, owner_db, atlas):
    t = make(client, atlas, report=MONDAY)
    overdue(owner_db, t["id"])
    due = owner_db.execute("SELECT next_run_at FROM biz.agent_tasks").fetchone()["next_run_at"]
    listed = tasks_of(client, atlas)
    task, result = listed["items"][0], listed["items"][0]["last_result"]
    assert listed["unread"] == task["unread"] == 1 and result["status"] == "done" and result["read_at"] is None
    assert datetime.fromisoformat(result["due_at"]) == due  # the occurrence, not the moment it ran
    assert datetime.fromisoformat(task["next_run_at"]) == next_monday_nine()
    # The headline is the document's own line about today's data, with nothing to compare it to yet.
    risks = client.get("/v1/risks?group=story&category=logistics,sanctions,trade_policy", headers=hdr(atlas)).json()["items"]
    doc = client.get(f"/v1/agent/documents/{result['document_id']}", headers=hdr(atlas)).json()
    assert (doc["origin"], doc["title"], doc["version"]) == ("task", "Executive risk brief", 1)
    assert result["headline"] == doc["summary"] + "." and result["headline"].startswith(f"{len(risks)} open risk")
    assert result["document_version"] == 1

    # Looking again runs nothing. The next occurrence adds a version to the same document and says what moved.
    assert tasks_of(client, atlas) == listed
    set_score(owner_db, atlas["ids"]["Formosa Microcircuits"], 71)
    overdue(owner_db, t["id"], "1 minute")
    second = tasks_of(client, atlas)["items"][0]["last_result"]
    assert (second["document_id"], second["document_version"]) == (doc["id"], 2)
    assert "highest 71 (High)." in second["headline"] and "went up since earlier today." in second["headline"]
    assert second["detail"].startswith("Higher: ")
    assert [r["id"] for r in results_of(client, atlas, t["id"])] == [second["id"], result["id"]]


def test_a_named_report_gives_its_document_the_same_name(client, owner_db, me):
    t = make(client, me, report=MONDAY, title="Ops brief")
    client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me))
    assert [d["title"] for d in client.get("/v1/agent/documents", headers=hdr(me)).json()["items"]] == ["Ops brief"]


def test_after_downtime_a_missed_report_runs_once(client, owner_db, me):
    t = make(client, me, report=DAILY)
    overdue(owner_db, t["id"], "5 days")
    task = tasks_of(client, me)["items"][0]
    results = results_of(client, me, t["id"])
    assert len(results) == 1 and datetime.fromisoformat(results[0]["due_at"]) < datetime.now(UTC) - timedelta(days=4)
    assert timedelta(0) < datetime.fromisoformat(task["next_run_at"]) - datetime.now(UTC) <= timedelta(days=1)


def test_a_single_report_is_done_afterwards(client, owner_db, me):
    day = (datetime.now(UTC) + timedelta(days=3)).date().isoformat()
    t = make(client, me, report={**DAILY, "cadence": "once", "date": day})
    owner_db.execute("UPDATE biz.agent_tasks SET on_date = '2026-03-02', next_run_at = '2026-03-02 04:00+00'")
    task = tasks_of(client, me)["items"][0]
    assert (task["state"], task["next_run_at"], task["unread"]) == ("done", None, 1)
    # It cannot be resumed or paused, but it can be run by hand, or given a new date.
    r = client.patch(f"{TASKS}/{t['id']}", json={"state": "active"}, headers=hdr(me))
    assert r.status_code == 409 and r.json()["detail"].startswith("This was set for Monday 2 March")
    assert client.patch(f"{TASKS}/{t['id']}", json={"state": "paused"}, headers=hdr(me)).status_code == 409
    assert client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me)).json()["document_version"] == 2
    r = client.patch(f"{TASKS}/{t['id']}", json={"report": {**DAILY, "cadence": "once", "date": day}}, headers=hdr(me))
    assert (r.json()["state"], r.json()["next_run_at"][:10]) == ("active", day)


def test_run_now_answers_at_once_and_leaves_the_schedule_alone(client, owner_db, atlas):
    t = make(client, atlas, report=MONDAY)
    r = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(atlas))
    assert r.status_code == 201
    matches("AgentResult", r.json())
    assert r.json()["status"] == "done" and r.json()["read_at"] and r.json()["task_title"] == t["title"]
    task = tasks_of(client, atlas)["items"][0]
    assert (task["next_run_at"], task["unread"], task["last_result"]) == (t["next_run_at"], 0, r.json())
    # A paused task runs too, and stays paused.
    assert client.patch(f"{TASKS}/{t['id']}", json={"state": "paused"}, headers=hdr(atlas)).json()["state"] == "paused"
    assert client.post(f"{TASKS}/{t['id']}/run", headers=hdr(atlas)).json()["document_version"] == 2
    task = tasks_of(client, atlas)["items"][0]
    assert (task["state"], task["next_run_at"]) == ("paused", None)
    assert client.post(f"{TASKS}/{uuid4()}/run", headers=hdr(atlas)).status_code == 404


def test_run_now_says_so_when_it_is_running_already(client, app_dsn, me):
    t = make(client, me, report=MONDAY)
    db = Database(app_dsn, max_size=1)
    try:
        with db.workspace_tx(me["workspace_id"], me["user"]["id"]) as conn:
            conn.execute("SELECT 1 FROM biz.agent_tasks FOR UPDATE")  # another run holds it
            r = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me))
            assert r.status_code == 409 and "running right now" in r.json()["detail"]
        assert client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me)).status_code == 201
    finally:
        db.close()


def test_many_passes_at_once_run_one_occurrence_once(client, owner_db, app_dsn, me, monkeypatch):
    """Two worker runs and three open pages at the same moment, with a report that takes a while to make."""
    t = make(client, me, report=DAILY)
    overdue(owner_db, t["id"])
    real, made = documents.create, []

    def slow(*args, **kwargs):
        made.append(1)
        time.sleep(0.4)
        return real(*args, **kwargs)

    monkeypatch.setattr(documents, "create", slow)
    start, seen, errors = threading.Barrier(5), [], []

    def one(kind: str) -> None:
        db = Database(app_dsn, max_size=1)
        try:
            start.wait()
            if kind == "worker":
                tasks.worker_pass(db, person(me).workspace_id, Budget(None))
            else:
                tasks.run_due(db, person(me))
                with db.workspace_tx(me["workspace_id"], me["user"]["id"]) as conn:
                    seen.append(tasks.listing(conn)["unread"])
        except Exception as exc:  # a thread's failure must fail the test
            errors.append(exc)
        finally:
            db.close()

    threads = [threading.Thread(target=one, args=(k,)) for k in ("worker", "page", "page", "worker", "page")]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert errors == [] and made == [1]
    assert len(results_of(client, me, t["id"])) == 1
    assert seen == [1, 1, 1]  # every page waited for the report that was being made, and shows it


def test_a_lost_database_connection_leaves_it_due_for_the_next_pass(client, owner_db, me, monkeypatch, caplog):
    t = make(client, me, report=DAILY)
    overdue(owner_db, t["id"])
    real = documents.create

    def lost(conn, *args, **kwargs):
        real(conn, *args, **kwargs)  # the work was done, but never committed
        raise psycopg.OperationalError("server closed the connection unexpectedly: host db.internal")

    monkeypatch.setattr(documents, "create", lost)
    task = tasks_of(client, me)["items"][0]
    assert task["last_result"] is None and datetime.fromisoformat(task["next_run_at"]) < datetime.now(UTC)
    assert client.get("/v1/agent/documents", headers=hdr(me)).json()["items"] == []
    assert "OperationalError" in caplog.text and "db.internal" not in caplog.text
    monkeypatch.setattr(documents, "create", real)
    assert tasks_of(client, me)["items"][0]["last_result"]["status"] == "done"


def test_a_report_that_cannot_be_made_says_so_and_the_schedule_moves_on(client, owner_db, me, monkeypatch, caplog):
    t = make(client, me, report=MONDAY)
    overdue(owner_db, t["id"])

    def broken(*args, **kwargs):
        raise RuntimeError("KeyError in snapshot row 7: Formosa")

    monkeypatch.setattr(documents, "create", broken)
    with caplog.at_level(logging.INFO, logger="riskpredict"):
        task = tasks_of(client, me)["items"][0]
    result = task["last_result"]
    assert (result["status"], result["headline"]) == ("failed", "This report could not be made.")
    assert result["detail"].startswith("Something went wrong on our side. The next one is due Monday ")
    assert result["detail"].endswith(" at 9:00 am.") and result["document_id"] is None and task["unread"] == 1
    assert task["state"] == "active" and datetime.fromisoformat(task["next_run_at"]) == next_monday_nine()
    assert "RuntimeError" in caplog.text and "Formosa" not in caplog.text
    # By hand: the failure is the answer, not an error page.
    r = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me))
    assert r.status_code == 201 and r.json()["status"] == "failed" and r.json()["read_at"]
    assert r.json()["detail"] == "Something went wrong on our side. Try again in a minute."
    # A reason meant for people is passed on.
    monkeypatch.setattr(documents, "create", lambda *a, **k: (_ for _ in ()).throw(Problem(422, "validation_failed", "You have 200 documents")))
    assert client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me)).json()["detail"] == "You have 200 documents."


def test_one_task_in_trouble_does_not_hold_up_the_others(client, owner_db, me, monkeypatch, caplog):
    first, second = make(client, me, report=DAILY, title="First"), make(client, me, report=DAILY, title="Second")
    overdue(owner_db, first["id"], "9 minutes")
    overdue(owner_db, second["id"], "2 minutes")
    real = documents.create

    def broken_for_the_first(conn, who, kind, *, title=None, **rest):
        if title == "First":
            raise RuntimeError
        return real(conn, who, kind, title=title, **rest)

    monkeypatch.setattr(documents, "create", broken_for_the_first)
    monkeypatch.setattr(tasks, "_record_failure", lambda *a, **k: (_ for _ in ()).throw(psycopg.OperationalError("gone")))
    made = {t["title"]: t["last_result"] for t in tasks_of(client, me)["items"]}
    assert made["First"] is None and made["Second"]["status"] == "done"
    assert "agent task failure not recorded (OperationalError)" in caplog.text
    monkeypatch.undo()
    assert tasks_of(client, me)["items"][1]["last_result"]["status"] == "done"  # it was still due


def test_trouble_with_due_tasks_never_breaks_the_page(client, owner_db, me, monkeypatch):
    overdue(owner_db, make(client, me, report=DAILY)["id"])

    def boom(*args, **kwargs):
        raise RuntimeError

    monkeypatch.setattr(tasks, "_run_one", boom)
    assert len(tasks_of(client, me)["items"]) == 1
    assert client.get("/v1/agent/home", headers=hdr(me)).status_code == 200


def test_no_request_needs_two_connections_at_once(settings, owner_db, fake_http):
    """The live API has two per instance, shared by its requests. With one, a request that wanted two would never end."""
    from fastapi.testclient import TestClient

    from api.main import create_app

    app = create_app(dataclasses.replace(settings, db_max_connections=1))
    app.state.rp.db._pool.timeout = 2  # rather than 20 seconds
    with TestClient(app, base_url="https://api.example.test") as client:
        me = sign_up(client)
        t = make(client, me, report=DAILY)
        overdue(owner_db, t["id"])
        assert tasks_of(client, me)["unread"] == 1
        overdue(owner_db, t["id"], "1 minute")
        assert client.get("/v1/agent/home", headers=hdr(me)).json()["unread"] == 2
        at = f"{TASKS}/{t['id']}"
        assert client.post(f"{at}/run", headers=hdr(me)).json()["document_version"] == 3
        assert client.patch(at, json={"state": "paused"}, headers=hdr(me)).status_code == 200
        assert client.post("/v1/agent/results/read", json={}, headers=hdr(me)).status_code == 204
        assert client.delete(at, headers=hdr(me)).status_code == 204


def test_pause_resume_and_change(client, owner_db, me):
    t = make(client, me, report=MONDAY)
    at = f"{TASKS}/{t['id']}"
    paused = client.patch(at, json={"state": "paused"}, headers=hdr(me)).json()
    assert (paused["state"], paused["next_run_at"]) == ("paused", None)
    assert tasks_of(client, me)["items"][0]["last_result"] is None
    resumed = client.patch(at, json={"state": "active"}, headers=hdr(me)).json()
    assert (resumed["state"], resumed["next_run_at"]) == ("active", t["next_run_at"])
    # A new schedule: a new next run, and a name that still tells the truth.
    changed = client.patch(at, json={"report": {**MONDAY, "weekday": 4, "time": "17:30"}}, headers=hdr(me)).json()
    assert (changed["title"], changed["summary"]) == ("Friday executive brief", "Every Friday at 5:30 pm")
    assert datetime.fromisoformat(changed["next_run_at"]).strftime("%a %H:%M") == "Fri 12:30"
    # A name the person chose is kept. The same schedule sent again changes nothing.
    client.patch(at, json={"title": "My brief"}, headers=hdr(me))
    again = client.patch(at, json={"report": changed["report"]}, headers=hdr(me)).json()
    assert (again["title"], again["next_run_at"]) == ("My brief", changed["next_run_at"])
    # Another kind of document is another document.
    first = client.post(f"{at}/run", headers=hdr(me)).json()
    client.patch(at, json={"report": {**changed["report"], "document": "risk_register"}}, headers=hdr(me))
    second = client.post(f"{at}/run", headers=hdr(me)).json()
    assert second["document_id"] != first["document_id"] and second["document_version"] == 1

    for body, field in (({}, ""), ({"title": ""}, "/title"), ({"title": None}, "/title"), ({"state": "done"}, "/state"),
                        ({"report": {**MONDAY, "weekday": None}}, "/report/weekday"),
                        ({"watch": {"target": "any_risk", "threshold": 60}}, "/watch")):  # fmt: skip
        r = client.patch(at, json=body, headers=hdr(me))
        assert r.status_code == 422 and r.json()["errors"][0]["field"] == field, body
    assert client.patch(f"{TASKS}/{uuid4()}", json={"title": "x"}, headers=hdr(me)).status_code == 404


def test_deleting_a_task_keeps_its_documents(client, owner_db, me):
    t = make(client, me, report=MONDAY)
    result = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me)).json()
    # The other way round first: a deleted document is made anew by the next run.
    assert client.delete(f"/v1/agent/documents/{result['document_id']}", headers=hdr(me)).status_code == 204
    again = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(me)).json()
    assert again["document_id"] != result["document_id"] and again["document_version"] == 1
    assert client.delete(f"{TASKS}/{t['id']}", headers=hdr(me)).status_code == 204
    assert tasks_of(client, me) == {"items": [], "unread": 0}
    assert owner_db.execute("SELECT count(*) AS n FROM biz.agent_results").fetchone()["n"] == 0
    assert len(client.get("/v1/agent/documents", headers=hdr(me)).json()["items"]) == 1


def test_reading_results(client, owner_db, me):
    t = make(client, me, report=DAILY)
    for ago in ("3 minutes", "2 minutes", "1 minute"):
        overdue(owner_db, t["id"], ago)
        tasks_of(client, me)
    newest, *older = results_of(client, me, t["id"])
    assert len(older) == 2 and tasks_of(client, me)["unread"] == 3
    read = "/v1/agent/results/read"
    assert client.post(read, json={"ids": []}, headers=hdr(me)).status_code == 204
    other = join(client, owner_db, me)
    assert client.post(read, json={}, headers=hdr(other)).status_code == 204  # theirs, not mine
    assert tasks_of(client, me)["unread"] == 3
    client.post(read, json={"ids": [newest["id"]]}, headers=hdr(me))
    assert tasks_of(client, me)["unread"] == 2 and results_of(client, me, t["id"])[0]["read_at"]
    client.post(read, json={}, headers=hdr(me))
    assert tasks_of(client, me)["unread"] == 0


# --- watches ----------------------------------------------------------------------------------------------------


def look(client, owner_db, auth) -> dict:
    """Open Tasks a while later (a watch is not measured again within the minute)."""
    owner_db.execute("UPDATE biz.agent_tasks SET checked_at = checked_at - interval '10 minutes'")
    return tasks_of(client, auth)


def test_tell_me_when_formosa_goes_above_60(client, owner_db, atlas):
    formosa = atlas["ids"]["Formosa Microcircuits"]
    set_score(owner_db, formosa, 37)
    t = make(client, atlas, watch={"target": "supplier", "target_id": str(formosa), "threshold": 60})
    assert (t["title"], t["summary"]) == ("Watch Formosa Microcircuits", "When Formosa Microcircuits reaches 60")
    # Where it stands is known from the start, and is not news.
    w = t["watch"]
    assert (w["target_name"], w["current"], w["above"], t["last_result"]) == ("Formosa Microcircuits", 37, False, None)
    assert w["checked_at"] and t["next_run_at"] is None and t["report"] is None

    said = []
    for now, expect in ((59.9, 0), (64, 1), (71, 1), (60, 1), (30, 1), (45, 1), (60, 2), (90, 2)):
        set_score(owner_db, formosa, now)
        listed = look(client, owner_db, atlas)
        said = results_of(client, atlas, t["id"])
        assert (len(said), listed["unread"], listed["items"][0]["watch"]["current"]) == (expect, expect, now)
    assert [r["headline"] for r in said] == ["Formosa Microcircuits reached 60 (High). Your limit is 60.",
                                             "Formosa Microcircuits reached 64 (High). Your limit is 60."]  # fmt: skip
    top = client.get(f"/v1/risks?entity_id={formosa}&limit=1", headers=hdr(atlas)).json()["items"][0]
    assert said[0]["risk_id"] == top["id"] and said[0]["detail"].startswith("Its highest risk is ")
    assert top["reason"] in said[0]["detail"]


def test_a_watch_that_starts_over_its_limit_says_so_once(client, owner_db, atlas):
    formosa = atlas["ids"]["Formosa Microcircuits"]
    set_score(owner_db, formosa, 82)
    t = make(client, atlas, watch={"target": "supplier", "target_id": str(formosa), "threshold": 60})
    assert t["last_result"]["headline"] == "Formosa Microcircuits is already at 82 (Critical). Your limit is 60."
    assert (t["watch"]["above"], t["unread"]) == (True, 1)
    assert look(client, owner_db, atlas)["unread"] == 1
    # A higher limit starts it afresh, quietly, because it is now under it.
    r = client.patch(f"{TASKS}/{t['id']}", json={"watch": {**t["watch"], "threshold": 90}}, headers=hdr(atlas)).json()
    assert (r["watch"]["above"], r["watch"]["current"], r["summary"]) == (False, 82, "When Formosa Microcircuits reaches 90")
    assert len(results_of(client, atlas, t["id"])) == 1


def test_a_paused_watch_is_not_checked_and_starts_again_from_today(client, owner_db, atlas):
    formosa = atlas["ids"]["Formosa Microcircuits"]
    set_score(owner_db, formosa, 37)
    t = make(client, atlas, watch={"target": "supplier", "target_id": str(formosa), "threshold": 60})
    client.patch(f"{TASKS}/{t['id']}", json={"state": "paused"}, headers=hdr(atlas))
    set_score(owner_db, formosa, 75)
    task = look(client, owner_db, atlas)["items"][0]
    assert (task["state"], task["last_result"], task["watch"]["current"]) == ("paused", None, 37)
    r = client.patch(f"{TASKS}/{t['id']}", json={"state": "active"}, headers=hdr(atlas)).json()
    assert r["last_result"]["headline"] == "Formosa Microcircuits is already at 75 (High). Your limit is 60."


def test_any_risk_means_any_open_risk(client, owner_db, atlas):
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.2, impact = 1")
    t = make(client, atlas, watch={"target": "any_risk", "target_id": str(uuid4()), "threshold": 60})
    assert (t["title"], t["summary"]) == ("Watch all risks", "When any risk reaches 60")
    assert (t["watch"]["target_id"], t["watch"]["target_name"], t["watch"]["current"]) == (None, None, 20)
    risk = owner_db.execute("UPDATE biz.risks SET likelihood = 0.615 WHERE id = (SELECT id FROM biz.risks"
                            " WHERE category = 'logistics' LIMIT 1) RETURNING id").fetchone()["id"]  # fmt: skip
    result = look(client, owner_db, atlas)["items"][0]["last_result"]
    assert result["headline"] == "Shipping through Bab el-Mandeb reached 62 (High). Your limit is 60."
    assert result["risk_id"] == str(risk)
    # A closed risk is no longer over anything.
    owner_db.execute("UPDATE biz.risks SET status = 'resolved' WHERE id = %s", (risk,))
    task = look(client, owner_db, atlas)["items"][0]
    assert (task["watch"]["above"], task["watch"]["current"]) == (False, 20)
    # Atlas does not follow natural hazards, but the Risks page lists them and "any" was the word.
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.9 WHERE category = 'natural_hazard'")
    listed = look(client, owner_db, atlas)["items"][0]
    assert listed["last_result"]["headline"] == "Earthquake near Hsinchu reached 90 (Critical). Your limit is 60."
    top = client.get("/v1/risks?group=story&limit=1", headers=hdr(atlas)).json()["items"][0]
    assert listed["watch"]["current"] == top["score"] and listed["last_result"]["risk_id"] == top["id"]


def test_a_risk_is_watched_as_the_app_lists_it(client, owner_db, atlas):
    """Two routes pass Bab el-Mandeb: one line in the app, so one watch, whichever route's score rises."""
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.2, impact = 1")
    rows = owner_db.execute("SELECT id FROM biz.risks WHERE category = 'logistics' ORDER BY id").fetchall()
    assert len(rows) >= 2
    t = make(client, atlas, watch={"target": "risk", "target_id": str(rows[0]["id"]), "threshold": 60})
    assert (t["title"], t["watch"]["current"]) == ("Watch Shipping through Bab el-Mandeb", 20)
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.66 WHERE id = %s", (rows[1]["id"],))
    result = look(client, owner_db, atlas)["items"][0]["last_result"]
    assert result["headline"] == "Shipping through Bab el-Mandeb reached 66 (High). Your limit is 60."
    assert result["risk_id"] == str(rows[1]["id"])
    # Closed everywhere: the watch stays, because the engine reopens a risk when its reports come back.
    owner_db.execute("UPDATE biz.risks SET status = 'resolved' WHERE category = 'logistics'")
    task = look(client, owner_db, atlas)["items"][0]
    assert (task["state"], task["watch"]["current"], task["watch"]["above"]) == ("active", None, False)
    r = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(atlas))
    assert r.json()["headline"] == "Shipping through Bab el-Mandeb is not open right now."


def test_a_source_is_watched_by_its_last_update(client, owner_db, atlas):
    source = owner_db.execute("SELECT id FROM biz.sources WHERE name = 'Suppliers'").fetchone()["id"]

    def updated(ago: str, status: str = "active", reason: str | None = None) -> None:
        # As worker/sync.py leaves it: a sync that fails for good is stamped too, but writes no rows.
        owner_db.execute("UPDATE biz.sources SET last_synced_at = CASE WHEN %s = 'error' THEN now() ELSE now() - %s::interval END,"
                         " status = %s, status_reason = %s WHERE id = %s", (status, ago, status, reason, source))  # fmt: skip
        owner_db.execute("UPDATE biz.entities SET updated_at = now() - %s::interval WHERE source_id = %s", (ago, source))

    updated("3 hours 10 minutes")
    t = make(client, atlas, watch={"target": "source", "target_id": str(source), "stale_hours": 24})
    assert (t["title"], t["summary"]) == ("Watch for updates to Suppliers", "When Suppliers has no update for 24 hours")
    assert (t["watch"]["current"], t["watch"]["threshold"], t["last_result"]) == (3.2, None, None)
    r = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(atlas)).json()
    assert r["headline"] == "Suppliers was updated 3 hours ago, within your limit of 24 hours." and r["risk_id"] is None
    updated("5 hours", "error", "the sheet was deleted")
    r = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(atlas)).json()  # not "just now": that was a failure
    assert r["headline"] == "Suppliers was updated 5 hours ago, within your limit of 24 hours."
    assert r["detail"] == "It could not be read: the sheet was deleted."
    updated("26 hours 50 minutes", "error", "the sheet was deleted")
    result = look(client, owner_db, atlas)["items"][0]["last_result"]
    assert result["headline"] == "Suppliers has gone 26 hours without an update. Your limit is 24 hours."
    assert result["detail"] == "It could not be read: the sheet was deleted."
    updated("1 minute")
    assert look(client, owner_db, atlas)["items"][0]["watch"]["above"] is False
    updated("100 hours")
    result = look(client, owner_db, atlas)["items"][0]["last_result"]
    assert result["headline"] == "Suppliers has gone 4 days without an update. Your limit is 24 hours."


def test_a_watch_whose_target_is_gone_pauses_and_says_so(client, owner_db, atlas):
    route = atlas["ids"]["Kaohsiung to Rotterdam"]
    t = make(client, atlas, watch={"target": "route", "target_id": str(route), "threshold": 100})
    owner_db.execute("DELETE FROM biz.entities WHERE id = %s", (route,))
    task = look(client, owner_db, atlas)["items"][0]
    assert (task["state"], task["unread"]) == ("paused", 1)
    assert task["last_result"]["headline"] == "Kaohsiung to Rotterdam is no longer in your data, so this watch is paused."
    assert task["last_result"]["detail"] == "Edit it to watch something else, or delete it."
    assert look(client, owner_db, atlas)["unread"] == 1
    r = client.patch(f"{TASKS}/{t['id']}", json={"state": "active"}, headers=hdr(atlas))
    assert r.status_code == 409 and r.json()["detail"].endswith("Choose something else to watch.")
    other = {"target": "route", "target_id": str(atlas["ids"]["Singapore to Rotterdam"]), "threshold": 100}
    r = client.patch(f"{TASKS}/{t['id']}", json={"watch": other, "state": "active"}, headers=hdr(atlas)).json()
    assert (r["state"], r["title"]) == ("active", "Watch Singapore to Rotterdam")


@pytest.mark.parametrize("now, limit, says", [
    (37, 60, "Formosa Microcircuits is at 37 (Low), below your limit of 60."),
    (59.6, 60, "Formosa Microcircuits is at 59.6 (Medium), below your limit of 60."),
    (72, 60, "Formosa Microcircuits is at 72 (High). Your limit is 60."),
])  # fmt: skip
def test_checking_a_watch_by_hand_always_answers(client, owner_db, atlas, now, limit, says):
    formosa = atlas["ids"]["Formosa Microcircuits"]
    set_score(owner_db, formosa, 10)
    t = make(client, atlas, watch={"target": "supplier", "target_id": str(formosa), "threshold": limit})
    set_score(owner_db, formosa, now)
    r = client.post(f"{TASKS}/{t['id']}/run", headers=hdr(atlas))
    assert r.status_code == 201 and r.json()["headline"] == says and r.json()["read_at"]
    # The person has been told: the next pass does not say it again.
    assert look(client, owner_db, atlas)["unread"] == 0 and len(results_of(client, atlas, t["id"])) == 1


def test_no_open_risks_in_words(client, owner_db, atlas):
    owner_db.execute("UPDATE biz.risks SET status = 'resolved'")
    any_risk = make(client, atlas, watch={"target": "any_risk", "threshold": 60})
    formosa = make(client, atlas, watch={"target": "supplier", "target_id": str(atlas["ids"]["Formosa Microcircuits"]),
                                         "threshold": 60})  # fmt: skip
    assert any_risk["watch"]["current"] is None and any_risk["watch"]["above"] is False
    for t, says in ((any_risk, "There are no open risks right now."),
                    (formosa, "Formosa Microcircuits has no open risks right now.")):  # fmt: skip
        assert client.post(f"{TASKS}/{t['id']}/run", headers=hdr(atlas)).json()["headline"] == says


@pytest.mark.parametrize("body", [
    {"report": {"document": ["board_deck"], "cadence": "daily", "time": "09:00", "timezone": "UTC"}},
    {"report": {"document": "board_deck", "cadence": "once", "time": "09:00", "timezone": "UTC", "date": 5}},
    {"watch": {"target": ["risk"], "threshold": 60}},
])  # fmt: skip
def test_values_of_the_wrong_type_are_refused_not_a_server_error(client, atlas, body):  # noqa: F811
    r = client.post(TASKS, headers=hdr(atlas), json=body)
    assert r.status_code == 422, r.text
