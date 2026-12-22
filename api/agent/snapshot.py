"""The data behind each document kind, frozen as JSON, and its one-line summary.

A snapshot is all a file is drawn from (``api/agent/render``): the engine's scores and its own
sentences, the suppliers as they were entered, the recorded score history, and the compliance and
scenario rows. Nothing is worded by a model here and nothing is estimated; what is not known stays
``None`` and is shown as not set. Only the kinds of risk the workspace follows are covered, and the
snapshot says so.

Under ``more`` it keeps what a person can add to the document later (``api/agent/shape.py``): more rows, the
reports behind each risk, open tasks, what-ifs. Adding one of these never mixes data of two moments.

The worker builds snapshots too and has no web framework: nothing here imports ``api.routes``.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta
from typing import NamedTuple
from uuid import UUID

from api.agent import changes, look, naming
from api.assistant import names
from api.core import engine as engine_iface
from api.core import serialize as ser
from api.core.errors import Problem


class Kind(NamedTuple):
    name: str
    formats: tuple[str, ...]  # what it can be downloaded as, the usual one first
    blurb: str
    title: str  # the title it gets when the person gives none


KINDS: dict[str, Kind] = {
    "executive_brief": Kind("Executive brief", ("pdf", "docx", "pptx", "xlsx"),
                            "Where you stand, what changed and the top five risks, on one or two pages", "Executive risk brief"),
    "board_deck": Kind("Board deck", ("pptx", "pdf"),
                       "Slides for a board meeting: the takeaway, the top risks, suppliers and what to do", "Board risk update"),
    "risk_register": Kind("Risk register", ("xlsx", "csv", "pdf"),
                          "Every open risk with its score, reason, next step and status", "Risk register"),
    "supplier_report": Kind("Supplier report", ("pdf", "xlsx", "docx"),
                            "Each supplier with its spend, next delivery and the risks that reach it", "Supplier risk report"),
    "mitigation_plan": Kind("Mitigation plan", ("docx", "pdf", "xlsx"),
                            "The steps suggested for each open risk, and the tasks already under way", "Mitigation plan"),
    "compliance_report": Kind("Compliance report", ("pdf", "xlsx", "docx"),
                              "Regulations, open gaps and compliance tasks", "Compliance report"),
    "scenario_report": Kind("Scenario report", ("pdf", "pptx", "xlsx"),
                            "What your what-if scenarios would do to the risk index and suppliers", "Scenario report"),
    "continuity_plan": Kind("Business continuity plan", ("docx", "pdf"),
                            "What you depend on most, what could stop it, and what to do in the first hour, day and week",
                            "Business continuity plan"),
    "incident_playbook": Kind("Incident response playbook", ("pdf", "docx"),
                              "For one risk: when to act, what to do, who decides and messages ready to send", "Incident response playbook"),
    "supplier_comparison": Kind("Supplier comparison", ("xlsx",),
                                "Two to eight suppliers side by side, with the riskier value in each row marked", "Supplier comparison"),
    "financial_exposure": Kind("Financial exposure analysis", ("xlsx",),
                               "The yearly spend your open risks reach, by supplier, country and kind, with a what-if sheet", "Financial exposure"),
    "risk_heatmap": Kind("Risk heat map", ("png", "pdf"), "Open risks by likelihood and impact, on screen and as a picture",
                         "Risk heat map"),
    "dashboard": Kind("Dashboard", ("pdf",), "Tiles you choose: figures, charts and lists that show today's data", "Dashboard"),
    "supplier_email": Kind("Supplier email", ("docx",), "An email to a supplier, ready for your mail app", "Supplier email"),
    "research_report": Kind("Research report", ("pdf", "docx"),
                            "What an investigation found, with its sources", "Research report"),
}  # fmt: skip

CHANGE_DAYS = 7
MAX_RISKS, MAX_SUPPLIERS, MAX_SCENARIOS, MAX_ROWS = 500, 500, 12, 500
# What is kept aside for parts added later.
MORE_RISKS, MORE_SUPPLIERS, MORE_TASKS, REPORTS_EACH = 60, 200, 200, 5
# How many risks and suppliers a kind lists in full (it always counts all of them).
_RISKS = {"executive_brief": 5, "board_deck": 10, "mitigation_plan": 60}
_SUPPLIERS = {"executive_brief": 0, "board_deck": 8, "mitigation_plan": 0}


def build(conn, workspace_id: UUID, kind: str, *, title: str, note: str = "", prepared_by: str = "",
          timezone: str | None = "UTC", now: datetime | None = None, about: dict | None = None) -> dict:  # fmt: skip
    """The snapshot for ``kind`` from the workspace's rows as they are now."""
    if kind not in KINDS:
        raise ValueError(f"unknown document kind {kind!r}")
    from api.agent import dashboard, emails, plans

    now = now or datetime.now(UTC)
    tz = changes.zone(timezone)
    ws = conn.execute("SELECT id, name, base_currency, interests FROM biz.workspaces WHERE id = %s", (workspace_id,)).fetchone()
    today = now.astimezone(tz).date()
    snap = {
        "v": 1, "kind": kind, "title": title, "note": note, "company": ws["name"], "workspace": ws["name"], "prepared_by": prepared_by,
        "timezone": str(tz), "as_of": ser.ts(now), "date": today.isoformat(),
    }  # fmt: skip
    look.apply(snap, look.current(conn, workspace_id))
    if kind in dashboard.KINDS:
        dashboard.build(conn, ws, snap, about, now, tz)
        return snap
    if kind == emails.KIND:
        emails.build(conn, snap, about)
        return snap
    if kind == "research_report":  # written in a conversation (research.py): there is nothing to gather here
        if not about:
            raise Problem(422, "validation_failed", "A research report is written by asking. Ask me to look into something.")
        snap["research"] = about
        return snap
    if kind in plans.KINDS:  # the continuity plan and its kin gather their own
        plans.build(conn, ws, snap, about, now, tz)
        return snap
    own_figures = kind not in ("compliance_report", "scenario_report")
    figures, every = _risk_parts(conn, ws, kind if own_figures else "board_deck", now, tz)
    if kind == "compliance_report":
        snap["compliance"] = _compliance(conn, workspace_id, today)
    elif kind == "scenario_report":
        snap["scenarios"] = _scenarios(conn, ws, tz)
    else:
        snap |= figures
    snap["more"] = _more(conn, ws, snap, figures, every, now, tz)
    if not own_figures:
        snap["more"]["base"] = figures
    return snap


