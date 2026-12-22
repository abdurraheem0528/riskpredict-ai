"""Who is asking (api/assistant/roles.py) and how much the Agent may do (ask, assist, auto)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_tasks_world import matches  # noqa: E402
from agent_world import *  # noqa: E402,F403
from agent_world import ask, calls, last_result, say, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr  # noqa: E402

from api.agent import tools as agent_tools  # noqa: E402


def mode(client, me, value: str) -> int:
    r = client.patch("/v1/agent/mode", headers=hdr(me), json={"mode": value})
    if r.status_code == 200:
        matches("AgentMode", r.json())
    return r.status_code


def home(client, me) -> dict:
    out = client.get("/v1/agent/home", headers=hdr(me)).json()
    matches("AgentHome", out)
    return out


def test_in_ask_nothing_is_offered_that_makes_or_proposes_and_a_call_is_refused(client, team, fake_http, owner_db):
    me, omar = team["sana"], team["omar"]
    assert home(client, me)["mode"] == "assist"
    assert mode(client, me, "ask") == 200 and home(client, me)["mode"] == "ask"
    assert mode(client, me, "everything") == 422
    model = sol(client, fake_http, calls(("make_document", {"kind": "board_deck"}),
                                         ("propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "Call them"}]}),
                                         ("list_risks", {})), say("Here is what I would do."))  # fmt: skip
    reply = ask(client, me, "Make a board deck and give Bilal a task").json()["assistant_message"]
    offered = {t["name"] for t in model.bodies[0]["tools"]}
    assert not offered & agent_tools.ACTIONS and {"list_risks", "team_tasks", "run_scenario"} <= offered
    assert "ASK MODE" in str(model.bodies[0]["input"][0])
    refused = [i["output"] for i in model.bodies[1]["input"] if i.get("type") == "function_call_output"]
    assert "chose Ask" in refused[0] and "chose Ask" in refused[1]
    assert [c["kind"] for c in reply["cards"]] == ["risks"]
    assert owner_db.execute("SELECT count(*) AS n FROM biz.agent_documents").fetchone()["n"] == 0
    # It is this person's choice only, and a viewer has one too.
    assert home(client, omar)["mode"] == "assist" and mode(client, omar, "ask") == 200
    assert mode(client, me, "auto") == 200
    model = sol(client, fake_http, calls(("make_document", {"kind": "board_deck"})), say("Ready."))
    assert [c["kind"] for c in ask(client, me, "Make a board deck").json()["assistant_message"]["cards"]] == ["document"]
    assert "ASK MODE" not in str(model.bodies[0]["input"][0])


@pytest.mark.parametrize("portal,words,reply", [
    ("executive", "at most three short sentences", "Make an executive brief"),
    ("compliance_officer", "audit evidence come first", "Which compliance gaps are open?"),
    ("analyst", "give the figures", "Show me the figures behind my highest risk"),
    ("system_admin", "Source health", "What data is missing or old?"),
    ("risk_manager", "what-ifs come first", "Make a board deck"),
])  # fmt: skip
def test_each_role_is_answered_and_greeted_in_its_own_way(client, team, fake_http, owner_db, portal, words, reply):
    me = team["bilal"]
    owner_db.execute("UPDATE biz.memberships SET portal_role = %s WHERE user_id = %s", (portal, me["user_id"]))
    assert reply in home(client, me)["opening"]["replies"]
    model = sol(client, fake_http, say("Fine."))
    ask(client, me, "What matters today?")
    system = str(model.bodies[0]["input"][0])
    assert words in system and ("view only for risks and tasks" in system) == (portal == "executive")


def test_saying_nothing_was_done_is_not_a_claim():
    from api.agent.tools import untrue_claim

    for text in ("You have me on Ask, so I made nothing.", "I have shared nothing.", "I created no tasks."):
        assert untrue_claim(text, did=[], proposed=[], before=[]) is None, text
    assert untrue_claim("I made a plan.", did=[], proposed=[], before=[]) == "I made"
