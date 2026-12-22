"""What the Agent opens with (GET /v1/agent/home): since you were last here, unread results, approvals."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

pytest.importorskip("fastapi")

from agent_tasks_world import MONDAY, TASKS, join, make, matches, overdue, set_score  # noqa: E402
from apiservice_fixtures import *  # noqa: E402,F403
from apiservice_helpers import hdr, sign_up  # noqa: E402
from assistant_world import add_atlas, add_feed_rows, score  # noqa: E402

EMPTY = {"last_seen_at": None, "changes": None, "results": [], "unread": 0, "approvals": 0, "mode": "assist"}


def home(client, auth: dict) -> dict:
    r = client.get("/v1/agent/home", headers=hdr(auth))
    assert r.status_code == 200, r.text
    matches("AgentHome", r.json())
    return {k: v for k, v in r.json().items() if k != "opening"}  # what it says about all this: test_agent_opening.py


def away(db, auth: dict, how_long: str) -> datetime:
    """The person was last active this long ago."""
    return db.execute("UPDATE biz.agent_prefs SET seen_at = now() - %s::interval WHERE user_id = %s RETURNING seen_at",
                      (how_long, auth["user"]["id"])).fetchone()["seen_at"]  # fmt: skip


def test_first_visit_same_visit_and_the_next_one(client, owner_db, settings, fake_http):
    me = sign_up(client, workspace="Atlas")
    ids = add_atlas(owner_db, me["workspace_id"])
    add_feed_rows(owner_db)
    score(settings)
    # A first visit has nothing to compare with, and says nothing about the past. Nor do the next half hour's looks.
    assert home(client, me) == EMPTY
    away(owner_db, me, "29 minutes")
    assert home(client, me) == EMPTY

    # Three hours later, one supplier's risks went up. (The scores were already recorded when they were last here.)
    db = owner_db
    db.execute("SET session_replication_role = replica")  # the history is append-only; this is a test database
    db.execute("UPDATE biz.risk_history SET recorded_at = now() - interval '2 days'")
    db.execute("SET session_replication_role = DEFAULT")
    db.execute("UPDATE biz.risks SET first_seen_at = now() - interval '2 days'")
    set_score(db, ids["Formosa Microcircuits"], 93)
    last = away(db, me, "3 hours")
    back = home(client, me)
    assert datetime.fromisoformat(back["last_seen_at"]) == last == datetime.fromisoformat(back["changes"]["since"])
    assert back["changes"]["total"] == len(back["changes"]["up"]) > 0 and back["changes"]["new"] == []
    assert all(c["entity"] == "Formosa Microcircuits" and c["after"] == 93 for c in back["changes"]["up"])
    # Looking again in the same visit still compares with the visit before, not with a minute ago.
    away(db, me, "10 minutes")
    assert home(client, me)["last_seen_at"] == back["last_seen_at"]


def test_since_is_said_in_the_persons_own_time_zone(client, owner_db):
    me = sign_up(client)
    home(client, me)
    last = (datetime.now(timezone.utc) - timedelta(days=3)).replace(hour=20, minute=30)  # already the next day in Karachi
    owner_db.execute("UPDATE biz.agent_prefs SET seen_at = %s WHERE user_id = %s", (last, me["user"]["id"]))
    said = [client.get("/v1/agent/home", headers=hdr(me), params=q).json()["changes"]["text"]
            for q in ({}, {"timezone": "Asia/Karachi"}, {"timezone": "Not/AZone"})]  # fmt: skip
    utc, karachi = f"since {last:%A}", f"since {last + timedelta(hours=5):%A}"
    assert [utc in said[0], karachi in said[1], utc in said[2]] == [True] * 3, said


def test_the_marker_is_each_persons_own(client, owner_db):
    me = sign_up(client)
    other = join(client, owner_db, me, portal="executive")
    home(client, me)
    away(owner_db, me, "2 days")
    assert home(client, me)["changes"]["total"] == 0  # nothing moved, and it can say so
    assert home(client, other) == EMPTY
    assert client.get("/v1/agent/home", headers=hdr(sign_up(client), workspace=me["workspace_id"])).status_code == 404


def test_choosing_about_memory_first_is_not_a_visit(client, owner_db):
    me = sign_up(client)
    owner_db.execute("INSERT INTO biz.agent_prefs (workspace_id, user_id, memory_on) VALUES (%s, %s, false)",
                     (me["workspace_id"], me["user"]["id"]))  # fmt: skip
    assert home(client, me) == EMPTY
    assert owner_db.execute("SELECT memory_on FROM biz.agent_prefs").fetchone()["memory_on"] is False


def test_this_mornings_report_is_there_and_three_at_most_are_shown(client, owner_db):
    me = sign_up(client)
    t = make(client, me, report=MONDAY)
    seen = []
    for ago in ("4 minutes", "3 minutes", "2 minutes", "1 minute"):
        overdue(owner_db, t["id"], ago)
        opened = home(client, me)
        seen.insert(0, opened["results"][0]["id"])
    assert opened["unread"] == 4 and [r["id"] for r in opened["results"]] == seen[:3]
    assert opened["results"][0]["task_title"] == "Monday executive brief"
    client.post("/v1/agent/results/read", json={"ids": seen[:2]}, headers=hdr(me))
    opened = home(client, me)
    assert opened["unread"] == 2 and [r["id"] for r in opened["results"]] == seen[2:]
    # Opening the Agent does not run anything twice.
    assert len(client.get(f"{TASKS}/{t['id']}", headers=hdr(me)).json()["results"]) == 4


def test_approvals_waiting_for_this_person(client, owner_db):
    me = sign_up(client)
    approver, outsider = join(client, owner_db, me), join(client, owner_db, me)
    ws, author = me["workspace_id"], me["user"]["id"]

    def ask(channel: str, visibility: str, members: list) -> None:
        cid = owner_db.execute("INSERT INTO biz.agent_channels (workspace_id, name, visibility, member_ids, created_by)"
                               " VALUES (%s, %s, %s, %s::uuid[], %s) RETURNING id", (ws, channel, visibility, members, author)).fetchone()["id"]  # fmt: skip
        post = owner_db.execute("INSERT INTO biz.agent_posts (workspace_id, channel_id, author_id, author_name, body)"
                                " VALUES (%s, %s, %s, 'Owner', 'Please approve') RETURNING id", (ws, cid, author)).fetchone()["id"]  # fmt: skip
        owner_db.execute("INSERT INTO biz.agent_approvals (post_id, workspace_id, channel_id, requested_by, approver_id, approver_name)"
                         " VALUES (%s, %s, %s, %s, %s, 'Approver')", (post, ws, cid, author, approver["user"]["id"]))  # fmt: skip

    ask("board", "workspace", [])
    ask("deals", "private", [approver["user"]["id"]])
    assert [home(client, p)["approvals"] for p in (me, approver, outsider)] == [0, 2, 0]
    owner_db.execute("UPDATE biz.agent_approvals SET decision = 'approved', decided_at = now()"
                     " WHERE post_id = (SELECT id FROM biz.agent_posts ORDER BY created_at LIMIT 1)")  # fmt: skip
    assert home(client, approver)["approvals"] == 1