# --- risks, suppliers and what changed ------------------------------------------------------------------

# One row per story, the highest-scored open risk in it: what the app's Risks list shows
# (data.STORY_SQL; tests/agent/test_agent_documents.py checks the two agree).
_STORIES = f"""
SELECT * FROM (
    SELECT DISTINCT ON (q.place_key) q.* FROM (
        {ser.RISK_SELECT} WHERE r.workspace_id = %(ws)s AND r.status = ANY(%(open)s) AND r.category = ANY(%(categories)s)
    ) q ORDER BY q.place_key, q.score DESC, q.id DESC
) x ORDER BY x.score DESC, x.id DESC
"""
_OPEN_RISKS = """
FROM biz.risks r JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id
WHERE r.workspace_id = %(ws)s AND r.status = ANY(%(open)s) AND r.category = ANY(%(categories)s)
"""
# Which story reaches which supplier, and how hard.
_REACH = (f"SELECT r.entity_id, {ser.STORY_KEY} AS key, max(r.score) AS score, min(r.category) AS category {_OPEN_RISKS}"
          " GROUP BY 1, 2 ORDER BY 3 DESC, 2")
_SUPPLIER_ROWS = """
SELECT e.id, e.name, e.city, e.countries, e.ports, e.commodities, e.annual_spend, e.spend_currency, e.criticality, e.attrs
FROM biz.entities e WHERE e.workspace_id = %(ws)s AND e.kind = 'supplier'
"""
_REPORTS = """
SELECT ev.kind, ev.event_source AS source, count(DISTINCT (ev.event_raw_id, ev.anomaly_series, ev.anomaly_key)) AS n
FROM biz.risk_evidence ev JOIN biz.risks r ON r.workspace_id = ev.workspace_id AND r.id = ev.risk_id
WHERE ev.workspace_id = %(ws)s AND ev.last_linked_at >= r.last_scored_at AND r.status = ANY(%(open)s)
  AND r.category = ANY(%(categories)s)
GROUP BY 1, 2 ORDER BY 3 DESC, 2
"""


