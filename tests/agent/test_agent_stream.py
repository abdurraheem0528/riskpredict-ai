"""The stream of a turn: real steps, then the saved turn or a problem; saved even if the reader leaves."""

from __future__ import annotations

import asyncio
import json
import time

import httpx
import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import *  # noqa: E402,F403
from agent_world import calls, matches, say, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr  # noqa: E402

URL = "/v1/assistant/messages/stream"


def stream(client, me, text: str, **more) -> tuple[httpx.Response, list[dict]]:
    with client.stream("POST", URL, headers=hdr(me), json={"text": text, "timezone": "Asia/Karachi", **more}) as r:
        lines = [json.loads(line) for line in r.iter_lines() if line.strip()]
    for line in lines:
        matches("AssistantStreamLine", line)
    return r, lines


def test_steps_name_what_really_runs_then_the_saved_turn(client, team, fake_http):
    me = team["sana"]
    sol(client, fake_http, calls(("list_risks", {}), ("make_document", {"kind": "board_deck"})), say("Your board deck is in Documents."))
    r, lines = stream(client, me, "Check my risks and make a board deck")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/x-ndjson")
    assert r.headers["cache-control"] == "no-store" and r.headers["x-accel-buffering"] == "no"
    steps = [(x["step"], x["label"]) for x in lines if x["type"] == "step"]
    assert steps == [("thinking", "Thinking"), ("list_risks", "Checking your open risks"),
                     ("make_document", "Making the board deck"), ("thinking", "Reading the results")]  # fmt: skip
    turn = lines[-1]["turn"]
    assert [x["type"] for x in lines].count("done") == 1 and lines[-1]["type"] == "done"
    assert [c["kind"] for c in turn["assistant_message"]["cards"]] == ["risks", "document"]
    chat = client.get(f"/v1/assistant/chats/{turn['chat_id']}", headers=hdr(me)).json()
    assert [m["id"] for m in chat["messages"]] == [turn["user_message"]["id"], turn["assistant_message"]["id"]]


def test_the_plain_endpoints_checks_come_before_the_stream(client, team, fake_http, monkeypatch):
    from api.routes import assistant

    me = team["sana"]
    sol(client, fake_http)
    for body, status in (({"text": " "}, 422), ({"text": "Hi", "chat_id": "00000000-0000-0000-0000-000000000000"}, 404),
                         ({"text": "Hi", "file_ids": ["00000000-0000-0000-0000-000000000000"]}, 422)):  # fmt: skip
        r = client.post(URL, headers=hdr(me), json=body)
        assert r.status_code == status and r.headers["content-type"] == "application/problem+json"
    monkeypatch.setattr(assistant, "USER_PER_MINUTE", 1)  # more than one was sent above
    r = client.post(URL, headers=hdr(me), json={"text": "Hi"})
    assert r.status_code == 429 and int(r.headers["retry-after"]) > 0


def test_a_model_that_is_down_ends_the_stream_with_the_problem(client, team, fake_http):
    me = team["sana"]
    sol(client, fake_http, lambda body: httpx.Response(503, json={}))  # and Groq has no route here: down too
    r, lines = stream(client, me, "What is new?")
    assert r.status_code == 200 and lines[-1]["type"] == "error"
    assert lines[-1]["problem"]["code"] == "assistant_unavailable" and "dashboard still works" in lines[-1]["problem"]["detail"]
    assert client.get("/v1/assistant/chats", headers=hdr(me)).json()["items"] == []


def test_an_unexpected_failure_is_a_plain_problem_without_its_text(client, team, fake_http, monkeypatch, caplog):
    from api.routes import assistant

    def broken(*args, **kwargs):
        raise ValueError("a secret detail")

    sol(client, fake_http)
    monkeypatch.setattr(assistant, "answer", broken)
    _, lines = stream(client, team["sana"], "What is new?")
    assert lines == [{"type": "error", "problem": lines[-1]["problem"]}] and lines[-1]["problem"]["status"] == 500
    assert "secret detail" not in json.dumps(lines) and "secret detail" not in caplog.text


def test_a_blank_line_keeps_a_slow_turn_alive(client, team, fake_http, monkeypatch):
    from api.routes import assistant

    monkeypatch.setattr(assistant, "KEEP_ALIVE_SECONDS", 0.05)

    def slow(body):
        time.sleep(0.4)
        return {"content": "Nothing new."}

    sol(client, fake_http, slow)
    with client.stream("POST", URL, headers=hdr(team["sana"]), json={"text": "What is new?"}) as r:
        raw = "".join(r.iter_text())
    assert raw.count("\n\n") >= 3 and json.loads(raw.strip().splitlines()[-1])["type"] == "done"


def test_the_turn_is_saved_when_the_reader_leaves(client, team, fake_http, owner_db):
    """The connection closes after the first line, while the model is still working."""
    me, gone, sent = team["sana"], asyncio.Event(), []

    def slow(body):
        time.sleep(0.5)
        return {"content": "Nothing new."}

    sol(client, fake_http, slow)
    body = json.dumps({"text": "What is new?"}).encode()
    headers = {**hdr(me), "content-type": "application/json", "host": "api.example.test"}
    scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1", "method": "POST",
             "scheme": "https", "path": URL, "raw_path": URL.encode(), "query_string": b"", "root_path": "",
             "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()], "client": ("127.0.0.1", 1),
             "server": ("api.example.test", 443)}  # fmt: skip
    requests = [{"type": "http.request", "body": body, "more_body": False}]

    async def receive():
        if requests:
            return requests.pop(0)
        await gone.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)
        if message["type"] == "http.response.body" and message.get("body"):
            gone.set()

    asyncio.run(client.app(scope, receive, send))
    # The request ended only after the turn was saved, so a serverless instance is not paused in the middle of it.
    rows = owner_db.execute("SELECT role, text FROM biz.chat_messages ORDER BY created_at").fetchall()
    assert [r["text"] for r in rows] == ["What is new?", "Nothing new."]
    assert not any(b'"done"' in m.get("body", b"") for m in sent)  # and the reader had indeed left


def test_a_waiting_turn_holds_no_database_connection(client, team, fake_http):
    """Two connections per instance: a turn that waits for the model must not keep one."""
    busy = []

    def looking(body):
        stats = client.rp.db._pool.get_stats()
        busy.append(stats["pool_size"] - stats["pool_available"])
        return {"content": "Nothing new."}

    sol(client, fake_http, looking)
    stream(client, team["sana"], "What is new?")
    assert busy == [0]
