"""Explicitly selected synthetic sessions/preferences, exercised through authenticated HTTP and real RLS."""

from uuid import uuid4

import pytest

pytest.importorskip("fastapi")
from apiservice_fixtures import *
from apiservice_helpers import hdr, sign_up

from api.routes.agent_private import router

ROOT = "/v1/agent"
S = ROOT + "/sessions"
M = ROOT + "/memory"


def mounted(client):
    if not any(getattr(r, "path", None) == S for r in client.app.routes):
        client.app.include_router(router)


def test_manual_save_search_organize_branch_export_and_delete(client, owner_db):
    mounted(client)
    a, b = sign_up(client), sign_up(client)
    body = {
        "consent": True,
        "request_id": str(uuid4()),
        "title": "Review",
        "messages": [
            {"role": "user", "text": "How exposed are we to tides?"},
            {"role": "assistant", "text": "Inspect Osaka warehouse."},
        ],
    }
    assert client.post(S, headers=hdr(a), json={**body, "consent": False}).status_code == 422
    assert client.post(S, json=body).status_code == 401
    save = client.post(S, headers=hdr(a), json=body)
    assert save.status_code == 201, save.text
    sid = save.json()["id"]
    assert client.post(S, headers=hdr(a), json=body).json()["id"] == sid
    assert client.post(S, headers=hdr(a), json={**body, "title": "different"}).status_code == 409
    assert (
        client.patch(
            f"{S}/{sid}", headers=hdr(a), json={"title": "Japan freight", "folder": "Ports", "pinned": True}
        ).status_code
        == 200
    )
    hits = client.get(S, params={"query": "Osaka warehouse", "folder": "Ports", "pinned": True}, headers=hdr(a)).json()[
        "items"
    ]
    assert len(hits) == 1 and hits[0]["id"] == sid and hits[0]["turn_count"] == 2 and "messages" not in hits[0]
    assert client.get(S, params={"query": "unknown"}, headers=hdr(a)).json()["items"] == []
    # A colleague in the very same workspace still cannot read, search, export or branch private sessions.
    ws = a["workspace_id"]
    peer = owner_db.execute(
        "SELECT user_id FROM biz.memberships WHERE workspace_id=%s", (b["workspace_id"],)
    ).fetchone()["user_id"]
    owner_db.execute("INSERT INTO biz.memberships(workspace_id,user_id,role) VALUES (%s,%s,'editor')", (ws, peer))
    bh = hdr(b, ws)
    assert client.get(S, params={"query": "Osaka"}, headers=bh).json()["items"] == []
    assert client.get(f"{S}/{sid}/export", headers=bh).status_code == 404
    branch = {"consent": True, "request_id": str(uuid4()), "title": "Alternative", "through_index": 0}
    assert client.post(f"{S}/{sid}/branch", headers=bh, json=branch).status_code == 404
    new = client.post(f"{S}/{sid}/branch", headers=hdr(a), json=branch)
    assert new.status_code == 201, new.text
    assert new.json()["parent_id"] == sid and new.json()["turn_count"] == 1
    export = client.get(f"{S}/{new.json()['id']}/export", headers=hdr(a))
    assert export.json()["messages"] == body["messages"][:1] and "attachment" in export.headers["Content-Disposition"]
    assert client.delete(f"{S}/{sid}", headers=hdr(a)).status_code == 204
    assert client.get(f"{S}/{sid}", headers=hdr(a)).status_code == 404
    assert client.get(f"{S}/{new.json()['id']}", headers=hdr(a)).status_code == 200


def test_only_explicitly_selected_authorized_existing_chat_can_be_imported(client, owner_db):
    mounted(client)
    a, b = sign_up(client), sign_up(client)
    ws = a["workspace_id"]
    u = owner_db.execute("SELECT user_id FROM biz.memberships WHERE workspace_id=%s", (ws,)).fetchone()["user_id"]
    cid = owner_db.execute(
        "INSERT INTO biz.chats(workspace_id,user_id,title) VALUES (%s,%s,'hidden') RETURNING id", (ws, u)
    ).fetchone()["id"]
    owner_db.execute(
        "INSERT INTO biz.chat_messages(workspace_id,chat_id,role,text) VALUES(%s,%s,'user','privateharbor')", (ws, cid)
    )
    assert client.get(S, params={"query": "privateharbor"}, headers=hdr(a)).json()["items"] == []
    assert client.get(M, headers=hdr(a)).json()["items"] == []
    request = {"title": "Chosen chat", "request_id": str(uuid4()), "consent": True, "chat_id": str(cid)}
    assert client.post(S, headers=hdr(b), json=request).status_code == 404
    assert client.post(S, headers=hdr(a), json={**request, "consent": False}).status_code == 422
    saved = client.post(S, headers=hdr(a), json=request)
    assert saved.status_code == 201, saved.text
    assert saved.json()["origin"] == "selected_server_chat"
    assert (
        client.get(S, params={"query": "privateharbor"}, headers=hdr(a)).json()["items"][0]["id"] == saved.json()["id"]
    )


