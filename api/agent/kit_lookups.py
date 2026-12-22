"""Looking before acting: the team's tasks, suppliers side by side, where compliance stands and what is missing in the
person's own data. Everything comes from stored rows; nothing here writes.

Each result is small (``fit``), names things as the app does, and holds every number a reply may repeat.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Annotated, Literal

from pydantic import Field

from api.agent import naming, teamwork
from api.agent.toolbase import Args, Asking, Kit, Lower, Name, Tool, day_words, find_person, path_to, pick, schema
from api.assistant import names
from api.assistant.toolkit import ToolError, fit
from api.core import serialize as ser
from api.routes import data

SHOWN = 12  # rows on a card
QUIET_HOURS = 24  # a source with nothing new for this long has gone quiet
NOT_SET = "Not set"


# --- the team's tasks -------------------------------------------------------------------------------------------------


class TeamTasks(Args):
    show: Annotated[Literal["open", "overdue", "done", "all"], Lower] = "open"
    person: Name | None = None


def _people(conn, ctx) -> list[dict]:
    """Who is in the workspace, so a task can go to someone who can do it."""
    rows = conn.execute(
        "SELECT m.role, m.portal_role, coalesce(nullif(trim(u.display_name), ''), u.email) AS name FROM biz.memberships m"
        " JOIN biz.users u ON u.id = m.user_id WHERE m.workspace_id = %s ORDER BY 3 LIMIT 30", (ctx.workspace_id,)).fetchall()  # fmt: skip
    return [{"name": r["name"], "works_as": naming.humanise(r["portal_role"]).lower(),
             **({"view_only": True} if r["role"] == "viewer" or r["portal_role"] == "executive" else {})} for r in rows]  # fmt: skip


def _row(task: dict, today: date) -> dict:
    return {"title": task["title"], "person": task["who"] or "Nobody yet", "day": teamwork.day_line(task, today),
            "late": bool(teamwork.days_late(task, today)), "about": task["about"], "link": {"label": "Open", "to": task["to"]}}  # fmt: skip


def team_tasks(ctx, args: TeamTasks, asked: Asking) -> tuple[dict, dict]:
    today = asked.now().date()
    with ctx.tx() as conn:
        person = find_person(conn, ctx, args.person) if args.person else None
        tasks = teamwork.load(conn, done=args.show in ("done", "all"))
        people = _people(conn, ctx)
    if person:
        tasks = [t for t in tasks if (t["who"] or "").casefold() == person["name"].casefold()]
    open_ones = [t for t in tasks if t["status"] != "complete"]
    overdue = [t for t in open_ones if teamwork.days_late(t, today)]
    tasks = {"open": open_ones, "overdue": overdue, "done": [t for t in tasks if t["status"] == "complete"], "all": tasks}[args.show]
    rows = [{"id": t["id"], "title": t["title"], "who": t["who"], "due": day_words(t["due"]) if t["due"] else None,
             "days_late": teamwork.days_late(t, today) or None, "status": teamwork.STATUS[t["status"]], "on": t["about"]}
            for t in tasks[:30]]  # fmt: skip
    result = {"shown": args.show, "of": person["name"] if person else "everyone", "total": len(tasks),
              "late": len([t for t in tasks if teamwork.days_late(t, today)]), "tasks": rows, "people": people}  # fmt: skip
    whose = f"{person['name']}'s tasks" if person else "The team's tasks"
    title = {"open": whose, "overdue": f"{whose}, late", "done": f"{whose}, done", "all": whose}[args.show]
    card = {"kind": "team_tasks", "title": title, "total": len(tasks),
            "rows": [{**_row(t, today), "link": {"label": "Open", "to": _to(ctx, t["to"])}} for t in tasks[:SHOWN]]}  # fmt: skip
    return fit(result), card


def _to(ctx, path: str) -> str:
    """A task's page, in the view this person uses."""
    path, _, query = path.partition("?")
    return path_to(ctx, path, **dict(p.split("=", 1) for p in query.split("&") if "=" in p))


# --- suppliers side by side -------------------------------------------------------------------------------------------


class CompareSuppliers(Args):
    suppliers: list[Name] = Field(min_length=2, max_length=4)


