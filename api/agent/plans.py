"""The data behind the four documents for a bad day: the business continuity plan, the incident
response playbook, the supplier comparison and the financial exposure analysis.

Stored rows only: the engine's risks and sentences, the suppliers as they were entered, the team's
tasks and the workspace's people. Nothing is estimated and no model is asked; what is not set stays
``None`` and the files say so. ``render/plans.py`` draws the plan and the playbook,
``render/exposure.py`` the two workbooks.

A playbook is about one risk and a comparison about some suppliers. What it is about is kept in the
snapshot (``snap["about"]``), so an update with today's data stays about the same, and a thing that
has gone since is said plainly (the caller keeps the version it has).

The worker builds snapshots too: no web framework and no file libraries here.
"""

from __future__ import annotations

import calendar
import re
from datetime import date, datetime

from api.agent import naming
from api.agent import snapshot as base
from api.assistant import names
from api.core import engine as engine_iface
from api.core import serialize as ser
from api.core.errors import Problem

KINDS = ("continuity_plan", "incident_playbook", "supplier_comparison", "financial_exposure")
ABOUT_RISK, ABOUT_SUPPLIERS = "incident_playbook", "supplier_comparison"
FEWEST_COMPARED, MOST_COMPARED, USUALLY_COMPARED = 2, 8, 5
# The portal roles of the app, with what each does when supply stops.
ROLES = (
    ("risk_manager", "Risk manager", "Leads the response, talks to the suppliers and keeps the log"),
    ("executive", "Executive", "Decides what may be spent and what customers are told"),
    ("compliance_officer", "Compliance officer", "Checks contracts, sanctions and anything that must be reported"),
    ("analyst", "Analyst", "Works out stock, open orders and what will be late"),
    ("system_admin", "System admin", "Keeps supplier data and access up to date"),
)
_RANK = {"critical": 4, "high": 3, "medium": 2, "low": 1}
_MOST_STEP_RISKS = 6  # whose suggested steps a playbook takes, when one story reaches many


def build(conn, ws: dict, snap: dict, about: dict | None, now: datetime, tz) -> None:
    """Fills ``snap`` for one of ``KINDS``."""
    figures, every = base._risk_parts(conn, ws, snap["kind"], now, tz)
    snap |= figures
    profiles = _profiles(conn, every)
    snap["profiles"] = profiles
    listed = [r["id"] for r in figures["risks"][: base.MORE_RISKS]]
    snap["more"] = {"suppliers": every["suppliers"][: base.MORE_SUPPLIERS]}
    today = now.astimezone(tz).date()
    kind = snap["kind"]
    if kind == "continuity_plan":
        _continuity(conn, ws, snap, every, profiles, today)
        snap["more"]["evidence"] = base._evidence(conn, ws["id"], listed)
    elif kind == ABOUT_RISK:
        _playbook(conn, ws, snap, every, profiles, about)
        snap["more"]["evidence"] = base._evidence(conn, ws["id"], [r["id"] for r in snap["risks"]])
    elif kind == ABOUT_SUPPLIERS:
        _comparison(snap, profiles, about)


def check_about(kind: str, about: dict | None) -> dict | None:
    """``about`` as a request gave it, or what is wrong with it for this kind of document."""
    from api.agent import dashboard, emails

    if kind == emails.KIND:
        return emails.check_about(about)
    if kind == "risk_heatmap":
        return dashboard.check_about(about)
    about = {k: v for k, v in (about or {}).items() if v}
    if not about:
        return None
    allowed = {ABOUT_RISK: "risk_id", ABOUT_SUPPLIERS: "supplier_ids"}.get(kind)
    if allowed is None:
        raise _cannot("Only a playbook is about one risk, and only a comparison is about chosen suppliers.")
    if set(about) != {allowed}:
        raise _cannot("A playbook is about a risk." if kind == ABOUT_RISK else "A comparison is about suppliers.")
    return about


def _cannot(why: str) -> Problem:
    return Problem(422, "validation_failed", why, errors=[{"field": "/about", "message": why}])


# --- suppliers ---------------------------------------------------------------------------------------------------