def test_personal_memory_is_manual_editable_opt_in_scoped_and_deletable(client, owner_db):
    mounted(client)
    a, b = sign_up(client), sign_up(client)
    req = {
        "request_id": str(uuid4()),
        "consent": True,
        "category": "report_format",
        "text": "Use tables for supplier comparisons.",
    }
    assert client.get(M + "/settings", headers=hdr(a)).json() == {"recall_enabled": False}
    assert client.post(M, headers=hdr(a), json={**req, "consent": False}).status_code == 422
    res = client.post(M, headers=hdr(a), json=req)
    assert res.status_code == 201, res.text
    note = res.json()["id"]
    assert res.json()["source_label"] == "Added by you" and res.json()["confirmed_at"]
    assert client.post(M, headers=hdr(a), json=req).json()["id"] == note
    assert client.get(M, headers=hdr(a)).json()["items"][0]["id"] == note
    assert client.get(M + "/recall", headers=hdr(a)).json()["items"] == []
    assert client.put(M + "/settings", headers=hdr(a), json={"recall_enabled": True}).status_code == 200
    assert client.get(M + "/recall", headers=hdr(a)).json()["items"][0]["id"] == note
    update = {"category": "preference", "text": "Prefer a short list instead."}
    assert client.put(f"{M}/{note}", headers=hdr(b), json=update).status_code == 404
    assert client.delete(f"{M}/{note}", headers=hdr(b)).status_code == 404
    assert client.get(M + "/recall", headers=hdr(b)).json()["items"] == []
    assert client.put(f"{M}/{note}", headers=hdr(a), json=update).json()["text"] == update["text"]
    assert client.put(M + "/settings", headers=hdr(a), json={"recall_enabled": False}).status_code == 200
    assert client.get(M + "/recall", headers=hdr(a)).json()["items"] == []
    assert client.delete(f"{M}/{note}", headers=hdr(a)).status_code == 204
    assert client.get(M, headers=hdr(a)).json()["items"] == []


def test_append_requires_confirmation_handles_stale_tabs_and_preserves_branch(client, owner_db):
    mounted(client)
    a = sign_up(client)
    body = {
        "consent": True,
        "request_id": str(uuid4()),
        "title": "Freight",
        "messages": [{"role": "user", "text": "Where?"}],
    }
    parent = client.post(S, headers=hdr(a), json=body).json()["id"]
    path = f"{S}/{parent}"
    fork = client.post(
        path + "/branch",
        headers=hdr(a),
        json={"consent": True, "request_id": str(uuid4()), "title": "Alternative", "through_index": 0},
    ).json()["id"]
    payload = {
        "consent": True,
        "request_id": str(uuid4()),
        "base_turn_count": 1,
        "messages": [{"role": "assistant", "text": "Check the alternate route."}],
    }
    assert client.post(path + "/messages", headers=hdr(a), json={**payload, "consent": False}).status_code == 422
    assert client.post(path + "/messages", headers=hdr(a), json=payload).json()["turn_count"] == 2
    assert client.post(path + "/messages", headers=hdr(a), json=payload).json()["turn_count"] == 2
    assert (
        client.post(path + "/messages", headers=hdr(a), json={**payload, "request_id": str(uuid4())}).status_code == 409
    )
    assert client.get(f"{S}/{fork}", headers=hdr(a)).json()["messages"] == body["messages"]


def test_downgraded_member_can_opt_out_and_erase_own_data_but_not_write_new_notes(client, owner_db):
    mounted(client)
    a = sign_up(client)
    n = client.post(
        M,
        headers=hdr(a),
        json={"request_id": str(uuid4()), "consent": True, "category": "decision", "text": "Ship by rail."},
    ).json()["id"]
    s = client.post(
        S, headers=hdr(a), json={"request_id": str(uuid4()), "consent": True, "title": "My note", "messages": []}
    ).json()["id"]
    assert client.put(M + "/settings", headers=hdr(a), json={"recall_enabled": True}).status_code == 200
    owner_db.execute("UPDATE biz.memberships SET role='viewer' WHERE workspace_id=%s", (a["workspace_id"],))
    assert client.put(M + "/settings", headers=hdr(a), json={"recall_enabled": False}).status_code == 200
    assert client.put(M + "/settings", headers=hdr(a), json={"recall_enabled": True}).status_code == 403
    assert client.get(M, headers=hdr(a)).headers["Cache-Control"] == "private, no-store"
    assert client.delete(f"{M}/{n}", headers=hdr(a)).status_code == 204
    assert client.delete(f"{S}/{s}", headers=hdr(a)).status_code == 204
