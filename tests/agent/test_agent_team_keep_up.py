"""Keeping up with a channel: "@" a colleague, and catch me up (api/agent/catchup.py)."""

from __future__ import annotations

import json
from dataclasses import replace

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import on_azure, team  # noqa: E402,F401
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from test_agent_channels import as_contract  # noqa: E402
from test_agent_team_work import people, room, told  # noqa: E402,F401  (fixtures)
from test_assistant import ScriptedGroq, atlas, say  # noqa: E402,F401


def test_naming_a_colleague_is_seen_by_them_only_where_they_can_see(client, people):
    sana, bilal, omar = people["sana"], people["bilal"], people["omar"]
    open_room, private = room(sana), room(sana, "leads", visibility="private", member_ids=[bilal.id])
    told(sana, open_room, "@Bilal can you look? mail@omar.test is not Omar")
    told(sana, private, "@Omar Siddiqui you cannot see this")
    mine = {c["id"]: c for c in bilal.get("").json()["items"]}
    assert mine[open_room]["mentions"] == 1
    assert [c.get("mentions") for c in omar.get("").json()["items"] if c["mentions"]] == []
    assert bilal.see(open_room)[-1]["mentions_me"] is True


def test_catch_me_up_is_private_checked_and_works_without_a_model(client, people, fake_http, owner_db):
    sana, bilal, channel = people["sana"], people["bilal"], room(people["sana"])
    for text in ("We decided to use a second carrier.", "Bilal will call the supplier."):
        told(sana, channel, text)
    catch = lambda who, **body: who.post(f"/{channel}/catchup", body)  # noqa: E731
    made = {"points": [{"group": "decided", "text": "A second carrier will be used.", "ref": 0},
                       {"group": "todo", "text": "The call costs 4,000 dollars.", "ref": 1},
                       {"group": "todo", "text": "Then Zanzibar is told.", "ref": 1}]}  # fmt: skip
    on_azure(client)
    ScriptedGroq(fake_http, say(json.dumps(made)), prefix="riskpredict-test.openai.azure.com/openai/v1/chat/completions")
    out = as_contract(catch(bilal, scope="unread").json(), "AgentCatchUp")
    assert (out["source"], out["count"], [p["text"] for p in out["points"]]) == ("model", 2, ["A second carrier will be used."])
    assert owner_db.execute("SELECT count(*) AS n FROM biz.agent_posts").fetchone()["n"] == 2  # nothing is saved
    client.rp.settings = replace(client.rp.settings, azure_openai_api_key="", groq_api_key="")  # no model at all
    out = catch(bilal, scope="week").json()
    assert out["source"] == "posts" and out["points"][0]["text"] == "Sana Malik: We decided to use a second carrier."


def test_a_private_channel_cannot_be_caught_up_on_from_outside(client, people):
    sana, bilal, omar = people["sana"], people["bilal"], people["omar"]
    private = room(sana, "leads", visibility="private", member_ids=[bilal.id])
    assert omar.post(f"/{private}/catchup", {"scope": "week"}).status_code == 404
