"""The assistant: the opening briefing, chat messages and chat history (``api/assistant``).

Chats are private to the user who started them (RLS checks both ``app.workspace_id`` and
``app.user_id``). Limits: 6 messages a minute and 80 a day per user, 300 a day per workspace
(``biz.rate_hit``). When Groq is not configured, out of today's allowance or down, messages
answer ``503 assistant_unavailable``; the briefing falls back to its template instead.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Collection
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field, field_validator

from api import pagination
from api.assistant import briefing
from api.assistant.turn import Turn
from api.context import WsCtx
from api.core import groq
from api.core import serialize as ser
from api.core.errors import Problem, not_found

log = logging.getLogger("riskpredict.assistant")
router = APIRouter(tags=["assistant"])

USER_PER_MINUTE = 6
USER_PER_DAY = 80
WORKSPACE_PER_DAY = 300
TITLE_CHARS = 120
HISTORY_READ = 6
CHAT_MESSAGES_SHOWN = 200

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

    @field_validator("text")
    @classmethod
    def _text(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("write a question")
        return v


def message(row: dict) -> dict:
    out = {"id": str(row["id"]), "role": row["role"], "text": row["text"], "created_at": ser.ts(row["created_at"])}
    if row["role"] == "assistant":
        out.update(cards=row["cards"] or [], focus=row["focus"], source=row["source"], model=row["model"])
    return out


def chat_summary(row: dict) -> dict:
    return {"id": str(row["id"]), "title": row["title"], "created_at": ser.ts(row["created_at"]),
            "updated_at": ser.ts(row["updated_at"])}  # fmt: skip


def title_of(text: str) -> str:
    t = " ".join(text.split())
    return t if len(t) <= TITLE_CHARS else t[: TITLE_CHARS - 1].rstrip() + "…"


@router.get("/v1/assistant/briefing")
def get_briefing(ctx: WsCtx) -> dict:
    return briefing.get(ctx)


def answer(ctx, history: list[dict], text: str, *, allowed_tools: Collection[str] | None = None):
    """One turn on the assistant's model (Azure when set up). When that model cannot answer at
    all (nothing shown yet), Groq answers instead, if it is set up. ``allowed_tools``: see ``Turn``."""
    from api.assistant.orientation import is_overview

    provider, model = groq.chat_provider(ctx.settings)
    try:
        if provider == groq.GROQ and (history or not is_overview(text)):
            groq.check_day_budget(model, "chat")
        return Turn(ctx, model, provider=provider, allowed_tools=allowed_tools).run(history, text)
    except groq.GroqUnavailable as exc:
        backup = groq.fallback_provider(ctx.settings, provider)
        if backup is None:
            raise
        log.warning("assistant: %s unavailable (%s); Groq answers", provider, exc)
        try:
            groq.check_day_budget(backup[1], "chat")
            return Turn(ctx, backup[1], provider=backup[0], allowed_tools=allowed_tools).run(history, text)
        except groq.GroqUnavailable as exc2:
            # Both reasons are short and safe (never the prompt or a provider's message).
            raise groq.GroqUnavailable(f"{provider}: {exc}; {backup[0]}: {exc2}",
                                       retry_after=exc2.retry_after, day_budget=exc2.day_budget) from None


@router.post("/v1/assistant/messages", status_code=201)
def post_message(body: NewMessage, ctx: WsCtx) -> dict:
    settings = ctx.settings
    if not settings.assistant_enabled:
        raise unavailable()
    limiter = ctx.state.limiter
    limiter.hit(f"assistant-user-min:{ctx.user_id}", USER_PER_MINUTE, 60, "too many questions; wait a minute")
    limiter.hit(f"assistant-user-day:{ctx.user_id}", USER_PER_DAY, 86400, f"you have asked today's {USER_PER_DAY} questions")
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
    limiter.hit(f"assistant-ws-day:{ctx.workspace_id}", WORKSPACE_PER_DAY, 86400,
                f"this workspace has asked today's {WORKSPACE_PER_DAY} questions")  # fmt: skip
    try:
        result = answer(ctx, history, body.text)
    except groq.GroqUnavailable as exc:
        log.warning("assistant unavailable (%s)", exc)
        raise unavailable(exc) from None
    log.info("assistant turn: %d tool calls, %d cards, source %s%s", result.tool_calls, len(result.cards),
             result.source, f" ({'; '.join(result.notes)})" if result.notes else "")  # fmt: skip
    with ctx.tx() as conn:
        chat_id = body.chat_id
        if chat_id is None:
            chat_id = conn.execute(
                "INSERT INTO biz.chats (workspace_id, user_id, title) VALUES (%s, %s, %s) RETURNING id",
                (ctx.workspace_id, ctx.user_id, title_of(body.text)),
            ).fetchone()["id"]
        elif conn.execute("UPDATE biz.chats SET updated_at = now() WHERE id = %s RETURNING id", (chat_id,)).fetchone() is None:
            raise not_found("chat not found")  # deleted while the turn ran
        insert = ("INSERT INTO biz.chat_messages (workspace_id, chat_id, role, text, cards, focus, model, source)"
                  " VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING *")  # fmt: skip
        mine = conn.execute(insert, (ctx.workspace_id, chat_id, "user", body.text, Jsonb([]), None, None, None)).fetchone()
        reply = conn.execute(insert, (ctx.workspace_id, chat_id, "assistant", result.text, Jsonb(result.cards),
                                      Jsonb(result.focus), result.model, result.source)).fetchone()  # fmt: skip
    return {"chat_id": str(chat_id), "user_message": message(mine),
            "assistant_message": {**message(reply), "suggestions": result.suggestions}}  # fmt: skip


@router.get("/v1/assistant/chats")
def list_chats(ctx: WsCtx, limit: Annotated[int, Query(ge=1, le=200)] = 50,
               cursor: Annotated[str | None, Query(max_length=2000)] = None) -> dict:  # fmt: skip
    after = pagination.decode(cursor, 2)
    with ctx.tx() as conn:
        rows = conn.execute(
            "SELECT id, title, created_at, updated_at FROM biz.chats"
            " WHERE (%(at)s::text IS NULL OR (updated_at, id) < (%(at)s::timestamptz, %(ai)s::uuid))"
            " ORDER BY updated_at DESC, id DESC LIMIT %(n)s",
            {"at": str(after[0]) if after else None, "ai": after[1] if after else None, "n": limit + 1},
        ).fetchall()
    return pagination.page(rows, limit, ["updated_at", "id"], chat_summary)


@router.get("/v1/assistant/chats/{chat_id}")
def get_chat(chat_id: UUID, ctx: WsCtx) -> dict:
    with ctx.tx() as conn:
        chat = conn.execute("SELECT * FROM biz.chats WHERE id = %s", (chat_id,)).fetchone()
        if chat is None:
            raise not_found("chat not found")
        rows = conn.execute(
            "SELECT * FROM (SELECT * FROM biz.chat_messages WHERE chat_id = %s ORDER BY created_at DESC, id DESC"
            " LIMIT %s) m ORDER BY created_at, id",
            (chat_id, CHAT_MESSAGES_SHOWN),
        ).fetchall()
    return {**chat_summary(chat), "messages": [message(r) for r in rows]}


@router.delete("/v1/assistant/chats/{chat_id}", status_code=204)
def delete_chat(chat_id: UUID, ctx: WsCtx) -> Response:
    with ctx.tx() as conn:
        if conn.execute("DELETE FROM biz.chats WHERE id = %s RETURNING id", (chat_id,)).fetchone() is None:
            raise not_found("chat not found")
    return Response(status_code=204)
