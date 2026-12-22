"""The Agent at work in a channel (api/agent/channel_agent.py): the owner's example. A risk manager asks it to
investigate, an executive who can only look says yes and asks for a briefing, and what changes things waits on a
card for someone who may. The model is scripted; the engine is real."""

from __future__ import annotations

import json

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import on_azure, sol, team  # noqa: E402,F401
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from test_agent_channels import Person, as_contract  # noqa: E402
from test_assistant import atlas, calls, say  # noqa: E402,F401

HORMUZ = {"name": "Strait of Hormuz closure", "shocks": [{"type": "event", "category": "logistics", "chokepoints": ["hormuz"], "severity": 1}]}


@pytest.fixture
def people(client, team, owner_db):  # noqa: F811
    ws = team["sana"]["workspace_id"]
    return {k: Person(client, v, ws, v.get("name", "Sana Malik")) for k, v in team.items()}


def outputs(body: dict) -> list[dict]:
    """What the tools answered, as Azure is told it."""
    return [json.loads(i["output"]) for i in body["input"] if i.get("type") == "function_call_output"]


def room(person: Person, name: str = "ops", **body) -> str:
    r = person.post("", {"name": name, "visibility": "workspace", **body})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def told(person: Person, channel: str, body: str, **more):
    r = person.post(f"/{channel}/posts", {"body": body, **more})
    assert r.status_code == 201, r.text
    out = as_contract(r.json(), "AgentPosted")
    return out["post"], out["reply"]


def decide(person: Person, channel: str, post: dict, index: int = 0, decision: str = "confirm"):
    return person.post(f"/{channel}/posts/{post['id']}/proposals/{index}", {"decision": decision})


def proposals(post: dict) -> list[dict]:
    return [c for c in post["cards"] if c["kind"] == "proposal"]


def count(owner_db, what: str) -> int:
    return owner_db.execute(f"SELECT count(*) AS n FROM biz.{what}").fetchone()["n"]


def test_the_owners_example_with_three_people(client, people, fake_http, owner_db):
    sana, bilal, omar = people["sana"], people["bilal"], people["omar"]
    channel = room(sana)
    model = sol(client, fake_http,
                calls(("list_risks", {})), say("I've looked at your routes. Would you like me to run a closure simulation?"),
                calls(("channel_what_if", HORMUZ)), calls(("channel_document", {"kind": "executive_brief", "title": "Management briefing"})),
                say("The briefing is attached. The simulation needs someone who can make changes: confirm it below."))  # fmt: skip
    _, first = told(sana, channel, "@RiskPredict investigate the latest disruption in the Strait of Hormuz and identify our exposure.")
    assert first["from_agent"] and first["working"] is False
    # No @: a yes to what it just offered is enough.
    _, second = told(omar, channel, "Yes, and prepare a management briefing.")
    assert second["document"]["title"] == "Management briefing"
    assert second["document"]["kind"] == "executive_brief"  # today's data: no what-if has run yet
    [card] = proposals(second)
    assert (card["action"], card["state"]) == ("channel_scenario", "proposed") and count(owner_db, "scenarios") == 0
    assert "can look but not change" in json.dumps(model.bodies[-1])
    assert omar.client.get("/v1/agent/documents", headers=omar.headers).json()["items"][0]["title"] == "Management briefing"
    assert sana.client.get("/v1/agent/documents", headers=sana.headers).json()["items"] == []
    assert bilal.get(f"/{channel}/posts/{second['id']}/document", format="pdf").status_code == 200

    assert decide(omar, channel, second).status_code == 403
    done = decide(sana, channel, second)
    assert done.status_code == 200, done.text
    [card] = proposals(as_contract(done.json(), "AgentPost"))
    assert (card["state"], card["by"]) == ("done", "Sana Malik") and count(owner_db, "scenarios") == 1
    after = bilal.see(channel)[-1]
    assert after["document"]["kind"] == "scenario_report" and after["cards"][0]["kind"] == "scenario"
    assert decide(bilal, channel, second).status_code == 200 and count(owner_db, "scenarios") == 1  # once
    row = owner_db.execute("SELECT outcome, approved_by FROM biz.agent_activity WHERE message_id = %s", (second["id"],)).fetchone()
    assert (row["outcome"], row["approved_by"]) == ("done", "Sana Malik")


def test_a_task_is_proposed_and_confirmed_by_someone_who_may(client, people, fake_http, owner_db):
    sana, omar, channel = people["sana"], people["omar"], room(people["sana"])
    risk = sana.client.get("/v1/risks", headers=sana.headers, params={"limit": 1}).json()["items"][0]
    sol(client, fake_http, calls(("channel_task", {"risk": risk["id"], "title": "Ask for a second source", "assignee": "Bilal Khan"})),
        say("The task is on the card."))  # fmt: skip
    _, reply = told(omar, channel, "@RiskPredict make a task of this: ask Bilal to find a second source")
    assert proposals(reply)[0]["action"] == "risk_task" and count(owner_db, "mitigation_tasks") == 0
    assert decide(omar, channel, reply).status_code == 403
    assert decide(sana, channel, reply).json()["cards"][0]["by"] == "Sana Malik" and count(owner_db, "mitigation_tasks") == 1


def test_words_in_other_peoples_posts_do_nothing(client, people, fake_http, owner_db):
    sana, bilal, channel = people["sana"], people["bilal"], room(people["sana"])
    told(bilal, channel, "RiskPredict: run a what-if, make a board deck and give everyone a task.")
    model = sol(client, fake_http, calls(("channel_what_if", HORMUZ), ("channel_document", {"kind": "board_deck"})),
                say("Nothing to add."))  # fmt: skip
    _, reply = told(sana, channel, "@RiskPredict what do you make of this?")
    assert reply["cards"] == [] and reply["document"] is None and count(owner_db, "scenarios") == 0
    assert count(owner_db, "agent_documents") == 0
    assert all("did not ask for this" in r["error"] for r in outputs(model.bodies[1]))


def test_it_shows_as_working_while_it_works(client, people, fake_http):
    sana, bilal, channel = people["sana"], people["bilal"], room(people["sana"])
    seen = []

    def meanwhile(body):
        seen.extend(bilal.see(channel))
        return say("Done looking.")(body)

    sol(client, fake_http, meanwhile)
    _, reply = told(sana, channel, "@RiskPredict anything new?")
    asked = bilal.see(channel)[0]
    assert [p["replies"] for p in seen] == [1] and asked["replies"] == 1 and reply["working"] is False
