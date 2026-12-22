"""Carrying out what the assistant proposed, once the person confirms it (docs/agent.md, rule 1).

A proposal is a card on a saved reply. Confirming it locks that message, runs the function the normal endpoint uses,
with the person's own role and its checks, and marks the card done: all in one transaction, so a change is made
exactly once, and a failure leaves the card waiting with a clear reason. Those functions open their own transaction;
here it is a savepoint inside this one (``_inside``), because an instance has only two database connections and a
request that waits for a second while holding the first can block every other one.
"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import replace
from uuid import UUID

from psycopg.types.json import Jsonb

from api.agent.kits import ALL as KITS
from api.context import Ctx
from api.core import serialize as ser
from api.core.errors import Problem, conflict, not_found
from api.ratelimit import RateLimiter
from api.routes import collaboration, data

# A new status covers the risk as the app shows it: every supplier it reaches, except those already further along.
COVERS = {"acknowledged": ("open",), "mitigating": ("open", "acknowledged"), "dismissed": ser.OPEN_STATUSES}


class _Joined:
    """Stands in for the database while a transaction is open: ``tx`` is a savepoint in it."""

    def __init__(self, conn):
        self.conn = conn

    @contextmanager
    def tx(self):
        with self.conn.transaction():
            yield self.conn


def _inside(ctx: Ctx, conn) -> Ctx:
    """The same request, for a function that opens its own transactions: they join the one already open. Every
    check in ``Ctx.tx`` (session, membership, role, executives) runs again, as for the normal endpoint."""
    joined = _Joined(conn)
    state = replace(ctx.state, db=joined, limiter=RateLimiter(joined, ctx.settings.jwt_signing_key))
    return replace(ctx, state=state)  # the same class too: a task's run has no session to check


def _story(conn, risk_id: str) -> list[dict]:
    """The rows of one risk as the app shows it (a kind of risk at one place), the given one first."""
    key = ser.place_key_sql
    return conn.execute(
        f"SELECT r.id, r.status FROM biz.risks r JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id"
        f" JOIN (SELECT a.category, {key('a', 'b')} AS key FROM biz.risks a JOIN biz.entities b"
        "        ON b.workspace_id = a.workspace_id AND b.id = a.entity_id WHERE a.id = %(id)s) s"
        f"   ON s.category = r.category AND s.key = {key('r', 'e')}"
        " ORDER BY r.id = %(id)s DESC, r.score DESC, r.id",
        {"id": risk_id},
    ).fetchall()


def _risk_status(ctx: Ctx, conn, p: dict) -> None:
    rows = _story(conn, p["risk_id"])
    if not rows or str(rows[0]["id"]) != p["risk_id"]:
        raise not_found("This risk is no longer here.")
    now, status = rows[0]["status"], p["status"]
    if now == status:
        return  # someone else did it in the meantime: it is as the person wants it
    if now != p["from"]:
        raise conflict(f"This risk is {now} now: it changed after this was written. Ask me again if you still want it.")
    covers = COVERS.get(status, (now,))
    for i, r in enumerate(rows):
        if i == 0 or r["status"] in covers:
            data.update_risk(r["id"], data.RiskPatch(status=status), ctx)


def _risk_task(ctx: Ctx, conn, p: dict) -> None:
    if conn.execute("SELECT 1 FROM biz.risks WHERE id = %s", (p["risk_id"],)).fetchone() is None:
        raise not_found("This risk is no longer here.")
    body = collaboration.MitigationTaskCreate(title=p["title"], assignee_name=p["assignee_name"], due_date=p["due_date"])
    collaboration.create_risk_task(p["risk_id"], body, ctx)


def _channel_post(ctx: Ctx, conn, p: dict) -> None:
    from api.agent import channels

    if p["document_id"]:
        doc = conn.execute("SELECT title, version FROM biz.agent_documents WHERE id = %s", (p["document_id"],)).fetchone()
        if doc is None:
            raise not_found("The document was deleted, so there is nothing to share.")
        if doc["version"] != p["document_version"]:
            raise conflict(f"“{doc['title']}” was updated after this was written. Ask me again to share the new version.")
    channels.post(ctx, p["channel_id"], body=p["body"], document_id=p["document_id"], approver_id=p["approver_id"])


RUN: dict[str, Callable[[Ctx, object, dict], None]] = {
    "risk_status": _risk_status,
    "risk_task": _risk_task,
    "channel_post": _channel_post,
    **{action: run for kit in KITS for action, run in kit.confirmed.items()},
}


def decide(ctx: Ctx, message_id: UUID, index: int, decision: str) -> dict:
    """Confirm or dismiss the card at ``index``: the message row as it is now. Clicking again changes nothing;
    ``409`` only when a dismissed card is confirmed."""
    with ctx.tx() as conn:
        row = conn.execute("SELECT * FROM biz.chat_messages WHERE id = %s AND role = 'assistant' FOR UPDATE",
                           (message_id,)).fetchone()  # fmt: skip
        cards = row["cards"] if row else []
        if index >= len(cards) or cards[index]["kind"] != "proposal":
            raise not_found("There is nothing to confirm here.")
        card = cards[index]
        if card["state"] == "dismissed" and decision == "confirm":
            raise conflict("You chose not to do this. Ask me again if you want it after all.")
        if card["state"] != "proposed":
            return row
        if decision == "confirm":
            try:
                RUN[card["action"]](_inside(ctx, conn), conn, card["payload"])
            except Problem as p:
                if p.status == 403:
                    raise Problem(403, "forbidden", "Your account can look at risks but not change them.") from None
                raise
        card["state"] = "done" if decision == "confirm" else "dismissed"
        return conn.execute("UPDATE biz.chat_messages SET cards = %s WHERE id = %s RETURNING *",
                            (Jsonb(cards), message_id)).fetchone()  # fmt: skip
