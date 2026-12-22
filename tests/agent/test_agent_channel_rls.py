"""Channels in the database itself (093_agent.sql), as the API's own login (``rp_app``) with no API in between.

The endpoints rely on these rules, so here every table is asked directly, with only the two session settings a
request would set. Sara made a private channel with Bilal on it and an open one; Omar is a colleague who is not on
the private one; Dana belongs to another workspace.
"""

from __future__ import annotations

import json
import uuid
from contextlib import contextmanager

import psycopg
import pytest

pytest.importorskip("fastapi")

from apiservice_fixtures import *  # noqa: E402,F401,F403  (fixtures)
from test_agent_approvals import share  # noqa: E402
from test_agent_channels import bilal, dana, omar, sara  # noqa: E402,F401  (fixtures)

TABLES = ("agent_channels", "agent_posts", "agent_approvals", "agent_channel_reads")
ADD_CHANNEL = "INSERT INTO biz.agent_channels (workspace_id, name, visibility, created_by) VALUES (%s, %s, 'workspace', %s)"
ADD_POST = "INSERT INTO biz.agent_posts (workspace_id, channel_id, author_id, author_name, body) VALUES (%s, %s, %s, 'X', 'x')"
ADD_APPROVAL = ("INSERT INTO biz.agent_approvals (post_id, workspace_id, channel_id, requested_by, approver_id, approver_name)"
                " VALUES (%s, %s, %s, %s, %s, 'X')")  # fmt: skip


@pytest.fixture
def as_app(app_dsn):
    """``with as_app(person) as run``: SQL as that person, undone at the end unless ``keep``."""

    @contextmanager
    def session(person=None, workspace_id=None, keep=False):
        with psycopg.connect(app_dsn, row_factory=psycopg.rows.dict_row) as conn:
            ws = workspace_id or (person.workspace_id if person else None)
            for key, value in (("app.workspace_id", ws), ("app.user_id", person.id if person else None)):
                if value:
                    conn.execute("SELECT set_config(%s, %s, true)", (key, value))

            def run(query, *args) -> list[dict] | int:
                cur = conn.execute(query, args)
                return cur.fetchall() if cur.description else cur.rowcount

            yield run
            if not keep:
                conn.rollback()

    return session


@pytest.fixture
def world(sara, bilal, omar, dana) -> dict:  # noqa: F811
    private, open_ = sara.channel("board-prep", bilal), sara.channel("supply-chain")
    asked = share(sara, private, bilal, "Approve this?")
    said, public = bilal.say(private, "Will do"), omar.say(open_, "Hello all")
    for person in (sara, bilal):
        person.post(f"/{private}/read")
    omar.post(f"/{open_}/read")
    return {"private": private, "open": open_, "asked": asked["id"], "said": said["id"], "public": public["id"]}


def seen(run) -> dict[str, int]:
    """Rows this person sees. The channel every workspace has is not counted (test_agent_team.py)."""
    return {t: run(f"SELECT count(*) AS n FROM biz.{t}{' WHERE NOT builtin' if t == 'agent_channels' else ''}")[0]["n"]
            for t in TABLES}


def denied(session, query: str, *args) -> bool:
    """Whether the database refuses the statement outright."""
    with session as run:
        try:
            run(query, *args)
        except psycopg.errors.InsufficientPrivilege:
            return True
    return False


def test_each_person_sees_only_their_channels(as_app, world, sara, bilal, omar, dana):  # noqa: F811
    # channels, posts, approvals, and only their own read marks
    for person, expected in ((sara, (2, 3, 1, 1)), (bilal, (2, 3, 1, 1)), (omar, (1, 1, 0, 1)), (dana, (0, 0, 0, 0))):
        with as_app(person) as run:
            assert tuple(seen(run).values()) == expected, person.name
    with as_app(omar) as run:  # asking by id changes nothing
        assert run("SELECT 1 FROM biz.agent_channels WHERE id = %s", world["private"]) == []
        assert run("SELECT 1 FROM biz.agent_posts WHERE id = ANY (%s::uuid[])", [world["asked"], world["said"]]) == []
        assert run("SELECT 1 FROM biz.agent_approvals WHERE post_id = %s", world["asked"]) == []


def test_without_a_person_or_with_someone_elses_workspace_there_is_nothing(as_app, world, sara, dana):  # noqa: F811
    for person, workspace_id in ((None, None), (None, sara.workspace_id), (dana, sara.workspace_id), (sara, dana.workspace_id)):
        with as_app(person, workspace_id) as run:
            got = seen(run)
            if person is dana:  # the API checks the membership first; even then the private channel stays out of reach
                assert run("SELECT name FROM biz.agent_channels WHERE NOT builtin") == [{"name": "supply-chain"}]
                assert run("SELECT 1 FROM biz.agent_posts WHERE channel_id = %s", world["private"]) == []
            else:
                assert set(got.values()) == {0}, (person and person.name, workspace_id)


def test_nobody_writes_as_someone_else_or_where_they_cannot_see(as_app, world, sara, bilal, omar, dana):  # noqa: F811
    ws = sara.workspace_id
    with as_app(omar) as run:
        assert run(ADD_POST, ws, world["open"], omar.id) == 1  # the statement itself is fine
    assert denied(as_app(omar), ADD_POST, ws, world["private"], omar.id)
    assert denied(as_app(omar), ADD_POST, ws, world["open"], sara.id)
    assert denied(as_app(dana), ADD_POST, ws, world["open"], dana.id)
    assert denied(as_app(omar), ADD_CHANNEL, ws, "fake", sara.id)
    assert denied(as_app(dana), ADD_CHANNEL, ws, "fake", dana.id)
    assert denied(as_app(omar), ADD_APPROVAL, world["said"], ws, world["private"], omar.id, sara.id)
    assert denied(as_app(omar), ADD_APPROVAL, world["public"], ws, world["open"], sara.id, bilal.id)
    assert denied(as_app(omar), "INSERT INTO biz.agent_channel_reads (workspace_id, channel_id, user_id) VALUES (%s, %s, %s)",
                  ws, world["open"], sara.id)  # fmt: skip


