"""The assistant: the opening briefing, chat messages (also as a stream of steps), chat history, and
confirming what it proposed (``api/assistant``, ``api/agent``).

Chats are private to the user who started them (RLS checks both ``app.workspace_id`` and
``app.user_id``). Limits: 6 messages a minute and 80 a day per user, 300 a day per workspace
(``biz.rate_hit``). When Groq is not configured, out of today's allowance or down, messages
answer ``503 assistant_unavailable``; the briefing falls back to its template instead.

A turn holds no database connection while it waits for the model or the web: it reads in one short
transaction, each tool has its own, and the finished turn is saved in another, together with the files
of the message, so a turn that failed leaves them free to send again.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import threading
from collections.abc import Callable, Collection
from dataclasses import dataclass
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

import anyio
from fastapi import APIRouter, Path, Query, Response
from fastapi.responses import StreamingResponse
from psycopg_pool import PoolTimeout
from pydantic import BaseModel, Field, field_validator, model_validator

from api import pagination
from api.agent import chats, files, proposals
from api.assistant import briefing
from api.assistant.saving import TITLE_CHARS, message, save
from api.assistant.turn import Asked, Turn
from api.context import WsCtx
from api.core import groq
from api.core import serialize as ser
from api.core.errors import Problem, not_found

log = logging.getLogger("riskpredict.assistant")
router = APIRouter(tags=["assistant"])

USER_PER_MINUTE = 6
USER_PER_DAY = 80
WORKSPACE_PER_DAY = 300
HISTORY_READ = 6
CHAT_MESSAGES_SHOWN = 200
MAX_FILES = 5
KEEP_ALIVE_SECONDS = 10.0  # a blank line while a step takes long, so nothing between us and the browser gives up

OFF = "The assistant is switched off on this server. The dashboard still works."
DAY = "The assistant has used today's free allowance. The dashboard still works."
BUSY = "The assistant is busy right now; try again in a minute. The dashboard still works."
DOWN = "The assistant can't reach its language model right now. The dashboard still works."


def unavailable(exc: groq.GroqUnavailable | None = None) -> Problem:
    """``503 assistant_unavailable`` with a safe detail and ``Retry-After`` when known."""
    if exc is None or str(exc) == "not configured":
        return Problem(503, "assistant_unavailable", OFF)
    reason = str(exc)
    detail = DAY if exc.day_budget else BUSY if ("per-minute" in reason or "rate limited" in reason) else DOWN
    headers = {"Retry-After": str(max(1, math.ceil(exc.retry_after)))} if exc.retry_after else {}
    return Problem(503, "assistant_unavailable", detail, headers=headers, reason=reason)


class NewMessage(BaseModel):
    chat_id: UUID | None = None
    text: str = Field(min_length=1, max_length=1000)
    mode: Literal["chat", "research"] = "chat"
    file_ids: list[UUID] = Field(default_factory=list, max_length=MAX_FILES)
    timezone: str = Field(default="UTC", max_length=64)
    opening: bool = False  # a new chat that answers what the Agent said when it was opened

    @field_validator("text")
    @classmethod
    def _text(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("write a question")
        return v

    @field_validator("timezone")
    @classmethod
    def _timezone(cls, v: str) -> str:
        try:
            ZoneInfo(v)
        except (KeyError, ValueError, OSError):  # an unknown name must not cost the person their question
            return "UTC"
        return v


def chat_summary(row: dict) -> dict:
    return {"id": str(row["id"]), "title": row["title"], "pinned": row["pinned"], "unread": row["unread"], "folder_id": str(row["folder_id"]) if row["folder_id"] else None,
            "created_at": ser.ts(row["created_at"]),
            "updated_at": ser.ts(row["updated_at"])}  # fmt: skip


@router.get("/v1/assistant/briefing")
def get_briefing(ctx: WsCtx) -> dict:
    return briefing.get(ctx)


def answer(ctx, history: list[dict], text: str, *, allowed_tools: Collection[str] | None = None,
           asked: Asked | None = None, on_step: Callable[[str, str], None] | None = None,
           turn: Callable[..., Turn] = Turn):  # fmt: skip
    """One turn on the assistant's model (Azure when set up). When that model cannot answer at
    all (nothing shown and nothing done yet), Groq answers instead, if it is set up. ``allowed_tools``,
    ``asked`` and ``on_step``: see ``Turn``. ``turn``: makes the turn (a channel's has tools of its own)."""
    from api.assistant.orientation import is_overview

    options = {"allowed_tools": allowed_tools, "asked": asked, "on_step": on_step}
    provider, model = groq.chat_provider(ctx.settings)
    try:
        if provider == groq.GROQ and (history or not is_overview(text)):
            groq.check_day_budget(model, "chat")
        return turn(ctx, model, provider=provider, **options).run(history, text)
    except groq.GroqUnavailable as exc:
        backup = groq.fallback_provider(ctx.settings, provider)
        if backup is None:
            raise
        log.warning("assistant: %s unavailable (%s); Groq answers", provider, exc)
        try:
            groq.check_day_budget(backup[1], "chat")
            return turn(ctx, backup[1], provider=backup[0], **options).run(history, text)
        except groq.GroqUnavailable as exc2:
            # Both reasons are short and safe (never the prompt or a provider's message).
            raise groq.GroqUnavailable(f"{provider}: {exc}; {backup[0]}: {exc2}",
                                       retry_after=exc2.retry_after, day_budget=exc2.day_budget) from None


@dataclass(frozen=True)
class Question:
    """A message that passed every check and may be answered."""

    body: NewMessage
    history: list[dict]
    opening: dict | None = None  # {text, links}: what the chat begins with


def _accept(body: NewMessage, ctx) -> Question:
    """The checks before a turn: switched on, within the limits, the chat and the files are the person's."""
    if not ctx.settings.assistant_enabled:
        raise unavailable()
    limiter = ctx.state.limiter
    limiter.hit(f"assistant-user-min:{ctx.user_id}", USER_PER_MINUTE, 60, "too many questions; wait a minute")
    limiter.hit(f"assistant-user-day:{ctx.user_id}", USER_PER_DAY, 86400, f"you have asked today's {USER_PER_DAY} questions")
    said = None
    with ctx.tx() as conn:  # membership checked here, before the workspace's own counter
        history: list[dict] = []
        if body.chat_id is not None:
            if conn.execute("SELECT id FROM biz.chats WHERE id = %s", (body.chat_id,)).fetchone() is None:
                raise not_found("chat not found")
            history = conn.execute(
                "SELECT * FROM (SELECT role, text, cards, created_at, id FROM biz.chat_messages WHERE chat_id = %s"
                " ORDER BY created_at DESC, id DESC LIMIT %s) m ORDER BY created_at, id",
                (body.chat_id, HISTORY_READ),
            ).fetchall()
        elif body.opening:
            kept = conn.execute("SELECT opening FROM biz.agent_prefs WHERE user_id = %s", (ctx.user_id,)).fetchone()
            said = kept and kept["opening"]
            history = [{"role": "assistant", "text": said["text"], "cards": []}] if said else []
        files.usable(conn, body.chat_id, body.file_ids)
    limiter.hit(f"assistant-ws-day:{ctx.workspace_id}", WORKSPACE_PER_DAY, 86400,
                f"this workspace has asked today's {WORKSPACE_PER_DAY} questions")  # fmt: skip
    return Question(body, history, said)


def _turn(q: Question, ctx, on_step: Callable[[str, str], None] | None = None) -> dict:
    """Answer the question and save the turn (``AssistantTurn``)."""
    body = q.body
    asked = Asked(timezone=body.timezone, mode=body.mode, chat_id=body.chat_id, file_ids=tuple(body.file_ids))
    try:
        result = answer(ctx, q.history, body.text, asked=asked, on_step=on_step)
    except groq.GroqUnavailable as exc:
        log.warning("assistant unavailable (%s)", exc)
        raise unavailable(exc) from None
    log.info("assistant turn: %d tool calls, %d cards, source %s%s", result.tool_calls, len(result.cards),
             result.source, f" ({'; '.join(result.notes)})" if result.notes else "")  # fmt: skip
    with ctx.tx() as conn:
        return save(conn, ctx, body.text, result, chat_id=body.chat_id, file_ids=body.file_ids, opening=q.opening)


@router.post("/v1/assistant/messages", status_code=201)
def post_message(body: NewMessage, ctx: WsCtx) -> dict:
    return _turn(_accept(body, ctx), ctx)


@router.post("/v1/assistant/messages/stream")
def stream_message(body: NewMessage, ctx: WsCtx) -> StreamingResponse:
    """The same turn, as it happens: ``step`` lines, then ``done`` with the saved turn or ``error``. The checks
    run first, so a refused message is an ordinary error response."""
    question = _accept(body, ctx)
    return StreamingResponse(_lines(question, ctx), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})  # fmt: skip