def _risk_parts(conn, ws: dict, kind: str, now: datetime, tz) -> tuple[dict, dict]:
    """The figures the kind draws, and every risk and supplier they were counted from."""
    follows = names.followed(ws["interests"])
    params = {"ws": ws["id"], "open": list(ser.OPEN_STATUSES), "categories": follows}
    rows = conn.execute(_STORIES, params).fetchall()
    keep = _RISKS.get(kind, MAX_RISKS)
    risks = [_risk(row, i) for i, row in enumerate(rows[:keep], 1)]
    story_names = {row["place_key"]: naming.story_name(ser.risk(row)) for row in rows}
    reach: dict[UUID, list[dict]] = {}
    for r in conn.execute(_REACH, params).fetchall():
        reach.setdefault(r["entity_id"], []).append({"name": story_names.get(r["key"], ""), "score": ser.r1(r["score"]),
                                                     "category": naming.category_label(r["category"])})  # fmt: skip
    suppliers = [_supplier(row, reach.get(row["id"], [])) for row in conn.execute(_SUPPLIER_ROWS, params).fetchall()]
    suppliers.sort(key=lambda s: (-(s["score"] or 0), -(s["spend"] or 0), s["name"]))
    others = conn.execute(f"SELECT count(DISTINCT {ser.STORY_KEY}) AS n {_OPEN_RISKS}",
                          params | {"categories": [c for c in ser.CATEGORIES if c not in follows]}).fetchone()["n"]  # fmt: skip
    today, then = now.astimezone(tz).date(), now - timedelta(days=CHANGE_DAYS)
    totals = _supplier_totals(suppliers, today)
    every = {"rows": rows, "suppliers": list(suppliers), "names": story_names, "params": params}
    if kind == "board_deck":  # its chart shows the largest by spend, in the currency most suppliers are paid in
        main = totals["spend"][0]["currency"] if totals["spend"] else None
        suppliers.sort(key=lambda s: (s["currency"] != main, -(s["spend"] or 0), s["name"]))
    out = {
        "scope": {"all": ws["interests"] is None, "categories": [names.CATEGORY_NAMES[c] for c in follows], "left_out": int(others)},
        "totals": _totals(rows),
        "grid": _grid(rows),
        "risks": risks,
        "supplier_totals": totals,
        "suppliers": suppliers[: _SUPPLIERS.get(kind, MAX_SUPPLIERS)],
        "changes": None,
        "sources": _sources(conn, params),
    }  # fmt: skip
    if kind in ("executive_brief", "board_deck") and changes.has_history(conn, ws["id"], then):
        out["changes"] = changes.measure(conn, ws["id"], then, limit=8, now=now, timezone=str(tz), categories=follows)
    _add_tasks(conn, params, risks, rows, today)
    return out, every


def _more(conn, ws: dict, snap: dict, figures: dict, every: dict, now: datetime, tz) -> dict:
    """What a later change to the parts may need, beyond what the document shows as it is."""
    params, rows, today = every["params"], every["rows"], now.astimezone(tz).date()
    out: dict = {"suppliers": every["suppliers"][:MORE_SUPPLIERS]}
    listed = figures["risks"]
    risks = listed
    if min(len(rows), MORE_RISKS) > len(listed):
        risks = [_risk(row, i) for i, row in enumerate(rows[:MORE_RISKS], 1)]
        _add_tasks(conn, params, risks, rows, today)
        out["risks"] = risks
    out["tasks"] = _open_tasks(conn, params, every["names"], today)
    out["evidence"] = _evidence(conn, ws["id"], [r["id"] for r in risks[:MORE_RISKS]])
    if snap["kind"] != "scenario_report":
        out["scenarios"] = _scenarios(conn, ws, tz)
    if not figures.get("changes") and changes.has_history(conn, ws["id"], now - timedelta(days=CHANGE_DAYS)):
        out["changes"] = changes.measure(conn, ws["id"], now - timedelta(days=CHANGE_DAYS), limit=20, now=now, timezone=str(tz),
                                         categories=names.followed(ws["interests"]))  # fmt: skip
    return out


def _open_tasks(conn, params: dict, story_names: dict, today: date) -> list[dict]:
    """The team's tasks on open risks that are not complete, the earliest due first."""
    rows = conn.execute(
        f"SELECT t.title, t.assignee_name, t.due_date, t.status, t.progress, {ser.STORY_KEY} AS key FROM biz.mitigation_tasks t"
        " JOIN biz.risks r ON r.workspace_id = t.workspace_id AND r.id::text = t.risk_id"
        " JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id"
        " WHERE t.workspace_id = %(ws)s AND t.status <> 'complete' AND r.status = ANY(%(open)s) AND r.category = ANY(%(categories)s)"
        " ORDER BY t.due_date NULLS LAST, t.created_at, t.id LIMIT %(most)s", params | {"most": MORE_TASKS},
    ).fetchall()  # fmt: skip
    return [{"title": t["title"], "risk": story_names.get(t["key"], ""), "who": t["assignee_name"],
             "due": t["due_date"].isoformat() if t["due_date"] else None, "status": TASK_STATUS[t["status"]],
             "progress": int(t["progress"] or 0), "done": False, "late": bool(t["due_date"] and t["due_date"] < today)}
            for t in rows]  # fmt: skip


