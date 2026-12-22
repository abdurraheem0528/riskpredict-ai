"""Open stories, their levels, the workspace's sources and feed health, and the compact snapshot
the assistant starts from. Every query here is an existing one (``api.routes.data``,
``api.core.serialize``); this module only shapes the rows."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

from api.agent.naming import story_name
from api.assistant import names
from api.core import serialize as ser
from api.routes import data

SNAPSHOT_STORIES = 8
TITLE_CHARS = 100
# feeds.source_health statuses the dashboard counts as live (web/src/lib/feeds.ts).
LIVE_STATUSES = ("ok", "empty", "partial")


def short(text: str | None, n: int = TITLE_CHARS) -> str:
    t = " ".join(str(text or "").split())
    return t if len(t) <= n else t[: n - 1].rstrip() + "…"


def workspace(conn, workspace_id: UUID) -> dict:
    return conn.execute("SELECT id, name, interests FROM biz.workspaces WHERE id = %s", (workspace_id,)).fetchone()


def chokepoint_of(risk: dict) -> str | None:
    w = risk.get("where") or {}
    return w.get("match_value") if w.get("match_type") == "chokepoint" else None


def story_row(row: dict) -> dict:
    """A ``RISK_SELECT`` row (a story's top risk) as a compact row: ids, short text and numbers."""
    r = ser.risk(row)
    st = r["story"]
    where = r["where"] or {}
    return {
        "id": r["id"],
        "title": short(story_name(r)),  # the app's name for it, never the headline the engine wrote
        "name": story_name(r),  # the same, whole: cards saved before this had the headline as their title
        "category": r["category"],
        "category_name": names.category_name(r["category"]),
        "score": r["score"],
        "level": names.level(r["score"]),
        "place": where.get("label") or r["place"],
        "where": r["where"],
        "countries": r["countries"],
        "ports": r["ports"],
        "chokepoint": chokepoint_of(r),
        "entity": {"id": r["entity"]["id"], "name": r["entity"]["name"], "kind": r["entity"]["kind"]},
        "entity_count": st["entity_count"],
        "supplier_count": st["kind_counts"].get("supplier", 0),
        "signal_count": r["evidence_count"],
        "first_seen_at": r["first_seen_at"],
        "last_seen_at": r["last_seen_at"],
    }


def level_counts(stories: list[dict], categories: list[str]) -> dict:
    """``{total, low, medium, high, critical}`` over ``data.story_scores`` rows in ``categories``."""
    out = {"total": 0, **{lv: 0 for lv in names.LEVELS}}
    for s in stories:
        if s["category"] in categories:
            out["total"] += 1
            out[names.level(s["score"])] += 1
    return out


def not_followed(stories: list[dict], categories: list[str]) -> dict[str, int]:
    """Open stories per category the workspace does not follow (only those with any)."""
    out: dict[str, int] = {}
    for s in stories:
        if s["category"] not in categories:
            out[s["category"]] = out.get(s["category"], 0) + 1
    return out


def sources(conn) -> list[dict]:
    rows = conn.execute(ser.SOURCE_SELECT + " ORDER BY s.created_at, s.id").fetchall()
    return [{"id": str(r["id"]), "name": short(r["name"], 80), "kind": r["kind"], "status": r["status"],
             "entity_count": int(r["entity_count"] or 0), "last_synced_at": ser.ts(r["last_synced_at"])}
            for r in rows]  # fmt: skip


def feed_health(conn) -> dict:
    """``{live, total, line}``: the dashboard's "9 of 10 feeds live"."""
    rows = conn.execute("SELECT status FROM feeds.source_health").fetchall()
    live = sum(1 for r in rows if r["status"] in LIVE_STATUSES)
    line = f"{live} of {len(rows)} feeds live" if rows else "No feeds have run yet"
    return {"live": live, "total": len(rows), "line": line}


def top_stories(conn, categories: list[str], limit: int) -> list[dict]:
    if not categories:
        return []
    return [story_row(r) for r in data.risk_rows(conn, categories=categories, group="story", limit=limit)]


def snapshot(conn, workspace_id: UUID, *, now: datetime | None = None) -> dict:
    """The compact workspace snapshot for the system prompt (≤ ~1,000 tokens)."""
    ws = workspace(conn, workspace_id)
    follows = names.followed(ws["interests"])
    scores = data.story_scores(conn)
    tops = top_stories(conn, follows, SNAPSHOT_STORIES)
    feeds = feed_health(conn)
    return {
        "today": (now or datetime.now(timezone.utc)).date().isoformat(),
        "workspace": ws["name"],
        "follows": "everything" if ws["interests"] is None else [names.CATEGORY_NAMES[c] for c in follows],
        "open_stories_followed": level_counts(scores, follows),
        "open_stories_not_followed": {names.CATEGORY_NAMES[c]: n for c, n in not_followed(scores, follows).items()},
        "top_stories": [
            {"id": s["id"], "name": s["title"], "category": s["category_name"], "score": s["score"],
             "level": s["level"], "place": s["place"], "entity": s["entity"]["name"],
             "entities_reached": s["entity_count"], "suppliers_reached": s["supplier_count"]}
            for s in tops
        ],  # fmt: skip
        "sources": [{"name": s["name"], "entities": s["entity_count"], "status": s["status"], "last_sync": s["last_synced_at"]}
                    for s in sources(conn)][:10],  # fmt: skip
        "feeds": feeds["line"],
    }
