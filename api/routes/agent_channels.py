"""Preview workspace channels and one-way, non-executing internal draft decisions."""

from datetime import datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from api.context import WsCtx, audit
from api.core.errors import Problem, conflict, forbidden, not_found

router = APIRouter(prefix="/v1/agent", tags=["Agent channels and draft reviews"])


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class NewChannel(Input):
    name: str = Field(min_length=3, max_length=60, pattern=r"^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$")
    visibility: Literal["workspace", "restricted"] = "restricted"


class Member(Input):
    user_id: UUID
    channel_role: Literal["read", "post"] = "read"


class NewPost(Input):
    body: str = Field(min_length=1, max_length=2000)
    parent_id: UUID | None = None
    mentions: list[UUID] = Field(default_factory=list, max_length=12)


class Pin(Input):
    pinned: bool


class Draft(Input):
    kind: Literal["report_draft", "mitigation_note", "scenario_note", "supplier_message_draft"]
    reviewer_id: UUID
    title: str = Field(min_length=1, max_length=160)
    draft_text: str = Field(min_length=1, max_length=4000)


class Choice(Input):
    decision: Literal["approved", "rejected"]
    reason: str = Field(default="", max_length=400)


# Bound to the current authenticated workspace/user in Ctx.tx. Explicit predicates
# supplement (not replace) database RLS and membership revalidation on every request.
ACCESS = """c.workspace_id=biz.current_workspace_id() AND EXISTS(SELECT 1 FROM biz.memberships me
WHERE me.workspace_id=c.workspace_id AND me.user_id=biz.current_user_id())
AND (c.visibility='workspace' OR c.created_by=biz.current_user_id() OR EXISTS(SELECT 1 FROM biz.agent_channel_members cm
WHERE cm.workspace_id=c.workspace_id AND cm.channel_id=c.id AND cm.user_id=biz.current_user_id()))"""
READABLE = (
    """SELECT r.id,r.channel_id,r.requested_by,r.reviewer_id,r.kind,r.title,r.draft_text,r.created_at,r.expires_at,
 d.decision,d.decided_at,d.reason,COALESCE(d.decision,CASE WHEN r.expires_at<=now() THEN 'expired' ELSE 'pending' END) AS status,
 false AS executes_action FROM biz.agent_draft_reviews r JOIN biz.agent_channels c ON c.workspace_id=r.workspace_id AND c.id=r.channel_id
 LEFT JOIN biz.agent_draft_decisions d ON d.workspace_id=r.workspace_id AND d.review_id=r.id WHERE """
    + ACCESS
    + """
 AND biz.current_user_id() IN(r.requested_by,r.reviewer_id)"""
)


def hit(ctx, name, n):
    ctx.state.limiter.hit(f"agent-collab:{ctx.workspace_id}:{ctx.user_id}:{name}", n, 3600)


def channel(conn, ident, ctx, write=False, manage=False):
    c = conn.execute(
        "SELECT c.id,c.name,c.visibility,c.created_by,c.created_at FROM biz.agent_channels c WHERE "
        + ACCESS
        + " AND c.id=%s",
        (ident,),
    ).fetchone()
    if not c:
        raise not_found("Channel not found.")
    if manage and str(c["created_by"]) != str(ctx.user_id):
        raise forbidden("Only the channel creator can manage its access and pins.")
    if write and c["visibility"] == "restricted" and str(c["created_by"]) != str(ctx.user_id):
        member = conn.execute(
            "SELECT channel_role FROM biz.agent_channel_members WHERE workspace_id=biz.current_workspace_id() AND channel_id=%s AND user_id=biz.current_user_id()",
            (ident,),
        ).fetchone()
        if not member or member["channel_role"] != "post":
            raise forbidden("You have read-only access to this channel.")
    return c


def can_address(conn, c, ctx, who, review=False):
    # Only verify membership for an explicit selection; don't expose user directory details.
    person = conn.execute(
        """SELECT m.role,m.portal_role FROM biz.memberships m JOIN biz.users u ON u.id=m.user_id
         WHERE m.workspace_id=biz.current_workspace_id() AND m.user_id=%s AND u.disabled_at IS NULL""",
        (who,),
    ).fetchone()
    if not person or (
        review and (person["role"] not in ("owner", "admin", "editor") or person["portal_role"] == "executive")
    ):
        return False
    if c["visibility"] == "workspace" or str(c["created_by"]) == str(who):
        return True
    # Restricted roster: creator can verify any grant; other participants may select the
    # creator or a grant visible to them. Unknown recipients fail closed. No invites here.
    grant = conn.execute(
        """SELECT channel_role FROM biz.agent_channel_members WHERE workspace_id=biz.current_workspace_id() AND channel_id=%s AND user_id=%s""",
        (c["id"], who),
    ).fetchone()
    return bool(grant and (not review or grant["channel_role"] == "post"))