def _evidence(conn, workspace_id: UUID, risk_ids: list[str]) -> dict:
    """The reports behind each risk's latest score: ``{risk id: {items, total}}``. An item is a headline, who
    published it, the day, and its address when that is https; ``total`` counts every report, listed or not."""
    if not risk_ids:
        return {}
    rows = conn.execute(
        "SELECT ev.risk_id, ev.kind, ev.event_source AS source, ev.snapshot FROM biz.risk_evidence ev"
        " JOIN biz.risks r ON r.workspace_id = ev.workspace_id AND r.id = ev.risk_id"
        " WHERE ev.workspace_id = %s AND ev.risk_id = ANY(%s::uuid[]) AND ev.last_linked_at >= r.last_scored_at"
        " ORDER BY ev.risk_id, ev.contribution DESC, ev.id", (workspace_id, risk_ids),
    ).fetchall()  # fmt: skip
    out: dict[str, dict] = {}
    seen: dict[str, set] = {}
    for row in rows:
        key, item = str(row["risk_id"]), row["snapshot"] or {}
        found = out.setdefault(key, {"items": [], "total": 0})
        if row["kind"] != "event":
            continue
        copies = set(engine_iface.copy_keys(row["source"], item.get("type"), item.get("title"), item.get("url")))
        if copies & seen.setdefault(key, set()):
            continue
        seen[key] |= copies
        title = " ".join(ser.event_headline(item).split())
        if not title:
            continue
        found["total"] += 1
        if len(found["items"]) < REPORTS_EACH:
            found["items"].append({"title": title[:300], "by": naming.feed_name(row["source"]),
                                   "day": str(item.get("published_at") or "")[:10] if _iso_day(item.get("published_at")) else None,
                                   "url": _safe_link(item.get("url"))})  # fmt: skip
    return out


def _safe_link(url) -> str | None:
    """An https address with nothing odd in it, as it may go into a file."""
    url = str(url or "").strip()
    return url if re.fullmatch(r"https://[^\s\x00-\x1f<>\"'\\^`{|}]{3,1000}", url) else None


def _band(value: float) -> int:
    """0–1 on the app's five-point scale (format.ts ``outOf5``)."""
    return max(1, min(5, int(value * 5 + 0.5)))


def _totals(rows: list[dict]) -> dict:
    levels = {level: 0 for level in names.LEVELS}
    for row in rows:
        levels[names.level(row["score"])] += 1
    top = rows[0]["score"] if rows else None
    return {"risks": len(rows), **levels, "highest": ser.r1(top), "level": names.level(top) if rows else None}


def _grid(rows: list[dict]) -> list[list[int]]:
    """How many risks sit at each impact (row, 1 to 5) and likelihood (column, 1 to 5)."""
    grid = [[0] * 5 for _ in range(5)]
    for row in rows:
        grid[_band(row["impact"]) - 1][_band(row["likelihood"]) - 1] += 1
    return grid


def _risk(row: dict, rank: int) -> dict:
    risk = ser.risk(row)
    name, lead, others = risk["entity"]["name"], risk["lead"], risk["story"]["entities"]
    return {
        "id": risk["id"], "rank": rank, "name": naming.story_name(risk), "category": naming.category_label(risk["category"]),
        "score": risk["score"], "level": names.level(risk["score"]),
        "likelihood": risk["likelihood"], "impact": risk["impact"],
        "l5": _band(risk["likelihood"]), "i5": _band(risk["impact"]),
        "status": naming.STATUS_LABELS[risk["status"]], "entity": name, "entity_kind": risk["entity"]["kind"],
        "also": [e["name"] for e in others if e["id"] != risk["entity"]["id"]],
        "reach": _reach_words(risk["story"]["kind_counts"]), "place": risk["place"],
        "what": tidy(row["explanation"], name), "why": tidy(risk["reason"], name) or None, "steps": steps(row["advice"]),
        "ai_worded": row["advice_source"] == "groq",
        "first_seen": _day(row["first_seen_at"]), "reports": risk["evidence_count"],
        "headline": lead["title"] if lead else None, "reported_by": naming.feed_name(lead["source"]) if lead else None,
        "reported_on": (lead["published_at"] or "")[:10] or None if lead else None, "url": _link(lead["url"]) if lead else None,
    }  # fmt: skip


KIND_WORDS = {"supplier": ("supplier", "suppliers"), "site": ("site", "sites"), "customer": ("customer", "customers"),
              "route": ("route", "routes"), "port": ("port", "ports"), "currency": ("currency", "currencies"),
              "commodity": ("commodity", "commodities"), "software": ("software", "software")}  # fmt: skip


def _reach_words(kind_counts: dict[str, int]) -> str:
    """"2 suppliers and 1 route"."""
    order = {k: i for i, k in enumerate(KIND_WORDS)}
    return names.join_words([naming.plural(n, *KIND_WORDS.get(k, (k, k))) for k, n in
                             sorted(kind_counts.items(), key=lambda kn: order.get(kn[0], 99))])  # fmt: skip


