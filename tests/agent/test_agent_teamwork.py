"""Several tasks on one card, a change to a task, and no task twice (api/agent/teamwork.py, proposals.py)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import *  # noqa: E402,F403
from agent_world import ask, calls, colleague, last_result, matches, say, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr, sign_up  # noqa: E402

THREE = [{"risk": "Taiwan", "title": "Call Formosa about capacity", "assignee": "Bilal", "due": "friday"},
         {"risk": "Bab el-Mandeb", "title": "Book a route around the Cape", "assignee": "me"},
         {"compliance": True, "title": "Screen the suppliers again", "priority": "high"}]  # fmt: skip


def propose(client, fake_http, me, tasks: list[dict], text: str = "Please give the team these tasks"):
    model = sol(client, fake_http, calls(("propose_tasks", {"tasks": tasks})), say("Ready for you to confirm."))
    r = ask(client, me, text)
    assert r.status_code == 201, r.text
    reply = r.json()["assistant_message"]
    cards = [(i, c) for i, c in enumerate(reply["cards"]) if c["kind"] == "proposal"]
    return reply, (cards[0] if cards else (None, None)), model


def decide(client, me, message: str, index: int = 0, decision: str = "confirm", items: list[int] | None = None):
    body = {"decision": decision, **({} if items is None else {"items": items})}
    r = client.post(f"/v1/assistant/messages/{message}/proposals/{index}", headers=hdr(me), json=body)
    if r.status_code == 200:
        matches("AssistantMessage", r.json())
    return r


def counts(db) -> tuple[int, int]:
    return tuple(db.execute(f"SELECT count(*) AS n FROM biz.{t}").fetchone()["n"] for t in ("mitigation_tasks", "compliance_tasks"))


def regulation(client, me, code: str = "EU CSDDD", title: str = "Due diligence on suppliers") -> str:
    r = client.post("/v1/compliance/regulations", headers=hdr(me), json={"code": code, "title": title})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_one_card_holds_the_tasks_and_only_the_ticked_ones_are_added_once(client, team, fake_http, owner_db):
    me = team["sana"]
    reply, (index, card), _ = propose(client, fake_http, me, THREE)
    assert (card["title"], card["confirm_label"], card["done_label"]) == ("Give the team 3 tasks", "Add 3 tasks", "Tasks added")
    assert card["link"]["label"] == "Open Risks" and [i["title"] for i in card["items"]] == [t["title"] for t in THREE]
    assert card["items"][2]["detail"] == "Nobody yet · no day set · Compliance" and card["items"][2]["link"]["to"] == "/compliance?tab=tasks"
    assert counts(owner_db) == (0, 0)  # only proposed
    for bad in ([], [3], [-1]):
        assert decide(client, me, reply["id"], index, items=bad).status_code == 422
    assert counts(owner_db) == (0, 0)

    done = decide(client, me, reply["id"], index, items=[2, 0, 0]).json()["cards"][index]
    assert done["state"] == "done" and [(i["state"], i["note"]) for i in done["items"]] == [
        ("done", "Added"), ("skipped", "Left out"), ("done", "Added")]  # fmt: skip
    assert counts(owner_db) == (1, 1)
    task = owner_db.execute("SELECT * FROM biz.mitigation_tasks").fetchone()
    assert (task["title"], task["assignee_name"], task["due_date"].weekday()) == ("Call Formosa about capacity", "Bilal Khan", 4)
    assert owner_db.execute("SELECT priority FROM biz.compliance_tasks").fetchone()["priority"] == "high"
    # Again, with other rows ticked: nothing more happens.
    again = decide(client, me, reply["id"], index, items=[1]).json()["cards"][index]
    assert again["items"] == done["items"] and counts(owner_db) == (1, 1)


def test_an_open_task_is_not_made_twice(client, team, fake_http, owner_db):
    me = team["sana"]
    reply, (index, _), _ = propose(client, fake_http, me, THREE[:1])
    decide(client, me, reply["id"], index)
    reply, (index, card), model = propose(client, fake_http, me, [{"risk": "Taiwan", "title": "call Formosa about the capacity"}])
    assert card is None
    found = last_result(model.bodies[1])
    assert "Bilal Khan has it, due Friday" in found["already"][0]["say"]
    [shown] = reply["cards"]
    assert shown["kind"] == "team_tasks" and shown["rows"][0]["person"] == "Bilal Khan"
    # A finished one does not stand in the way, and one of two that exists leaves the other.
    _, (_, card), model = propose(client, fake_http, me, [THREE[0], THREE[1]])
    assert [i["title"] for i in card["items"]] == [THREE[1]["title"]] and len(last_result(model.bodies[1])["already"]) == 1
    owner_db.execute("UPDATE biz.mitigation_tasks SET status = 'complete'")
    _, (_, card), _ = propose(client, fake_http, me, THREE[:1])
    assert card["title"] == "Add a task for Bilal Khan"


def test_a_task_someone_added_meanwhile_is_not_added_again(client, team, fake_http, owner_db):
    me = team["sana"]
    reply, (index, card), _ = propose(client, fake_http, me, THREE[:2])
    first = card["payload"]["tasks"][0]
    client.post(f"/v1/risks/{first['risk_id']}/tasks", headers=hdr(team["bilal"]), json={"title": first["title"], "assignee_name": "Bilal Khan"})
    done = decide(client, me, reply["id"], index).json()["cards"][index]
    assert [i["state"] for i in done["items"]] == ["already", "done"] and counts(owner_db) == (2, 0)


def test_all_of_the_ticked_ones_or_none(client, team, fake_http, owner_db):
    me = team["sana"]
    rule = regulation(client, me)
    reply, (index, card), _ = propose(client, fake_http, me, [THREE[0], {"regulation": "EU CSDDD", "title": "Map the suppliers"}])
    assert card["items"][1]["detail"].endswith("EU CSDDD")
    owner_db.execute("DELETE FROM biz.compliance_regulations WHERE id = %s", (rule,))
    r = decide(client, me, reply["id"], index)
    assert r.status_code == 404 and "so none were added. Untick “Map the suppliers”" in r.json()["detail"]
    assert counts(owner_db) == (0, 0)
    assert decide(client, me, reply["id"], index, items=[0]).status_code == 200 and counts(owner_db) == (1, 0)


def test_a_viewer_and_another_workspace_get_no_tasks(client, team, fake_http, owner_db):
    me = team["sana"]
    _, (_, card), model = propose(client, fake_http, team["omar"], THREE)
    assert card is None and "view only" in last_result(model.bodies[1])["error"]
    reply, (index, _), _ = propose(client, fake_http, me, THREE)
    assert decide(client, team["omar"], reply["id"], index).status_code == 404  # not his chat
    stranger = sign_up(client, workspace="Another company")
    assert decide(client, stranger, reply["id"], index).status_code == 404
    owner_db.execute("UPDATE biz.memberships SET role = 'viewer' WHERE user_id = (SELECT id FROM biz.users WHERE email = %s)",
                     (me["email"],))  # fmt: skip
    r = decide(client, me, reply["id"], index)
    assert r.status_code == 403 and counts(owner_db) == (0, 0)


def test_tasks_go_on_one_card_of_at_most_eight(client, team, fake_http):
    me = team["sana"]
    nine = [{"compliance": True, "title": f"Check the file for {w}"} for w in "resin copper glass steel rubber silver nickel cobalt zinc".split()]
    model = sol(client, fake_http, calls(("propose_tasks", {"tasks": nine})), calls(("propose_tasks", {"tasks": nine[:8]})),
                calls(("propose_tasks", {"tasks": nine[8:]})), say("Eight are ready."))  # fmt: skip
    reply = ask(client, me, "Give the team these").json()["assistant_message"]
    results = [i["output"] for i in model.bodies[3]["input"] if i.get("type") == "function_call_output"]
    assert "do not match" in results[0] and "on one card already" in results[2]
    assert [len(c["items"]) for c in reply["cards"] if c["kind"] == "proposal"] == [8]


def test_changing_a_task(client, team, fake_http, owner_db):
    me = team["sana"]
    reply, (index, _), _ = propose(client, fake_http, me, THREE[:1])
    decide(client, me, reply["id"], index)

    def change(args: dict):
        model = sol(client, fake_http, calls(("propose_task_change", args)), say("Ready to confirm."))
        said = ask(client, me, "Change that task").json()["assistant_message"]
        cards = [(i, c) for i, c in enumerate(said["cards"]) if c["kind"] == "proposal"]
        return said, cards, model

    said, [(index, card)], _ = change({"task": "call formosa", "assignee": "me", "status": "in_progress"})
    assert card["title"] == "Change “Call Formosa about capacity”" and "Who: Bilal Khan → Sana Malik" in card["detail"]
    assert decide(client, me, said["id"], index).json()["cards"][index]["state"] == "done"
    task = owner_db.execute("SELECT * FROM biz.mitigation_tasks").fetchone()
    assert (task["assignee_name"], task["status"]) == ("Sana Malik", "in_progress")
    # What changed after the card was written is not overwritten.
    said, [(index, card)], _ = change({"task": "call formosa", "assignee": "bilal"})
    owner_db.execute("UPDATE biz.mitigation_tasks SET assignee_name = 'Omar Siddiqui'")
    r = decide(client, me, said["id"], index)
    assert r.status_code == 409 and "changed after this was written" in r.json()["detail"]
    owner_db.execute("DELETE FROM biz.mitigation_tasks")
    assert decide(client, me, said["id"], index).status_code == 404


def test_finishing_a_compliance_task_needs_the_persons_own_evidence(client, team, fake_http, owner_db):
    me = team["sana"]
    r = client.post("/v1/compliance/tasks", headers=hdr(me), json={"title": "Screen the suppliers"})
    assert r.status_code == 201, r.text
    model = sol(client, fake_http, calls(("propose_task_change", {"task": "Screen", "status": "complete", "evidence": "all clear"})),
                say("What shows it is done?"))  # fmt: skip
    ask(client, me, "Mark the screening task done")
    assert "note on the evidence" in last_result(model.bodies[1])["error"]
    sol(client, fake_http, calls(("propose_task_change", {"task": "Screen", "status": "complete", "evidence": "report filed Tuesday"})),
        say("Ready to confirm."))  # fmt: skip
    said = ask(client, me, "Mark it done, report filed Tuesday").json()["assistant_message"]
    assert decide(client, me, said["id"], 0).status_code == 200
    row = owner_db.execute("SELECT status, evidence_note FROM biz.compliance_tasks").fetchone()
    assert (row["status"], row["evidence_note"]) == ("complete", "report filed Tuesday")