def _profiles(conn, every: dict) -> list[dict]:
    """Every supplier with its id, what reaches it (each story once, with the id of the risk the app shows for it),
    its share of the yearly spend in its own currency, and where its goods pass."""
    params = every["params"]
    shown = {row["place_key"]: str(row["id"]) for row in every["rows"]}
    reach: dict = {}
    for r in conn.execute(base._REACH, params).fetchall():
        reach.setdefault(r["entity_id"], []).append({
            "id": shown.get(r["key"]), "key": r["key"], "name": every["names"].get(r["key"], ""),
            "score": ser.r1(r["score"]), "category": naming.category_label(r["category"])})  # fmt: skip
    out = []
    for row in conn.execute(base._SUPPLIER_ROWS, params).fetchall():
        attrs = row["attrs"] if isinstance(row["attrs"], dict) else {}
        s = base._supplier(row, reach.get(row["id"], []))
        importance = ser.entity_importance(row)
        s |= {"id": str(row["id"]), "city": row["city"], "rated": importance["level"],
              "ports": [engine_iface.port_name(p) for p in row["ports"]], "port_ids": list(row["ports"]),
              "via_ids": ser.route_chokepoints(attrs)}  # fmt: skip
        out.append(s)
    totals: dict[str, float] = {}
    for s in out:
        if s["spend"] and s["currency"]:
            totals[s["currency"]] = totals.get(s["currency"], 0.0) + s["spend"]
    for s in out:
        s["share"] = s["spend"] / totals[s["currency"]] if s["spend"] and s["currency"] else None
    out.sort(key=_dependence)
    return out


def _dependence(s: dict) -> tuple:
    """Your only sources first, then how important each is, then how much of the spend it is. Amounts in different
    currencies are not compared: each is measured as a share of the spend in its own."""
    return (not s["sole"], -_RANK.get(s["rated"] or "", 0), -(s["share"] or 0), -(s["score"] or 0), s["name"].casefold(), s["id"])


def depends(s: dict) -> str:
    """Why a supplier is where it is in that order, in words."""
    out = []
    if s["sole"]:
        out.append(f"Your only source of {_lower(s['makes'])}" if s["makes"] else "Your only source")
    elif s["makes"]:
        out.append(f"Makes {_lower(s['makes'])}")
    if s["importance"]:
        out.append(f"{'Suggested by AI as' if s['importance_by_ai'] else 'Rated'} {s['importance'].lower()} importance")
    if s["spend"]:
        share = f", {100 * s['share']:.0f}% of your {s['currency']} spend" if s["share"] is not None else ""
        out.append(f"{naming.money(s['spend'], s['currency'])} a year{share}")
    else:
        out.append("Yearly spend not set")
    if s["sole"] is None:
        out.append("Not said whether it is your only source")
    return ". ".join(out) + "."


def _lower(makes: str) -> str:
    """"printed circuit boards" inside a sentence; "PCB assemblies" keeps its capitals."""
    head = makes.split(" ", 1)[0]
    return makes if head[1:] != head[1:].lower() else makes[:1].lower() + makes[1:]


def critical(profiles: list[dict]) -> list[dict]:
    """The suppliers a plan cannot do without: only sources and those of high or critical importance; with none
    of either, the three it depends on most."""
    found = [s for s in profiles if s["sole"] or s["rated"] in ("high", "critical")]
    return found or profiles[:3]


def _made(makes: str | None) -> set[str]:
    """What a supplier makes, one item each, so "Cables, Connectors" can be matched with "connector"."""
    out = set()
    for item in re.split(r"[,;/]| and | & ", (makes or "").casefold()):
        item = " ".join(item.split())
        if item:
            out.add(item[:-1] if item.endswith("s") and not item.endswith("ss") else item)
    return out


def alternatives(of: list[dict], profiles: list[dict]) -> list[dict]:
    """For each supplier, the others in the list that make the same thing."""
    out = []
    for s in of:
        wanted, keys = _made(s["makes"]), {r["key"] for r in s["risks"]}
        others = [{"name": o["name"], "country": o["country"], "score": o["score"], "level": o["level"],
                   "makes": o["makes"], "same_risk": bool(keys & {r["key"] for r in o["risks"]})}
                  for o in profiles if o["id"] != s["id"] and wanted & _made(o["makes"])]  # fmt: skip
        others.sort(key=lambda o: (o["score"] or 0, o["name"].casefold()))
        out.append({"id": s["id"], "name": s["name"], "makes": s["makes"], "others": others})
    return out


# --- people ------------------------------------------------------------------------------------------------------


def people(conn, workspace_id) -> list[dict]:
    """The workspace's members by their role, the one with the most rights first."""
    rows = conn.execute(
        "SELECT coalesce(nullif(btrim(u.display_name), ''), u.email) AS name, u.email, m.role, m.portal_role"
        " FROM biz.memberships m JOIN biz.users u ON u.id = m.user_id WHERE m.workspace_id = %s"
        " ORDER BY array_position(ARRAY['owner', 'admin', 'editor', 'viewer'], m.role), m.created_at, u.email LIMIT 200",
        (workspace_id,),
    ).fetchall()
    return [{"name": r["name"], "email": r["email"], "role": r["portal_role"], "view_only": r["role"] == "viewer"} for r in rows]


def open_roles(found: list[dict]) -> list[str]:
    """The roles nobody has."""
    have = {p["role"] for p in found}
    return [label for code, label, _ in ROLES if code not in have]


# --- the continuity plan --------------------------------------------------------------------------------------------


