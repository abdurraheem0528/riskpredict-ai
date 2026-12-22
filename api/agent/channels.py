"""Team channels: posts, shared documents, approvals, and the Agent answering in a channel (docs/agent.md).

The database decides who sees what (093_agent.sql). A channel a person is not on gives no rows in any query here,
so for them it is "not found" everywhere, exactly like one that never existed. This module adds what a policy
cannot say: who may be asked to approve, that a name is taken, and sentences a person can act on.

Every function works in the caller's open transaction except ``post``. That one is given the request, because it
counts the post against the person's limit and, when the post mentions @RiskPredict, waits for the model: the post
is saved and visible first, nothing is open during the wait, and the answer is saved in a transaction of its own.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Collection, Iterable
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from api.context import audit
from api.core import serialize as ser
from api.core.errors import conflict, forbidden, invalid, not_found

log = logging.getLogger("riskpredict.agent")

POSTS_PER_HOUR = 60  # a person, over all channels
CHANNELS_EACH = 50  # channels one person may have made
PINNED_SHOWN = 50
BODY_CHARS = 4000
SHARED_FIELDS = ("kind", "title", "note", "summary", "version", "formats", "as_of")

NO_CHANNEL = "This channel is not here. It may have been deleted, or you are not on it."
NO_POST = "This post is not here. It may have been deleted."
NAME_TAKEN = "That name is taken. Choose another one."
NOT_YOURS = "Only the person who made this channel can change it."

NOBODY = UUID(int=0)  # the author of a post whose account is gone


def _name(user: str, kept: str) -> str:
    """SQL for a person's name: the one they chose, or their email before the @. Only current members' rows are
    visible, so for someone who has left it is the name ``kept`` with the post."""
    return f"coalesce(nullif(btrim({user}.display_name), ''), split_part({user}.email, '@', 1), {kept})"


# Whether member ``m`` can see channel ``c``: the same rule as the table's own policy.
ON_CHANNEL = ("m.workspace_id = c.workspace_id AND (c.visibility = 'workspace' OR m.user_id = c.created_by"
              " OR m.user_id = ANY (c.member_ids))")  # fmt: skip

# One statement for the whole list. Until someone first opens a channel, unread counts from when they joined the
# workspace, so a new colleague does not start with years of it.
CHANNELS = f"""
SELECT c.id, c.name, c.visibility, c.created_at, c.created_by = %(me)s AS manage,
       (SELECT count(*) FROM biz.memberships m WHERE {ON_CHANNEL}) AS people,
       (SELECT max(p.created_at) FROM biz.agent_posts p
        WHERE p.workspace_id = c.workspace_id AND p.channel_id = c.id) AS last_post_at,
       (SELECT count(*) FROM biz.agent_posts p
        WHERE p.workspace_id = c.workspace_id AND p.channel_id = c.id AND p.author_id IS DISTINCT FROM %(me)s
          AND p.created_at > coalesce(r.read_at, me.created_at)) AS unread
FROM biz.agent_channels c
JOIN biz.memberships me ON me.workspace_id = c.workspace_id AND me.user_id = %(me)s
LEFT JOIN biz.agent_channel_reads r ON r.channel_id = c.id AND r.user_id = me.user_id
WHERE c.workspace_id = %(ws)s
"""

# A shared document's snapshot stays in the database: only what the card shows is read here.
POSTS = f"""
SELECT p.id, p.channel_id, p.author_id, p.from_agent, p.body, p.reply_to, p.cards, p.pinned, p.created_at,
       p.document - 'snapshot' AS document, {_name("u", "p.author_name")} AS author,
       a.approver_id, {_name("v", "a.approver_name")} AS approver, a.decision, a.note, a.decided_at
