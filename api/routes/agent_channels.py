"""The Agent's channels endpoints (docs/agent.md, openapi.yaml tag ``agent``).

Every member may read, post, share and approve, viewers and executives included: none of it changes a risk, a
source or a supplier. So these use a plain ``ctx.tx()``, and the database's own rules decide what each person sees.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import AfterValidator, BaseModel, Field, model_validator
from pydantic_core import PydanticCustomError

from api.agent import channels
from api.context import WsCtx
from api.routes.agent_documents import Format, file_response, limit_downloads

router = APIRouter(prefix="/v1/agent", tags=["agent"])


def _channel_name(name: str) -> str:
    if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or not 2 <= len(name) <= 40:
        raise PydanticCustomError("channel_name", "Use 2 to 40 small letters and numbers, with hyphens between words, like supply-chain.")
    return name


ChannelName = Annotated[str, AfterValidator(_channel_name)]
Visibility = Literal["workspace", "private"]
People = Annotated[list[UUID], Field(max_length=200)]


class ChannelInput(BaseModel):
    name: ChannelName
    visibility: Visibility
    member_ids: People = []


class ChannelPatch(BaseModel):
    """Only what was sent is changed; ``null`` is not a value for any of them."""

    name: ChannelName = ""
    visibility: Visibility = "workspace"
    member_ids: People = []

    @model_validator(mode="after")
    def _something(self) -> ChannelPatch:
        if not self.model_fields_set:
            raise PydanticCustomError("nothing_sent", "Send what should change.")
        return self


class PostInput(BaseModel):
    body: str = Field(default="", max_length=channels.BODY_CHARS)
    reply_to: UUID | None = None
    document_id: UUID | None = None
    approver_id: UUID | None = None


class PostPatch(BaseModel):
    pinned: bool


class DecisionInput(BaseModel):
    decision: Literal["approved", "returned"]
    note: str | None = Field(default=None, max_length=500)


@router.get("/channels")
def list_channels(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return {"items": channels.visible(conn, ctx)}


@router.post("/channels", status_code=201)
def create_channel(body: ChannelInput, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return channels.create(conn, ctx, body.name, body.visibility, body.member_ids)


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


@router.get("/channels/{channel_id}/posts/{post_id}/document")
def download_shared(channel_id: UUID, post_id: UUID, ctx: WsCtx, format: Format) -> Response:
    limit_downloads(ctx)
    with ctx.tx() as conn:
        snapshot = channels.shared(conn, ctx, channel_id, post_id, format)
    return file_response(snapshot, format)