def _day(value: datetime | None) -> str | None:
    return value.date().isoformat() if value else None


def _link(url: str | None) -> str | None:
    return url if url and re.match(r"https?://", url) else None


_THE = {name: f"the {name}" for name in ("Suez Canal", "Panama Canal", "Strait of Hormuz", "Strait of Malacca", "Singapore Strait",
                                         "Bosporus", "Strait of Gibraltar", "Strait of Dover", "Taiwan Strait", "Cape of Good Hope")}  # fmt: skip


def tidy(text: str | None, name: str = "") -> str:
    """The engine's sentence, set as the rest of the document is: "$380K", "through the Taiwan Strait"."""
    out = " ".join(str(text or "").split())
    out = re.sub(r"(?<=\d)k\b(?= )", "K", out)
    for plain, prose in _THE.items():
        out = out.replace(f"through {plain}", f"through {prose}")
    return out.replace(f"which route {name} passes", f"which shipments from {name} pass through") if name else out


def steps(advice: str | None) -> list[str]:
    """A risk's advice as steps: one per line, or per sentence of one paragraph (web ``adviceSteps``)."""
    lines = [re.sub(r"^\s*(?:[-*•]|\d+[.)])\s*", "", line).strip() for line in re.split(r"\n+", advice or "")]
    lines = [line for line in lines if line]
    if len(lines) == 1:
        lines = [s.strip() for s in re.findall(r"[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$", lines[0]) if s.strip()] or lines
    return lines


def _country(row: dict) -> str | None:
    """As a table or a chart says it: "United Arab Emirates", without the article a sentence needs."""
    return naming.country_words(row["countries"][0]).removeprefix("the ") if row["countries"] else None


def _supplier(row: dict, reached: list[dict]) -> dict:
    attrs = row["attrs"] if isinstance(row["attrs"], dict) else {}
    makes = attrs.get("makes") if isinstance(attrs.get("makes"), str) else ", ".join(row["commodities"])
    sole, value, top = attrs.get("sole_source"), attrs.get("next_delivery_value"), reached[0]["score"] if reached else None
    importance = ser.entity_importance(row)
    return {
        "id": str(row["id"]), "name": row["name"], "place": ser.entity_place(row), "country": _country(row), "makes": makes or None,
        "spend": float(row["annual_spend"]) if row["annual_spend"] is not None else None, "currency": row["spend_currency"],
        "sole": sole if isinstance(sole, bool) else None,
        "due": _iso_day(attrs.get("next_delivery_due")),
        "due_value": float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None,
        "due_currency": attrs.get("next_delivery_currency") or row["spend_currency"],
        "via": [engine_iface.where_label("chokepoint", c) for c in ser.route_chokepoints(attrs)],
        "importance": names.LEVEL_NAMES.get(importance["level"] or ""), "importance_by_ai": importance["source"] == "ai",
        "score": top, "level": names.level(top) if reached else None, "risks": reached,
    }  # fmt: skip


def _iso_day(value) -> str | None:
    try:
        return date.fromisoformat(str(value)[:10]).isoformat()
    except ValueError:
        return None


def _supplier_totals(suppliers: list[dict], today: date) -> dict:
    """Counts over every supplier, and the facts that matter about those an open risk reaches."""
    spend: dict[str, dict] = {}
    for s in suppliers:
        if s["spend"] and s["currency"]:
            row = spend.setdefault(s["currency"], {"currency": s["currency"], "total": 0.0, "exposed": 0.0, "suppliers": 0})
            row["total"] += s["spend"]
            row["exposed"] += s["spend"] if s["risks"] else 0.0
            row["suppliers"] += 1
    reached = [s for s in suppliers if s["risks"]]
    due = sorted((s for s in reached if s["due"]), key=lambda s: s["due"])
    largest = max((s for s in reached if s["spend"]), key=lambda s: s["spend"], default=None) if len(spend) == 1 else None
    coming = next((s for s in due if s["due"] >= today.isoformat()), None)
    return {
        "suppliers": len(suppliers),
        "exposed": len(reached),
        "sole": sum(1 for s in suppliers if s["sole"]),
        "sole_exposed": sum(1 for s in reached if s["sole"]),
        # one row a currency: amounts in different currencies are never added together
        "spend": sorted(spend.values(), key=lambda r: (-r["suppliers"], -r["total"], r["currency"])),
        "largest": {k: largest[k] for k in ("name", "spend", "currency")} if largest else None,
        "next_delivery": {k: coming[k] for k in ("name", "due", "due_value", "due_currency")} if coming else None,
        "late_deliveries": sum(1 for s in due if s["due"] < today.isoformat()),
    }  # fmt: skip