FROM biz.agent_posts p
LEFT JOIN biz.users u ON u.id = p.author_id
LEFT JOIN biz.agent_approvals a ON a.post_id = p.id
LEFT JOIN biz.users v ON v.id = a.approver_id
WHERE p.workspace_id = %(ws)s AND p.channel_id = %(channel)s
"""


# --- shapes ------------------------------------------------------------------------------------


def _person(user_id: UUID | None, name: str) -> dict:
    return {"id": str(user_id or NOBODY), "name": name}


def _channel(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "visibility": row["visibility"],
        "manage": bool(row["manage"]),
        "people": row["people"],
        "unread": row["unread"],
        "last_post_at": ser.ts(row["last_post_at"]),
        "created_at": ser.ts(row["created_at"]),
    }


def _approval(row: dict, me: UUID) -> dict | None:
    if row["approver_id"] is None:
        return None
    return {
        "approver": _person(row["approver_id"], row["approver"]),
        "status": row["decision"] or "pending",
        "note": row["note"],
        "decided_at": ser.ts(row["decided_at"]),
        "can_decide": row["decision"] is None and row["approver_id"] == me,
    }


def _post(row: dict, me: UUID, replies: int) -> dict:
    return {
        "id": str(row["id"]),
        "channel_id": str(row["channel_id"]),
        "author": _person(row["author_id"], row["author"]),
        "from_agent": row["from_agent"],
        "mine": row["author_id"] == me,
        "body": row["body"].strip(),  # a document shared without a word is stored with a blank body
        "reply_to": str(row["reply_to"]) if row["reply_to"] else None,
        "replies": replies,
        "cards": row["cards"] or [],
        "document": row["document"],
        "approval": _approval(row, me),
        "pinned": row["pinned"],
        "created_at": ser.ts(row["created_at"]),
    }


def _shape(conn: psycopg.Connection, who, rows: list[dict]) -> list[dict]:
    """``AgentPost`` JSON for rows of one channel, with a single query for all their reply counts."""
    first = [r["id"] for r in rows if r["reply_to"] is None]
    replies = {}
    if first:
        replies = {r["reply_to"]: r["n"] for r in conn.execute(
            "SELECT reply_to, count(*) AS n FROM biz.agent_posts WHERE workspace_id = %s AND channel_id = %s"
            " AND reply_to = ANY (%s) GROUP BY reply_to",
            (who.workspace_id, rows[0]["channel_id"], first)).fetchall()}  # fmt: skip
    return [_post(r, who.user_id, replies.get(r["id"], 0)) for r in rows]


# --- channels ------------------------------------------------------------------------------------


def visible(conn: psycopg.Connection, who) -> list[dict]:
    """The channels this person can see, by name (``AgentChannel`` JSON)."""
    rows = conn.execute(CHANNELS + " ORDER BY c.name", {"me": who.user_id, "ws": who.workspace_id}).fetchall()
    return [_channel(r) for r in rows]


def clean_name(name: str) -> str:
    """A channel as someone writes it, the way it is stored: "#Supply chain" is "supply-chain"."""
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def find(conn: psycopg.Connection, who, name: str) -> dict | None:
    """The channel called ``name`` ("#supply-chain", "Supply chain"), with its ``members``, or None when this
    person can see no such channel."""
    row = conn.execute(CHANNELS + " AND c.name = %(name)s",
                       {"me": who.user_id, "ws": who.workspace_id, "name": clean_name(name)}).fetchone()  # fmt: skip
    return {**_channel(row), "members": members(conn, row["id"])} if row else None


def members(conn: psycopg.Connection, channel_id: UUID | str) -> list[dict]:
    """The people who can see a channel, by name (``AgentPerson`` JSON)."""
    rows = conn.execute(
        f"SELECT u.id, {_name('u', 'NULL')} AS name FROM biz.agent_channels c JOIN biz.memberships m ON {ON_CHANNEL}"
        " JOIN biz.users u ON u.id = m.user_id WHERE c.id = %s ORDER BY lower(btrim(u.display_name)), u.email",
        (channel_id,),
    ).fetchall()
    people = [_person(r["id"], r["name"]) for r in rows]
    return sorted(people, key=lambda p: p["name"].casefold())


def detail(conn: psycopg.Connection, who, channel_id: UUID | str) -> dict:
    """``AgentChannelDetail`` JSON: the channel, its people and its pinned posts."""
    row = conn.execute(CHANNELS + " AND c.id = %(id)s",
                       {"me": who.user_id, "ws": who.workspace_id, "id": channel_id}).fetchone()  # fmt: skip
    if row is None:
        raise not_found(NO_CHANNEL)
    pinned = conn.execute(POSTS + " AND p.pinned ORDER BY p.created_at DESC, p.id DESC LIMIT %(n)s",
                          {"ws": who.workspace_id, "channel": channel_id, "n": PINNED_SHOWN}).fetchall()  # fmt: skip
    return {**_channel(row), "members": members(conn, channel_id), "pinned": _shape(conn, who, pinned)}


def _seen(conn: psycopg.Connection, channel_id: UUID | str) -> dict:
    """The channel's row, or "not found" for someone who cannot see it."""
    row = conn.execute("SELECT * FROM biz.agent_channels WHERE id = %s", (channel_id,)).fetchone()
    if row is None:
        raise not_found(NO_CHANNEL)
    return row


