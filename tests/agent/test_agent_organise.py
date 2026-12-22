"""Folders, branches, export and share: the person's own chats only, and nothing twice."""

from __future__ import annotations

from agent_world import *  # noqa: F401,F403
from agent_world import ask, calls, matches, say, sol
from apiservice_fixtures import *  # noqa: F401,F403
from apiservice_helpers import hdr


def chat(client, fake_http, who, text="Why is Taiwan high?", chat_id=None, *steps):
    sol(client, fake_http, *(steps or (say("It is **held** by shipping.\n---\nWant a deck?"),)))
    r = ask(client, who, text, chat_id)
    assert r.status_code == 201, r.text
    return r.json()


def detail(client, who, chat_id):
    r = client.get(f"/v1/assistant/chats/{chat_id}", headers=hdr(who))
    assert r.status_code == 200, r.text
    matches("AssistantChatDetail", r.json())
    return r.json()


def test_folders_belong_to_one_person_and_deleting_keeps_the_chats(client, team, fake_http):
    me, other = team["sana"], team["bilal"]
    cid = chat(client, fake_http, me)["chat_id"]
    first = client.post("/v1/agent/folders", headers=hdr(me), json={"name": " Red Sea  crisis "}).json()
    again = client.post("/v1/agent/folders", headers=hdr(me), json={"name": "red sea crisis"}).json()
    assert first["name"] == "Red Sea crisis" and again["id"] == first["id"]
    fid = first["id"]
    moved = client.patch(f"/v1/assistant/chats/{cid}", headers=hdr(me), json={"folder_id": fid})
    assert moved.json()["folder_id"] == fid
    assert [c["id"] for c in client.get("/v1/assistant/chats", headers=hdr(me), params={"folder_id": fid}).json()["items"]] == [cid]
    # a colleague sees neither, cannot rename, delete or use it
    assert client.get("/v1/agent/folders", headers=hdr(other)).json()["items"] == []
    assert client.patch(f"/v1/agent/folders/{fid}", headers=hdr(other), json={"name": "x"}).status_code == 404
    assert client.delete(f"/v1/agent/folders/{fid}", headers=hdr(other)).status_code == 404
    theirs = chat(client, fake_http, other)["chat_id"]
    assert client.patch(f"/v1/assistant/chats/{theirs}", headers=hdr(other), json={"folder_id": fid}).status_code == 404
    assert client.delete(f"/v1/agent/folders/{fid}", headers=hdr(me)).status_code == 204
    assert client.delete(f"/v1/agent/folders/{fid}", headers=hdr(me)).status_code == 404
    assert detail(client, me, cid)["folder_id"] is None


def test_a_branch_copies_up_to_there_and_a_change_waits_in_one_place(client, team, fake_http, owner_db):
    me = team["sana"]
    note = client.post("/v1/agent/files", headers=hdr(me), params={"file_name": "terms.txt"}, content=b"Payment in 45 days.").json()
    sol(client, fake_http, calls(("propose_risk_status", {"risk": "Trade policy in Taiwan", "status": "acknowledged"})), say("Ready."))
    first = ask(client, me, "Acknowledge trade policy", file_ids=[note["id"]]).json()
    cid = first["chat_id"]
    chat(client, fake_http, me, "And then?", cid)
    made = client.post(f"/v1/agent/chats/{cid}/branch", headers=hdr(me), json={"message_id": first["assistant_message"]["id"]})
    assert made.status_code == 201, made.text
    matches("AssistantChat", made.json())
    copy = detail(client, me, made.json()["id"])
    assert copy["title"].endswith(", branch") and copy["branched_from"]["id"] == cid and len(copy["messages"]) == 2
    assert [f["name"] for f in copy["files"]] == ["terms.txt"] and copy["files"][0]["id"] != note["id"]
    assert copy["messages"][0]["files"][0]["id"] == copy["files"][0]["id"]
    [card] = copy["messages"][1]["cards"]
    assert card["state"] == "elsewhere"
    # confirming the copy does nothing; the original still waits
    client.post(f"/v1/assistant/messages/{copy['messages'][1]['id']}/proposals/0", headers=hdr(me), json={"decision": "confirm"})
    assert owner_db.execute("SELECT count(*) AS n FROM biz.risks WHERE status = 'acknowledged'").fetchone()["n"] == 0
    original = detail(client, me, cid)
    assert len(original["messages"]) == 4 and original["messages"][1]["cards"][0]["state"] == "proposed"
    assert client.post(f"/v1/agent/chats/{cid}/branch", headers=hdr(team["bilal"]), json={}).status_code == 404
    assert client.delete(f"/v1/assistant/chats/{cid}", headers=hdr(me)).status_code == 204
    assert detail(client, me, made.json()["id"])["branched_from"] is None