def _sources(conn, params: dict) -> dict:
    reports: dict[str, dict] = {}
    for r in conn.execute(_REPORTS, params).fetchall():
        name, about = ("Unusual movements in rates and trade data", "") if r["kind"] == "anomaly" else (
            naming.feed_name(r["source"]), naming.feed_about(r["source"]))  # fmt: skip
        reports.setdefault(name, {"name": name, "about": about, "reports": 0})["reports"] += int(r["n"])
    own = conn.execute(
        "SELECT s.name, s.last_synced_at, count(e.id) AS n FROM biz.sources s"
        " LEFT JOIN biz.entities e ON e.workspace_id = s.workspace_id AND e.source_id = s.id"
        " WHERE s.workspace_id = %(ws)s GROUP BY s.id ORDER BY n DESC, s.name LIMIT 20", params,
    ).fetchall()  # fmt: skip
    scored = conn.execute("SELECT max(last_scored_at) AS at FROM biz.risks WHERE workspace_id = %(ws)s", params).fetchone()["at"]
    return {
        "reports": sorted(reports.values(), key=lambda r: (-r["reports"], r["name"])),
        "own": [{"name": r["name"], "rows": int(r["n"]), "updated": _day(r["last_synced_at"])} for r in own if r["n"]],
        "scored": _day(scored),
    }


def _add_tasks(conn, params: dict, risks: list[dict], rows: list[dict], today: date) -> None:
    """Each listed risk's mitigation tasks, those of every risk in its story."""
    found: dict[str, list[dict]] = {}
    for t in conn.execute(
        f"SELECT t.title, t.assignee_name, t.due_date, t.status, t.progress, {ser.STORY_KEY} AS key FROM biz.mitigation_tasks t"
        " JOIN biz.risks r ON r.workspace_id = t.workspace_id AND r.id::text = t.risk_id"
        " JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id"
        " WHERE t.workspace_id = %(ws)s ORDER BY t.status = 'complete', t.due_date NULLS LAST, t.created_at", params,
    ).fetchall():  # fmt: skip
        found.setdefault(t["key"], []).append(
            {"title": t["title"], "who": t["assignee_name"], "due": t["due_date"].isoformat() if t["due_date"] else None,
             "status": TASK_STATUS[t["status"]], "progress": int(t["progress"] or 0), "done": t["status"] == "complete",
             "late": bool(t["due_date"] and t["due_date"] < today and t["status"] != "complete")})  # fmt: skip
    for risk, row in zip(risks, rows, strict=False):
        risk["tasks"] = found.get(row["place_key"], [])


# --- compliance ---------------------------------------------------------------------------------------------

TASK_STATUS = {"not_started": "Not started", "in_progress": "In progress", "blocked": "Blocked", "complete": "Complete"}
REGULATION_STATUS = {"compliant": "Compliant", "review": "In review", "at_risk": "At risk", "non_compliant": "Not compliant"}
# The compliance index of the app (api/routes/compliance.py STATUS_WEIGHTS; a test checks they agree).
STATUS_WEIGHTS = {"compliant": 100, "review": 75, "at_risk": 50, "non_compliant": 15}
_SEVERITY = {"critical": 0, "high": 1, "medium": 2, "low": 3}
# An open gap nobody rated, as the Compliance screen shows it (compliance-model.ts normalizeSeverity).
_UNRATED = {"non_compliant": "critical", "at_risk": "high", "review": "medium"}


def _compliance(conn, workspace_id: UUID, today: date) -> dict:
    regs = conn.execute("SELECT * FROM biz.compliance_regulations WHERE workspace_id = %s ORDER BY code, title, id LIMIT %s",
                        (workspace_id, MAX_ROWS)).fetchall()  # fmt: skip
    tasks = conn.execute(
        "SELECT t.*, r.code FROM biz.compliance_tasks t LEFT JOIN biz.compliance_regulations r"
        " ON r.workspace_id = t.workspace_id AND r.id = t.regulation_id WHERE t.workspace_id = %s"
        " ORDER BY t.status = 'complete', t.due_date NULLS LAST, t.created_at, t.id LIMIT %s", (workspace_id, MAX_ROWS),
    ).fetchall()  # fmt: skip
    regulations = [
        {"code": r["code"], "title": r["title"], "jurisdiction": r["jurisdiction"], "category": naming.humanise(r["category"]),
         "status": REGULATION_STATUS[r["status"]], "gap": (r["gap_severity"] or _UNRATED[r["status"]]) if r["status"] != "compliant" else None,
         "open": r["status"] != "compliant", "notes": " ".join((r["notes"] or "").split()) or None,
         "effective": r["effective_date"].isoformat() if r["effective_date"] else None, "updated": _day(r["updated_at"])}
        for r in regs
    ]  # fmt: skip
    shown = [
        {"title": t["title"], "regulation": t["code"], "who": t["assignee_name"], "priority": names.LEVEL_NAMES[t["priority"]],
         "status": "Blocked" if _blocked(t) else TASK_STATUS[t["status"]],
         "due": t["due_date"].isoformat() if t["due_date"] else None, "done": t["status"] == "complete",
         "late": bool(t["due_date"] and t["due_date"] < today and t["status"] != "complete")}
        for t in tasks
    ]  # fmt: skip
    gaps = sorted((r for r in regulations if r["open"]), key=lambda r: (_SEVERITY.get(r["gap"], 4), r["code"]))
    return {
        "index": round(sum(STATUS_WEIGHTS[r["status"]] for r in regs) / len(regs)) if regs else None,
        "regulations": regulations, "gaps": gaps, "tasks": shown,
        "open_tasks": sum(1 for t in shown if not t["done"]), "late_tasks": sum(1 for t in shown if t["late"]),
    }  # fmt: skip