def _continuity(conn, ws: dict, snap: dict, every: dict, profiles: list[dict], today: date) -> None:
    mine = {s["id"]: s["name"] for s in profiles}
    threats, keys = [], {r["key"] for s in profiles for r in s["risks"]}
    for risk, row in zip(snap["risks"], every["rows"], strict=False):
        if row["place_key"] not in keys:
            continue
        reached = [s["name"] for s in profiles if any(r["key"] == row["place_key"] for r in s["risks"])]
        threats.append({"id": risk["id"], "rank": risk["rank"], "name": risk["name"], "score": risk["score"],
                        "level": risk["level"], "why": risk["why"] or risk["what"], "reaches": reached})  # fmt: skip
    snap["threats"] = threats
    snap["other_risks"] = len(snap["risks"]) - len(threats)
    snap["passages"] = _passages(conn, every, profiles)
    key = critical(profiles)
    snap["critical"] = [s["id"] for s in key if s["id"] in mine]
    snap["alternatives"] = alternatives(key, profiles)
    snap["people"] = people(conn, ws["id"])
    snap["tasks_open"] = base._open_tasks(conn, every["params"], every["names"], today)
    snap["review_by"] = _months_on(today, 6).isoformat()


def _passages(conn, every: dict, profiles: list[dict]) -> list[dict]:
    """The straits and ports the suppliers' goods pass, each with the highest open risk found there."""
    params = every["params"]
    found = conn.execute(
        "SELECT r.factors->'explain'->'matched'->>'match_type' AS type, r.factors->'explain'->'matched'->>'match_value' AS value,"
        f" max(r.score) AS score, (array_agg({ser.STORY_KEY} ORDER BY r.score DESC, r.id))[1] AS key"
        " FROM biz.risks r JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id"
        " WHERE r.workspace_id = %(ws)s AND r.status = ANY(%(open)s) AND r.category = ANY(%(categories)s)"
        " AND r.factors->'explain'->'matched'->>'match_type' IN ('chokepoint', 'port') GROUP BY 1, 2",
        params,
    ).fetchall()
    at = {(r["type"], str(r["value"])): r for r in found}
    out: dict[tuple, dict] = {}
    for s in profiles:
        ways = [("chokepoint", i, engine_iface.where_label("chokepoint", i)) for i in s["via_ids"]]
        ways += [("port", i, engine_iface.port_name(i)) for i in s["port_ids"]]
        for type_, value, label in ways:
            row = at.get((type_, str(value)))
            entry = out.setdefault((type_, value), {
                "type": "Strait or canal" if type_ == "chokepoint" else "Port", "name": label, "suppliers": [],
                "score": ser.r1(row["score"]) if row else None, "level": names.level(row["score"]) if row else None,
                "risk": every["names"].get(row["key"]) if row else None})  # fmt: skip
            if s["name"] not in entry["suppliers"]:
                entry["suppliers"].append(s["name"])
    return sorted(out.values(), key=lambda p: (-(p["score"] or 0), -len(p["suppliers"]), p["type"] != "Strait or canal", p["name"]))


def _months_on(day: date, months: int) -> date:
    year, month = divmod(day.month - 1 + months, 12)
    year, month = day.year + year, month + 1
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


# --- the incident playbook ------------------------------------------------------------------------------------------


def _story_of(conn, every: dict, ws: dict, about: dict | None) -> int:
    """Which of the open stories the playbook is for: the one it is about, else the highest."""
    rows = every["rows"]
    if not about:
        return 0
    at = next((i for i, r in enumerate(rows) if r["place_key"] == about.get("key")), None)
    if at is not None:
        return at
    found = conn.execute(
        f"SELECT r.status, {ser.STORY_KEY} AS key FROM biz.risks r JOIN biz.entities e"
        " ON e.workspace_id = r.workspace_id AND e.id = r.entity_id WHERE r.workspace_id = %s AND r.id = %s",
        (ws["id"], about.get("risk_id")),
    ).fetchone()
    what = f"“{about['name']}”" if about.get("name") else "That risk"
    if found is not None and found["status"] in ser.OPEN_STATUSES:
        at = next((i for i, r in enumerate(rows) if r["place_key"] == found["key"]), None)
        if at is not None:
            return at
        raise _cannot(f"{what} is of a kind your company no longer follows.")
    if found is None:
        raise _cannot(f"{what} is not in your risks any more.")
    raise _cannot(f"{what} is {naming.STATUS_LABELS[found['status']].lower()} now, not open.")