def test_export_of_a_long_chat_and_only_ones_own(client, team, fake_http, owner_db):
    me = team["sana"]
    cid = chat(client, fake_http, me)["chat_id"]
    owner_db.execute("INSERT INTO biz.chat_messages (workspace_id, chat_id, role, text) SELECT workspace_id, id, 'user',"
                     " repeat('A long line about 台湾 and supply. ', 100) || n FROM biz.chats, generate_series(1, 300) n WHERE id = %s", (cid,))  # fmt: skip
    for fmt, start in (("pdf", b"%PDF"), ("docx", b"PK"), ("txt", b"Why is Taiwan")):
        r = client.get(f"/v1/agent/chats/{cid}/export", headers=hdr(me), params={"format": fmt, "timezone": "Asia/Karachi"})
        assert r.status_code == 200 and r.content.startswith(start) and "attachment" in r.headers["content-disposition"], fmt
    text = r.content.decode()
    assert "Sana Malik" in text and "It is held by shipping." in text and "**" not in text and "---" not in text
    assert "300" in text
    assert client.get(f"/v1/agent/chats/{cid}/export", headers=hdr(team["bilal"]), params={"format": "txt"}).status_code == 404
    assert client.get(f"/v1/agent/chats/{cid}/export", headers=hdr(me), params={"format": "txt", "timezone": "x/y"}).status_code == 422
    assert client.get(f"/v1/agent/chats/{cid}/export", headers=hdr(me), params={"format": "exe"}).status_code == 422


def test_sharing_by_asking_waits_for_the_click_and_freezes_the_copy(client, team, fake_http):
    me = team["sana"]
    made = client.post("/v1/agent/channels", headers=hdr(me), json={"name": "supply", "visibility": "workspace"})
    assert made.status_code == 201, made.text
    channel = made.json()["id"]
    cid = chat(client, fake_http, me)["chat_id"]
    turn = chat(client, fake_http, me, "Share this chat to supply", cid,
                calls(("this_chat", {"action": "share", "channel": "supply"})), say("Ready."))  # fmt: skip
    [card] = turn["assistant_message"]["cards"]
    assert card["action"] == "chat_share" and "Bilal Khan" in card["detail"]
    posts = lambda: client.get(f"/v1/agent/channels/{channel}/posts", headers=hdr(team["bilal"])).json()["items"]
    assert posts() == []
    url = f"/v1/assistant/messages/{turn['assistant_message']['id']}/proposals/0"
    for _ in range(2):
        assert client.post(url, headers=hdr(me), json={"decision": "confirm"}).status_code == 200
    [post] = posts()
    matches("AgentPost", post)
    [shared] = post["cards"]
    assert shared["kind"] == "conversation" and [m["text"] for m in shared["messages"]] == ["Why is Taiwan high?", "It is held by shipping.\nWant a deck?"]
    # what is said afterwards is not in the copy, and a colleague's chat cannot be shared
    r = client.post(f"/v1/agent/chats/{cid}/share", headers=hdr(team["bilal"]), json={"channel_id": channel})
    assert r.status_code == 404
    one = client.post(f"/v1/agent/chats/{cid}/share", headers=hdr(me),
                      json={"channel_id": channel, "message_id": turn["assistant_message"]["id"]})  # fmt: skip
    assert one.status_code == 201 and len(posts()[-1]["cards"][0]["messages"]) == 2


def test_by_asking_folder_branch_export_and_search(client, team, fake_http):
    me = team["sana"]
    cid = chat(client, fake_http, me)["chat_id"]
    for args, text in (({"action": "folder", "folder": "Red Sea"}, "Put this in Red Sea"),
                       ({"action": "branch", "question": "And if Hormuz closes too?"}, "Branch this and assume Hormuz closes too"),
                       ({"action": "export", "format": "docx"}, "Export this as Word")):  # fmt: skip
        turn = chat(client, fake_http, me, text, cid, calls(("this_chat", args)), say("Done."))
        [card] = turn["assistant_message"]["cards"]
        assert card["kind"] == "open"
        if args["action"] == "branch":
            assert card["ask"] == "And if Hormuz closes too?"
        if args["action"] == "export":
            assert card["link"]["to"] == f"/agent?chat={cid}&export=docx"
    assert client.get("/v1/agent/folders", headers=hdr(me)).json()["items"][0]["chats"] == 2  # and the branch
    found = client.get("/v1/assistant/chats", headers=hdr(me), params={"q": "by shipping"}).json()
    assert all("by shipping" in c["match"]["snippet"] for c in found["items"]) and found["items"]