async def _lines(question: Question, ctx):
    """The turn runs in its own thread and finishes there: a reader who leaves does not stop it, and it is saved
    either way (it may already have made something). The request ends only after that, because a serverless
    instance may be paused as soon as its response is over."""
    loop, events = asyncio.get_running_loop(), asyncio.Queue()

    def tell(line: dict | None) -> None:
        try:
            loop.call_soon_threadsafe(events.put_nowait, line)
        except RuntimeError:  # the server is stopping: nobody is listening any more
            pass

    def work() -> None:
        try:
            tell({"type": "done", "turn": _turn(question, ctx, lambda step, label: tell({"type": "step", "step": step, "label": label}))})
        except Problem as p:
            tell({"type": "error", "problem": p.body()})
        except PoolTimeout:
            tell({"type": "error", "problem": Problem(503, "internal", "The workspace is busy. Try again in a few seconds.").body()})
        except Exception as exc:
            log.error("assistant stream failed (%s)", type(exc).__name__)
            tell({"type": "error", "problem": Problem(500, "internal", "something went wrong").body()})
        finally:
            tell(None)

    thread = threading.Thread(target=work, name="assistant-turn", daemon=True)
    thread.start()
    try:
        while True:
            try:
                line = await asyncio.wait_for(events.get(), KEEP_ALIVE_SECONDS)
            except TimeoutError:
                yield "\n"
                continue
            if line is None:
                return
            yield json.dumps(line, ensure_ascii=False, separators=(",", ":")) + "\n"
    finally:
        with anyio.CancelScope(shield=True):
            await anyio.to_thread.run_sync(thread.join)


