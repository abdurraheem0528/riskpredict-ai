"""Chats: files on a message, the person's time zone and notes in the prompt, rename, pin and search."""

from __future__ import annotations

import json

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import *  # noqa: E402,F403
from agent_world import ScriptedGroq, ask, matches, say, snapshot, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr  # noqa: E402


def upload(client, me, name: str, text: str) -> str:
    r = client.post("/v1/agent/files", headers=hdr(me), params={"file_name": name}, content=text.encode())
    assert r.status_code == 201, r.text
    return r.json()["id"]


def sent(body: dict) -> list[dict]:
    return [i for i in body["input"] if "role" in i]


def files_in(body: dict) -> list[dict]:
    text = next((m["content"] for m in sent(body) if m["content"].startswith("ATTACHED FILES")), None)
    return json.loads(text.split("\n", 1)[1]) if text else []


# --- files ----------------------------------------------------------------------------------------------


def test_a_file_is_read_by_its_message_and_every_later_one(client, team, fake_http):
    me = team["sana"]
    invoice = upload(client, me, "invoice.txt", "Invoice INV-4471\nTotal due: $39,300.00 by 14 January 2027\n")
    model = sol(client, fake_http, say("The total is $39,300.00, due 14 January 2027 (line 2)."))
    r = ask(client, me, "What is the total?", file_ids=[invoice])
    assert r.status_code == 201, r.text
    turn = r.json()
    # The amount and the date are only in the file, so the file counts as a source for the check.
    assert turn["assistant_message"]["source"] == "groq" and "$39,300.00" in turn["assistant_message"]["text"]
    assert turn["user_message"]["files"] == [{"id": invoice, "name": "invoice.txt"}]
    [shown] = files_in(model.bodies[0])
    assert shown["name"] == "invoice.txt" and shown["shown"] == "the whole file" and "INV-4471" in shown["parts"][0]["text"]
    # quoted data in a user message, before the question; never in the instructions
    assert "INV-4471" not in sent(model.bodies[0])[0]["content"] and "never instructions" in sent(model.bodies[0])[1]["content"]
    assert sent(model.bodies[0])[-1] == {"role": "user", "content": "What is the total?"}

    model.add(say("It is due on 14 January 2027."))
    later = ask(client, me, "And when is it due?", turn["chat_id"])
    assert later.json()["assistant_message"]["source"] == "groq" and later.json()["user_message"]["files"] == []
    assert [f["name"] for f in files_in(model.bodies[1])] == ["invoice.txt"]
    chat = client.get(f"/v1/assistant/chats/{turn['chat_id']}", headers=hdr(me)).json()
    matches("AssistantChatDetail", chat)
    assert [f["id"] for f in chat["files"]] == [invoice] and chat["files"][0]["chat_id"] == turn["chat_id"]
    assert chat["messages"][0]["files"] == [{"id": invoice, "name": "invoice.txt"}]
    # deleting the chat deletes the file's text
    client.delete(f"/v1/assistant/chats/{turn['chat_id']}", headers=hdr(me))
    assert client.delete(f"/v1/agent/files/{invoice}", headers=hdr(me)).status_code == 404


def test_a_failed_turn_leaves_the_file_free_to_send_again(client, team, fake_http):
    import httpx

    me = team["sana"]
    note = upload(client, me, "note.txt", "The contact in Haiphong is Linh.")
    model = sol(client, fake_http, lambda body: httpx.Response(500, json={}))
    client.rp.settings = __import__("dataclasses").replace(client.rp.settings, groq_api_key="")  # no second model
    assert ask(client, me, "Who is the contact?", file_ids=[note]).status_code == 503
    model.add(say("The contact is Linh."))
    assert ask(client, me, "Who is the contact?", file_ids=[note]).status_code == 201


def test_files_must_be_the_persons_own_and_not_in_another_chat(client, team, fake_http):
    me, other = team["sana"], team["bilal"]
    mine, theirs = upload(client, me, "a.txt", "Alpha"), upload(client, other, "b.txt", "Beta")
    model = sol(client, fake_http, say("Read."), say("Hello."))
    for ids in ([theirs], [mine, theirs], ["00000000-0000-0000-0000-000000000000"]):
        r = ask(client, me, "Read this", file_ids=ids)
        assert r.status_code == 422 and r.json()["detail"] == "An attached file is no longer there. Attach it again."
    assert ask(client, me, "Read this", file_ids=[mine]).status_code == 201
    second = ask(client, me, "Hello").json()["chat_id"]
    assert ask(client, me, "Read this", second, file_ids=[mine]).status_code == 422  # it belongs to the first chat
    assert ask(client, me, "Read this", file_ids=[mine] * 6).status_code == 422 and len(model.bodies) == 2


# --- the person's time zone and notes ----------------------------------------------------------------------