def _blocked(task: dict) -> bool:
    """As the Compliance screen reads it: the status, or a description that starts with "[blocked]"."""
    return task["status"] == "blocked" or (task["status"] != "complete" and (task["description"] or "").lower().startswith("[blocked]"))


# --- scenarios ----------------------------------------------------------------------------------------------


def _scenarios(conn, ws: dict, tz) -> dict:
    rows = conn.execute(
        "SELECT name, description, inputs, results, completed_at, created_at FROM biz.scenarios"
        " WHERE workspace_id = %s AND status = 'completed' AND results IS NOT NULL"
        " ORDER BY completed_at DESC NULLS LAST, id LIMIT %s", (ws["id"], MAX_SCENARIOS),
    ).fetchall()  # fmt: skip
    total = conn.execute("SELECT count(*) AS n FROM biz.scenarios WHERE workspace_id = %s AND status = 'completed'"
                         " AND results IS NOT NULL", (ws["id"],)).fetchone()["n"]  # fmt: skip
    ids = {str(s.get("entity_id")) for r in rows for part in ("shocks", "entity_overrides")
           for s in (r["inputs"] or {}).get(part) or [] if s.get("entity_id")}  # fmt: skip
    known = {str(e["id"]): e["name"] for e in conn.execute(
        "SELECT id, name FROM biz.entities WHERE workspace_id = %s AND id = ANY(%s::uuid[])", (ws["id"], sorted(ids)),
    ).fetchall()} if ids else {}  # fmt: skip
    # One run again with the same answer is said once, as its latest run.
    once: dict[tuple, dict] = {}
    for r in rows:
        s = _scenario(r, known, ws["base_currency"], tz)
        once.setdefault((s["name"], s["about"], *s["assumes"], *s["index"], *s["highest"], s["changed"]), s)
    items, total = list(once.values()), total - (len(rows) - len(once))
    items.sort(key=lambda s: (s["index"][0] or 0) - (s["index"][1] or 0))  # the one that hurts most first
    return {"total": int(total), "items": items}


def _scenario(row: dict, known: dict[str, str], base_currency: str | None, tz) -> dict:
    results, inputs = row["results"], row["inputs"] or {}
    before, after = results.get("baseline") or {}, results.get("scenario") or {}
    ran = row["completed_at"] or row["created_at"]
    moved = results.get("changes") or []
    return {
        "name": row["name"], "about": " ".join((row["description"] or "").split()) or None,
        "assumes": [shock_words(s, known, base_currency) for s in inputs.get("shocks") or []]
        + [w for o in inputs.get("entity_overrides") or [] for w in override_words(o, known, base_currency)],
        "ran": ran.astimezone(tz).date().isoformat(),
        "index": [ser.r1(before.get("portfolio_score")), ser.r1(after.get("portfolio_score"))],
        "highest": [ser.r1(before.get("max_score")), ser.r1(after.get("max_score"))],
        "risks": [_count(before), _count(after)],
        "worst_hit": (after.get("most_exposed") or {}).get("entity_name"),
        "changed": len(moved), "reached": len({c.get("entity_id") for c in moved if (c.get("delta") or 0) > 0}),
        "changes": [
            {"entity": c.get("entity_name") or "", "category": naming.category_label(c.get("category") or "other"),
             "before": ser.r1(c.get("baseline_score")), "after": ser.r1(c.get("scenario_score")), "delta": ser.r1(c.get("delta"))}
            for c in moved[:12]
        ],
    }  # fmt: skip


def _count(side: dict) -> int | None:
    return side.get("story_count") if side.get("story_count") is not None else side.get("risk_count")


