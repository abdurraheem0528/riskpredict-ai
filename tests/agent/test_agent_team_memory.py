"""Memory in three places (api/agent/memory.py, 098): one's own, the company's and a channel's, and what RiskPredict
reads of each."""

from __future__ import annotations

import json

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import sol, team  # noqa: E402,F401
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr  # noqa: E402
from test_agent_team_work import decide, people, proposals, room, told  # noqa: E402,F401  (fixtures)
from test_assistant import atlas, calls, say  # noqa: E402,F401

MEMORY = "/v1/agent/memory"


def add(person, **body):
    return person.client.post(MEMORY, headers=person.headers, json=body)


def view(person) -> dict:
    return person.client.get(MEMORY, headers=person.headers).json()


def test_the_three_places_stay_apart(people):
    sana, bilal, omar = people["sana"], people["bilal"], people["omar"]
    private = room(sana, "leads", visibility="private", member_ids=[bilal.id])
    own = add(sana, text="I like short reports", heading="reports").json()
    assert add(sana, text="We never single-source chips", where="company", heading="policies").status_code == 201
    assert add(bilal, text="Leads meet on Friday", where="channel", channel_id=private).status_code == 201
    assert add(omar, text="Anything", where="company").status_code == 403  # view only
    assert add(omar, text="Anything", where="channel", channel_id=private).status_code == 403
    seen = view(omar)
    assert seen["items"] == [] and [n["added_by"] for n in seen["company"]] == ["Sana Malik"] and not seen["can_change_company"]
    assert "Friday" not in json.dumps(seen) and "short reports" not in json.dumps(view(bilal))
    # To the company and back, and changed where it is.
    patch = lambda who, note, **body: who.client.patch(f"{MEMORY}/{note}", headers=who.headers, json=body)  # noqa: E731
    moved = patch(sana, own["id"], where="company").json()
    assert moved["items"] == [] and len(moved["company"]) == 2
    there = next(n for n in moved["company"] if n["text"] == "I like short reports")
    assert patch(omar, there["id"], text="Long ones").status_code == 403
    assert patch(sana, there["id"], text="We like short reports").json()["company"][0]["text"] == "We like short reports"
    assert omar.client.delete(f"{MEMORY}/{there['id']}", headers=omar.headers).status_code == 403
    assert patch(sana, there["id"], where="you").json()["items"][0]["text"] == "We like short reports"


def test_a_chat_reads_yours_and_the_companys_a_channel_the_companys_and_its_own(client, people, fake_http, owner_db):
    sana, channel = people["sana"], room(people["sana"])
    add(sana, text="My private habit")
    add(sana, text="Company rule about chips", where="company")
    add(sana, text="This room talks about ports", where="channel", channel_id=channel)
    model = sol(client, fake_http, say("Noted."), say("Noted."))
    told(sana, channel, "@RiskPredict hello?")
    sent = json.dumps(model.bodies[-1])
    assert "Company rule about chips" in sent and "This room talks about ports" in sent and "My private habit" not in sent
    r = client.post("/v1/assistant/messages", headers=hdr(sana.auth, sana.workspace_id), json={"text": "What do you know about me?"})
    assert r.status_code == 201, r.text
    sent = json.dumps(model.bodies[-1])
    assert "My private habit" in sent and "Company rule about chips" in sent and "This room talks about ports" not in sent


def test_a_company_note_from_a_chat_or_a_channel_waits_for_a_click(client, people, fake_http, owner_db):
    sana, channel = people["sana"], room(people["sana"])
    sol(client, fake_http, calls(("channel_remember", {"text": "We never single-source chips", "where": "company"})),
        say("It is on the card."))  # fmt: skip
    _, reply = told(sana, channel, "@RiskPredict remember that we never single-source chips")
    assert proposals(reply)[0]["action"] == "company_note" and view(sana)["company"] == []
    assert decide(sana, channel, reply).status_code == 200
    [note] = view(people["omar"])["company"]
    assert (note["text"], note["from_channel"]) == ("We never single-source chips", channel)


def test_what_the_team_said_is_read_only_from_channels_one_can_see(client, people, fake_http):
    sana, bilal, omar = people["sana"], people["bilal"], people["omar"]
    open_room, private = room(sana), room(sana, "leads", visibility="private", member_ids=[bilal.id])
    told(sana, open_room, "We decided to add a second carrier for Hormuz")
    told(bilal, private, "Hormuz: the secret plan is Oman")
    model = sol(client, fake_http, calls(("read_channel", {"about": "Hormuz"})), say("The team decided to add a second carrier."))
    r = client.post("/v1/assistant/messages", headers=hdr(omar.auth, omar.workspace_id), json={"text": "What did the team decide about Hormuz?"})
    assert r.status_code == 201, r.text
    sent = json.dumps(model.bodies[-1])
    assert "second carrier" in sent and "secret plan" not in sent
