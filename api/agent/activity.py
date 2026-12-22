"""The record of what the Agent did for a person: who asked, what it looked at, what changed, who confirmed it, how it ended.

One row per question, task run or channel answer (``biz.agent_activity``), written in the transaction that saves the reply.
Everything is in words a person reads: never an id, a tool's name or a prompt. Only its person can read it.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from uuid import UUID

from api.core import serialize as ser

REQUEST_CHARS = 300
LINES = 12
# What a tool read, as the record names it. One that changes something is told under "changed" instead; a tool that is
# not here and only reads is named by what it shows while it runs.
LOOKED = {
    "list_risks": "Open risks", "find_entities": "Your suppliers and sites", "get_sources": "Your sources",
    "search_events": "News and alerts from the feeds", "get_series": "Figures over time from the feeds",
    "recent_anomalies": "Unusual movements in the feeds", "check_sanctions": "The sanctions lists",
    "what_changed": "Earlier risk scores", "list_tasks": "Your scheduled reports and alerts", "open_page": "",
    "team_tasks": "The team's tasks", "compare_suppliers": "Your suppliers, side by side",
    "compliance_status": "Compliance records", "data_gaps": "Your suppliers and sources, for gaps",
    "propose_tasks": "The team's tasks", "propose_task_change": "The team's tasks", "propose_risk_status": "Open risks",
    "get_risk": "A risk and its evidence", "run_scenario": "A what-if in the risk engine", "search_web": "", "read_pages": "", "ask_specialists": "",
}  # fmt: skip
SUMMARY = "Your risk summary"  # what every answer starts from


def _lines(values: Iterable[str]) -> list[str]:
    return [" ".join(v.split())[:200] for v in dict.fromkeys(v for v in values if v)][:LINES]


def looked(name: str, card: dict | None, label: str, acts: bool) -> str:
    """What one tool call read, in words; "" when there is nothing to say (web pages are counted at the end)."""
    if card and name == "get_risk":
        return f"{card['risk']['title']}: the risk and its evidence"
    if card and name == "run_scenario":
        return f"What-if: {card['name']}"
    return LOOKED.get(name, "" if acts else label)


def lines_looked(read: list[str], cards: list[dict], files: list[str]) -> list[str]:
    """The lines of one answer: what its tools read, the web pages found and the files read."""
    pages = sum(len(c["results"]) for c in cards if c["kind"] == "web")
    out = [*read, *([f"{pages} web page{'' if pages == 1 else 's'}"] if pages else []), *(f"The file {n}" for n in files)]
    return _lines(out) or [SUMMARY]


def changed(name: str, result: dict) -> str:
    """What one action changed, shortly: "Made the board deck “…”"."""
    title = result.get("title")
    if name == "write_report":
        return f"Wrote the research report “{title}”"
    if name == "draft_email":
        return f"Wrote “{title}”, not sent"
    if name in ("make_document", "make_heatmap", "make_dashboard"):
        return f"Made the {result.get('kind', 'document')} “{title}”"
    if name == "schedule_report":
        return f"Scheduled “{title}”"
    if name == "watch":
        return f"Set the alert “{title}”"
    if name == "change_task":
        return f"{ {'paused': 'Paused', 'active': 'Resumed', 'deleted': 'Deleted'}.get(result.get('state'), 'Changed')} “{title}”"
    if name in ("remember", "forget"):
        return "Saved a note" if name == "remember" else "Removed a note"
    return " ".join(result.get("done", "").replace("**", "").split())[:160]


def as_json(row: dict) -> dict:
    """``AgentActivity``."""
    if row["chat_id"]:
        link = {"label": "Open the conversation", "to": f"/agent?chat={row['chat_id']}"}
    elif row["task_id"]:
        link = {"label": "Open Tasks", "to": "/agent?view=tasks"}
    elif row["channel_id"]:
        link = {"label": "Open the channel", "to": f"/agent?channel={row['channel_id']}"}
    else:
        link = None
    return {"id": str(row["id"]), "at": ser.ts(row["created_at"]), "source": row["source"], "request": row["request"],
            "looked_at": row["looked_at"], "changed": row["changed"], "outcome": row["outcome"], "approved_by": row["approved_by"],
            "link": link}  # fmt: skip


def listing(conn, *, limit: int, after: list | None = None) -> list[dict]:
    """The person's own record, newest first: ``limit + 1`` rows, after a ``(created_at, id)`` cursor."""
    at, last = (datetime.fromisoformat(after[0]), after[1]) if after else (None, None)
    return conn.execute(
        "SELECT * FROM biz.agent_activity WHERE (%(at)s::timestamptz IS NULL OR (created_at, id) < (%(at)s, %(id)s::uuid))"
        " ORDER BY created_at DESC, id DESC LIMIT %(n)s", {"at": at, "id": last, "n": limit + 1}).fetchall()  # fmt: skip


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