def shock_words(shock: dict, known: dict[str, str], base_currency: str | None = None) -> str:
    """One assumption in words: "Shipping disruption at the Suez Canal, severity 90 of 100"."""
    if shock.get("type") == "sanction":
        return f"{known.get(str(shock.get('entity_id')), 'A supplier')} is added to a sanctions list"
    if shock.get("type") == "fx":
        base, pct = shock.get("base_currency") or base_currency, float(shock.get("pct_change") or 0)
        if not base:
            return f"The {shock.get('currency')} exchange rate moves {abs(pct):g}%"
        return f"1 {base} buys {abs(pct):g}% {'more' if pct >= 0 else 'less'} {shock.get('currency')}"
    where = names.join_words(
        [naming.chokepoint_words(c) for c in shock.get("chokepoints") or []]
        + [engine_iface.port_name(p) for p in shock.get("ports") or []]
        + [naming.country_words(c) for c in shock.get("countries") or []]
    )
    what = {"logistics": "Shipping disruption", "geopolitical": "Conflict", "natural_hazard": "A natural hazard",
            "sanctions": "New sanctions", "trade_policy": "A trade policy change", "cyber": "A cyber incident",
            "financial": "A financial shock", "labour": "Labour unrest"}.get(shock.get("category") or "", "A disruption")  # fmt: skip
    at = "near" if shock.get("chokepoints") and shock.get("category") != "logistics" else "at" if shock.get("chokepoints") or (
        shock.get("ports")) else "in"  # fmt: skip
    text = what + (f" {at} {where}" if where else "")
    label = " ".join(str(shock.get("label") or "").split())
    if label:
        text = f"{label}: {text[:1].lower()}{text[1:]}"
    severity = shock.get("severity")
    return text + (f", severity {round(float(severity) * 100)} of 100" if severity is not None else "")


def override_words(override: dict, known: dict[str, str], base_currency: str | None = None) -> list[str]:
    name = known.get(str(override.get("entity_id")), "One supplier")
    if override.get("exclude"):
        return [f"{name} is left out"]
    out = []
    if override.get("criticality"):
        out.append(f"{name} is rated {override['criticality']} importance")
    if override.get("annual_spend") is not None:
        out.append(f"Yearly spend with {name} is {naming.money(override['annual_spend'], base_currency)}")
    if override.get("revenue_share") is not None:
        out.append(f"{name} brings {float(override['revenue_share']) * 100:.0f}% of revenue")
    if override.get("countries"):
        out.append(f"{name} is based in {names.join_words([naming.country_words(c) for c in override['countries']])}")
    return out


# --- one line ------------------------------------------------------------------------------------------------


def summary(snapshot: dict) -> str:
    """One line from the data: "17 open risks, highest 37 (Low)"."""
    from api.agent import dashboard, emails, plans

    kind = snapshot["kind"]
    if kind in dashboard.KINDS:
        return dashboard.summary(snapshot)
    if kind == emails.KIND:
        return emails.summary(snapshot)
    if kind == "research_report":
        from api.agent import research

        return research.summary(snapshot["research"])
    if kind == "compliance_report":
        c = snapshot["compliance"]
        if not c["regulations"] and not c["tasks"]:
            return "No regulations are tracked yet"
        regulations = naming.plural(len(c["regulations"]), "regulation")
        return f"{regulations}, {naming.plural(len(c['gaps']), 'open gap')}, {naming.plural(c['open_tasks'], 'open task')}"
    if kind == "scenario_report":
        items = snapshot["scenarios"]["items"]
        if not items:
            return "No scenarios have been run yet"
        worst = max(items, key=lambda s: s["index"][1] or 0)
        index = naming.score_text(worst["index"][1])
        return f"{naming.plural(snapshot['scenarios']['total'], 'scenario')}, highest risk index {index} ({worst['name'][:80]})"
    if kind in plans.KINDS:
        return plans.summary(snapshot)
    totals = snapshot["totals"]
    line = "No open risks"
    if totals["risks"]:
        level = names.LEVEL_NAMES[totals["level"]]
        line = f"{naming.plural(totals['risks'], 'open risk')}, highest {naming.score_text(totals['highest'])} ({level})"
    if kind == "supplier_report":
        s = snapshot["supplier_totals"]
        if not s["suppliers"]:
            return "No suppliers have been added yet"
        reached = f"{s['exposed']:,} with an open risk" if s["exposed"] else "none with an open risk"
        return f"{naming.plural(s['suppliers'], 'supplier')}, {reached}"
    if kind == "mitigation_plan" and totals["risks"]:
        tasks = [t for r in snapshot["risks"] for t in r.get("tasks", []) if not t["done"]]
        return f"{line}, {naming.plural(len(tasks), 'task')} under way"
    return line
