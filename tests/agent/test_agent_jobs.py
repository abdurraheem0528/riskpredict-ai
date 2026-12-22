"""Work in the person's own words (api/agent/jobs.py): runs, what they may do by themselves, and what can go wrong."""

from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_tasks_world import TASKS, make, person, results_of  # noqa: E402
from agent_world import *  # noqa: E402,F403
from agent_world import calls, matches, say, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403
from apiservice_helpers import hdr  # noqa: E402

from api.agent import jobs, tasks  # noqa: E402

NOW_JOB = {"instruction": "Check sanctions on our suppliers"}
DAILY = {"instruction": "Check sanctions on our suppliers", "cadence": "daily", "time": "08:00", "timezone": "Asia/Karachi"}


def detail(client, me, task_id: str) -> dict:
    r = client.get(f"{TASKS}/{task_id}", headers=hdr(me))
    assert r.status_code == 200, r.text
    matches("AgentTaskDetail", r.json())
    return r.json()


def run(client, me, task_id: str, **params):
    r = client.post(f"{TASKS}/{task_id}/run", headers=hdr(me), params=params)
    if r.status_code == 201:
        matches("AgentResult", r.json())
    return r


def board(client, me) -> dict:
    r = client.get("/v1/agent/board", headers=hdr(me))
    assert r.status_code == 200, r.text
    matches("AgentBoard", r.json())
    return r.json()


def count(db, table: str, where: str = "true") -> int:
    return db.execute(f"SELECT count(*) AS n FROM biz.{table} WHERE {where}").fetchone()["n"]


def due_now(db, task_id: str) -> None:
    db.execute("UPDATE biz.agent_tasks SET next_run_at = date_trunc('minute', now() - interval '5 minutes') WHERE id = %s", (task_id,))


def later(db, task_id: str) -> None:
    """As if its last run was a while ago."""
    db.execute("UPDATE biz.agent_runs SET started_at = started_at - interval '10 minutes' WHERE task_id = %s", (task_id,))


def mode(db, me, value: str) -> None:
    db.execute("INSERT INTO biz.agent_prefs (workspace_id, user_id, mode) VALUES (%s, %s, %s)"
               " ON CONFLICT (workspace_id, user_id) DO UPDATE SET mode = excluded.mode",
               (me["workspace_id"], me.get("user_id") or me["user"]["id"], value))  # fmt: skip


def channel(client, me, name: str = "supply-chain") -> str:
    r = client.post("/v1/agent/channels", headers=hdr(me), json={"name": name, "visibility": "workspace"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_a_job_for_now_runs_once_and_keeps_its_own_conversation(client, team, fake_http, owner_db):
    me = team["sana"]
    model = sol(client, fake_http, calls(("find_entities", {"kind": "supplier"})), say("Nothing on the sanctions lists matches."))
    t = make(client, me, job=NOW_JOB)
    assert (t["kind"], t["title"], t["run"]["state"], t["chat_id"]) == ("job", "Check sanctions on our suppliers", "waiting", None)
    r = run(client, me, t["id"])
    assert r.status_code == 201 and r.json()["headline"] == "Nothing on the sanctions lists matches.", r.text
    d = detail(client, me, t["id"])
    assert (d["state"], d["run"]["state"], d["unread"]) == ("done", "done", 1)
    assert d["runs"][0]["answer"] == "Nothing on the sanctions lists matches." and d["runs"][0]["steps"]
    # It was told nobody is there, and was not offered what would set up more work.
    offered = {tool["name"] for tool in model.bodies[0]["tools"]}
    assert "find_entities" in offered and not offered & jobs.NOT_IN_A_RUN
    assert "running by itself now" in model.bodies[0]["input"][0]["content"]
    chat = client.get(f"/v1/assistant/chats/{d['chat_id']}", headers=hdr(me)).json()
    assert [m["role"] for m in chat["messages"]] == ["user", "assistant"] and chat["messages"][0]["text"] == NOW_JOB["instruction"]
    assert count(owner_db, "agent_activity", "source = 'task' AND outcome = 'done'") == 1

    # Straight again is too soon; after a while the next run has the last one as its history, in the same conversation.
    r = run(client, me, t["id"])
    assert r.status_code == 429 and r.json()["detail"].startswith("This ran a few minutes ago.")
    later(owner_db, t["id"])
    model = sol(client, fake_http, say("Still nothing."))
    assert run(client, me, t["id"]).status_code == 201
    assert "Nothing on the sanctions lists matches." in str(model.bodies[0]["input"])
    assert "say what is new or different" in model.bodies[0]["input"][0]["content"]
    assert detail(client, me, t["id"])["chat_id"] == d["chat_id"] and count(owner_db, "chats") == 1


def test_two_passes_at_once_give_one_run_for_one_moment(client, team, fake_http, owner_db):
    me = team["sana"]
    t = make(client, me, job=DAILY)
    assert t["run"] is None and t["summary"] == "Every day at 8:00 am"
    due_now(owner_db, t["id"])
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda _: tasks.run_due(client.rp.db, person(me)), range(4)))
    assert count(owner_db, "agent_runs") == 1
    model = sol(client, fake_http, say("All clear."), say("All clear."))
    with ThreadPoolExecutor(2) as pool:
        out = list(pool.map(lambda _: jobs.run_waiting(client.rp), range(2)))
    assert sum(o["run"] for o in out) == 1 and len(model.bodies) == 1
    assert len(results_of(client, me, t["id"])) == 1 and count(owner_db, "chat_messages") == 2
    assert datetime.fromisoformat(detail(client, me, t["id"])["next_run_at"]) > datetime.now(UTC)


