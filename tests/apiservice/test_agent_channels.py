"""Synthetic users, real HTTP helper scenarios and database permission semantics."""

import pytest
from apiservice_fixtures import *
from apiservice_helpers import hdr, sign_up

from api.routes import agent_channels


def exercise(c, owner, reviewer, observer, outsider, reviewer_id, observer_id, owner_id):
    api = "/v1/agent"
    create = c.post(api + "/channels", json={"name": "supplier-review", "visibility": "restricted"}, headers=owner)
    assert create.status_code == 201, create.text
    ch = api + "/channels/" + create.json()["id"]
    assert c.get(ch + "/posts", headers=reviewer).status_code == 404
    assert c.get(ch + "/posts", headers=outsider).status_code == 404
    assert c.get(api + "/channels", headers=reviewer).json()["items"] == []
    assert (
        c.put(ch + "/members", json={"user_id": reviewer_id, "channel_role": "post"}, headers=owner).status_code == 200
    )
    assert (
        c.put(ch + "/members", json={"user_id": observer_id, "channel_role": "read"}, headers=owner).status_code == 200
    )
    thread = c.post(
        ch + "/posts", json={"body": "Review supplier arrival evidence.", "mentions": [reviewer_id]}, headers=owner
    )
    assert thread.status_code == 201, thread.text
    pid = thread.json()["id"]
    assert c.post(ch + "/posts", json={"body": "Read only member cannot post."}, headers=observer).status_code == 403
    assert c.post(ch + "/posts", json={"body": "Working on it.", "parent_id": pid}, headers=reviewer).status_code == 201
    assert len(c.get(ch + "/posts", params={"thread": pid}, headers=owner).json()["items"]) == 2
    assert c.put(ch + "/posts/" + pid + "/pin", json={"pinned": True}, headers=reviewer).status_code == 403
    assert c.put(ch + "/posts/" + pid + "/pin", json={"pinned": True}, headers=owner).json()["pinned"] is True
    assert c.get(ch + "/summary", headers=reviewer).json()["items"][0]["id"] == pid
    assert c.post(ch + "/read", headers=reviewer).status_code == 204
    assert c.get(ch + "/summary", headers=reviewer).json()["items"] == []
    payload = {
        "kind": "supplier_message_draft",
        "reviewer_id": reviewer_id,
        "title": "Supplier note",
        "draft_text": "Could you confirm receipt?",
    }
    assert c.post(ch + "/reviews", json={**payload, "reviewer_id": owner_id}, headers=owner).status_code == 403
    assert c.post(ch + "/reviews", json={**payload, "reviewer_id": observer_id}, headers=owner).status_code == 404
    assert c.post(ch + "/reviews", json={**payload, "send": True}, headers=owner).status_code == 422
    r = c.post(ch + "/reviews", json=payload, headers=owner)
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "pending" and r.json()["executes_action"] is False
    detail = api + "/reviews/" + r.json()["id"]
    assert c.get(detail, headers=observer).status_code == 404 and c.get(detail, headers=outsider).status_code == 404
    assert c.post(detail + "/decision", json={"decision": "approved"}, headers=owner).status_code == 403
    ok = c.post(detail + "/decision", json={"decision": "approved", "reason": "Reviewed text only."}, headers=reviewer)
    assert ok.status_code == 201 and ok.json()["executes_action"] is False, ok.text
    assert c.get(detail, headers=owner).json()["status"] == "approved"
    assert c.post(detail + "/decision", json={"decision": "rejected"}, headers=reviewer).status_code == 409
    r2 = c.post(ch + "/reviews", json=payload, headers=owner).json()
    u2 = api + "/reviews/" + r2["id"]
    assert c.post(u2 + "/decision", json={"decision": "rejected"}, headers=reviewer).json()["status"] == "rejected"
    r3 = c.post(ch + "/reviews", json=payload, headers=owner).json()
    u3 = api + "/reviews/" + r3["id"]
    assert c.delete(ch + "/members/" + reviewer_id, headers=owner).status_code == 204
    assert c.get(ch + "/posts", headers=reviewer).status_code == 404
    assert c.get(detail, headers=reviewer).status_code == 404
    assert c.post(u3 + "/decision", json={"decision": "approved"}, headers=reviewer).status_code == 404
    return r.json()["id"]


def test_channels_and_review_isolation(client, owner_db):
    if "/v1/agent/channels" not in client.app.openapi()["paths"]:
        client.app.include_router(agent_channels.router)
    a, b, c, d = sign_up(client), sign_up(client), sign_up(client), sign_up(client)
    for actor, role in [(b, "editor"), (c, "viewer")]:
        r = client.post(
            f"/v1/workspaces/{a['workspace_id']}/members", headers=hdr(a), json={"email": actor["email"], "role": role}
        )
        assert r.status_code == 201, r.text
    rid = exercise(
        client,
        hdr(a),
        hdr(b, a["workspace_id"]),
        hdr(c, a["workspace_id"]),
        hdr(d),
        b["user"]["id"],
        c["user"]["id"],
        a["user"]["id"],
    )
    actions = owner_db.execute("SELECT action FROM biz.audit_log WHERE target_id=%s ORDER BY id", (rid,)).fetchall()
    assert [r["action"] for r in actions] == ["agent_review.requested", "agent_review.approved"]
    import psycopg

    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        owner_db.execute("UPDATE biz.agent_draft_decisions SET decision='rejected' WHERE review_id=%s", (rid,))