def _own(conn: psycopg.Connection, who, channel_id: UUID | str) -> dict:
    """The channel's row, for the person who made it."""
    row = _seen(conn, channel_id)
    if row["created_by"] != who.user_id:
        raise forbidden(NOT_YOURS)
    return row


def _people(conn: psycopg.Connection, who, ids: Iterable[UUID]) -> list[UUID]:
    """The other people on a private channel, each of them a member of the workspace."""
    wanted = [i for i in dict.fromkeys(ids) if i != who.user_id]  # its creator is always on it
    if wanted:
        rows = conn.execute("SELECT user_id FROM biz.memberships WHERE workspace_id = %s AND user_id = ANY (%s)",
                            (who.workspace_id, wanted)).fetchall()  # fmt: skip
        if len(rows) != len(wanted):
            raise invalid([{"field": "/member_ids", "message": "Someone on the list is not in this workspace."}])
    return wanted


def create(conn: psycopg.Connection, who, name: str, visibility: str, member_ids: Collection[UUID] = ()) -> dict:
    people = _people(conn, who, member_ids) if visibility == "private" else []
    made = conn.execute("SELECT count(*) AS n FROM biz.agent_channels WHERE created_by = %s", (who.user_id,)).fetchone()["n"]
    if made >= CHANNELS_EACH:
        raise conflict(f"You have made {CHANNELS_EACH} channels. Delete one you no longer use first.")
    row = conn.execute(
        "INSERT INTO biz.agent_channels (workspace_id, name, visibility, member_ids, created_by)"
        " VALUES (%s, %s, %s, %s, %s) ON CONFLICT (workspace_id, name) DO NOTHING RETURNING id",
        (who.workspace_id, name, visibility, people, who.user_id),
    ).fetchone()
    if row is None:
        raise conflict(NAME_TAKEN)
    audit(conn, who.workspace_id, who.user_id, "agent.channel_created", "agent_channel", str(row["id"]),
          {"visibility": visibility, "people_added": len(people)})  # fmt: skip
    return detail(conn, who, row["id"])


def change(conn: psycopg.Connection, who, channel_id: UUID, changes: dict) -> dict:
    """Rename a channel, open or close it, or change who is on it. ``changes`` holds only what was sent, and only
    that is written: a rename can never put back someone who was being removed at the same moment."""
    row = _own(conn, who, channel_id)
    new = {k: changes[k] for k in ("name", "visibility") if k in changes}
    if new.get("visibility", row["visibility"]) == "private":
        if "member_ids" in changes:
            new["member_ids"] = _people(conn, who, changes["member_ids"])
    elif "visibility" in new:
        new["member_ids"] = []  # everyone is on it now; closing it again starts from its creator
    if new:
        try:
            conn.execute(
                "UPDATE biz.agent_channels SET " + ", ".join(f"{k} = %({k})s" for k in new) + " WHERE id = %(id)s",
                {**new, "id": channel_id},
            )
        except psycopg.errors.UniqueViolation:
            raise conflict(NAME_TAKEN) from None
        before, after = set(row["member_ids"]), set(new.get("member_ids", row["member_ids"]))
        audit(conn, who.workspace_id, who.user_id, "agent.channel_changed", "agent_channel", str(channel_id),
              {"fields": sorted(new), "people_added": len(after - before), "people_removed": len(before - after)})  # fmt: skip
    return detail(conn, who, channel_id)


def delete(conn: psycopg.Connection, who, channel_id: UUID) -> None:
    _own(conn, who, channel_id)
    posts = conn.execute("SELECT count(*) AS n FROM biz.agent_posts WHERE channel_id = %s", (channel_id,)).fetchone()["n"]
    conn.execute("DELETE FROM biz.agent_channels WHERE id = %s", (channel_id,))
    audit(conn, who.workspace_id, who.user_id, "agent.channel_deleted", "agent_channel", str(channel_id), {"posts": posts})


def mark_read(conn: psycopg.Connection, who, channel_id: UUID) -> None:
    """Read up to the newest post there is now. Not "now": a colleague's post that is still being saved carries a
    slightly earlier time, and must stay unread."""
    channel = _seen(conn, channel_id)
    conn.execute(
        "INSERT INTO biz.agent_channel_reads AS r (workspace_id, channel_id, user_id, read_at)"
        " SELECT %(ws)s, %(id)s, %(me)s, coalesce(max(created_at), %(start)s) FROM biz.agent_posts"
        " WHERE workspace_id = %(ws)s AND channel_id = %(id)s"
        " ON CONFLICT (channel_id, user_id) DO UPDATE SET read_at = greatest(r.read_at, EXCLUDED.read_at)",
        {"ws": who.workspace_id, "id": channel_id, "me": who.user_id, "start": channel["created_at"]},
    )