def test_a_machine_that_died_counts_as_interrupted_and_retry_runs_it_again(client, team, fake_http, owner_db):
    me = team["sana"]
    t = make(client, me, job=NOW_JOB)
    owner_db.execute("UPDATE biz.agent_runs SET state = 'running', started_at = now() - interval '9 minutes',"
                     " beat_at = now() - interval '7 minutes'")  # fmt: skip
    d = detail(client, me, t["id"])
    assert (d["run"]["state"], d["run"]["error"]) == ("failed", "It was interrupted.")
    assert d["results"][0]["status"] == "failed"
    sol(client, fake_http, say("Done this time."))
    assert run(client, me, t["id"]).json()["status"] == "done"
    assert [r["state"] for r in detail(client, me, t["id"])["runs"]] == ["done", "failed"]


def test_a_model_that_fails_leaves_a_plain_reason(client, team, fake_http, owner_db, caplog):
    import httpx

    me = team["sana"]
    sol(client, fake_http, lambda body: httpx.Response(500, json={"error": {"code": "boom"}}))
    t = make(client, me, job=NOW_JOB)
    caplog.set_level(logging.INFO, logger="riskpredict")
    r = run(client, me, t["id"])
    assert (r.json()["status"], r.json()["detail"]) == ("failed", jobs.UNREACHABLE), r.text
    assert detail(client, me, t["id"])["state"] == "active"  # there to retry
    assert "sanctions" not in caplog.text.lower()


def test_stopping_and_deleting_while_it_runs(client, team, fake_http, owner_db):
    me = team["sana"]
    t = make(client, me, job=NOW_JOB)

    def stop_then_call(body):
        assert client.post(f"{TASKS}/{t['id']}/stop", headers=hdr(me)).status_code == 200
        return calls(("find_entities", {"kind": "supplier"}))(body)

    model = sol(client, fake_http, stop_then_call, say("I should not be asked."))
    r = run(client, me, t["id"])
    assert r.json()["headline"] == "Stopped before it finished.", r.text
    d = detail(client, me, t["id"])
    assert (d["run"]["state"], d["state"]) == ("stopped", "done") and len(model.bodies) == 1
    assert client.post(f"{TASKS}/{t['id']}/stop", headers=hdr(me)).status_code == 409

    gone = make(client, me, job={"instruction": "Another look"})

    def delete_then_answer(body):
        assert client.delete(f"{TASKS}/{gone['id']}", headers=hdr(me)).status_code == 204
        return {"content": "Too late."}

    sol(client, fake_http, delete_then_answer)
    before = count(owner_db, "chat_messages")
    assert run(client, me, gone["id"]).status_code == 409
    assert count(owner_db, "chat_messages") == before and count(owner_db, "agent_runs", f"task_id = '{gone['id']}'") == 0