def test_only_the_creator_changes_a_channel(as_app, world, sara, bilal, omar):  # noqa: F811
    for change in ("UPDATE biz.agent_channels SET name = 'mine' WHERE id = %s",
                   "UPDATE biz.agent_channels SET member_ids = '{}' WHERE id = %s",
                   "DELETE FROM biz.agent_channels WHERE id = %s"):  # fmt: skip
        for person, channel in ((bilal, world["private"]), (omar, world["private"]), (omar, world["open"])):
            with as_app(person) as run:
                assert run(change, channel) == 0
        with as_app(sara) as run:
            assert run(change, world["private"]) == 1
    # Not even she can hand it to someone else, or move it.
    for column in ("created_by", "workspace_id"):
        assert denied(as_app(sara), f"UPDATE biz.agent_channels SET {column} = %s WHERE id = %s", omar.id, world["open"])


def test_a_post_cannot_be_rewritten(as_app, world, sara, bilal, omar):  # noqa: F811
    for column, value in (("body", "changed"), ("author_name", "RiskPredict"), ("from_agent", True), ("author_id", omar.id),
                          ("document", json.dumps({})), ("cards", "[]")):  # fmt: skip
        assert denied(as_app(bilal), f"UPDATE biz.agent_posts SET {column} = %s WHERE id = %s", value, world["said"])
    with as_app(sara) as run:  # pinning is the one thing anyone on the channel may change
        assert run("UPDATE biz.agent_posts SET pinned = true WHERE id = %s", world["said"]) == 1
        assert run("DELETE FROM biz.agent_posts WHERE id = %s", world["said"]) == 0  # and only its author deletes it
    with as_app(omar) as run:
        assert run("UPDATE biz.agent_posts SET pinned = true WHERE id = %s", world["said"]) == 0
        assert run("DELETE FROM biz.agent_posts WHERE id = %s", world["asked"]) == 0


def test_only_the_approver_decides_and_only_once(as_app, world, sara, bilal, omar):  # noqa: F811
    decide = "UPDATE biz.agent_approvals SET decision = 'approved', decided_at = now() WHERE post_id = %s"
    for person in (sara, omar):
        with as_app(person) as run:
            assert run(decide, world["asked"]) == 0
    assert denied(as_app(bilal), "UPDATE biz.agent_approvals SET approver_id = %s WHERE post_id = %s", omar.id, world["asked"])
    assert denied(as_app(sara), "DELETE FROM biz.agent_approvals WHERE post_id = %s", world["asked"])
    with as_app(bilal, keep=True) as run:
        assert run(decide, world["asked"]) == 1
    with as_app(bilal) as run:
        assert run(decide.replace("approved", "returned"), world["asked"]) == 0
        assert run("SELECT decision FROM biz.agent_approvals") == [{"decision": "approved"}]
    # A decision cannot be smuggled in with the request, and nobody is asked to approve their own.
    post = omar.say(world["open"], "Mine")["id"]
    decided = ADD_APPROVAL.replace("approver_name)", "approver_name, decision, decided_at)").replace("'X')", "'X', 'approved', now())")
    assert denied(as_app(omar), decided, post, sara.workspace_id, world["open"], omar.id, bilal.id)
    with as_app(omar) as run, pytest.raises(psycopg.errors.CheckViolation):
        run(ADD_APPROVAL, post, sara.workspace_id, world["open"], omar.id, omar.id)


def test_taking_someone_off_ends_it_in_the_same_moment(as_app, world, sara, bilal, omar):  # noqa: F811
    with as_app(sara, keep=True) as run:
        assert run("UPDATE biz.agent_channels SET member_ids = %s WHERE id = %s", [uuid.UUID(omar.id)], world["private"]) == 1
    with as_app(bilal) as run:
        assert seen(run) == {"agent_channels": 1, "agent_posts": 1, "agent_approvals": 0, "agent_channel_reads": 1}
        assert run("DELETE FROM biz.agent_posts WHERE id = %s", world["said"]) == 0  # his own post, but not his to see
    assert denied(as_app(bilal), ADD_POST, sara.workspace_id, world["private"], bilal.id)
    with as_app(omar) as run:
        assert seen(run)["agent_posts"] == 3


def test_a_post_never_crosses_channels(as_app, world, sara, bilal):  # noqa: F811
    """A reply or an approval in one channel cannot point at a post in another."""
    reply = ADD_POST.replace("body)", "body, reply_to)").replace("'x')", "'x', %s)")
    with as_app(bilal) as run:
        assert run(reply, sara.workspace_id, world["private"], bilal.id, world["said"]) == 1
    with as_app(bilal) as run, pytest.raises(psycopg.errors.ForeignKeyViolation):
        run(reply, sara.workspace_id, world["open"], bilal.id, world["said"])
    with as_app(bilal) as run, pytest.raises(psycopg.errors.ForeignKeyViolation):
        run(ADD_APPROVAL, world["said"], sara.workspace_id, world["open"], bilal.id, sara.id)
