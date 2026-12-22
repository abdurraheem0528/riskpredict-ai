"""The record of what the Agent did for a person: who asked, what it looked at, what changed, who confirmed it, how it ended.

One row per question, task run or channel answer (``biz.agent_activity``), written in the transaction that saves the reply.
Everything is in words a person reads: never an id, a tool's name or a prompt. Only its person can read it.
"""

from __future__ import annotations

from collections.abc import Iterable
from uuid import UUID

REQUEST_CHARS = 300
LINES = 12


def _lines(values: Iterable[str]) -> list[str]:
    return [" ".join(v.split())[:200] for v in dict.fromkeys(v for v in values if v)][:LINES]


def record(conn, who, *, source: str, request: str, looked_at: Iterable[str] = (), changed: Iterable[str] = (),
           outcome: str = "done", chat_id: UUID | str | None = None, message_id: UUID | str | None = None,
           task_id: UUID | str | None = None, channel_id: UUID | str | None = None) -> UUID:  # fmt: skip
    """``source``: chat, task or channel. ``outcome``: done, waiting (something still needs a click), declined or failed."""
    request = " ".join(request.split())
    row = conn.execute(
        "INSERT INTO biz.agent_activity (workspace_id, user_id, source, request, looked_at, changed, outcome, chat_id, message_id,"
        " task_id, channel_id) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id",
        (who.workspace_id, who.user_id, source, request if len(request) <= REQUEST_CHARS else request[: REQUEST_CHARS - 1] + "…",
         _lines(looked_at), _lines(changed), outcome, chat_id, message_id, task_id, channel_id),
    ).fetchone()  # fmt: skip
    return row["id"]


def decided(conn, message_id: UUID | str, *, changed: str | None, by: str, outcome: str) -> None:
    """Someone confirmed or dismissed what this reply proposed. ``outcome`` is how the whole request stands now."""
    conn.execute(
        "UPDATE biz.agent_activity SET outcome = %s, approved_by = CASE WHEN %s::text IS NULL THEN approved_by ELSE %s END,"
        " changed = CASE WHEN %s::text IS NULL THEN changed ELSE changed || %s::text END, updated_at = now() WHERE message_id = %s",
        (outcome, changed, by[:200], changed, changed, message_id),
    )
