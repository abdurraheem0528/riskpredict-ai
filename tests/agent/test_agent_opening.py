"""What the Agent says when it is opened, the chat that answers it, and how a reply is written down."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

pytest.importorskip("fastapi")

from agent_tasks_world import join, matches, set_score  # noqa: E402
from agent_world import ask, say, sol  # noqa: E402
from api.assistant import links  # noqa: E402
from api.assistant.plain import BETWEEN, bare, plain  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F403
from apiservice_helpers import hdr, sign_up  # noqa: E402
from assistant_world import add_atlas, add_feed_rows, score  # noqa: E402


def test_a_reply_keeps_short_labels_and_the_line_between_messages():
    said = "## Today\n* **Taiwan Strait:** 37 (Low)\n* **" + "x" * 120 + "**\n\n---\n\nWant me to *ask* Bilal?**"
    rich = plain(said, rich=True)
    assert rich == "Today\n- **Taiwan Strait:** 37 (Low)\n- " + "x" * 120 + BETWEEN + "Want me to ask Bilal?"
    assert bare(rich) == "Today\n- Taiwan Strait: 37 (Low)\n- " + "x" * 120 + "\nWant me to ask Bilal?"
    # Elsewhere (the briefing) nothing of it shows.
    assert plain(said) == "Today\n- Taiwan Strait: 37 (Low)\n- " + "x" * 120 + "\n\nWant me to ask Bilal?"


def test_names_become_links_once_and_as_written():
    named = [("Shipping through the Taiwan Strait", {"to": "/risks/1", "kind": "risk", "level": "low"}),
             ("Taiwan Strait", {"to": "/risks/1", "kind": "risk", "level": "low"}),
             ("Board risk update", {"to": "/agent?view=documents&id=2", "kind": "document"}), ("abc", {"to": "/x", "kind": "page"})]  # fmt: skip
    text = "Your deck, Board risk update, leads with shipping through the Taiwan Strait. The Taiwan Strait is at 37. abc"
    found = links.match(text, named)
    assert [(x["text"], x["to"]) for x in found] == [("Board risk update", "/agent?view=documents&id=2"),
                                                     ("shipping through the Taiwan Strait", "/risks/1")]  # fmt: skip
    assert links.match("Sanctionsboard risk updates", named) == []  # only whole words


def opened(client, me, **params) -> dict:
    r = client.get("/v1/agent/home", headers=hdr(me), params={"timezone": "Asia/Karachi", **params})
    assert r.status_code == 200, r.text
    matches("AgentHome", r.json())
    return r.json()["opening"]


def test_the_opening_says_only_what_is_there(client, owner_db, settings):
    me = sign_up(client, workspace="Atlas")
    owner_db.execute("UPDATE biz.users SET display_name = 'Sana Malik' WHERE id = %s", (me["user"]["id"],))
    # An empty company: no numbers, one clear step.
    empty = opened(client, me)
    assert ", Sana. I watch the world" in empty["messages"][0] and empty["replies"] == [] and len(empty["messages"]) == 2

    ids = add_atlas(owner_db, me["workspace_id"])
    add_feed_rows(owner_db)
    score(settings)
    first = opened(client, me)
    assert "touch" in first["messages"][0] and "The highest is" in first["messages"][0]
    assert first["links"] and first["links"][0]["kind"] == "risk" and first["links"][0]["text"] in first["messages"][0]
    assert first["messages"][-1].endswith("?") and 1 <= len(first["replies"]) <= 3

    # Three hours later one supplier's risks went up: said with before and after, and the way to it.
    db = owner_db
    db.execute("SET session_replication_role = replica")
    db.execute("UPDATE biz.risk_history SET recorded_at = now() - interval '2 days'")
    db.execute("SET session_replication_role = DEFAULT")
    db.execute("UPDATE biz.risks SET first_seen_at = now() - interval '2 days'")
    set_score(db, ids["Formosa Microcircuits"], 93)
    db.execute("UPDATE biz.agent_prefs SET seen_at = now() - interval '3 hours' WHERE user_id = %s", (me["user"]["id"],))
    back = opened(client, me)
    assert "While you were away," in back["messages"][0] and "93 (Critical)" in back["messages"][0]
    assert back["messages"][-1] == "Want me to walk you through it?" and back["replies"][0].startswith("Walk me through")

    # A quiet spell says so: the scores recorded back then are today's.
    db.execute("SET session_replication_role = replica")
    db.execute("UPDATE biz.risk_history h SET likelihood = r.likelihood, impact = r.impact FROM biz.risks r WHERE r.id = h.risk_id")
    db.execute("SET session_replication_role = DEFAULT")
    db.execute("UPDATE biz.agent_prefs SET seen_at = %s WHERE user_id = %s",
               (datetime.now(timezone.utc) - timedelta(minutes=31), me["user"]["id"]))  # fmt: skip
    assert "Nothing has changed" in opened(client, me)["messages"][0]


def test_a_new_chat_can_begin_with_the_opening(client, owner_db, settings, fake_http):
    me = sign_up(client, workspace="Atlas")
    add_atlas(owner_db, me["workspace_id"])
    add_feed_rows(owner_db)
    score(settings)
    said = opened(client, me)
    model = sol(client, fake_http, say("It is fine for now."), say("Fine."))
    turn = ask(client, me, "Yes", opening=True).json()
    chat = client.get(f"/v1/assistant/chats/{turn['chat_id']}", headers=hdr(me)).json()
    assert [m["role"] for m in chat["messages"]] == ["assistant", "user", "assistant"]
    assert chat["messages"][0]["text"] == BETWEEN.join(said["messages"]) and chat["messages"][0]["links"] == said["links"]
    # The model was shown it, so "yes" has a meaning; someone who never opened the Agent has nothing to begin with.
    assert any(said["messages"][-1] in str(i.get("content")) for i in model.bodies[0]["input"])
    other = join(client, owner_db, me)
    turn = ask(client, other, "Yes", opening=True).json()
    assert len(client.get(f"/v1/assistant/chats/{turn['chat_id']}", headers=hdr(other)).json()["messages"]) == 2
