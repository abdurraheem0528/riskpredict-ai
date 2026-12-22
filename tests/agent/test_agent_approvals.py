"""Sharing a document in a channel and having it approved (api/agent/channels.py).

A shared document is a frozen copy: the channel can read it, the original stays private to the person who made it,
and nothing done to the original later changes what was shared or approved.
"""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor

import pytest

pytest.importorskip("fastapi")

from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from test_agent_channels import Person, as_contract, audited, bilal, dana, omar, sara  # noqa: E402,F401  (fixtures)

DOCUMENTS = "/v1/agent/documents"


def make(person: Person, kind: str = "risk_register", title: str = "Risk register", note: str = "") -> dict:
    r = person.client.post(DOCUMENTS, headers=person.headers, json={"kind": kind, "title": title, "note": note})
    assert r.status_code == 201, r.text
    return r.json()


def own(person: Person, method: str, path: str, **more):
    return person.client.request(method, f"{DOCUMENTS}/{path}", headers=person.headers, **more)


def share(person: Person, channel: str, approver: Person | None = None, body: str = "", **document) -> dict:
    more = {"approver_id": approver.id} if approver else {}
    return person.say(channel, body, document_id=make(person, **document)["id"], **more)


def decide(person: Person, post: dict, decision: str, **more):
    return person.post(f"/{post['channel_id']}/posts/{post['id']}/decision", {"decision": decision, **more})


def refused(person: Person, channel: str, field: str, **body) -> str:
    """The post is turned down for ``field``, and nothing of it is kept."""
    before = len(person.see(channel))
    r = person.post(f"/{channel}/posts", body)
    assert r.status_code == 422 and [e["field"] for e in r.json()["errors"]] == [field], r.text
    assert len(person.see(channel)) == before
    assert r.json()["detail"] == r.json()["errors"][0]["message"]  # the app shows the detail
    return r.json()["detail"]


# --- sharing --------------------------------------------------------------------------------------------------


def test_sharing_puts_a_frozen_copy_in_the_post(sara, bilal, owner_db):  # noqa: F811
    channel = sara.channel()
    made = make(sara, title="Risk register for the board", note="December figures")
    post = sara.say(channel, "For Thursday", document_id=made["id"])
    assert post["document"] == {k: made[k] for k in ("kind", "title", "note", "summary", "version", "formats", "as_of")}
    assert post["approval"] is None and bilal.see(channel)[0]["document"] == post["document"]
    # The data itself is in the row, never in the JSON.
    kept = owner_db.execute("SELECT document FROM biz.agent_posts").fetchone()["document"]
    assert kept["snapshot"]["title"] == made["title"] and "snapshot" not in bilal.get(f"/{channel}/posts").text
    [logged] = audited(owner_db, "agent.document_shared")
    assert logged == {"target_type": "agent_post", "target_id": post["id"],
                      "details": {"channel_id": channel, "document_id": made["id"], "version": 1}}  # fmt: skip


def test_a_document_can_be_shared_without_a_word_or_in_a_thread(sara, bilal):  # noqa: F811
    channel = sara.channel()
    silent = share(sara, channel)
    assert silent["body"] == "" and silent["document"]["title"] == "Risk register"
    answer = sara.say(channel, document_id=make(sara, title="Second")["id"], reply_to=silent["id"])
    assert answer["reply_to"] == silent["id"] and answer["document"]["title"] == "Second"
    assert [p["document"]["title"] for p in bilal.see(channel, thread=silent["id"])] == ["Risk register", "Second"]


