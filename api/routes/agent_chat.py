"""The Agent's chat endpoints (docs/agent.md, openapi.yaml tag ``agent``): files attached to a chat, and memory.

Both are private to the person (row-level security checks the workspace and the user) and need no more than
membership: an executive or a viewer can attach a file and keep notes, because neither changes a risk or a source.
"""

from __future__ import annotations

from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Body, Query, Response
from pydantic import BaseModel, Field, field_validator

from api.agent import channels, chats, files, memory
from api.agent.render import chat as chat_file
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
    read = files.read(file_name, file, ctx.settings)  # takes seconds, so no connection is held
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


# --- folders, branches, export and share --------------------------------------------------------------------


class FolderInput(BaseModel):
    name: str = Field(min_length=1, max_length=chats.NAME_CHARS)


@router.get("/folders")
def list_folders(ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return {"items": chats.folders(conn)}


@router.post("/folders", status_code=201)
def add_folder(body: FolderInput, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return chats.add_folder(conn, ctx, body.name)


@router.patch("/folders/{folder_id}")
def rename_folder(folder_id: UUID, body: FolderInput, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        return chats.rename_folder(conn, folder_id, body.name)


@router.delete("/folders/{folder_id}", status_code=204)
def delete_folder(folder_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        chats.delete_folder(conn, folder_id)
    return Response(status_code=204)


class BranchInput(BaseModel):
    message_id: UUID | None = None


@router.post("/chats/{chat_id}/branch", status_code=201)
def branch_chat(chat_id: UUID, body: BranchInput, ctx: WsCtx) -> dict:
    from api.routes.assistant import chat_summary

    with ctx.tx() as conn:
        return chat_summary(chats.branch(conn, ctx, chat_id, body.message_id))


@router.get("/chats/{chat_id}/export")
def export_chat(chat_id: UUID, ctx: WsCtx, format: Literal["pdf", "docx", "txt"],
                timezone: Annotated[str, Query(max_length=64)] = "UTC") -> Response:  # fmt: skip
    try:
        ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise invalid([{"field": "/timezone", "message": "unknown time zone"}]) from None
    ctx.state.limiter.hit(f"agent-downloads:{ctx.user_id}", 60, 3600,
                          "You have downloaded a lot of files this hour. Try again a little later.")  # fmt: skip
    with ctx.tx() as conn:
        copy = chats.copy_of(conn, ctx, chat_id)
    data = chat_file.draw(copy, format, timezone)  # with no connection held
    name = " ".join("".join(c if c.isalnum() or c in " -,.()" else " " for c in copy["title"]).split())[:80] or "Conversation"
    plain = name.encode("ascii", "ignore").decode() or "Conversation"
    return Response(data, media_type=chat_file.MIME[format], headers={
        "Content-Disposition": f"attachment; filename=\"{plain}.{format}\"; filename*=UTF-8''{quote(name, safe='')}.{format}",
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    })  # fmt: skip


class ShareInput(BaseModel):
    channel_id: UUID
    message_id: UUID | None = None  # one answer, with its question; without it the whole chat


@router.post("/chats/{chat_id}/share", status_code=201)
def share_chat(chat_id: UUID, body: ShareInput, ctx: WsCtx) -> dict:
    ctx.state.limiter.hit(f"agent-post-hour:{ctx.user_id}", channels.POSTS_PER_HOUR, 3600,
                          f"That is {channels.POSTS_PER_HOUR} posts in an hour. Wait a little before the next one.")  # fmt: skip
    with ctx.tx() as conn:
        copy = chats.copy_of(conn, ctx, chat_id, body.message_id, answer_only=body.message_id is not None)
        post_id = channels.post_cards(conn, ctx, body.channel_id, "", [chats.card_of(copy)])
    return {"channel_id": str(body.channel_id), "post_id": post_id}