def test_only_new_says_nothing_when_nothing_is_new(client, team, fake_http, owner_db):
    me = team["sana"]
    t = make(client, me, job={**NOW_JOB, "only_new": True})
    sol(client, fake_http, say("Two suppliers were checked."))
    run(client, me, t["id"])
    later(owner_db, t["id"])
    model = sol(client, fake_http, say("NOTHING NEW"))
    r = run(client, me, t["id"])
    assert (r.json()["headline"], r.json()["read_at"] is not None) == ("Nothing new since the last time.", True), r.text
    assert "reply with exactly: NOTHING NEW" in model.bodies[0]["input"][0]["content"]
    assert count(owner_db, "chat_messages") == 2


def test_nobody_else_can_see_or_touch_a_job(client, team, fake_http, owner_db):
    me, other = team["sana"], team["bilal"]
    ch = channel(client, me)
    sol(client, fake_http, say("Ready."))
    t = make(client, me, job={**NOW_JOB, "post_channel_id": ch})
    run(client, me, t["id"])
    for method, url in (("get", t["id"]), ("delete", t["id"]), ("post", f"{t['id']}/run"), ("post", f"{t['id']}/stop")):
        assert getattr(client, method)(f"{TASKS}/{url}", headers=hdr(other)).status_code == 404, url
    assert client.patch(f"{TASKS}/{t['id']}", headers=hdr(other), json={"title": "mine"}).status_code == 404
    assert board(client, me)["approvals"]["proposals"] and board(client, other)["approvals"]["proposals"] == []
    assert client.get(TASKS, headers=hdr(other)).json()["items"] == []


