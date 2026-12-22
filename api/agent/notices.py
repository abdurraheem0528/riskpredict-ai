"""It comes to you (docs/agent.md): when something important happens, the Agent starts a conversation about it.

A development is a risk (one kind of risk at one place, as the app lists it) that is new to this person, or has risen
to a higher level than they heard about. For each level they choose: at once (at the next data update), in a daily or a
weekly summary, or not at all. One message covers everything new since the last one, and nothing is said twice. What was
already open the first time is not news. Real rows only, no model.

The worker runs this, so it needs no web framework.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from api.agent import naming
from api.assistant import names
from api.core import serialize as ser

LEVELS = ("low", "medium", "high", "critical")  # in order: the index is the rank that is kept
WHEN = ("now", "daily", "weekly", "never")
DEFAULTS = {"critical": "now", "high": "now", "medium": "daily", "low": "never"}
WHEN_WORDS = {"now": "at once", "daily": "in a daily summary", "weekly": "in a weekly summary", "never": "not at all"}
SUMMARY_HOUR = 8  # a summary comes with the first update after this, on the person's clock
LISTED = 4  # developments named in one message; the rest are counted

_STORIES = (ser.RISK_SELECT + " WHERE r.status IN (" + ", ".join(f"'{s}'" for s in ser.OPEN_STATUSES) + ")"
            " AND r.category = ANY(%s) ORDER BY r.score DESC, r.id DESC")  # fmt: skip


def settings(conn) -> dict:
    """``AgentUpdates``: what this person hears about, and when."""
    row = conn.execute("SELECT critical, high, medium, low FROM biz.agent_updates").fetchone()
    return dict(row) if row else dict(DEFAULTS)


def set_settings(conn, who, changes: dict) -> dict:
    new = {**settings(conn), **{k: v for k, v in changes.items() if k in LEVELS and v in WHEN}}
    conn.execute(
        "INSERT INTO biz.agent_updates (workspace_id, user_id, critical, high, medium, low) VALUES (%s, %s, %s, %s, %s, %s)"
        " ON CONFLICT (workspace_id, user_id) DO UPDATE SET critical = excluded.critical, high = excluded.high,"
        " medium = excluded.medium, low = excluded.low",
        (who.workspace_id, who.user_id, new["critical"], new["high"], new["medium"], new["low"]),
    )
    return new


def in_words(chosen: dict) -> str:
    """ "critical and high risks at once, medium in a daily summary, low not at all"."""
    parts = []
    for when in WHEN:
        levels = [x for x in reversed(LEVELS) if chosen[x] == when]
        if levels:
            parts.append(f"{names.join_words(levels)} risks {WHEN_WORDS[when]}")
    return ", ".join(parts)


def _developments(conn, workspace_id: UUID) -> list[dict]:
    """The open risks as the app lists them, in the categories the workspace follows, highest first."""
    ws = conn.execute("SELECT interests FROM biz.workspaces WHERE id = %s", (workspace_id,)).fetchone()
    found: dict[str, dict] = {}
    for row in conn.execute(_STORIES, (names.followed(ws["interests"]),)):
        risk = ser.risk(row)
        key = risk["story"]["key"][:300]
        if key not in found:
            found[key] = {"key": key, "risk": risk, "score": risk["score"], "rank": LEVELS.index(names.level(risk["score"]))}
    return list(found.values())


def _due(when: str, last: datetime | None, now: datetime, zone) -> bool:
    if last is None:
        return True
    here, then = now.astimezone(zone), last.astimezone(zone)
    if here.hour < SUMMARY_HOUR or here.date() == then.date():
        return False
    return when == "daily" or here.date() - then.date() >= timedelta(days=7)


def worker_pass(db, workspace_id: UUID) -> int:
    """Each member of one workspace whose account is not disabled. How many conversations were begun."""
    from zoneinfo import ZoneInfo

    from api.agent import Who, tasks

    with db.workspace_tx(workspace_id) as conn:
        people = [r["user_id"] for r in conn.execute(
            "SELECT m.user_id FROM biz.memberships m JOIN biz.users u ON u.id = m.user_id"
            " WHERE u.disabled_at IS NULL ORDER BY m.created_at, m.user_id").fetchall()]  # fmt: skip
    begun = 0
    for user_id in people:
        with db.workspace_tx(workspace_id, user_id) as conn:
            begun += run(conn, Who(workspace_id, user_id), zone=ZoneInfo(tasks.person_zone(conn))) is not None
    return begun


def run(conn, who, *, zone, now: datetime | None = None) -> UUID | None:
    """Tell this person what is new to them, if it is time. The chat that was begun, or None."""
    now = now or datetime.now(UTC)
    conn.execute("INSERT INTO biz.agent_updates (workspace_id, user_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                 (who.workspace_id, who.user_id))  # fmt: skip
    prefs = conn.execute("SELECT * FROM biz.agent_updates FOR UPDATE").fetchone()  # one pass at a time for one person
    developments = _developments(conn, who.workspace_id)
    told = {r["story"]: r["rank"] for r in conn.execute("SELECT story, rank FROM biz.agent_told")}
    if prefs["started_at"] is None:  # the first look: what is there already is what they know
        _mark(conn, who, developments, now)
        conn.execute("UPDATE biz.agent_updates SET started_at = %s, daily_at = %s, weekly_at = %s", (now, now, now))
        return None
    fresh = [d for d in developments if d["rank"] > told.get(d["key"], -1)]
    due = {"now": True, "daily": _due("daily", prefs["daily_at"], now, zone),
           "weekly": _due("weekly", prefs["weekly_at"], now, zone)}  # fmt: skip
    say, quiet = [], []
    for d in fresh:
        when = prefs[LEVELS[d["rank"]]]
        if when == "never":
            quiet.append(d)  # choosing to hear about these later must not bring the old ones
        elif due[when]:
            say.append(d)
    _mark(conn, who, quiet + say, now)
    for when in ("daily", "weekly"):
        if due[when]:
            conn.execute(f"UPDATE biz.agent_updates SET {when}_at = %s", (now,))
    if not say:
        return None
    return _tell(conn, who, say, told)


def _mark(conn, who, developments: list[dict], now: datetime) -> None:
    for d in developments:
        conn.execute(
            "INSERT INTO biz.agent_told AS t (workspace_id, user_id, story, rank, told_at) VALUES (%s, %s, %s, %s, %s)"
            " ON CONFLICT (workspace_id, user_id, story) DO UPDATE SET rank = greatest(t.rank, excluded.rank), told_at = excluded.told_at",
            (who.workspace_id, who.user_id, d["key"], d["rank"], now),
        )


def _score(d: dict) -> str:
    return f"{naming.score_text(d['score'])} ({names.LEVEL_NAMES[LEVELS[d['rank']]]})"


def _reach(risk: dict) -> str:
    """Which of their suppliers it reaches, from the rows."""
    story = risk["story"]
    total = story["kind_counts"].get("supplier", 0)
    if not total:
        return ""
    some = [e["name"] for e in story["entities"] if e["kind"] == "supplier"][:3]
    listed = names.join_words(some if total <= len(some) else [*some, f"{total - len(some)} more"])
    return f"It reaches {total} of your suppliers: {listed}." if total > 1 else f"It reaches your supplier {listed}."


def _tell(conn, who, developments: list[dict], told: dict[str, int]) -> UUID:
    from api.assistant.saving import begin

    person = conn.execute("SELECT u.display_name, m.portal_role FROM biz.memberships m JOIN biz.users u ON u.id = m.user_id"
                          " WHERE m.user_id = %s", (who.user_id,)).fetchone()  # fmt: skip
    first = ((person and person["display_name"]) or "").split()
    hello = f"{first[0]}, " if first else ""
    view = "?view=executive" if person and person["portal_role"] == "executive" else ""
    top = developments[0]
    name = naming.story_name(top["risk"])
    links = []
    for d in developments[:LISTED]:
        title = naming.story_name(d["risk"])
        links.append({"text": title, "to": f"/risks/{d['risk']['id']}{view}", "kind": "risk", "level": LEVELS[d["rank"]]})
    if len(developments) == 1:
        what = "went up to" if top["key"] in told else "is a new risk for you, at"
        said = f"{hello}**{name}** {what} {_score(top)}."
        if reach := _reach(top["risk"]):
            said += f" {reach}"
    else:
        lines = [f"- **{naming.story_name(d['risk'])}:** {_score(d)}, {'up' if d['key'] in told else 'new'}."
                 for d in developments[:LISTED]]  # fmt: skip
        if len(developments) > LISTED:
            lines.append(f"- **And {len(developments) - LISTED} more:** they are all on your Risks page.")
        said = f"{hello}{len(developments)} risks are new or higher.\n" + "\n".join(lines)
    offer = "Want me to look into it and draft a plan?" if len(developments) == 1 else f"Want me to look into {name} and draft a plan?"
    title = name if len(developments) == 1 else f"{len(developments)} risks are new or higher"
    return begin(conn, who, title, f"{said}\n---\n{offer}", links=links)