@router.post("/channels", status_code=201)
def create_channel(ctx: WsCtx, body: NewChannel):
    with ctx.tx("editor") as conn:
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,7853))", (str(ctx.workspace_id),))
        if (
            conn.execute(
                "SELECT count(*) n FROM biz.agent_channels c WHERE "
                + ACCESS
                + " AND c.created_by=biz.current_user_id()"
            ).fetchone()["n"]
            >= 40
        ):
            raise Problem(429, "channel_quota", "Your 40-channel preview limit has been reached.")
        row = conn.execute(
            """INSERT INTO biz.agent_channels(id,workspace_id,created_by,name,visibility) VALUES(%s,%s,%s,%s,%s)
          ON CONFLICT(workspace_id,name) DO NOTHING RETURNING id,created_by,name,visibility,created_at""",
            (uuid4(), ctx.workspace_id, ctx.user_id, body.name, body.visibility),
        ).fetchone()
        if not row:
            raise conflict("Choose another channel name.")
        audit(conn, ctx.workspace_id, ctx.user_id, "agent_channel.created", "agent_channel", str(row["id"]))
        return row


@router.get("/channels")
def channels(ctx: WsCtx):
    with ctx.tx() as conn:
        return {
            "items": conn.execute(
                """SELECT c.id,c.name,c.visibility,c.created_by,c.created_at,
         (SELECT count(*) FROM biz.agent_channel_posts p WHERE p.workspace_id=c.workspace_id AND p.channel_id=c.id
           AND p.author_id<>biz.current_user_id() AND p.created_at>coalesce(cr.last_read,'-infinity'::timestamptz)) AS unread
         FROM biz.agent_channels c LEFT JOIN biz.agent_channel_reads cr ON cr.workspace_id=c.workspace_id AND cr.channel_id=c.id AND cr.user_id=biz.current_user_id()
         WHERE """
                + ACCESS
                + " ORDER BY c.created_at DESC,c.id LIMIT 100"
            ).fetchall()
        }


@router.put("/channels/{channel_id}/members")
def set_member(ctx: WsCtx, channel_id: UUID, body: Member):
    with ctx.tx("editor") as conn:
        c = channel(conn, channel_id, ctx, manage=True)
        if c["visibility"] != "restricted":
            raise conflict("Workspace channels already follow workspace membership.")
        if body.user_id == ctx.user_id:
            raise conflict("The channel creator already manages access.")
        exists = conn.execute(
            "SELECT 1 FROM biz.memberships WHERE workspace_id=biz.current_workspace_id() AND user_id=%s",
            (body.user_id,),
        ).fetchone()
        if not exists:
            raise not_found("Workspace member not found.")
        out = conn.execute(
            """INSERT INTO biz.agent_channel_members(workspace_id,channel_id,manager_id,user_id,channel_role)
          VALUES(%s,%s,%s,%s,%s) ON CONFLICT(workspace_id,channel_id,user_id) DO UPDATE SET channel_role=EXCLUDED.channel_role
          RETURNING user_id,channel_role""",
            (ctx.workspace_id, channel_id, ctx.user_id, body.user_id, body.channel_role),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "agent_channel.member_set",
            "agent_channel",
            str(channel_id),
            {"member_id": str(body.user_id)},
        )
        return out


@router.delete("/channels/{channel_id}/members/{member_id}", status_code=204)
def remove_member(ctx: WsCtx, channel_id: UUID, member_id: UUID):
    with ctx.tx("editor") as conn:
        channel(conn, channel_id, ctx, manage=True)
        r = conn.execute(
            "DELETE FROM biz.agent_channel_members WHERE workspace_id=biz.current_workspace_id() AND channel_id=%s AND user_id=%s AND manager_id=biz.current_user_id() RETURNING user_id",
            (channel_id, member_id),
        ).fetchone()
        if not r:
            raise not_found("Channel member not found.")
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "agent_channel.member_removed",
            "agent_channel",
            str(channel_id),
            {"member_id": str(member_id)},
        )
    return Response(status_code=204)


@router.get("/channels/{channel_id}/members")
def members(ctx: WsCtx, channel_id: UUID):
    with ctx.tx() as conn:
        c = channel(conn, channel_id, ctx, manage=True)
        return {
            "visibility": c["visibility"],
            "created_by": c["created_by"],
            "items": conn.execute(
                "SELECT user_id,channel_role FROM biz.agent_channel_members WHERE workspace_id=biz.current_workspace_id() AND channel_id=%s AND manager_id=biz.current_user_id() ORDER BY user_id",
                (channel_id,),
            ).fetchall(),
        }