# --- posts -----------------------------------------------------------------------------------------


def posts(conn: psycopg.Connection, who, channel_id: UUID, *, before: UUID | None = None, thread: UUID | None = None,
          limit: int = 50) -> dict:  # fmt: skip
    """``AgentPostList`` JSON, oldest first: the latest posts that start a thread (or those older than ``before``),
    or one ``thread``, its first post and the replies."""
    _seen(conn, channel_id)
    params = {"ws": who.workspace_id, "channel": channel_id, "n": limit + 1}
    where = " AND p.reply_to IS NULL"
    if thread is not None:
        params["root"] = _root(conn, channel_id, thread)
        where = " AND (p.id = %(root)s OR p.reply_to = %(root)s)"
    if before is not None:
        edge = _row(conn, channel_id, before)
        params.update(at=edge["created_at"], id=edge["id"])
        where += " AND (p.created_at, p.id) < (%(at)s, %(id)s)"
    rows = conn.execute(POSTS + where + " ORDER BY p.created_at DESC, p.id DESC LIMIT %(n)s", params).fetchall()
    return {"items": _shape(conn, who, rows[:limit][::-1]), "more": len(rows) > limit}


def _row(conn: psycopg.Connection, channel_id: UUID | str, post_id: UUID | str) -> dict:
    """A post of this channel, without its cards and document."""
    row = conn.execute(
        "SELECT id, author_id, reply_to, pinned, created_at FROM biz.agent_posts WHERE channel_id = %s AND id = %s",
        (channel_id, post_id),
    ).fetchone()
    if row is None:
        raise not_found(NO_POST)
    return row


def _root(conn: psycopg.Connection, channel_id: UUID | str, post_id: UUID | str) -> UUID:
    """The post that starts the thread ``post_id`` is in. Threads are one level deep."""
    row = _row(conn, channel_id, post_id)
    return row["reply_to"] or row["id"]


def _one(conn: psycopg.Connection, who, channel_id: UUID | str, post_id: UUID | str) -> dict:
    """``AgentPost`` JSON for one post."""
    row = conn.execute(POSTS + " AND p.id = %(id)s",
                       {"ws": who.workspace_id, "channel": channel_id, "id": post_id}).fetchone()  # fmt: skip
    if row is None:
        raise not_found(NO_POST)
    return _shape(conn, who, [row])[0]


def _my_name(conn: psycopg.Connection, who) -> str:
    row = conn.execute(f"SELECT {_name('u', 'NULL')} AS name FROM biz.users u WHERE u.id = %s", (who.user_id,)).fetchone()
    return row["name"][:200]


def _frozen(conn: psycopg.Connection, document_id: UUID | str) -> dict:
    """A copy of one of the person's own documents as it is now. The channel reads the copy, so the original stays
    private, and changing or deleting it changes nothing here."""
    from api.agent import documents

    found = documents.load(conn, document_id)
    if found is None:
        raise not_found("This document is not here. It may have been deleted.")
    row, snapshot = found
    shown = documents.as_json(row)
    return {**{k: shown[k] for k in SHARED_FIELDS}, "snapshot": snapshot}


def _approver(conn: psycopg.Connection, channel_id: UUID | str, user_id: UUID) -> str:
    """The name of someone who can be asked: they can see the channel, and can sign in to answer."""
    row = conn.execute(
        f"SELECT {_name('u', 'NULL')} AS name FROM biz.agent_channels c JOIN biz.memberships m ON {ON_CHANNEL}"
        " JOIN biz.users u ON u.id = m.user_id WHERE c.id = %s AND m.user_id = %s AND u.disabled_at IS NULL",
        (channel_id, user_id),
    ).fetchone()
    if row is None:
        raise invalid([{"field": "/approver_id", "message": "Choose someone who can see this channel."}],
                      "The person you asked to approve cannot see this channel.")  # fmt: skip
    return row["name"][:200]