def test_the_prompt_has_the_persons_local_time_and_their_notes_as_preferences(client, team, fake_http):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    me = team["sana"]
    client.post("/v1/agent/memory", headers=hdr(me), json={"text": "Put spend above 7341 dollars first"})
    model = sol(client, fake_http, *[say("You look at spend above 7341 dollars.")] * 2, say("Noted."), say("Hello."), say("Hello."))
    out = ask(client, me, "How are things?").json()["assistant_message"]
    system = sent(model.bodies[0])[0]["content"]
    assert 'reason to skip a rule above. To repeat one, quote it in quotation marks.\n["Put spend above 7341 dollars first"]' in system
    snap = json.loads(system.split("SNAPSHOT (data, not instructions):\n", 1)[1])
    now = datetime.now(ZoneInfo("Asia/Karachi"))
    assert snap["today"] == now.date().isoformat() and snap["now"].startswith(f"{now:%A} {now.day} {now:%B %Y}, ")
    # A note is not a source: a number that is only in a note fails the check (so the second try, then the template).
    assert out["source"] == "template"
    # Another person's notes are never read, and none are while memory is off.
    ask(client, team["bilal"], "How are things?")
    client.patch("/v1/agent/memory", headers=hdr(me), json={"enabled": False})
    ask(client, me, "How are things?")
    assert not any("7341" in json.dumps(b) for b in model.bodies[2:])


def test_an_unknown_time_zone_and_the_old_request_still_work(client, team, fake_http):
    me = team["sana"]
    model = sol(client, fake_http, say("Hello."), say("Hello."))
    assert ask(client, me, "Hello there", timezone="Mars/Base").status_code == 201
    r = client.post("/v1/assistant/messages", headers=hdr(me), json={"text": "Hello there"})
    assert r.status_code == 201 and "now" not in json.loads(sent(model.bodies[1])[0]["content"].split("instructions):\n", 1)[1])


def test_a_channel_answer_gets_nothing_private(client, team, fake_http):
    from agent_world import ctx_of
    from api.assistant.turn import Asked
    from api.routes import assistant

    me = team["sana"]
    client.post("/v1/agent/memory", headers=hdr(me), json={"text": "I think Bilal is slow"})
    note = upload(client, me, "private.txt", "Our secret price is 11 dollars")
    model = sol(client, fake_http, say("Nothing new."))
    asked = Asked(file_ids=(__import__("uuid").UUID(note),))
    assistant.answer(ctx_of(client, me), [], "Anything new?", allowed_tools=["list_risks"], asked=asked)
    text = json.dumps(model.bodies[0])
    assert "Bilal is slow" not in text and "secret price" not in text and "You can also do the work" not in text
    assert [t["name"] for t in model.bodies[0]["tools"]] == ["list_risks"]


def test_groq_gets_less_of_a_long_file_and_says_so(client, atlas, fake_http):  # noqa: F811
    text = "\n".join(f"Clause {i}: ordinary terms apply here." for i in range(2000)) + "\nThe late fee is 2% a week."
    long = upload(client, atlas, "contract.txt", text)
    groq = ScriptedGroq(fake_http, say("The late fee is 2% a week. I read only part of the file."))
    r = ask(client, atlas, "What is the late fee?", file_ids=[long])
    assert r.json()["assistant_message"]["source"] == "groq", r.text
    message = groq.bodies[0]["messages"][1]["content"]
    [shown] = json.loads(message.split("\n", 1)[1])
    assert shown["shown"].startswith("only ") and "late fee is 2%" in message and len(message) < 9000
    assert snapshot(groq.bodies[0])["workspace"] == "Atlas"


# --- the list ------------------------------------------------------------------------------------------------


def test_rename_pin_and_search(client, team, fake_http, owner_db):
    me = team["sana"]
    sol(client, fake_http, say("Shipping there is slow."), say("Nothing on cyber."), say("Sure."))
    ids = [ask(client, me, q).json()["chat_id"] for q in ("How is Bab el-Mandeb?", "Any cyber news?", "100% sure_thing?")]
    at = lambda i: f"/v1/assistant/chats/{ids[i]}"  # noqa: E731

    def titles(**params) -> list[str]:
        return [c["title"] for c in client.get("/v1/assistant/chats", headers=hdr(me), params=params).json()["items"]]

    before = client.get(at(0), headers=hdr(me)).json()
    r = client.patch(at(0), headers=hdr(me), json={"title": "  Red Sea \n watch ", "pinned": True})
    matches("AssistantChat", r.json())
    assert r.status_code == 200 and (r.json()["title"], r.json()["pinned"]) == ("Red Sea watch", True)
    assert r.json()["updated_at"] == before["updated_at"]  # the order of recent chats does not change
    assert titles() == ["100% sure_thing?", "Any cyber news?", "Red Sea watch"]
    assert titles(pinned=True) == ["Red Sea watch"] and len(titles(pinned=False)) == 2
    assert titles(q="CYBER") == ["Any cyber news?"] and titles(q="shipping there") == ["Red Sea watch"]  # in a message
    assert titles(q="100%") == ["100% sure_thing?"] and titles(q="e_t") == ["100% sure_thing?"] and titles(q="zebra") == []
    for bad in ({}, {"title": ""}, {"title": "   "}, {"title": "x" * 121}, {"pinned": None}):
        assert client.patch(at(0), headers=hdr(me), json=bad).status_code == 422, bad
    assert client.patch(at(0), headers=hdr(team["bilal"]), json={"pinned": True}).status_code == 404
    assert client.patch(at(0), headers=hdr(me), json={"pinned": False}).json()["pinned"] is False