class Decision(BaseModel):
    decision: Literal["confirm", "dismiss"]
    items: list[int] | None = Field(default=None, max_length=16)  # the ticked rows of a card that has rows; none: all


@router.post("/v1/assistant/messages/{message_id}/proposals/{index}")
def decide_proposal(message_id: UUID, index: Annotated[int, Path(ge=0, le=5)], body: Decision, ctx: WsCtx) -> dict:
    return message(proposals.decide(ctx, message_id, index, body.decision, body.items))


@router.get("/v1/assistant/chats")
def list_chats(ctx: WsCtx, limit: Annotated[int, Query(ge=1, le=200)] = 50,
               cursor: Annotated[str | None, Query(max_length=2000)] = None,
               q: Annotated[str | None, Query(min_length=1, max_length=100)] = None, pinned: bool | None = None,
               unread: bool | None = None, folder_id: UUID | None = None) -> dict:  # fmt: skip
    after = pagination.decode(cursor, 2)
    words = re.sub(r"([\\%_])", r"\\\1", q.strip()) if q else ""  # as typed: % and _ are not wildcards
    with ctx.tx() as conn:
        rows = conn.execute(
            "SELECT id, title, pinned, unread, folder_id, created_at, updated_at,"
            "  (SELECT jsonb_build_object('message_id', m.id, 'text', m.text) FROM biz.chat_messages m"
            "   WHERE m.workspace_id = c.workspace_id AND m.chat_id = c.id AND m.text ILIKE %(q)s"
            "   ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS match"
            " FROM biz.chats c"
            " WHERE (%(at)s::text IS NULL OR (updated_at, id) < (%(at)s::timestamptz, %(ai)s::uuid))"
            " AND (%(pinned)s::boolean IS NULL OR pinned = %(pinned)s)"
            " AND (%(unread)s::boolean IS NULL OR unread = %(unread)s)"
            " AND (%(folder)s::uuid IS NULL OR folder_id = %(folder)s)"
            " AND (%(q)s::text IS NULL OR title ILIKE %(q)s OR EXISTS (SELECT 1 FROM biz.chat_messages m"
            "      WHERE m.workspace_id = c.workspace_id AND m.chat_id = c.id AND m.text ILIKE %(q)s))"
            " ORDER BY updated_at DESC, id DESC LIMIT %(n)s",
            {"at": str(after[0]) if after else None, "ai": after[1] if after else None, "n": limit + 1, "pinned": pinned,
             "unread": unread, "folder": folder_id, "q": f"%{words}%" if words else None},
        ).fetchall()  # fmt: skip
    def found(row: dict) -> dict:
        out = chat_summary(row)
        if q and row["match"]:
            out["match"] = {"message_id": row["match"]["message_id"], "snippet": _around(row["match"]["text"], q.strip())}
        return out

    return pagination.page(rows, limit, ["updated_at", "id"], found)