def test_the_copy_stays_as_it_was_shared(sara, bilal, omar):  # noqa: F811
    channel = sara.channel("board-prep", bilal)
    made = make(sara, title="As shared")
    post = sara.say(channel, document_id=made["id"])
    path = f"/{channel}/posts/{post['id']}/document"
    files = {f: bilal.get(path, format=f) for f in made["formats"]}
    mine = own(sara, "GET", f"{made['id']}/download?format=csv")
    for fmt, got in files.items():
        assert got.status_code == 200 and got.content, fmt
        assert f".{fmt}" in got.headers["content-disposition"] and got.headers["cache-control"] == "private, no-store"
    for header in ("content-type", "content-disposition", "cache-control", "x-content-type-options"):
        assert files["csv"].headers[header] == mine.headers[header]  # the same file, the same way
    assert files["csv"].content == mine.content and files["pdf"].content[:5] == b"%PDF-"

    assert own(sara, "PATCH", made["id"], json={"title": "Renamed since"}).status_code == 200
    assert own(sara, "POST", f"{made['id']}/refresh").status_code == 200
    assert own(sara, "DELETE", made["id"]).status_code == 204
    assert bilal.see(channel)[0]["document"]["title"] == "As shared" and bilal.see(channel)[0]["document"]["version"] == 1
    again = bilal.get(path, format="csv")
    assert again.status_code == 200 and again.content == files["csv"].content and "As shared" in again.headers["content-disposition"]
    # Only through the channel, and only for those on it.
    assert omar.get(path, format="csv").status_code == 404
    assert bilal.get(path, format="docx").status_code == 422 and bilal.get(path, format="exe").status_code == 422
    assert bilal.get(path).status_code == 422
    assert bilal.get(f"/{channel}/posts/{bilal.say(channel, 'No file here')['id']}/document", format="csv").status_code == 404


def test_only_your_own_documents_can_be_shared(sara, bilal, dana):  # noqa: F811
    channel = sara.channel()
    made = make(sara, title="Sara's draft")
    for person in (bilal, sara):
        r = person.post(f"/{channel}/posts", {"body": "Look", "document_id": dana.id if person is sara else made["id"]})
        assert r.status_code == 404 and "Sara's draft" not in r.text and person.see(channel) == []
    # Sharing it gives the channel the copy, not the document.
    sara.say(channel, document_id=made["id"])
    assert own(bilal, "GET", made["id"]).status_code == 404 and own(bilal, "GET", f"{made['id']}/download?format=csv").status_code == 404
    assert bilal.post(f"/{channel}/posts", {"document_id": made["id"]}).status_code == 404


def test_downloads_count_with_documents_and_are_logged(sara, bilal, monkeypatch, owner_db):  # noqa: F811
    from api.routes import agent_documents

    monkeypatch.setattr(agent_documents, "DOWNLOADS_AN_HOUR", 2)
    channel = sara.channel()
    post = share(sara, channel)
    path = f"/{channel}/posts/{post['id']}/document"
    assert bilal.get(path, format="csv").status_code == 200
    assert own(bilal, "GET", f"{make(bilal)['id']}/download?format=csv").status_code == 200
    assert bilal.get(path, format="csv").status_code == 429
    shared_one = audited(owner_db, "agent.document_downloaded")[0]
    assert shared_one == {"target_type": "agent_post", "target_id": post["id"], "details": {"channel_id": channel, "format": "csv"}}


def test_nothing_is_open_while_the_file_is_drawn(sara, bilal, monkeypatch, owner_db):  # noqa: F811
    from api.agent import render

    channel = sara.channel()
    post = share(sara, channel)
    during = []

    def draw(snapshot, fmt):
        during.append(owner_db.execute(
            "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()"
            " AND state LIKE 'idle in transaction%'").fetchone()["n"])  # fmt: skip
        return b"drawn"

    monkeypatch.setattr(render, "render", draw)
    assert bilal.get(f"/{channel}/posts/{post['id']}/document", format="pdf").content == b"drawn" and during == [0]


# --- approvals --------------------------------------------------------------------------------------------------


def test_the_approver_approves_once(sara, bilal, omar, owner_db):  # noqa: F811
    channel = sara.channel()
    post = share(sara, channel, omar, "Can you approve this?")  # an executive with view-only access
    waiting = {"approver": {"id": omar.id, "name": "omar"}, "status": "pending", "note": None, "decided_at": None}
    assert post["approval"] == {**waiting, "can_decide": False} == bilal.see(channel)[0]["approval"]
    assert omar.see(channel)[0]["approval"] == {**waiting, "can_decide": True}
    for person in (sara, bilal):  # not the person who asked, nor a colleague, nor the channel's creator
        r = decide(person, post, "approved")
        assert r.status_code == 403 and r.json()["code"] == "forbidden"
    done = decide(omar, post, "approved")
    assert done.status_code == 200, done.text
    approval = as_contract(done.json(), "AgentPost")["approval"]
    assert approval["status"] == "approved" and approval["decided_at"] and approval["can_decide"] is False
    for decision in ("approved", "returned"):
        again = decide(omar, post, decision, note="changed my mind")
        assert again.status_code == 409 and again.json()["code"] == "conflict"
    assert sara.see(channel)[0]["approval"] == approval
    [asked], [decided] = audited(owner_db, "agent.approval_asked"), audited(owner_db, "agent.approval_decided")
    assert asked["details"] == {"channel_id": channel, "approver_id": omar.id} and asked["target_id"] == post["id"]
    assert decided["details"] == {"channel_id": channel, "decision": "approved"} and decided["target_id"] == post["id"]


