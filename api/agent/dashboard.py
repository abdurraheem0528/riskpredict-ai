"""The two documents that are looked at rather than read: the risk heat map and the custom dashboard.

Both are documents like the others (``api/agent/documents.py``), with a frozen snapshot in each version. On screen
they are *live*: ``view`` of a snapshot built a moment ago shows today's data and stores nothing. A version is
stored only when the person changes or shares one, and an earlier or shared copy shows its own figures.

A dashboard's parts are its tiles (``api/agent/shape.py``), so it is changed by asking and by hand like any
document. The snapshot keeps the figures of every tile, so a tile that is added has its figures at once. Every
figure is a stored row; a tile with nothing to show says why. A risk sits in the heat map where the Executive
heat map puts it: the same five-point likelihood and impact (``web/src/lib/format.ts`` ``outOf5``).

The worker builds snapshots too: no web framework and no file libraries here.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import NamedTuple

from api.agent import changes, naming
from api.agent import snapshot as base
from api.assistant import names
from api.core import serialize as ser
from api.core.errors import Problem

KINDS = ("risk_heatmap", "dashboard")
LIKELIHOOD = ("Rare", "Unlikely", "Possible", "Likely", "Almost certain")
IMPACT = ("Negligible", "Minor", "Moderate", "Major", "Severe")
SIZES = ("small", "wide", "tall")
HISTORY_DAYS, QUIET_HOURS, ROWS = 30, 24, 8


class TileType(NamedTuple):
    name: str
    size: str
    form: str  # figure, line, bars, list or map


TILES: dict[str, TileType] = {
    "d_levels": TileType("Open risks by level", "small", "figure"),
    "d_highest": TileType("Highest risk", "small", "figure"),
    "d_exposed": TileType("Suppliers exposed", "small", "figure"),
    "d_spend": TileType("Spend at risk", "small", "figure"),
    "d_overdue": TileType("Overdue tasks", "small", "figure"),
    "d_quiet": TileType("Sources that went quiet", "small", "figure"),
    "d_history": TileType("Score over time", "wide", "line"),
    "d_kinds": TileType("Risks by kind", "small", "bars"),
    "d_countries": TileType("Spend by country", "small", "bars"),
    "d_compare": TileType("Suppliers side by side", "wide", "bars"),
    "d_top": TileType("Top risks", "wide", "list"),
    "d_deliveries": TileType("Next deliveries", "small", "list"),
    "d_changes": TileType("What changed", "small", "list"),
    "d_team": TileType("Team tasks", "small", "list"),
    "d_reports": TileType("Latest reports", "wide", "list"),
    "d_map": TileType("Heat map", "wide", "map"),
}
# What a tile is called when it is asked for under the name of a document's part.
ALIASES = {"map": "d_map", "top_risks": "d_top", "changes": "d_changes", "tasks": "d_team", "spend": "d_countries",
           "compare": "d_compare", "suppliers": "d_exposed", "evidence": "d_reports", "actions": "d_team",
           "stand": "d_levels"}  # fmt: skip

# The tiles a new dashboard starts with, by who it is for.
PICKS = {
    "board": ("d_highest", "d_levels", "d_exposed", "d_spend", "d_history", "d_map", "d_top", "d_countries", "d_changes"),
    "manager": ("d_levels", "d_highest", "d_exposed", "d_overdue", "d_map", "d_top", "d_changes", "d_team", "d_deliveries",
                "d_quiet"),
    "compliance": ("d_levels", "d_highest", "d_overdue", "d_quiet", "d_kinds", "d_top", "d_team", "d_reports"),
    "supplier": ("d_exposed", "d_spend", "d_highest", "d_levels", "d_compare", "d_countries", "d_deliveries", "d_map"),
}
USUAL_TILES = PICKS["manager"]


def pick(asked: str, role: str | None) -> tuple[str, ...]:
    """The tiles that fit what was asked for, else what fits the person's job."""
    words = asked.casefold()
    for key, hints in (("board", ("board", "executive", "ceo", "cfo", "director", "leadership", "investor")),
                       ("supplier", ("supplier", "sourcing", "procurement", "vendor", "spend")),
                       ("compliance", ("compliance", "audit", "regulat")),
                       ("manager", ("risk manager", "operations", "team", "daily", "morning"))):  # fmt: skip
        if any(h in words for h in hints):
            return PICKS[key]
    return PICKS["board" if role == "executive" else "compliance" if role == "compliance_officer" else "manager"]


