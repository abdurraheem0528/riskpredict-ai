"""What the Agent did, kept for its person (api/agent/activity.py), how much it may do by itself (autonomy.py), and the
chats it begins (api/assistant/saving.py)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_world import *  # noqa: E402,F403
from agent_world import ctx_of  # noqa: E402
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