def test_in_assist_what_others_would_see_waits_and_is_confirmed_on_the_board(client, team, fake_http, owner_db):
    me = team["sana"]
    ch = channel(client, me)
    sol(client, fake_http, calls(("propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "call Formosa"}]})), say("I suggest one task."))
    t = make(client, me, job={**NOW_JOB, "give_tasks": True, "post_channel_id": ch})
    assert t["job"]["post_channel"] == "supply-chain"
    run(client, me, t["id"])
    assert detail(client, me, t["id"])["run"]["state"] == "approval"
    assert count(owner_db, "mitigation_tasks") == count(owner_db, "agent_posts") == 0
    waiting = board(client, me)["approvals"]["proposals"]
    assert [w["card"]["action"] for w in waiting] == ["tasks", "channel_post"] and waiting[0]["task_id"] == t["id"]
    for w in waiting:
        r = client.post(f"/v1/assistant/messages/{w['message_id']}/proposals/{w['index']}", headers=hdr(me),
                        json={"decision": "confirm"})  # fmt: skip
        assert r.status_code == 200, r.text
    assert count(owner_db, "mitigation_tasks") == count(owner_db, "agent_posts") == 1
    assert detail(client, me, t["id"])["run"]["state"] == "done" and board(client, me)["approvals"]["proposals"] == []
    team_tasks = board(client, me)["team"]
    assert team_tasks["total"] == 1 and team_tasks["items"][0]["to"].startswith("/risks/")


@pytest.mark.parametrize(("decision", "outcome"), [("confirm", "Approved"), ("dismiss", "Dismissed")])
def test_a_task_never_goes_on_saying_confirm_below(client, team, fake_http, owner_db, decision, outcome):
    me = team["sana"]
    model = sol(client, fake_http, calls(("propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "call Formosa"}]})),
                say("The Taiwan Strait risk needs a call.\n---\nIt is ready to confirm below."))  # fmt: skip
    t = make(client, me, job={**NOW_JOB, "give_tasks": True})
    r = run(client, me, t["id"])
    assert jobs.ON_A_CARD in json.dumps(model.bodies[0]["input"], ensure_ascii=False)  # it was asked for in the first place
    before = detail(client, me, t["id"])
    assert before["runs"][0]["answer"] == f"The Taiwan Strait risk needs a call.\n---\n{jobs.ON_A_CARD}"
    assert before["run"]["outcome"] is None and r.json()["headline"] == "The Taiwan Strait risk needs a call."
    [waiting] = board(client, me)["approvals"]["proposals"]
    r = client.post(f"/v1/assistant/messages/{waiting['message_id']}/proposals/{waiting['index']}", headers=hdr(me),
                    json={"decision": decision})  # fmt: skip
    assert r.status_code == 200, r.text
    after = detail(client, me, t["id"])
    assert after["run"]["outcome"] == outcome and after["runs"][0]["outcome"] == outcome
    said = owner_db.execute("SELECT text FROM biz.chat_messages WHERE id = %s", (waiting["message_id"],)).fetchone()["text"]
    assert "confirm" not in said.casefold() and jobs.ON_A_CARD in said


@pytest.mark.parametrize("kept", [
    "Want me to ask Bilal to confirm the 23 December delivery?", "Formosa is waiting for your order.",
    f"Done. {jobs.ON_A_CARD}", "- **Yantian:** a queue below 4 days.\n- **Penang:** nothing new.",
])  # fmt: skip
def test_only_words_about_a_card_still_waiting_are_changed(kept):
    assert jobs.lasting(kept) == kept
    assert jobs.lasting(f"{kept} Confirm it below.").count(jobs.ON_A_CARD) == 1


def test_auto_carries_out_only_what_was_allowed_on_the_job(client, team, fake_http, owner_db):
    me = team["sana"]
    mode(owner_db, me, "auto")
    ch = channel(client, me)
    model = sol(client, fake_http, calls(("propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "call Formosa"}]}),
                                         ("propose_risk_status", {"risk": "Taiwan", "status": "acknowledged"})),
                say("Two things."))  # fmt: skip
    t = make(client, me, job={**NOW_JOB, "post_channel_id": ch})  # posting allowed, tasks and status not
    run(client, me, t["id"])
    assert "propose_channel_post" not in {tool["name"] for tool in model.bodies[0]["tools"]}
    assert count(owner_db, "agent_posts") == 1 and count(owner_db, "mitigation_tasks") == 0
    assert count(owner_db, "risks", "status <> 'open'") == 0
    assert detail(client, me, t["id"])["run"]["state"] == "approval"
    act = owner_db.execute("SELECT * FROM biz.agent_activity WHERE source = 'task'").fetchone()
    assert act["approved_by"] == "Sana Malik, beforehand" and act["outcome"] == "waiting"


def test_in_ask_a_job_only_looks(client, team, fake_http, owner_db):
    me = team["sana"]
    mode(owner_db, me, "ask")
    ch = channel(client, me)
    model = sol(client, fake_http, calls(("make_document", {"kind": "board_deck"})), say("I only looked."))
    t = make(client, me, job={**NOW_JOB, "give_tasks": True, "post_channel_id": ch})
    run(client, me, t["id"])
    offered = {tool["name"] for tool in model.bodies[0]["tools"]}
    assert not offered & {"make_document", "propose_tasks", "propose_channel_post"}
    assert count(owner_db, "agent_documents") == 0 and board(client, me)["approvals"]["proposals"] == []


def test_a_viewer_may_give_work_but_nothing_changes_for_others(client, team, fake_http, owner_db):
    me = team["omar"]
    mode(owner_db, me, "auto")
    sol(client, fake_http, calls(("propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "call Formosa"}]})), say("I cannot give tasks."))
    t = make(client, me, job={**NOW_JOB, "give_tasks": True})
    assert run(client, me, t["id"]).json()["status"] == "done"
    assert count(owner_db, "mitigation_tasks") == 0


def test_a_member_removed_between_two_runs_never_runs_again(client, team, fake_http, owner_db):
    me = team["bilal"]
    t = make(client, me, job=DAILY)
    jobs_of = f"task_id = '{t['id']}'"
    due_now(owner_db, t["id"])
    tasks.run_due(client.rp.db, person(me))
    owner_db.execute("UPDATE biz.users SET disabled_at = now() WHERE id = %s", (me["user_id"],))
    model = sol(client, fake_http, say("No."))
    assert jobs.run_waiting(client.rp)["due"] == 0 and model.bodies == []
    owner_db.execute("DELETE FROM biz.memberships WHERE user_id = %s AND workspace_id = %s", (me["user_id"], me["workspace_id"]))
    assert count(owner_db, "agent_runs", jobs_of) == 0
    assert jobs.run_waiting(client.rp)["due"] == 0


def test_the_days_limit_is_counted_apart_from_questions(client, team, fake_http, owner_db, monkeypatch):
    me = team["sana"]
    monkeypatch.setattr(jobs, "PERSON_PER_DAY", 1)
    sol(client, fake_http, say("One."))
    assert run(client, me, make(client, me, job=NOW_JOB)["id"]).json()["status"] == "done"
    second = make(client, me, job={"instruction": "And again"})
    r = run(client, me, second["id"]).json()
    assert r["status"] == "failed" and r["detail"].startswith("You have run 1 tasks today")


def test_a_watch_that_fires_does_its_job_once(client, team, fake_http, owner_db):
    me = team["sana"]
    formosa = me["entities"]["Formosa Microcircuits"]
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.1, impact = 1")
    t = make(client, me, watch={"target": "supplier", "target_id": str(formosa), "threshold": 60},
             job={"instruction": "Look into it and draft a plan"})  # fmt: skip
    assert t["run"] is None and t["summary"].endswith("reaches 60, then your task runs")
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.7 WHERE entity_id = %s", (formosa,))
    budget = type("B", (), {"spent": False})()
    for _ in range(2):
        tasks.worker_pass(client.rp.db, UUID(me["workspace_id"]), budget)
    assert count(owner_db, "agent_runs", "trigger = 'watch'") == 1
    model = sol(client, fake_http, say("Here is a plan."))
    assert jobs.run_waiting(client.rp)["run"] == 1
    asked = model.bodies[0]["input"][-1]["content"]
    assert "Formosa Microcircuits reached 70" in str(asked) and "draft a plan" in str(asked)


def test_a_daily_job_keeps_its_wall_clock_across_the_clock_change(client, team, owner_db):
    me = team["sana"]
    cols = jobs.columns(None, None, {"instruction": "x", "cadence": "daily", "time": "08:00", "timezone": "America/New_York"})
    before = jobs.first_run(cols, datetime(2027, 3, 13, 14, 0, tzinfo=UTC))
    assert before.astimezone(ZoneInfo("America/New_York")).hour == 8 and before.hour == 12  # 13:00 the day before
    r = client.post(TASKS, headers=hdr(me), json={"job": {"instruction": "x", "cadence": "once", "time": "08:00",
                                                          "date": "2020-01-01"}})  # fmt: skip
    assert r.status_code == 422 and r.json()["errors"][0]["field"] == "/job/date"


def test_a_report_can_keep_an_existing_document_up_to_date(client, team, fake_http, owner_db):
    me = team["sana"]
    doc = client.post("/v1/agent/documents", headers=hdr(me), json={"kind": "risk_register"}).json()
    report = {"document": "board_deck", "document_id": doc["id"], "cadence": "daily", "time": "09:00", "timezone": "UTC"}
    t = make(client, me, report=report)
    assert t["report"]["document"] == "risk_register"
    assert run(client, me, t["id"]).json()["document_id"] == doc["id"] and count(owner_db, "agent_documents") == 1
    r = client.post(TASKS, headers=hdr(team["bilal"]), json={"report": report})
    assert r.status_code == 422 and r.json()["errors"][0]["field"] == "/report/document_id"


def test_the_chat_can_give_a_task_and_say_what_to_be_told(client, team, fake_http, owner_db):
    me = team["sana"]
    channel(client, me)
    sol(client, fake_http, calls(("give_task", {"instruction": "Check sanctions", "when": "daily", "time": "8 am",
                                                "post_to": "#supply-chain"})), say("Set up."))  # fmt: skip
    r = ask(client, me, "check sanctions every morning at 8 and post it in #supply-chain")  # noqa: F405
    card = next(c for c in r.json()["assistant_message"]["cards"] if c["kind"] == "task")
    assert (card["task"]["summary"], card["task"]["job"]["post_channel"]) == ("Every day at 8:00 am", "supply-chain")
    sol(client, fake_http, calls(("updates", {"critical": "now", "high": "never", "medium": "never", "low": "never"})), say("Done."))
    assert ask(client, me, "only tell me about critical ones").status_code == 201  # noqa: F405
    assert client.get("/v1/agent/updates", headers=hdr(me)).json()["high"] == "never"
    sol(client, fake_http, calls(("change_task", {"task": "Check sanctions", "action": "run"})), say("Started."))
    r = ask(client, me, "run my sanctions check now")  # noqa: F405
    assert next(c for c in r.json()["assistant_message"]["cards"] if c["kind"] == "task")["task"]["run"]["state"] == "waiting"