def parts_for(tiles: tuple[str, ...] | list[str]) -> list[dict]:
    """A dashboard's parts for these tiles, in this order."""
    return [{"id": f"p{i}", "type": t, "added": True} for i, t in enumerate(dict.fromkeys(tiles), 1) if t in TILES]


# --- what a heat map is about ----------------------------------------------------------------------------------------


def check_about(about: dict | None) -> dict | None:
    """A heat map can be of some kinds of risk and one country; a dashboard is about everything."""
    about = {k: v for k, v in (about or {}).items() if v}
    wrong = set(about) - {"categories", "country"}
    if wrong or any(c not in ser.CATEGORIES for c in about.get("categories") or []):
        why = "A heat map is narrowed by kind of risk or by country."
        raise Problem(422, "validation_failed", why, errors=[{"field": "/about", "message": why}])
    return about or None


def about_of(conn, kinds: list[str] | None, country: str | None) -> dict | None:
    """``about`` from the words a person used: "cyber", "Taiwan". An unknown one is said, never guessed."""
    from api.assistant.toolkit import ToolError

    out: dict = {}
    if kinds:
        wanted = []
        for said in kinds:
            text = said.casefold().replace("risks", "").replace("risk", "").strip().replace(" ", "_")
            hit = next((c for c in ser.CATEGORIES if text in (c, naming.category_label(c).casefold().replace(" ", "_"))
                        or text and text in names.CATEGORY_NAMES[c].replace(" ", "_")), None)  # fmt: skip
            if hit is None:
                raise ToolError("there is no such kind of risk. There are: " + ", ".join(names.CATEGORY_NAMES.values()))
            wanted.append(hit)
        out["categories"] = list(dict.fromkeys(wanted))
    if country and country.strip():
        rows = conn.execute("SELECT DISTINCT unnest(countries) AS c FROM biz.risks UNION"
                            " SELECT DISTINCT unnest(countries) FROM biz.entities").fetchall()  # fmt: skip
        known = sorted({_country(r["c"]) for r in rows})
        said = country.casefold().removeprefix("the ").strip()
        hit = next((k for k in known if k.casefold() == said), None) or next((k for k in known if said in k.casefold()), None)
        if hit is None:
            raise ToolError(f"no risk or supplier here is in “{country.strip()[:60]}”. There are: {', '.join(known[:30])}")
        out["country"] = hit
    return out or None


def _country(iso3: str) -> str:
    return naming.country_words(iso3).removeprefix("the ")


# --- the data ---------------------------------------------------------------------------------------------------------


def build(conn, ws: dict, snap: dict, about: dict | None, now: datetime, tz) -> None:
    """Fills ``snap`` for one of ``KINDS``."""
    figures, every = base._risk_parts(conn, ws, snap["kind"], now, tz)
    snap["about"] = check_about(about) if snap["kind"] == "risk_heatmap" else None
    snap["totals"], snap["scope"] = figures["totals"], figures["scope"]
    snap["heat"] = [_point(risk, row) for risk, row in zip(figures["risks"], every["rows"], strict=False)]
    snap["more"] = {}
    if snap["kind"] == "dashboard":
        snap["board"] = _board(conn, ws, figures, every, now, tz)