def post(ctx, channel_id: UUID | str, *, body: str = "", reply_to: UUID | str | None = None,
         document_id: UUID | str | None = None, approver_id: UUID | str | None = None) -> dict:  # fmt: skip
    """Post in a channel, share a document, ask for its approval, or ask the Agent (``AgentPosted`` JSON).

    Opens its own transactions: never call it inside one."""
    body = (body or "").replace("\x00", "").strip()
    approver_id = UUID(str(approver_id)) if approver_id else None
    if not body and not document_id:
        raise invalid([{"field": "/body", "message": "Write something, or choose a document to share."}])
    if len(body) > BODY_CHARS:
        raise invalid([{"field": "/body", "message": f"A post can be up to {BODY_CHARS:,} characters."}])
    if approver_id and not document_id:
        raise invalid([{"field": "/approver_id", "message": "Choose the document they should approve."}])
    if approver_id == ctx.user_id:
        raise invalid([{"field": "/approver_id", "message": "Ask someone else: you cannot approve your own document."}])
    ctx.state.limiter.hit(f"agent-post-hour:{ctx.user_id}", POSTS_PER_HOUR, 3600,
                          f"That is {POSTS_PER_HOUR} posts in an hour. Wait a little before the next one.")  # fmt: skip
    with ctx.tx() as conn:
        _seen(conn, channel_id)
        root = _root(conn, channel_id, reply_to) if reply_to else None
        approver = _approver(conn, channel_id, approver_id) if approver_id else None
        document = _frozen(conn, document_id) if document_id else None
        try:
            saved = conn.execute(
                "INSERT INTO biz.agent_posts (workspace_id, channel_id, author_id, author_name, body, reply_to, document)"
                " VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id",
                (ctx.workspace_id, channel_id, ctx.user_id, _my_name(conn, ctx), body or " ", root,
                 Jsonb(document) if document else None),
            ).fetchone()["id"]  # fmt: skip
        except psycopg.errors.ForeignKeyViolation:  # the thread was deleted a moment ago
            raise not_found(NO_POST) from None
        if document:
            audit(conn, ctx.workspace_id, ctx.user_id, "agent.document_shared", "agent_post", str(saved),
                  {"channel_id": str(channel_id), "document_id": str(document_id), "version": document["version"]})  # fmt: skip
        if approver:
            conn.execute(
                "INSERT INTO biz.agent_approvals (post_id, workspace_id, channel_id, requested_by, approver_id, approver_name)"
                " VALUES (%s, %s, %s, %s, %s, %s)",
                (saved, ctx.workspace_id, channel_id, ctx.user_id, approver_id, approver),
            )
            audit(conn, ctx.workspace_id, ctx.user_id, "agent.approval_requested", "agent_post", str(saved),
                  {"channel_id": str(channel_id), "approver_id": str(approver_id)})  # fmt: skip
        mine = _one(conn, ctx, channel_id, saved)
    return {"post": mine, "reply": None}


def set_pinned(conn: psycopg.Connection, who, channel_id: UUID, post_id: UUID, pinned: bool) -> dict:
    """Anyone on the channel may pin or unpin."""
    _seen(conn, channel_id)
    _row(conn, channel_id, post_id)
    conn.execute("UPDATE biz.agent_posts SET pinned = %s WHERE channel_id = %s AND id = %s", (pinned, channel_id, post_id))
    return _one(conn, who, channel_id, post_id)


def delete_post(conn: psycopg.Connection, who, channel_id: UUID, post_id: UUID) -> None:
    """Delete one's own post, or the Agent's answer to it. Its replies go with it."""
    _seen(conn, channel_id)
    if _row(conn, channel_id, post_id)["author_id"] != who.user_id:
        raise not_found("You can delete only your own posts.")
    conn.execute("DELETE FROM biz.agent_posts WHERE channel_id = %s AND id = %s", (channel_id, post_id))


# --- approvals -----------------------------------------------------------------------------------------


def decide(conn: psycopg.Connection, who, channel_id: UUID, post_id: UUID, decision: str, note: str | None = None) -> dict:
    """The approver approves a shared document or sends it back, once."""
    _seen(conn, channel_id)
    _row(conn, channel_id, post_id)
    asked = conn.execute("SELECT approver_id, decision FROM biz.agent_approvals WHERE post_id = %s", (post_id,)).fetchone()
    if asked is None:
        raise not_found("Nobody was asked to approve this post.")
    if asked["approver_id"] != who.user_id:
        raise forbidden("Only the person who was asked can decide on this.")
    # Two clicks at once: the second waits for the first here, then finds the decision made and changes nothing.
    done = conn.execute(
        "UPDATE biz.agent_approvals SET decision = %s, note = %s, decided_at = now()"
        " WHERE post_id = %s AND decision IS NULL RETURNING post_id",
        (decision, (note or "").replace("\x00", "").strip() or None, post_id),
    ).fetchone()
    if done is None:
        raise conflict("You have already decided on this.")
    audit(conn, who.workspace_id, who.user_id, "agent.approval_decided", "agent_post", str(post_id),
          {"channel_id": str(channel_id), "decision": decision})  # fmt: skip
    return _one(conn, who, channel_id, post_id)
