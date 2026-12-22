"""The Agent's chat endpoints (docs/agent.md, openapi.yaml tag ``agent``): files attached to a chat, and memory.

Both are private to the person (row-level security checks the workspace and the user) and need no more than
membership: an executive or a viewer can attach a file and keep notes, because neither changes a risk or a source.
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Body, Query, Response
from pydantic import BaseModel, Field, field_validator

from api.agent import files, memory
from api.context import WsCtx
from api.core.errors import invalid, not_found

router = APIRouter(prefix="/v1/agent", tags=["agent"])

FILES_PER_HOUR = 30


@router.post("/files", status_code=201)
def upload_file(
    ctx: WsCtx,
    file_name: Annotated[str, Query(min_length=1, max_length=200)],
    file: Annotated[bytes, Body(media_type="application/octet-stream")] = b"",
) -> dict:
    with ctx.tx():
        pass  # membership is checked before the file is read
    limit = f"You can attach {FILES_PER_HOUR} files an hour. Try again a little later."
    ctx.state.limiter.hit(f"agent-file:{ctx.user_id}", FILES_PER_HOUR, 3600, limit)
    read = files.read(file_name, file)  # takes seconds, so no connection is held
    with ctx.tx() as conn:
        return files.save(conn, ctx, read)


@router.delete("/files/{file_id}", status_code=204)
def delete_file(file_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        if not files.remove(conn, ctx, file_id):
            raise not_found("attachment not found")
    return Response(status_code=204)


class NoteInput(BaseModel):
    text: str = Field(min_length=1, max_length=memory.MAX_CHARS)
    where: Literal["you", "company", "channel"] = "you"
    channel_id: UUID | None = None
    heading: str = Field(default="", max_length=30)

    @field_validator("text")
    @classmethod
    def _text(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("write what to remember")
        return v


class MemoryPatch(BaseModel):
    enabled: bool


class NotePatch(BaseModel):
    text: str | None = Field(default=None, min_length=1, max_length=memory.MAX_CHARS)
    heading: str | None = Field(default=None, max_length=30)
    where: Literal["you", "company"] | None = None


@router.get("/memory")
def get_memory(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return memory.view(conn)


@router.post("/memory", status_code=201)
def add_note(body: NoteInput, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        if body.where == "you":
            return memory.add(conn, ctx, body.text, body.heading)
        if body.where == "channel" and body.channel_id is None:
            raise invalid([{"field": "/channel_id", "message": "say which channel"}])
        return memory.add_shared(conn, ctx, body.text, body.heading, body.channel_id if body.where == "channel" else None)


@router.patch("/memory")
def set_memory(body: MemoryPatch, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        memory.set_enabled(conn, ctx, body.enabled)
        return memory.view(conn)


@router.patch("/memory/{note_id}")
def change_note(note_id: UUID, body: NotePatch, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        memory.change(conn, ctx, note_id, **body.model_dump())
        return memory.view(conn)


@router.delete("/memory/{note_id}", status_code=204)
def delete_note(note_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        if memory.remove(conn, note_id) is None and memory.remove_shared(conn, ctx, note_id) is None:
            raise not_found("note not found")
    return Response(status_code=204)
