"""It comes to you (api/agent/notices.py): new and risen risks begin a conversation, once, as the person chose."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("engine")

from agent_tasks_world import matches, person  # noqa: E402
from agent_world import *  # noqa: E402,F403
from apiservice_fixtures import *  # noqa: E402,F401,F403
from apiservice_helpers import hdr  # noqa: E402

from api.agent import notices  # noqa: E402

NOON = datetime(2026, 12, 22, 12, 0, tzinfo=UTC)


def tell(client, me, now=NOON):
    who = person({"workspace_id": me["workspace_id"], "user": {"id": me.get("user_id") or me["user"]["id"]}})
    with client.rp.db.workspace_tx(who.workspace_id, who.user_id) as conn:
        return notices.run(conn, who, zone=ZoneInfo("UTC"), now=now)


def scores(db, category: str, value: float) -> None:
    db.execute("UPDATE biz.risks SET likelihood = %s, impact = 1 WHERE category = %s", (value / 100, category))


def said(client, me, chat) -> dict:
    r = client.get(f"/v1/assistant/chats/{chat}", headers=hdr(me))
    assert r.status_code == 200, r.text
    matches("AssistantMessage", r.json()["messages"][0])
    return r.json()["messages"][0]


def test_a_risk_that_rises_is_told_once_and_what_was_there_is_not_news(client, team, owner_db):
    me = team["sana"]
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.1, impact = 1")
    scores(owner_db, "trade_policy", 75)
    assert tell(client, me) is None  # the first look
    assert tell(client, me) is None
    scores(owner_db, "logistics", 64)
    chat = tell(client, me)
    assert client.get("/v1/assistant/chats", headers=hdr(me)).json()["items"][0]["unread"] is True
    text = said(client, me, chat)["text"]
    assert text.startswith("Sana, **Shipping through Bab el-Mandeb** went up to 64 (High).") and "your supplier Formosa Microcircuits" in text
    assert text.endswith("Want me to look into it and draft a plan?")
    assert tell(client, me) is None
    scores(owner_db, "logistics", 45)  # falling and coming back is not new
    assert tell(client, me) is None
    scores(owner_db, "logistics", 64)
    assert tell(client, me) is None
    scores(owner_db, "logistics", 85)
    assert "85 (Critical)" in said(client, me, tell(client, me))["text"]


def test_each_level_waits_as_long_as_the_person_chose(client, team, owner_db):
    me = team["sana"]
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.1, impact = 1")
    assert tell(client, me) is None
    scores(owner_db, "logistics", 45)  # medium: a daily summary
    assert tell(client, me, NOON + timedelta(hours=1)) is None
    assert tell(client, me, NOON + timedelta(days=1, hours=-6)) is None  # before eight in the morning
    assert tell(client, me, NOON + timedelta(days=1)) is not None
    r = client.patch("/v1/agent/updates", headers=hdr(me), json={"critical": "now", "high": "never"})
    assert r.status_code == 200
    matches("AgentUpdates", r.json())
    scores(owner_db, "trade_policy", 70)
    assert tell(client, me, NOON + timedelta(days=2)) is None
    client.patch("/v1/agent/updates", headers=hdr(me), json={"high": "now"})
    assert tell(client, me, NOON + timedelta(days=3)) is None  # what was passed over does not come later


def test_it_is_each_persons_own(client, team, owner_db):
    me, other = team["sana"], team["bilal"]
    owner_db.execute("UPDATE biz.risks SET likelihood = 0.1, impact = 1")
    assert tell(client, me) is None and tell(client, other) is None
    scores(owner_db, "logistics", 90)
    assert tell(client, me) and tell(client, other)
    assert len(client.get("/v1/assistant/chats", headers=hdr(other)).json()["items"]) == 1