def _point(risk: dict, row: dict) -> dict:
    """One risk as the heat map places and lists it."""
    where = list(row["countries"]) or list(row.get("entity_countries") or [])
    return {
        "id": risk["id"], "name": risk["name"], "category": row["category"], "kind": risk["category"], "score": risk["score"],
        "level": risk["level"], "l": risk["l5"], "i": risk["i5"], "entity": risk["entity"], "reach": risk["reach"],
        "countries": sorted({_country(c) for c in where}),
    }  # fmt: skip


def narrowed(points: list[dict], categories: list[str] | None, country: str | None) -> list[dict]:
    return [p for p in points if (not categories or p["category"] in categories) and (not country or country in p["countries"])]


def cells(points: list[dict]) -> dict[tuple[int, int], list[dict]]:
    """``{(likelihood, impact): risks}``, each 1 to 5."""
    out: dict[tuple[int, int], list[dict]] = {}
    for p in points:
        out.setdefault((p["l"], p["i"]), []).append(p)
    return out


def zone(likelihood: int, impact: int) -> str:
    """The colour of a cell, as the Executive heat map draws it (``Brief.tsx`` ``zoneOf``)."""
    n = likelihood * impact
    return "critical" if n >= 16 else "high" if n >= 10 else "medium" if n >= 5 else "low"


def _board(conn, ws: dict, figures: dict, every: dict, now: datetime, tz) -> dict:
    """The figures of every tile: ``{tile type: {...}}``."""
    today = now.astimezone(tz).date()
    week = now - timedelta(days=base.CHANGE_DAYS)
    follows = names.followed(ws["interests"])
    params = every["params"]
    rows, suppliers, totals = every["rows"], every["suppliers"], figures["totals"]
    then = _then(conn, ws, follows, week) if changes.has_history(conn, ws["id"], week) else None
    out: dict = {}

    def figure(value: str, sub: str, *, was: str | None = None, level: str | None = None, to: str = "/risks",
               empty: str | None = None, **more) -> dict:  # fmt: skip
        return {"value": value, "sub": sub, "was": was, "level": level, "to": to, "empty": empty, **more}

    def before(text) -> str:
        return "No record from a week ago" if then is None else f"A week ago: {text(then)}"

    out["d_levels"] = figure(
        f"{totals['risks']:,}", "open risk" if totals["risks"] == 1 else "open risks",
        was=before(lambda t: f"{t['risks']:,}"),
        levels=[{"level": level, "n": totals[level]} for level in reversed(names.LEVELS)],
        empty=None if totals["risks"] else "No open risks." if suppliers else "No risks yet: add suppliers under Sources.",
    )  # fmt: skip
    top = figures["risks"][0] if figures["risks"] else None
    out["d_highest"] = figure(
        naming.score_text(totals["highest"]), top["name"] if top else "",
        was=before(lambda t: naming.score_text(t["highest"]) if t["highest"] is not None else "no open risk"),
        level=totals["level"], to=f"/risks/{top['id']}" if top else "/risks", empty=None if top else "No open risks.",
    )  # fmt: skip
    supply = figures["supplier_totals"]
    out["d_exposed"] = figure(
        f"{supply['exposed']:,}", f"of {naming.plural(supply['suppliers'], 'supplier')} reached by an open risk",
        was=before(lambda t: f"{len(t['reached']):,}"), to="/" if supply["suppliers"] else "/connect",
        empty=None if supply["suppliers"] else "No suppliers yet: add them under Sources.",
    )  # fmt: skip
    out["d_spend"] = _spend_figure(figure, suppliers, then)
    out["d_overdue"] = _overdue(conn, ws, figure, params, today, week, tz)
    out["d_quiet"] = _quiet(conn, ws, figure, now)
    out["d_history"] = _history(conn, ws, follows, now, tz)
    out["d_kinds"] = _kinds(rows)
    out["d_countries"] = _countries(suppliers)
    out["d_compare"] = _compare(suppliers)
    out["d_top"] = {
        "to": "/risks", "empty": None if figures["risks"] else "No open risks.",
        "rows": [{"title": r["name"], "sub": r["entity"] + (f" and {len(r['also'])} more" if r["also"] else ""),
                  "value": naming.score_text(r["score"]), "level": r["level"], "to": f"/risks/{r['id']}"}
                 for r in figures["risks"][:ROWS]],
    }  # fmt: skip
    out["d_deliveries"] = _deliveries(suppliers, today)
    out["d_changes"] = _changed(conn, ws, follows, week, now, tz, then)
    tasks = base._open_tasks(conn, params, every["names"], today)
    out["d_team"] = {
        "to": "/risks", "empty": None if tasks else "No team task is open.",
        "rows": [{"title": t["title"], "sub": " · ".join(x for x in (t["who"] or "Nobody yet", _due(t, today)) if x),
                  "value": "Late" if t["late"] else t["status"], "level": None, "to": "/risks"} for t in tasks[:ROWS]],
    }  # fmt: skip
    out["d_reports"] = _reports(conn, ws, figures["risks"][: base.MORE_RISKS])
    out["d_map"] = {"to": "/executive?panel=brief", "empty": None if rows else "No open risks."}
    return out