def _facts(conn, ctx, row: dict) -> dict:
    risks = [ser.risk(r) for r in data.risk_rows(conn, entity_id=row["id"], limit=200)]
    top = max(risks, key=lambda r: r["score"], default=None)
    attrs = row["attrs"] if isinstance(row["attrs"], dict) else {}
    makes = attrs.get("makes") if isinstance(attrs.get("makes"), str) else ", ".join(row["commodities"])
    try:
        due = naming.long_date(date.fromisoformat(str(attrs.get("next_delivery_due"))[:10]))
    except ValueError:
        due = None
    value = attrs.get("next_delivery_value")
    if due and isinstance(value, (int, float)) and not isinstance(value, bool):
        due += f", {naming.money(value, attrs.get('next_delivery_currency') or row['spend_currency'])}"
    sole = attrs.get("sole_source")
    spend = naming.money(row["annual_spend"], row["spend_currency"]) if row["annual_spend"] is not None else None
    highest = f"{naming.story_name(top)}, {naming.score_text(top['score'])} ({names.LEVEL_NAMES[names.level(top['score'])]})" if top else None
    return {"id": str(row["id"]), "name": row["name"], "score": top["score"] if top else None, "level": names.level(top["score"]) if top else None,
            "highest_risk": highest or "None open", "open_risks": len(risks), "country": ser.entity_place(row) or NOT_SET,
            "makes": makes or NOT_SET, "yearly_spend": spend or NOT_SET, "next_delivery": due or NOT_SET,
            "only_source": ("Yes" if sole else "No") if isinstance(sole, bool) else NOT_SET}  # fmt: skip


def _worst(values: list) -> list[int]:
    """The columns with the riskiest value, when they are not all alike."""
    known = [v for v in values if v is not None]
    if not known or len({v or 0 for v in values}) < 2:
        return []
    return [i for i, v in enumerate(values) if v == max(known)]


def compare_suppliers(ctx, args: CompareSuppliers, asked: Asking) -> tuple[dict, dict]:
    with ctx.tx() as conn:
        rows = conn.execute("SELECT * FROM biz.entities WHERE kind = 'supplier' ORDER BY name, id LIMIT 2000").fetchall()
        chosen = [pick("supplier", ref, rows, lambda r: r["name"]) for ref in args.suppliers]
        if len({r["id"] for r in chosen}) < len(chosen):
            raise ToolError("that names the same supplier twice; give two to four different ones")
        facts = [_facts(conn, ctx, r) for r in chosen]
    lines = [("Highest open risk", "highest_risk", _worst([f["score"] for f in facts]), "Higher"),
             ("Open risks", "open_risks", _worst([f["open_risks"] for f in facts]), "More"),
             ("Country", "country", [], None), ("What they make", "makes", [], None), ("Yearly spend", "yearly_spend", [], None),
             ("Next delivery", "next_delivery", [], None),
             ("Only source", "only_source", _worst([1 if f["only_source"] == "Yes" else 0 for f in facts]), "Riskier")]  # fmt: skip
    card = {"kind": "comparison",
            "columns": [{"name": f["name"], "link": {"label": f["name"], "to": path_to(ctx, "/register", entity=f["id"])}} for f in facts],
            "rows": [{"label": label, "values": [str(f[key]) for f in facts], "marked": marked, "word": word if marked else None}
                     for label, key, marked, word in lines]}  # fmt: skip
    result = {"suppliers": [{k: v for k, v in f.items() if k != "id"} for f in facts], "compared": len(facts)}
    return fit(result), card


# --- compliance -------------------------------------------------------------------------------------------------------


class ComplianceStatus(Args):
    pass


RULE_STATUS = {"at_risk": "At risk", "non_compliant": "Not compliant", "review": "In review", "compliant": "Compliant"}


def compliance_status(ctx, args: ComplianceStatus, asked: Asking) -> tuple[dict, dict]:
    today = asked.now().date()
    with ctx.tx() as conn:
        rules = conn.execute("SELECT * FROM biz.compliance_regulations ORDER BY code, id LIMIT 500").fetchall()
        tasks = [t for t in teamwork.load(conn, done=True) if t["kind"] == "compliance"]
        filed = conn.execute("SELECT regulation_ref FROM biz.compliance_documents LIMIT 2000").fetchall()
    on_file = {d["regulation_ref"].strip().casefold() for d in filed}
    gaps = [r for r in rules if r["status"] != "compliant"]
    open_ones = [t for t in tasks if t["status"] != "complete"]
    late = [t for t in open_ones if teamwork.days_late(t, today)]
    no_paper = [r for r in rules if not {r["code"].casefold(), r["title"].casefold(), str(r["id"])} & on_file]
    worst = {"critical": 0, "high": 1, "medium": 2, "low": 3, None: 4}
    result = {
        "regulations": len(rules), "with_open_gaps": len(gaps), "open_tasks": len(open_ones), "late_tasks": len(late),
        "without_a_document_on_file": len(no_paper),
        "gaps": [{"code": r["code"], "title": r["title"], "status": RULE_STATUS[r["status"]], "gap": r["gap_severity"],
                  "open_tasks": len([t for t in open_ones if t["regulation_id"] == str(r["id"])])}
                 for r in sorted(gaps, key=lambda r: (worst.get(r["gap_severity"], 4), r["code"]))[:15]],
        "late": [{"title": t["title"], "who": t["who"], "days_late": teamwork.days_late(t, today), "on": t["about"]} for t in late[:10]],
        "no_document": [r["code"] for r in no_paper[:15]],
    }  # fmt: skip
    if not rules and not tasks:
        result["note"] = "no regulations or compliance tasks are recorded here yet"
    return fit(result), {"kind": "open", "link": {"label": "Open Compliance", "to": path_to(ctx, "/compliance")}}