def _playbook(conn, ws: dict, snap: dict, every: dict, profiles: list[dict], about: dict | None) -> None:
    if not about and not every["rows"]:  # nothing to respond to: the file says so
        snap |= {"risk": None, "risks": [], "hit": [], "also_hit": [], "story_steps": [], "ai_worded": False,
                 "alternatives": [], "people": people(conn, ws["id"])}
        return
    at = _story_of(conn, every, ws, about)
    row, risk = every["rows"][at], snap["risks"][at]
    key = row["place_key"]
    story = ser.risk(row)["story"]["entities"]
    reached = [s for s in profiles if any(r["key"] == key for r in s["risks"])]
    found = {s["id"] for s in reached}
    steps = conn.execute(
        "SELECT r.advice, r.advice_source, r.score FROM biz.risks r JOIN biz.entities e"
        " ON e.workspace_id = r.workspace_id AND e.id = r.entity_id"
        f" WHERE r.workspace_id = %(ws)s AND r.status = ANY(%(open)s) AND r.category = ANY(%(categories)s) AND {ser.STORY_KEY} = %(key)s"
        " ORDER BY r.score DESC, r.id LIMIT %(most)s",
        every["params"] | {"key": key, "most": _MOST_STEP_RISKS},
    ).fetchall()
    snap["risk"] = risk
    snap["risks"] = [{**risk, "rank": 1}]
    snap["hit"] = reached
    snap["also_hit"] = [{"name": e["name"], "kind": e["kind"]} for e in story if str(e["id"]) not in found]
    snap["story_steps"] = list(dict.fromkeys(line for r in steps for line in base.steps(r["advice"])))
    snap["ai_worded"] = any(r["advice_source"] == "groq" for r in steps)
    snap["alternatives"] = alternatives(reached, profiles)
    snap["people"] = people(conn, ws["id"])
    snap["about"] = {"risk_id": (about or {}).get("risk_id") or risk["id"], "key": key, "name": risk["name"]}


# --- the supplier comparison ----------------------------------------------------------------------------------------


def _comparison(snap: dict, profiles: list[dict], about: dict | None) -> None:
    by_id = {s["id"]: s for s in profiles}
    if about:
        asked = list(dict.fromkeys(str(i) for i in about.get("supplier_ids") or []))
        gone = [i for i in asked if i not in by_id]
        if gone:
            was = about.get("names") or {}
            who = names.join_words([was[i] for i in gone if was.get(i)]) or "A supplier in it"
            raise _cannot(f"{who} {'are' if len(gone) > 1 and was else 'is'} not in your suppliers any more.")
        if not FEWEST_COMPARED <= len(asked) <= MOST_COMPARED:
            raise _cannot(f"A comparison takes {FEWEST_COMPARED} to {MOST_COMPARED} suppliers.")
        chosen = [by_id[i] for i in asked]
    elif len(profiles) < FEWEST_COMPARED:  # nothing to set side by side: the workbook says so
        snap["compared"] = profiles
        return
    else:
        ranked = sorted(profiles, key=lambda s: (-(s["score"] or 0), -(s["share"] or 0), s["name"].casefold()))
        exposed = sum(1 for s in ranked if s["risks"])
        chosen = ranked[: max(FEWEST_COMPARED, min(exposed, USUALLY_COMPARED))]
    snap["compared"] = chosen
    snap["about"] = {"supplier_ids": [s["id"] for s in chosen], "names": {s["id"]: s["name"] for s in chosen}}


# --- one line ----------------------------------------------------------------------------------------------------


def summary(snap: dict) -> str:
    kind, totals = snap["kind"], snap["supplier_totals"]
    if kind == ABOUT_RISK:
        risk = snap["risk"]
        if not risk:
            return "There is no open risk to write a playbook for"
        return f"{risk['name']}, score {naming.score_text(risk['score'])} ({names.LEVEL_NAMES[risk['level']]})"
    if kind == ABOUT_SUPPLIERS:
        chosen = [s["name"] for s in snap["compared"]]
        if len(chosen) < FEWEST_COMPARED:
            return f"A comparison takes two suppliers or more, and you have {'one' if chosen else 'none yet'}"
        return f"{names.join_words(chosen)} side by side" if len(chosen) <= 3 else f"{len(chosen)} suppliers side by side"
    if not totals["suppliers"]:
        return "No suppliers have been added yet"
    if kind == "continuity_plan":
        only = f"{totals['sole']:,} your only source" if totals["sole"] else "none marked as your only source"
        return f"{naming.plural(totals['suppliers'], 'supplier')}, {only}, {totals['exposed']:,} reached by an open risk"
    rows = [r for r in totals["spend"] if r["total"]]
    if not rows:
        return f"{naming.plural(totals['suppliers'], 'supplier')}, none with a yearly spend set"
    said = [f"{naming.money(r['exposed'], r['currency'])} of {naming.money(r['total'], r['currency'])}" for r in rows[:2]]
    more = f" and {len(rows) - 2} other currencies" if len(rows) > 2 else ""
    return f"{' and '.join(said)}{more} yearly spend reached by an open risk"