def _then(conn, ws: dict, follows: list[str], moment: datetime) -> dict:
    """Open stories a week ago, from the recorded history: how many, the highest score and the suppliers reached."""
    params = {"ws": ws["id"], "moment": moment, "categories": follows, "open": list(ser.OPEN_STATUSES)}
    was_open = {r["id"]: r for r in conn.execute(changes._ROWS, params).fetchall() if changes._was_open(r, moment)}
    reached = conn.execute(
        "SELECT DISTINCT e.id FROM biz.risks r JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id"
        " WHERE r.workspace_id = %s AND r.id = ANY(%s) AND e.kind = 'supplier'", (ws["id"], list(was_open)),
    ).fetchall()  # fmt: skip
    scores = [r["then_score"] for r in was_open.values() if r["then_score"] is not None]
    return {
        "risks": len({r["key"] for r in was_open.values()}),
        "highest": ser.r1(max(scores)) if scores else None,
        "reached": {str(r["id"]) for r in reached},
    }


def _spend_figure(figure, suppliers: list[dict], then: dict | None) -> dict:
    """Yearly spend with suppliers an open risk reaches, in the currency most of them are paid in."""
    paid = [s for s in suppliers if s["spend"] and s["currency"]]
    if not paid:
        return figure("–", "", to="/connect", empty="No supplier has a yearly spend yet.")
    count: dict[str, int] = {}
    for s in paid:
        count[s["currency"]] = count.get(s["currency"], 0) + 1
    main = max(count, key=lambda c: (count[c], c))
    reached = [s for s in paid if s["currency"] == main and s["risks"]]
    total = sum(s["spend"] for s in reached)
    other = sum(1 for s in paid if s["currency"] != main and s["risks"])
    sub = f"a year with {naming.plural(len(reached), 'exposed supplier')}"
    if other:
        sub += f", not counting {other} paid in another currency"
    was = "No record from a week ago"
    if then is not None:  # who was reached then, at today's spend
        earlier = sum(s["spend"] for s in paid if s["currency"] == main and s["id"] in then["reached"])
        was = f"A week ago: {naming.money(earlier, main)}"
    return figure(naming.money(total, main), sub, was=was, to="/")


def _overdue(conn, ws: dict, figure, params: dict, today: date, week: datetime, tz) -> dict:
    row = conn.execute(
        "SELECT count(*) AS every, count(*) FILTER (WHERE status <> 'complete' AND due_date < %(today)s) AS late,"
        " count(*) FILTER (WHERE due_date < %(then)s AND created_at <= %(moment)s"
        "                  AND (status <> 'complete' OR updated_at > %(moment)s)) AS was"
        " FROM biz.mitigation_tasks WHERE workspace_id = %(ws)s",
        {"ws": ws["id"], "today": today, "then": week.astimezone(tz).date(), "moment": week},
    ).fetchone()  # fmt: skip
    return figure(f"{row['late']:,}", "team task past its day" if row["late"] == 1 else "team tasks past their day",
                  was=f"A week ago: {row['was']:,}", empty=None if row["every"] else "No team task has been set yet.")  # fmt: skip


