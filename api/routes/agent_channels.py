"""The Agent's channels endpoints (docs/agent.md, openapi.yaml tag ``agent``).

Every member may read, post, share and approve, viewers and executives included: none of it changes a risk, a
source or a supplier. So these use a plain ``ctx.tx()``, and the database's own rules decide what each person sees.
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Path, Query, Response
from pydantic import BaseModel, Field, field_validator

from api.agent import catchup, channel_agent, channels
from api.context import WsCtx
from api.core.errors import invalid
from api.routes.agent_documents import Format, file_response, limit_downloads

router = APIRouter(prefix="/v1/agent", tags=["agent"])


Visibility = Literal["workspace", "private"]


# Lengths and names are checked in ``api.agent.channels``, which answers with a sentence for the person.
class ChannelInput(BaseModel):
    name: str
    visibility: Visibility
    member_ids: list[UUID] = []
    purpose: str = ""


class ChannelPatch(BaseModel):
    """Only what was sent is changed. ``null`` is not a value for any of them."""

    name: str = ""
    purpose: str = ""
    visibility: Visibility = "workspace"
    member_ids: list[UUID] = []


class PostInput(BaseModel):
    body: str = ""
    reply_to: UUID | None = None
    document_id: UUID | None = None
    approver_id: UUID | None = None
    timezone: str = Field(default="UTC", max_length=64)  # for dates in what RiskPredict does when asked

    @field_validator("timezone")
    @classmethod
    def _timezone(cls, v: str) -> str:
        try:
            ZoneInfo(v)
        except (KeyError, ValueError, OSError):  # an unknown name must not cost the person their post
            return "UTC"
        return v


class PostPatch(BaseModel):
    pinned: bool


class ApproverInput(BaseModel):
    approver_id: UUID


class CatchUpInput(BaseModel):
    scope: Literal["unread", "day", "week", "thread"] = "unread"
    post_id: UUID | None = None


class CardDecision(BaseModel):
    decision: Literal["confirm", "dismiss"]
    items: list[int] | None = Field(default=None, max_length=16)  # the ticked rows of a card that has rows; none: all


class DecisionInput(BaseModel):
    decision: Literal["approved", "returned"]
    note: str | None = None


@router.get("/channels")
def list_channels(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return {"items": channels.visible(conn, ctx)}


@router.post("/channels", status_code=201)
def create_channel(body: ChannelInput, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return channels.create(conn, ctx, body.name, body.visibility, body.member_ids, body.purpose)


@router.get("/channels/{channel_id}")
def get_channel(channel_id: UUID, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return channels.detail(conn, ctx, channel_id)


@router.patch("/channels/{channel_id}")
def update_channel(channel_id: UUID, body: ChannelPatch, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return channels.change(conn, ctx, channel_id, body.model_dump(include=body.model_fields_set))


@router.delete("/channels/{channel_id}", status_code=204)
def delete_channel(channel_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        channels.delete(conn, ctx, channel_id)
    return Response(status_code=204)


@router.post("/channels/{channel_id}/read", status_code=204)
def read_channel(channel_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        channels.mark_read(conn, ctx, channel_id)
    return Response(status_code=204)


@router.post("/channels/{channel_id}/catchup")
def catch_up(channel_id: UUID, body: CatchUpInput, ctx: WsCtx) -> dict:
    if body.scope == "thread" and body.post_id is None:
        raise invalid([{"field": "/post_id", "message": "say which thread"}])
    return catchup.catch_up(ctx, channel_id, body.scope, body.post_id)


@router.get("/channels/{channel_id}/posts")
def list_posts(channel_id: UUID, ctx: WsCtx, before: UUID | None = None, thread: UUID | None = None,
               limit: Annotated[int, Query(ge=1, le=100)] = 50) -> dict:  # fmt: skip
    with ctx.tx() as conn:
        return channels.posts(conn, ctx, channel_id, before=before, thread=thread, limit=limit)


@router.post("/channels/{channel_id}/posts", status_code=201)
def add_post(channel_id: UUID, body: PostInput, ctx: WsCtx) -> dict:
    return channels.post(ctx, channel_id, **body.model_dump())


@router.patch("/channels/{channel_id}/posts/{post_id}")
def update_post(channel_id: UUID, post_id: UUID, body: PostPatch, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return channels.set_pinned(conn, ctx, channel_id, post_id, body.pinned)


@router.delete("/channels/{channel_id}/posts/{post_id}", status_code=204)
def delete_post(channel_id: UUID, post_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        channels.delete_post(conn, ctx, channel_id, post_id)
    return Response(status_code=204)


@router.post("/channels/{channel_id}/posts/{post_id}/decision")
def decide(channel_id: UUID, post_id: UUID, body: DecisionInput, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return channels.decide(conn, ctx, channel_id, post_id, body.decision, body.note)


@router.patch("/channels/{channel_id}/posts/{post_id}/approval")
def reassign(channel_id: UUID, post_id: UUID, body: ApproverInput, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return channels.reassign(conn, ctx, channel_id, post_id, body.approver_id)


@router.post("/channels/{channel_id}/posts/{post_id}/proposals/{index}")
def decide_card(channel_id: UUID, post_id: UUID, index: Annotated[int, Path(ge=0, le=7)], body: CardDecision, ctx: WsCtx) -> dict:
    return channel_agent.decide(ctx, channel_id, post_id, index, body.decision, body.items)


@router.get("/channels/{channel_id}/posts/{post_id}/document")
def download_shared(channel_id: UUID, post_id: UUID, ctx: WsCtx, format: Format) -> Response:
    limit_downloads(ctx)
    with ctx.tx() as conn:
        snapshot = channels.shared(conn, ctx, channel_id, post_id, format)
    return file_response(snapshot, format)
