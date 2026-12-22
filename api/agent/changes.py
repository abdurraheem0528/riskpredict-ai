"""What moved since a moment, from ``biz.risks`` and the recorded score history (``biz.risk_history``).

Grouped by story, as the app lists risks (one row per kind of risk at one place). Nothing is
estimated: a score is compared only with one the same engine version recorded, and a risk with no
record from that time is not called up or down.

* new: open now, and not open then (first seen since, or back after it was closed)
* up, down: open then and now, and the score moved by ``MOVE`` points or more
* closed: open then, and since resolved or dismissed
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from api.agent import naming
from api.assistant import names
from api.core import serialize as ser

MOVE = 3.0

# Each risk that is open, or was closed after the moment, with its last recorded score by then.
_ROWS = f"""
SELECT r.id, r.status, r.score, r.first_seen_at, r.engine_version, {ser.STORY_KEY} AS key,
       h.score AS then_score, h.status AS then_status, h.engine_version AS then_version
FROM biz.risks r
JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id
LEFT JOIN LATERAL (
    SELECT x.score, x.status, x.engine_version FROM biz.risk_history x
    WHERE x.workspace_id = r.workspace_id AND x.risk_id = r.id AND x.recorded_at <= %(moment)s
    ORDER BY x.recorded_at DESC, x.id DESC LIMIT 1
) h ON true
WHERE r.workspace_id = %(ws)s AND r.category = ANY(%(categories)s)
  AND (r.status = ANY(%(open)s) OR r.status_changed_at > %(moment)s)
"""


def zone(name: str | None) -> ZoneInfo:
    """The person's time zone; UTC when it is missing or unknown."""
    try:
        return ZoneInfo(name or "UTC")
    except (KeyError, ValueError, OSError):  # ZoneInfoNotFoundError is a KeyError
        return ZoneInfo("UTC")


def since_words(moment: datetime, now: datetime, tz: str | None = "UTC") -> str:
    """"since Friday", "since 15 Dec": the date as people say it."""
    then, today = moment.astimezone(zone(tz)).date(), now.astimezone(zone(tz)).date()
    days = (today - then).days
    if days <= 0:
        return "since earlier today"
    if days == 1:
        return "since yesterday"
    if days < 7:
        return f"since {then:%A}"
    return f"since {naming.short_date(then)}" + ("" if days < 180 else f" {then.year}")


def sentence(new: int, up: int, down: int, closed: int, when: str) -> str:
    """"2 new risks and 1 went up since Friday"; the first count says what is counted."""
    parts: list[str] = []
    for n, before, after in ((new, "new ", ""), (up, "", " went up"), (down, "", " went down"), (closed, "", " closed")):
        if n:
            noun = f"{before}risk{'' if n == 1 else 's'}" if not parts else before.strip()
            parts.append(" ".join(f"{n:,} {noun}{after}".split()))
    return f"{names.join_words(parts)} {when}" if parts else f"Nothing has changed {when}"


def has_history(conn, workspace_id: UUID, moment: datetime) -> bool:
    """Scores were already being recorded at ``moment``: without that, "new" would only mean the workspace is."""
    row = conn.execute("SELECT EXISTS (SELECT 1 FROM biz.risk_history WHERE workspace_id = %s AND recorded_at <= %s) AS ok",
                       (workspace_id, moment)).fetchone()  # fmt: skip
    return bool(row["ok"])


def since(conn, workspace_id: UUID, moment: datetime, *, limit: int = 5, now: datetime | None = None,
          timezone: str | None = "UTC") -> dict:  # fmt: skip
    """``AgentChanges`` for the kinds of risk the workspace follows: at most ``limit`` stories in each
    list, ``total`` counts them all."""
    out = measure(conn, workspace_id, moment, limit=limit, now=now, timezone=timezone)
    return {k: v for k, v in out.items() if k not in ("counts", "when")}


def measure(conn, workspace_id: UUID, moment: datetime, *, limit: int = 5, now: datetime | None = None,
            timezone: str | None = "UTC", categories: list[str] | None = None) -> dict:  # fmt: skip
    """``since`` with the size of each list (``counts``) and the date in words (``when``)."""
    now = _aware(now or datetime.now(UTC))
    moment = _aware(moment)
    if categories is None:
        ws = conn.execute("SELECT interests FROM biz.workspaces WHERE id = %s", (workspace_id,)).fetchone()
        categories = names.followed(ws["interests"] if ws else None)
    stories: dict[str, list[dict]] = {}
    for row in conn.execute(_ROWS, {"ws": workspace_id, "moment": moment, "categories": list(categories),
                                    "open": list(ser.OPEN_STATUSES)}).fetchall():  # fmt: skip
        stories.setdefault(row["key"], []).append(row)

    new, up, down, closed = [], [], [], []  # (risk id, before, after)
    for rows in stories.values():
        open_now = [r for r in rows if r["status"] in ser.OPEN_STATUSES]
        open_then = [r for r in rows if _was_open(r, moment)]
        top = max(open_now or rows, key=lambda r: (r["score"], r["id"]))  # the one the app lists for the story
        if open_now and not open_then:
            new.append((top["id"], None, top["score"]))
        elif open_now:
            was = max((r for r in open_then if r["then_score"] is not None), key=lambda r: r["then_score"], default=None)
            if was is None or was["then_version"] != top["engine_version"]:
                continue  # nothing recorded then, or another engine's score: not comparable
            moved = round(top["score"] - was["then_score"], 1)
            if abs(moved) >= MOVE:
                (up if moved > 0 else down).append((top["id"], was["then_score"], top["score"]))
        elif open_then:
            last = max(open_then, key=lambda r: (r["score"], r["id"]))
            closed.append((last["id"], last["score"], None))
    new.sort(key=lambda c: (-c[2], str(c[0])))
    for moves in (up, down):
        moves.sort(key=lambda c: (-abs(c[2] - c[1]), str(c[0])))
    closed.sort(key=lambda c: (-c[1], str(c[0])))

    lists = {"new": new, "up": up, "down": down, "closed": closed}
    shown = {k: v[:limit] for k, v in lists.items()}
    risks = _risks(conn, [c[0] for v in shown.values() for c in v])
    counts, when = {k: len(v) for k, v in lists.items()}, since_words(moment, now, timezone)
    return {
        "since": ser.ts(moment),
        "when": when,
        "counts": counts,
        "text": sentence(**counts, when=when),
        **{k: [_change(risks[c[0]], c[1], c[2]) for c in v] for k, v in shown.items()},
        "total": sum(counts.values()),
    }


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _was_open(row: dict, moment: datetime) -> bool:
    """Open at the moment: its last record by then says so, or (none kept) it had already been seen."""
    if row["then_status"] is not None:
        return row["then_status"] in ser.OPEN_STATUSES
    return row["first_seen_at"] <= moment


def _risks(conn, ids: list[UUID]) -> dict[UUID, dict]:
    if not ids:
        return {}
    rows = conn.execute(ser.RISK_SELECT + " WHERE r.id = ANY(%s)", (ids,)).fetchall()
    return {r["id"]: ser.risk(r) for r in rows}


def _change(risk: dict, before: float | None, after: float | None) -> dict:
    return {"risk_id": risk["id"], "name": naming.story_name(risk), "entity": risk["entity"]["name"],
            "before": ser.r1(before), "after": ser.r1(after),
            "level": names.level(after if after is not None else before)}  # fmt: skip