def test_sending_it_back_with_a_note(sara, bilal):  # noqa: F811
    channel = sara.channel()
    first, second = share(sara, channel, bilal), share(sara, channel, bilal)
    back = decide(bilal, first, "returned", note="  Page 2 needs the November figures.\n").json()["approval"]
    assert back["status"] == "returned" and back["note"] == "Page 2 needs the November figures."
    assert decide(bilal, second, "returned", note=" ").json()["approval"]["note"] is None
    third = share(sara, channel, bilal)
    for bad in ({"decision": "maybe"}, {"decision": None}, {}, {"decision": "returned", "note": "x" * 501}):
        assert bilal.post(f"/{channel}/posts/{third['id']}/decision", bad).status_code == 422
    assert bilal.see(channel)[2]["approval"]["status"] == "pending"
    plain = sara.say(channel, "Nothing to approve")
    assert decide(bilal, plain, "approved").status_code == 404


def test_who_can_be_asked(client, sara, bilal, omar, dana, owner_db):  # noqa: F811
    channel = sara.channel("board-prep", bilal)
    document = make(sara)["id"]
    assert "document" in refused(sara, channel, "/approver_id", body="Approve?", approver_id=bilal.id)
    assert "your own" in refused(sara, channel, "/approver_id", document_id=document, approver_id=sara.id)
    for stranger in (omar.id, dana.id, "00000000-0000-4000-8000-000000000000"):  # not on it, not here, nobody
        assert "can see this channel" in refused(sara, channel, "/approver_id", document_id=document, approver_id=stranger)
    # The channel's creator can be asked by someone on it.
    assert share(bilal, channel, sara)["approval"]["approver"]["name"] == "Sara Khan"
    # Someone whose account is switched off could never answer.
    owner_db.execute("UPDATE biz.users SET disabled_at = now() WHERE id = %s", (bilal.id,))
    refused(sara, channel, "/approver_id", document_id=document, approver_id=bilal.id)


def test_an_approver_who_is_taken_off_the_channel_can_no_longer_decide(client, sara, bilal, omar):  # noqa: F811
    channel = sara.channel("board-prep", bilal, omar)
    first, second = share(sara, channel, bilal), share(sara, channel, omar)
    sara.patch(f"/{channel}", {"member_ids": [omar.id]})
    assert decide(bilal, first, "approved").status_code == 404
    client.delete(f"/v1/workspaces/{sara.workspace_id}/members/{omar.id}", headers=sara.headers)
    assert decide(omar, second, "approved").status_code == 404
    # The post still says who was asked, by the name they had.
    assert [(p["approval"]["approver"]["name"], p["approval"]["status"]) for p in sara.see(channel)] == [
        ("Bilal Ahmed", "pending"), ("omar", "pending")]  # fmt: skip


def test_two_clicks_at_the_same_moment_make_one_decision(sara, bilal, owner_db):  # noqa: F811
    channel = sara.channel()
    post = share(sara, channel, bilal)
    waiting = ("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
               " AND query LIKE 'UPDATE biz.agent_approvals%'")  # fmt: skip
    with ThreadPoolExecutor(2) as pool:
        with owner_db.transaction():  # hold the row until both clicks are waiting for it
            owner_db.execute("SELECT 1 FROM biz.agent_approvals FOR UPDATE")
            clicks = [pool.submit(decide, bilal, post, d) for d in ("approved", "returned")]
            until = time.monotonic() + 15
            while (both := owner_db.execute(waiting).fetchone()["n"]) < 2 and time.monotonic() < until:
                time.sleep(0.05)
                owner_db.execute("SELECT pg_stat_clear_snapshot()")  # a transaction sees the activity list only once
        answers = [c.result(timeout=20) for c in clicks]
    assert both == 2 and sorted(a.status_code for a in answers) == [200, 409]
    [won] = [a.json()["approval"]["status"] for a in answers if a.status_code == 200]
    assert sara.see(channel)[0]["approval"]["status"] == won
    assert [d["details"]["decision"] for d in audited(owner_db, "agent.approval_decided")] == [won]