def _quiet(conn, ws: dict, figure, now: datetime) -> dict:
    """The person's own sources with no update for a day, as a watch counts it (``tasks.SOURCE_AGE``)."""
    rows = conn.execute(
        "SELECT s.name, coalesce(CASE WHEN s.status = 'error' THEN (SELECT max(e.updated_at) FROM biz.entities e"
        " WHERE e.workspace_id = s.workspace_id AND e.source_id = s.id) ELSE s.last_synced_at END, s.created_at) AS at"
        " FROM biz.sources s WHERE s.workspace_id = %s AND s.status IN ('active', 'error') ORDER BY at, s.name", (ws["id"],),
    ).fetchall()  # fmt: skip
    quiet = [r for r in rows if now - r["at"] >= timedelta(hours=QUIET_HOURS)]
    named = ", ".join(r["name"] for r in quiet[:3]) + (f" and {len(quiet) - 3} more" if len(quiet) > 3 else "")
    sub = named if quiet else f"all {naming.plural(len(rows), 'source')} updated in the last day" if rows else ""
    return figure(f"{len(quiet):,}", sub, to="/connect", empty=None if rows else "No source is connected yet.")


def _history(conn, ws: dict, follows: list[str], now: datetime, tz) -> dict:
    """The highest open score at the end of each day, from the recorded history."""
    first_day = now.astimezone(tz).date() - timedelta(days=HISTORY_DAYS - 1)
    rows = conn.execute(
        "SELECT h.risk_id, h.score, h.status, h.recorded_at FROM biz.risk_history h"
        " JOIN biz.risks r ON r.workspace_id = h.workspace_id AND r.id = h.risk_id"
        " WHERE h.workspace_id = %s AND r.category = ANY(%s) AND h.recorded_at <= %s ORDER BY h.recorded_at, h.id",
        (ws["id"], follows, now),
    ).fetchall()  # fmt: skip
    state: dict = {}
    points: list[dict] = []
    at = 0
    for n in range(HISTORY_DAYS):
        day = first_day + timedelta(days=n)
        while at < len(rows) and rows[at]["recorded_at"].astimezone(tz).date() <= day:
            state[rows[at]["risk_id"]] = rows[at]
            at += 1
        if state:
            scores = [r["score"] for r in state.values() if r["status"] in ser.OPEN_STATUSES]
            points.append({"day": day.isoformat(), "value": ser.r1(max(scores)) if scores else 0})
    empty = None if len(points) > 1 else "The line starts once scores have been recorded on two days."
    return {"to": "/executive", "empty": empty, "points": points if len(points) > 1 else [],
            "sub": "Highest open score at the end of each day"}  # fmt: skip


def _kinds(rows: list[dict]) -> dict:
    count: dict[str, int] = {}
    for row in rows:
        count[row["category"]] = count.get(row["category"], 0) + 1
    bars = [{"label": naming.category_label(c), "value": n, "text": f"{n:,}", "to": "/risks"}
            for c, n in sorted(count.items(), key=lambda kv: (-kv[1], kv[0]))]  # fmt: skip
    return {"to": "/risks", "empty": None if bars else "No open risks.", "bars": bars}


