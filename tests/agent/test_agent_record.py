"""What the Agent did, kept for its person (api/agent/activity.py), how much it may do by itself (autonomy.py), and the
chats it begins (api/assistant/saving.py)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import *  # noqa: E402,F403
from agent_tasks_world import matches  # noqa: E402
from agent_world import ask, calls, ctx_of, say, sol  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from apiservice_helpers import hdr  # noqa: E402

from api.agent import activity, autonomy  # noqa: E402
from api.assistant import saving  # noqa: E402


def test_an_activity_row_is_its_persons_and_ends_as_decided(client, team):  # noqa: F405,F811
    me, other = ctx_of(client, team["sana"]), ctx_of(client, team["bilal"])
    with me.tx() as conn:
        chat = saving.begin(conn, me, "Something new", "A port closed.\n---\nWant me to look into it?")
        said = conn.execute("SELECT id FROM biz.chat_messages WHERE chat_id = %s", (chat,)).fetchone()["id"]
        activity.record(conn, me, source="chat", request="  Give the  team tasks " + "x" * 400, looked_at=["Open risks", "Open risks", ""],
                        outcome="waiting", chat_id=chat, message_id=said)  # fmt: skip
        activity.decided(conn, said, changed="Added a task for Bilal", by="Sana Malik", outcome="done")
        row = conn.execute("SELECT * FROM biz.agent_activity").fetchone()
        assert (row["looked_at"], row["changed"], row["outcome"], row["approved_by"]) == (
            ["Open risks"], ["Added a task for Bilal"], "done", "Sana Malik")  # fmt: skip
        assert len(row["request"]) == 300 and row["request"].startswith("Give the team tasks")
    listed = client.get("/v1/assistant/chats", headers=hdr(team["sana"])).json()["items"]
    assert [(c["title"], c["unread"]) for c in listed] == [("Something new", True)]
    assert client.get(f"/v1/assistant/chats/{chat}", headers=hdr(team["sana"])).json()["unread"] is False  # opening it is reading it
    with other.tx() as conn:
        assert conn.execute("SELECT count(*) AS n FROM biz.agent_activity").fetchone()["n"] == 0


def test_how_much_it_may_do(client, team):  # noqa: F405,F811
    me = ctx_of(client, team["sana"])
    with me.tx() as conn:
        assert autonomy.mode(conn) == "assist"
        assert autonomy.set_mode(conn, me, "auto") == "auto" and autonomy.mode(conn) == "auto"
        with pytest.raises(ValueError):
            autonomy.set_mode(conn, me, "everything")
    with ctx_of(client, team["bilal"]).tx() as conn:
        assert autonomy.mode(conn) == "assist"


def test_each_question_is_recorded_in_words_and_completed_by_the_click(client, team, fake_http, owner_db):  # noqa: F405,F811
    me = team["sana"]
    sol(client, fake_http, calls(("list_risks", {}), ("make_document", {"kind": "board_deck"}),
                                 ("propose_tasks", {"tasks": [{"risk": "Taiwan", "title": "Call Formosa"}]})), say("Ready."))  # fmt: skip
    reply = ask(client, me, "Plan it").json()["assistant_message"]
    assert reply["trace"] == ["Open risks", "The team's open tasks"]
    listed = client.get("/v1/agent/activity", headers=hdr(me)).json()
    matches("AgentActivity", listed["items"][0])
    [row] = listed["items"]
    assert (row["request"], row["outcome"], row["approved_by"], listed["next_cursor"]) == ("Plan it", "waiting", None, None)
    assert row["changed"][0].startswith("Made the board deck “") and row["link"]["to"].startswith("/agent?chat=")
    index = next(i for i, c in enumerate(reply["cards"]) if c["kind"] == "proposal")
    r = client.post(f"/v1/assistant/messages/{reply['id']}/proposals/{index}", headers=hdr(me), json={"decision": "confirm"})
    assert r.status_code == 200
    [row] = client.get("/v1/agent/activity", headers=hdr(me)).json()["items"]
    assert (row["outcome"], row["approved_by"], row["changed"][-1]) == ("done", "Sana Malik", "Added 1 task: Call Formosa")
    # A dismissed one ends as declined, and the next page holds the older one. Nobody else sees either.
    sol(client, fake_http, calls(("propose_risk_status", {"risk": "Taiwan", "status": "acknowledged"})), say("Ready."))
    second = ask(client, me, "Acknowledge Taiwan").json()["assistant_message"]
    client.post(f"/v1/assistant/messages/{second['id']}/proposals/0", headers=hdr(me), json={"decision": "dismiss"})
    first = client.get("/v1/agent/activity", headers=hdr(me), params={"limit": 1}).json()
    assert (first["items"][0]["outcome"], first["items"][0]["approved_by"]) == ("declined", None) and first["next_cursor"]
    older = client.get("/v1/agent/activity", headers=hdr(me), params={"limit": 1, "cursor": first["next_cursor"]}).json()
    assert older["items"][0]["request"] == "Plan it" and older["next_cursor"] is None
    assert client.get("/v1/agent/activity", headers=hdr(team["bilal"])).json()["items"] == []
