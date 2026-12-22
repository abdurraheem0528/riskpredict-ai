"""Keeping a finished turn: the chat, the person's message, and the reply with its cards.

One place, because a turn can be asked in the chat (``api/routes/assistant.py``) or run by a task when nobody is looking
(``api/agent``), and both leave the same rows behind.
"""

from __future__ import annotations

from collections.abc import Collection
from typing import TYPE_CHECKING
from uuid import UUID

from psycopg.types.json import Jsonb

from api.agent import activity
from api.assistant import cards as cardmod
from api.core import serialize as ser
from api.core.errors import not_found

if TYPE_CHECKING:  # the worker begins chats too, with no web framework and no model
    from api.assistant.turn import TurnResult

TITLE_CHARS = 120
_INSERT = ("INSERT INTO biz.chat_messages (workspace_id, chat_id, role, text, cards, focus, model, source, links, trace)"
           " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *")  # fmt: skip


def title_of(text: str) -> str:
    t = " ".join(text.split())
    return t if len(t) <= TITLE_CHARS else t[: TITLE_CHARS - 1].rstrip() + "…"


def message(row: dict) -> dict:
    """``AssistantMessage``."""
    out = {"id": str(row["id"]), "role": row["role"], "text": row["text"], "created_at": ser.ts(row["created_at"])}
    if row["role"] == "assistant":
        out.update(cards=row["cards"] or [], links=row["links"], focus=row["focus"], source=row["source"], model=row["model"],
                   trace=row["trace"])  # fmt: skip
    else:
        out["files"] = row["cards"] or []  # a question has no cards: the column keeps what was attached, {id, name}
    return out


def say(conn, who, chat_id: UUID, text: str, *, links: list[dict] | None = None, cards: list[dict] | None = None) -> dict:
    """Something the Agent says that no model wrote. The saved row."""
    cards = cards or []
    return conn.execute(_INSERT, (who.workspace_id, chat_id, "assistant", text, Jsonb(cards), Jsonb(cardmod.focus(cards)), None,
                                  "template", Jsonb(links or []), Jsonb([]))).fetchone()  # fmt: skip


def begin(conn, who, title: str, text: str, *, links: list[dict] | None = None, cards: list[dict] | None = None) -> UUID:
    """A chat that the Agent begins. It is unread until the person opens it."""
    chat_id = conn.execute("INSERT INTO biz.chats (workspace_id, user_id, title, unread) VALUES (%s, %s, %s, true) RETURNING id",
                           (who.workspace_id, who.user_id, title_of(title))).fetchone()["id"]  # fmt: skip
    say(conn, who, chat_id, text, links=links, cards=cards)
    return chat_id


def save(conn, who, question: str, result: TurnResult, *, chat_id: UUID | None = None, title: str | None = None,
         file_ids: Collection[UUID] = (), opening: dict | None = None, source: str = "chat",
         task_id: UUID | None = None) -> dict:  # fmt: skip
    """The turn in the person's chat, a new one when ``chat_id`` is None: ``AssistantTurn``. ``opening`` ({text, links}) is
    what the Agent said before the question, in a new chat that begins with it. The request is recorded (``activity``);
    ``source`` is "task" with its ``task_id`` when a task asked it and nobody was there."""
    from api.agent import files

    if chat_id is None:
        chat_id = conn.execute("INSERT INTO biz.chats (workspace_id, user_id, title) VALUES (%s, %s, %s) RETURNING id",
                               (who.workspace_id, who.user_id, title_of(title or question))).fetchone()["id"]  # fmt: skip
    elif conn.execute("UPDATE biz.chats SET updated_at = now() WHERE id = %s RETURNING id", (chat_id,)).fetchone() is None:
        raise not_found("chat not found")  # deleted while the turn ran
    attached = files.attach(conn, who, chat_id, list(file_ids))
    if opening:
        say(conn, who, chat_id, opening["text"], links=opening["links"])
    mine = conn.execute(_INSERT, (who.workspace_id, chat_id, "user", question, Jsonb(attached), None, None, None, Jsonb([]),
                                  Jsonb([]))).fetchone()  # fmt: skip
    reply = conn.execute(_INSERT, (who.workspace_id, chat_id, "assistant", result.text, Jsonb(result.cards), Jsonb(result.focus),
                                   result.model, result.source, Jsonb(result.links), Jsonb(result.looked_at))).fetchone()  # fmt: skip
    outcome = "failed" if result.failed else "waiting" if result.waiting else "done"
    activity.record(conn, who, source=source, request=question, looked_at=result.looked_at, changed=result.changed, outcome=outcome,
                    chat_id=chat_id, message_id=reply["id"], task_id=task_id)  # fmt: skip
    return {"chat_id": str(chat_id), "user_message": message(mine),
            "assistant_message": {**message(reply), "suggestions": result.suggestions}}  # fmt: skip