def _countries(suppliers: list[dict]) -> dict:
    paid = [s for s in suppliers if s["spend"] and s["currency"]]
    if not paid:
        return {"to": "/connect", "empty": "No supplier has a yearly spend yet.", "bars": []}
    count: dict[str, int] = {}
    for s in paid:
        count[s["currency"]] = count.get(s["currency"], 0) + 1
    main = max(count, key=lambda c: (count[c], c))
    by: dict[str, float] = {}
    for s in (x for x in paid if x["currency"] == main):
        country = (s["country"] or "Country not set").removeprefix("the ")
        by[country] = by.get(country, 0.0) + s["spend"]
    ordered = sorted(by.items(), key=lambda kv: (-kv[1], kv[0]))
    bars = [{"label": c, "value": v, "text": naming.money(v, main), "to": "/"} for c, v in ordered[:ROWS]]
    other = sum(1 for s in paid if s["currency"] != main)
    note = f"Yearly spend in {main}" + (f"; {naming.plural(other, 'supplier')} paid in another currency left out" if other else "")
    return {"to": "/", "empty": None, "bars": bars, "sub": note}


def _compare(suppliers: list[dict]) -> dict:
    """The six suppliers with the highest open score, then the largest."""
    if len(suppliers) < 2:
        return {"to": "/connect", "empty": "It takes two suppliers or more.", "bars": []}
    bars = [{
        "label": s["name"], "value": s["score"] or 0, "level": s["level"], "to": "/",
        "text": " · ".join(x for x in (
            naming.score_text(s["score"]) if s["score"] is not None else "No open risk",
            naming.money(s["spend"], s["currency"]) + " a year" if s["spend"] and s["currency"] else None,
        ) if x),
    } for s in suppliers[:6]]  # fmt: skip
    return {"to": "/", "empty": None, "bars": bars, "sub": "Highest open score, then yearly spend"}


def _deliveries(suppliers: list[dict], today: date) -> dict:
    coming = sorted((s for s in suppliers if s["due"] and s["due"] >= today.isoformat()), key=lambda s: (s["due"], s["name"]))
    rows = [{
        "title": s["name"], "level": s["level"], "to": "/", "sub": s["makes"] or "",
        "value": naming.short_date(date.fromisoformat(s["due"])),
    } for s in coming[:ROWS]]  # fmt: skip
    return {"to": "/", "empty": None if rows else "No supplier has a delivery date ahead.", "rows": rows}


def _changed(conn, ws: dict, follows: list[str], week: datetime, now: datetime, tz, then: dict | None) -> dict:
    if then is None:
        return {"to": "/risks", "empty": "There is no record from a week ago to compare with.", "rows": []}
    moved = changes.measure(conn, ws["id"], week, limit=ROWS, now=now, timezone=str(tz), categories=follows)
    rows = []
    for key, word in (("new", "New"), ("up", "Up"), ("down", "Down"), ("closed", "Closed")):
        for c in moved[key]:
            score = c["after"] if c["after"] is not None else c["before"]
            sub = word if c["before"] is None or c["after"] is None else f"{word} from {naming.score_text(c['before'])}"
            rows.append({"title": c["name"], "sub": sub, "value": naming.score_text(score), "level": c["level"],
                         "to": f"/risks/{c['risk_id']}"})  # fmt: skip
    return {"to": "/risks", "empty": None if rows else "Nothing has changed in the last seven days.", "rows": rows[:ROWS]}


def _due(task: dict, today: date) -> str:
    if not task["due"]:
        return ""
    day = date.fromisoformat(task["due"])
    return "due today" if day == today else f"due {naming.short_date(day)}"


def _reports(conn, ws: dict, risks: list[dict]) -> dict:
    found = base._evidence(conn, ws["id"], [r["id"] for r in risks])
    named = {r["id"]: r["name"] for r in risks}
    items = sorted(((i, risk_id) for risk_id, e in found.items() for i in e["items"]), key=lambda x: x[0]["day"] or "", reverse=True)
    rows, seen = [], set()
    for item, risk_id in items:
        if item["title"] in seen:
            continue
        seen.add(item["title"])
        day = naming.short_date(date.fromisoformat(item["day"])) if item["day"] else ""
        rows.append({"title": item["title"], "sub": " · ".join(x for x in (item["by"], named.get(risk_id)) if x), "value": day,
                     "level": None, "to": f"/risks/{risk_id}"})  # fmt: skip
        if len(rows) == ROWS:
            break
    return {"to": "/risks", "empty": None if rows else "No report is stored for the open risks.", "rows": rows}