@router.post("/channels/{channel_id}/posts", status_code=201)
def post(ctx: WsCtx, channel_id: UUID, body: NewPost):
    with ctx.tx("editor") as conn:
        c = channel(conn, channel_id, ctx, write=True)
    hit(ctx, "post", 90)
    with ctx.tx("editor") as conn:
        c = channel(conn, channel_id, ctx, write=True)
        ids = list(dict.fromkeys(body.mentions))
        if any(not can_address(conn, c, ctx, target) for target in ids):
            raise not_found("A selected member is not available in this channel.")
        if (
            body.parent_id
            and not conn.execute(
                "SELECT id FROM biz.agent_channel_posts WHERE workspace_id=biz.current_workspace_id() AND channel_id=%s AND id=%s AND parent_id IS NULL",
                (channel_id, body.parent_id),
            ).fetchone()
        ):
            raise not_found("Thread not found in this channel.")
        r = conn.execute(
            """INSERT INTO biz.agent_channel_posts(id,workspace_id,channel_id,author_id,body,parent_id,mentions)
            VALUES(%s,%s,%s,%s,%s,%s,%s::uuid[]) RETURNING id,channel_id,author_id,body,parent_id,mentions,pinned,created_at""",
            (uuid4(), ctx.workspace_id, channel_id, ctx.user_id, body.body, body.parent_id, ids),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "agent_channel.post_created",
            "agent_post",
            str(r["id"]),
            {"channel_id": str(channel_id)},
        )
        return r


@router.get("/channels/{channel_id}/posts")
def posts(
    ctx: WsCtx,
    channel_id: UUID,
    limit: int = Query(50, ge=1, le=100),
    before: datetime | None = None,
    thread: UUID | None = None,
):
    with ctx.tx() as conn:
        channel(conn, channel_id, ctx)
        rows = conn.execute(
            """SELECT id,channel_id,author_id,body,parent_id,mentions,pinned,created_at FROM biz.agent_channel_posts
         WHERE workspace_id=biz.current_workspace_id() AND channel_id=%s AND (%s::timestamptz IS NULL OR created_at<%s)
           AND (%s::uuid IS NULL OR parent_id=%s OR id=%s) ORDER BY created_at DESC,id DESC LIMIT %s""",
            (channel_id, before, before, thread, thread, thread, limit),
        ).fetchall()
        return {"items": list(reversed(rows))}


@router.put("/channels/{channel_id}/posts/{post_id}/pin")
def pin(ctx: WsCtx, channel_id: UUID, post_id: UUID, body: Pin):
    with ctx.tx("editor") as conn:
        channel(conn, channel_id, ctx, manage=True)
        r = conn.execute(
            "UPDATE biz.agent_channel_posts SET pinned=%s WHERE workspace_id=biz.current_workspace_id() AND channel_id=%s AND id=%s RETURNING id,pinned",
            (body.pinned, channel_id, post_id),
        ).fetchone()
        if not r:
            raise not_found("Message not found.")
        audit(conn, ctx.workspace_id, ctx.user_id, "agent_channel.pin_changed", "agent_post", str(post_id))
        return r


@router.post("/channels/{channel_id}/read", status_code=204)
def read(ctx: WsCtx, channel_id: UUID):
    with ctx.tx() as conn:
        channel(conn, channel_id, ctx)
        conn.execute(
            """INSERT INTO biz.agent_channel_reads(workspace_id,channel_id,user_id) VALUES(%s,%s,%s)
        ON CONFLICT(workspace_id,channel_id,user_id) DO UPDATE SET last_read=now()""",
            (ctx.workspace_id, channel_id, ctx.user_id),
        )
    return Response(status_code=204)


@router.get("/channels/{channel_id}/summary")
def summary(ctx: WsCtx, channel_id: UUID):
    with ctx.tx() as conn:
        channel(conn, channel_id, ctx)
        rows = conn.execute(
            """SELECT p.id,p.author_id,p.created_at,left(p.body,200) AS excerpt FROM biz.agent_channel_posts p
         LEFT JOIN biz.agent_channel_reads cr ON cr.workspace_id=p.workspace_id AND cr.channel_id=p.channel_id AND cr.user_id=biz.current_user_id()
         WHERE p.workspace_id=biz.current_workspace_id() AND p.channel_id=%s AND p.author_id<>biz.current_user_id()
           AND p.created_at>coalesce(cr.last_read,'-infinity'::timestamptz) ORDER BY p.created_at DESC,p.id DESC LIMIT 8""",
            (channel_id,),
        ).fetchall()
        return {"kind": "unread_excerpts", "items": list(reversed(rows)), "limit": 8, "executes_action": False}