# --- what is missing --------------------------------------------------------------------------------------------------


class DataGaps(Args):
    pass


# A failed sync stamps last_synced_at too (worker/sync.py), so a source in error is as old as the rows it last wrote.
SOURCES = """
SELECT s.name, s.status, s.status_reason, coalesce(CASE WHEN s.status = 'error' THEN
       (SELECT max(e.updated_at) FROM biz.entities e WHERE e.workspace_id = s.workspace_id AND e.source_id = s.id)
       ELSE s.last_synced_at END, s.created_at) AS updated_at
  FROM biz.sources s ORDER BY s.name, s.id LIMIT 100"""


def data_gaps(ctx, args: DataGaps, asked: Asking) -> tuple[dict, dict]:
    now = asked.now()
    with ctx.tx() as conn:
        suppliers = conn.execute(
            "SELECT name, countries, annual_spend, attrs FROM biz.entities WHERE kind = 'supplier' ORDER BY name, id LIMIT 5000"
        ).fetchall()
        sources = conn.execute(SOURCES).fetchall()
    broken = [s for s in sources if s["status"] == "error"]
    quiet = [s for s in sources if s["status"] == "active" and s["updated_at"] < now - timedelta(hours=QUIET_HOURS)]
    waiting = [s for s in sources if s["status"] in ("new", "mapping_suggested", "paused")]
    no_country = [s["name"] for s in suppliers if not s["countries"]]
    no_spend = [s["name"] for s in suppliers if s["annual_spend"] is None]
    no_day = [s["name"] for s in suppliers if not (s["attrs"] or {}).get("next_delivery_due")]

    def day(s: dict) -> str:
        return day_words(s["updated_at"].astimezone(now.tzinfo))

    fix: list[dict] = []
    for found, what, why in (
        ([f"{s['name']} (last good data {day(s)})" for s in broken], "sources that failed",
         "what they hold is out of date, and every score rests on it"),
        ([f"{s['name']} (nothing since {day(s)})" for s in quiet], "sources that went quiet", "changes are not arriving"),
        (no_country, "suppliers with no country", "news and hazards in their country cannot reach them, so they can look safe"),
        (no_spend, "suppliers with no yearly spend", "I cannot say how much money is exposed"),
        (no_day, "suppliers with no next delivery day", "I cannot say which deliveries are at risk"),
        ([s["name"] for s in waiting], "sources that are paused or not set up", "nothing is read from them"),
    ):
        if found:
            fix.append({"what": what, "count": len(found), "why_it_matters": why, "which": found[:5]})
    result = {"suppliers": len(suppliers), "sources": len(sources), "fix_first": fix}
    if not fix:
        result["note"] = "nothing is missing or old: every supplier has a country, spend and a delivery day, and every source is up to date"
    return fit(result), {"kind": "open", "link": {"label": "Open Sources", "to": path_to(ctx, "/connect")}}


# --- the kit ----------------------------------------------------------------------------------------------------------


KIT = Kit(
    tools=(
        Tool(TeamTasks, team_tasks, schema(
            "team_tasks", "The team's mitigation and compliance tasks, and who is on the team.",
            show={"type": "string", "enum": ["open", "overdue", "done", "all"]}, person="only this person's: a name, or 'me'"),
            "Looking at the team's tasks"),
        Tool(CompareSuppliers, compare_suppliers, schema(
            "compare_suppliers", "Two to four suppliers side by side: risk, country, what they make, spend, next delivery.",
            ("suppliers",), suppliers={"type": "array", "minItems": 2, "maxItems": 4, "items": {"type": "string"}}),
            "Comparing suppliers"),
        Tool(ComplianceStatus, compliance_status, schema(
            "compliance_status", "Regulations with open gaps, late compliance tasks and evidence that is missing."),
            "Checking compliance"),
        Tool(DataGaps, data_gaps, schema(
            "data_gaps", "What is missing or old in this business's own data, and what to fix first."), "Looking for gaps in your data"),
    ),
    instructions="""
- A big request (look into something, plan, give the team tasks) is done in this one turn, in this order: what is happening \
(search_web when you have it, and search_events); who it reaches (list_risks, find_entities); the what-if that fits \
(run_scenario); the mitigation plan (make_document); team_tasks to see who is on the team and what exists; then every new \
task in one propose_tasks call, each with a person who is not view only and a day. Don't stop part way to ask whether to go on.
- Report a big request in at most three messages: what you found, what is ready, and what needs their click. End by offering \
to keep watching it.""",
)  # fmt: skip