# --- what is read -----------------------------------------------------------------------------------------------------


def summary(snap: dict) -> str:
    """"17 open risks, highest 37 (Low)", with what a narrowed map shows."""
    if snap["kind"] == "risk_heatmap":
        about = snap.get("about") or {}
        points = narrowed(snap["heat"], about.get("categories"), about.get("country"))
        line = naming.plural(len(points), "open risk")
        if points:
            top = max(p["score"] for p in points)
            line += f", highest {naming.score_text(top)} ({names.LEVEL_NAMES[names.level(top)]})"
        said = narrowed_words(about)
        return f"{line} · {said}" if said else line
    totals = snap["totals"]
    if not totals["risks"]:
        return "No open risks"
    return (f"{naming.plural(totals['risks'], 'open risk')}, highest {naming.score_text(totals['highest'])} "
            f"({names.LEVEL_NAMES[totals['level']]})")  # fmt: skip


def narrowed_words(about: dict | None) -> str:
    """"cyber threats in Taiwan", or nothing."""
    about = about or {}
    kinds = names.join_words([names.CATEGORY_NAMES[c] for c in about.get("categories") or []])
    where = f"in {about['country']}" if about.get("country") else ""
    out = " ".join(x for x in (kinds, where) if x)
    return out[:1].upper() + out[1:]


def left_out(scope: dict) -> str | None:
    """What a workspace that follows only some kinds of risk does not see here."""
    n = scope.get("left_out") or 0
    return f"{naming.plural(n, 'open risk')} of kinds you do not follow {'is' if n == 1 else 'are'} not shown." if n else None


# --- the screen ---------------------------------------------------------------------------------------------------------


def screen(snap: dict, *, live: bool, link=lambda to: to) -> dict:
    """``AgentScreen`` for one version's snapshot (or today's, stored nowhere). ``link`` makes an app address fit the
    person, as their own menu would."""
    from api.agent import emails, shape

    out = {"kind": snap["kind"], "as_of": snap["as_of"], "live": live, "heatmap": None, "tiles": None, "email": None}
    if snap["kind"] == emails.KIND:
        return out | {"email": emails.screen(snap), "live": False}
    about = snap.get("about") or {}
    points = snap["heat"]
    out["heatmap"] = {
        "risks": [{**{k: p[k] for k in ("id", "name", "category", "score", "level", "entity", "reach", "countries")},
                   "kind": p["kind"], "likelihood": p["l"], "impact": p["i"], "to": link(f"/risks/{p['id']}")} for p in points],
        "categories": [{"key": c, "name": naming.category_label(c)} for c in ser.CATEGORIES
                       if any(p["category"] == c for p in points) or c in (about.get("categories") or [])],
        "countries": sorted({c for p in points for c in p["countries"]} | ({about["country"]} if about.get("country") else set())),
        "chosen": {"categories": about.get("categories") or [], "country": about.get("country")},
        "left_out": left_out(snap["scope"]),
    }  # fmt: skip
    if snap["kind"] == "dashboard":
        tiles = []
        for part in shape.listed(snap):
            if part.get("off"):
                continue
            tile = TILES[part["type"]]
            data = dict(snap["board"][part["type"]])
            data["to"] = link(data["to"])
            for key in ("rows", "bars"):
                if key in data:
                    data[key] = [{**row, "to": link(row["to"])} for row in data[key]]
            tiles.append({"id": part["id"], "type": part["type"], "name": shape.name_of(snap["kind"], part),
                          "size": part.get("size") or tile.size, "form": tile.form, **data})  # fmt: skip
        out["tiles"] = tiles
    return out
