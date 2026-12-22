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

from api.agent import activity, teamwork
from api.agent.kits import ALL as KITS
from api.context import Ctx
from api.core import serialize as ser
from api.core.errors import Problem, conflict, invalid, not_found
from api.ratelimit import RateLimiter
from api.routes import collaboration, compliance, data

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


def _risk_status(ctx: Ctx, conn, p: dict) -> None:
    rows = teamwork.story_rows(conn, p["risk_id"])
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


def _tasks(ctx: Ctx, conn, p: dict) -> list[tuple[str, str]]:
    """Add the ticked tasks (``p["rows"]``), all of them or none; what happened to each row of the card."""
    out: list[tuple[str, str]] = []
    open_now = teamwork.load(conn)
    for i, t in enumerate(p["tasks"]):
        if i not in p["rows"]:
            out.append(("skipped", "Left out"))
            continue
        gone = f"so none were added. Untick “{t['title']}” and add the rest."
        if t["kind"] == "risk" and conn.execute("SELECT 1 FROM biz.risks WHERE id = %s", (t["risk_id"],)).fetchone() is None:
            raise not_found(f"A risk here is no longer there, {gone}")
        if t["regulation_id"] and conn.execute("SELECT 1 FROM biz.compliance_regulations WHERE id = %s",
                                               (t["regulation_id"],)).fetchone() is None:  # fmt: skip
            raise not_found(f"A regulation here was removed, {gone}")
        if found := teamwork.already(conn, open_now, t):  # added by someone else since this was written
            out.append(("already", f"Already on the list: {teamwork.has_it(found)}"))
            continue
        common = {"title": t["title"], "assignee_name": t["assignee_name"], "due_date": t["due_date"]}
        if t["kind"] == "risk":
            collaboration.create_risk_task(t["risk_id"], collaboration.MitigationTaskCreate(**common), ctx)
        else:
            body = compliance.ComplianceTaskCreate(**common, regulation_id=t["regulation_id"], priority=t["priority"] or "medium")
            compliance.create_compliance_task(body, ctx)
        out.append(("done", "Added"))
    return out


def _task_change(ctx: Ctx, conn, p: dict) -> None:
    risk = p["kind"] == "risk"
    table = "biz.mitigation_tasks" if risk else "biz.compliance_tasks"
    row = conn.execute(f"SELECT * FROM {table} WHERE id = %s FOR UPDATE", (p["task_id"],)).fetchone()
    if row is None:
        raise not_found("This task was deleted since, so there is nothing to change.")
    now = {k: (row[k].isoformat() if k == "due_date" and row[k] else row[k]) for k in p["patch"]}
    patch = {k: v for k, v in p["patch"].items() if now[k] != v}
    if not patch:
        return  # someone else did it in the meantime
    if any(now[k] != p["before"][k] for k in patch):
        raise conflict(f"“{p['title']}” changed after this was written. Ask me again if you still want it.")
    if risk:
        collaboration.update_mitigation_task(UUID(p["task_id"]), collaboration.MitigationTaskPatch(**patch), ctx)
    else:
        compliance.update_compliance_task(UUID(p["task_id"]), compliance.ComplianceTaskPatch(**patch), ctx)


def _channel_post(ctx: Ctx, conn, p: dict) -> None:
    from api.agent import channels

    if p["document_id"]:
        doc = conn.execute("SELECT title, version FROM biz.agent_documents WHERE id = %s", (p["document_id"],)).fetchone()
        if doc is None:
            raise not_found("The document was deleted, so there is nothing to share.")
        if doc["version"] != p["document_version"]:
            raise conflict(f"“{doc['title']}” was updated after this was written. Ask me again to share the new version.")
    channels.post(ctx, p["channel_id"], body=p["body"], document_id=p["document_id"], approver_id=p["approver_id"])


# ``run(ctx, conn, payload)``. A card with ``items`` also gets ``payload["rows"]`` and returns what became of each row.
RUN: dict[str, Callable[[Ctx, object, dict], list[tuple[str, str]] | None]] = {
    "risk_status": _risk_status,
    "tasks": _tasks,
    "task_change": _task_change,
    "channel_post": _channel_post,
    **{action: run for kit in KITS for action, run in kit.confirmed.items()},
}


def _ticked(card: dict, items: list[int] | None) -> list[int]:
    """The rows to do: all of them when none are named."""
    rows = card.get("items")
    if items is None:
        return list(range(len(rows or [])))
    if not rows or not items or any(i < 0 or i >= len(rows) for i in items):
        raise invalid([{"field": "/items", "message": "tick at least one row of the card"}], "Tick at least one.")
    return sorted(set(items))


def decide(ctx: Ctx, message_id: UUID, index: int, decision: str, items: list[int] | None = None, *, beforehand: bool = False) -> dict:
    """Confirm or dismiss the card at ``index``: the message row as it is now. ``items``: the ticked rows of a card that has
    rows. Clicking again changes nothing; ``409`` only when a dismissed card is confirmed. ``beforehand``: nobody clicked,
    the person had allowed it on the task that proposes it."""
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
        changed = None
        if decision == "confirm":
            rows = _ticked(card, items)
            payload = {**card["payload"], "rows": rows} if card.get("items") else card["payload"]
            try:
                done = RUN[card["action"]](_inside(ctx, conn), conn, payload)
            except Problem as p:
                if p.status == 403:
                    raise Problem(403, "forbidden", "Your account can look at risks but not change them.") from None
                raise
            for item, (state, note) in zip(card.get("items") or [], done or [], strict=False):
                item.update(state=state, note=note)
            changed = _record_words(card)
        card["state"] = "done" if decision == "confirm" else "dismissed"
        proposals = [c["state"] for c in cards if c["kind"] == "proposal"]
        outcome = "waiting" if "proposed" in proposals else "done" if "done" in proposals else "declined"
        me = conn.execute("SELECT coalesce(nullif(display_name, ''), email) AS name FROM biz.users WHERE id = %s",
                          (ctx.user_id,)).fetchone()  # fmt: skip
        activity.decided(conn, message_id, changed=changed, by=me["name"] + (", beforehand" if beforehand else ""), outcome=outcome)
        return conn.execute("UPDATE biz.chat_messages SET cards = %s WHERE id = %s RETURNING *",
                            (Jsonb(cards), message_id)).fetchone()  # fmt: skip


def _record_words(card: dict) -> str:
    """What a confirmed card changed, as the record says it."""
    added = [i["title"] for i in card.get("items") or [] if i.get("state") == "done"]
    if card.get("items"):
        return f"Added {len(added)} task{'' if len(added) == 1 else 's'}: {'; '.join(added)}" if added else "No task added: all were there already"
    return f"{card['done_label']}: {card['title']}"