@router.post("/channels/{channel_id}/reviews", status_code=201)
def request_review(ctx: WsCtx, channel_id: UUID, body: Draft):
    with ctx.tx("editor") as conn:
        channel(conn, channel_id, ctx, write=True)
    hit(ctx, "review-request", 30)
    with ctx.tx("editor") as conn:
        c = channel(conn, channel_id, ctx, write=True)
        if ctx.user_id == body.reviewer_id:
            raise forbidden("Choose another eligible workspace member to review the draft.")
        if not can_address(conn, c, ctx, body.reviewer_id, review=True):
            raise not_found("An eligible reviewer with channel access was not found.")
        r = conn.execute(
            """INSERT INTO biz.agent_draft_reviews(id,workspace_id,channel_id,requested_by,reviewer_id,kind,title,draft_text)
            VALUES(%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
            (
                uuid4(),
                ctx.workspace_id,
                channel_id,
                ctx.user_id,
                body.reviewer_id,
                body.kind,
                body.title,
                body.draft_text,
            ),
        ).fetchone()
        audit(
            conn,
            ctx.workspace_id,
            ctx.user_id,
            "agent_review.requested",
            "agent_review",
            str(r["id"]),
            {"channel_id": str(channel_id), "reviewer_id": str(body.reviewer_id)},
        )
        return conn.execute(READABLE + " AND r.id=%s", (r["id"],)).fetchone()


@router.get("/reviews")
def reviews(ctx: WsCtx, limit: int = Query(default=40, ge=1, le=100)):
    with ctx.tx() as conn:
        return {"items": conn.execute(READABLE + " ORDER BY r.created_at DESC,r.id LIMIT %s", (limit,)).fetchall()}


@router.get("/reviews/{review_id}")
def review(ctx: WsCtx, review_id: UUID):
    with ctx.tx() as conn:
        row = conn.execute(READABLE + " AND r.id=%s", (review_id,)).fetchone()
        if not row:
            raise not_found("Draft review not found.")
        return row


@router.post("/reviews/{review_id}/decision", status_code=201)
def decide(ctx: WsCtx, review_id: UUID, body: Choice):
    with ctx.tx("editor") as conn:
        row = conn.execute(READABLE + " AND r.id=%s", (review_id,)).fetchone()
        if not row:
            raise not_found("Draft review not found.")
        if str(row["reviewer_id"]) != str(ctx.user_id):
            raise forbidden("Only the designated reviewer can decide.")
        if row["status"] != "pending":
            raise conflict("This draft is no longer pending.")
        channel(conn, row["channel_id"], ctx, write=True)
        # Revalidate reviewer identity, current role, membership, scope and expiry on
        # the actual insert. The unique primary key rejects concurrent second decisions.
        decided = conn.execute(
            """INSERT INTO biz.agent_draft_decisions(workspace_id,review_id,reviewer_id,decision,reason)
          SELECT r.workspace_id,r.id,r.reviewer_id,%s,%s FROM biz.agent_draft_reviews r JOIN biz.agent_channels c
          ON c.workspace_id=r.workspace_id AND c.id=r.channel_id
          JOIN biz.memberships me ON me.workspace_id=r.workspace_id AND me.user_id=biz.current_user_id()
          JOIN biz.users u ON u.id=me.user_id
          WHERE """
            + ACCESS
            + """ AND r.id=%s AND r.reviewer_id=biz.current_user_id() AND r.requested_by<>biz.current_user_id()
            AND r.expires_at>now() AND me.role IN('owner','admin','editor') AND me.portal_role<>'executive'
            AND u.disabled_at IS NULL AND (c.visibility='workspace' OR c.created_by=biz.current_user_id()
             OR EXISTS(SELECT 1 FROM biz.agent_channel_members cm WHERE cm.workspace_id=c.workspace_id AND cm.channel_id=c.id
              AND cm.user_id=biz.current_user_id() AND cm.channel_role='post'))
           ON CONFLICT(workspace_id,review_id) DO NOTHING RETURNING decision,decided_at""",
            (body.decision, body.reason, review_id),
        ).fetchone()
        if not decided:
            raise conflict("The review is closed or the reviewer's access changed.")
        audit(conn, ctx.workspace_id, ctx.user_id, "agent_review." + body.decision, "agent_review", str(review_id))
        return {
            "id": review_id,
            "status": decided["decision"],
            "decided_at": decided["decided_at"],
            "executes_action": False,
        }
