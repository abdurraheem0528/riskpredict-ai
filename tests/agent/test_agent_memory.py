"""Notes the Agent keeps for a person (api/agent/memory.py)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

from agent_tasks_world import matches  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr, sign_up  # noqa: E402

from api.agent import memory  # noqa: E402


def add(client, me, text: str):
    return client.post("/v1/agent/memory", headers=hdr(me), json={"text": text})


def own(response) -> dict:
    """One's own part of the answer (the company's and the channels' notes are in test_agent_team_memory)."""
    return {k: v for k, v in response.json().items() if k in ("enabled", "items")}

def test_notes_are_kept_listed_newest_first_and_forgotten(client, owner_db):
    me = sign_up(client)
    assert own(client.get("/v1/agent/memory", headers=hdr(me))) == {"enabled": True, "items": []}
    r = add(client, me, "Please remember that I want spend in US dollars")
    assert r.status_code == 201 and r.json()["text"] == "I want spend in US dollars"
    second = add(client, me, "Formosa Microcircuits comes first").json()
    kept = client.get("/v1/agent/memory", headers=hdr(me)).json()
    matches("AgentMemory", kept)
    items = kept["items"]
    assert [n["text"] for n in items] == ["Formosa Microcircuits comes first", "I want spend in US dollars"]
    assert client.delete(f"/v1/agent/memory/{second['id']}", headers=hdr(me)).status_code == 204
    assert client.delete(f"/v1/agent/memory/{second['id']}", headers=hdr(me)).status_code == 404
    log = owner_db.execute("SELECT details FROM biz.audit_log WHERE action LIKE 'agent.note%'").fetchall()
    assert [r["details"] for r in log] == [{}] * 3  # two kept, one forgotten; never the note's text


def test_the_same_note_again_is_refused_politely_but_a_different_one_is_kept(client):
    me = sign_up(client)
    add(client, me, "Show spend in US dollars")
    r = add(client, me, "show spend in dollars.")
    assert r.status_code == 409 and r.json()["detail"] == "I already have a note that says this: “Show spend in US dollars”"
    for text in ("Don't show spend in US dollars", "Show spend in euros", "Show spend in US dollars and compare years"):
        assert add(client, me, text).status_code == 201, text


def test_limits_and_things_that_are_never_kept(client, monkeypatch):
    me = sign_up(client)
    assert add(client, me, "   ").status_code == 422 and add(client, me, "x" * 401).status_code == 422
    for text in ("My password is hunter2", "Card number 4111 1111 1111 1111"):
        r = add(client, me, text)
        assert r.status_code == 422 and "password manager" in r.json()["detail"]
    monkeypatch.setattr(memory, "MAX_NOTES", 2)
    assert [add(client, me, t).status_code for t in ("Keep answers short", "Use euros", "Start with Taiwan")] == [201, 201, 409]


def test_memory_can_be_switched_off_and_is_private(client):
    me, other = sign_up(client), sign_up(client, workspace="Elsewhere")
    member = {"email": other["email"], "role": "viewer", "portal_role": "executive"}
    client.post(f"/v1/workspaces/{me['workspace_id']}/members", headers=hdr(me), json=member)
    note = add(client, me, "Keep answers short").json()
    off = client.patch("/v1/agent/memory", headers=hdr(me), json={"enabled": False}).json()
    assert off["enabled"] is False and len(off["items"]) == 1  # kept, but not read
    them = hdr(other["access_token"], me["workspace_id"])
    assert own(client.get("/v1/agent/memory", headers=them)) == {"enabled": True, "items": []}
    assert client.delete(f"/v1/agent/memory/{note['id']}", headers=them).status_code == 404
    assert client.patch("/v1/agent/memory", headers=hdr(me), json={"enabled": True}).json()["enabled"] is True