def _around(text: str, words: str) -> str:
    """A line of the message around the words searched for."""
    text = " ".join(text.replace("**", "").replace("\n---\n", " ").split())
    at = max(text.lower().find(words.lower()), 0)
    start = max(at - 30, 0)
    return ("…" if start else "") + text[start : start + 110] + ("…" if start + 110 < len(text) else "")


class ChatPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=TITLE_CHARS)
    pinned: bool | None = None
    folder_id: UUID | None = None  # null takes it out of its folder

    @model_validator(mode="after")
    def _something(self) -> ChatPatch:
        if self.title is None and self.pinned is None and "folder_id" not in self.model_fields_set:
            raise ValueError("give a title, pinned or a folder")
        if self.title is not None:
            self.title = " ".join(self.title.split())
            if not self.title:
                raise ValueError("write a name")
        return self


@router.patch("/v1/assistant/chats/{chat_id}")
def update_chat(chat_id: UUID, body: ChatPatch, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:  # updated_at stays: renaming or pinning a chat is not using it
        row = conn.execute("UPDATE biz.chats SET title = coalesce(%s, title), pinned = coalesce(%s, pinned) WHERE id = %s RETURNING *",
                           (body.title, body.pinned, chat_id)).fetchone()  # fmt: skip
        if row is None:
            raise not_found("chat not found")
        if "folder_id" in body.model_fields_set:
            row = chats.move(conn, chat_id, body.folder_id)
    return chat_summary(row)


@router.get("/v1/assistant/chats/{chat_id}")
def get_chat(chat_id: UUID, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        chat = conn.execute("UPDATE biz.chats SET unread = false WHERE id = %s RETURNING *", (chat_id,)).fetchone()
        if chat is None:
            raise not_found("chat not found")
        rows = conn.execute(
            "SELECT * FROM (SELECT * FROM biz.chat_messages WHERE chat_id = %s ORDER BY created_at DESC, id DESC"
            " LIMIT %s) m ORDER BY created_at, id",
            (chat_id, CHAT_MESSAGES_SHOWN),
        ).fetchall()
        attached = files.of_chat(conn, chat_id)
        source = chat["branched_from"] and conn.execute("SELECT id, title FROM biz.chats WHERE id = %s",
                                                        (chat["branched_from"],)).fetchone()  # fmt: skip
    came = {"id": str(source["id"]), "title": source["title"]} if source else None
    return {**chat_summary(chat), "branched_from": came, "messages": [message(r) for r in rows], "files": attached}


@router.delete("/v1/assistant/chats/{chat_id}", status_code=204)
def delete_chat(chat_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        if conn.execute("DELETE FROM biz.chats WHERE id = %s RETURNING id", (chat_id,)).fetchone() is None:
            raise not_found("chat not found")
    return Response(status_code=204)
