"""The parts of a document, and the changes a person can make to them.

A document is an ordered list of parts: a deck's slides, a report's sections, a workbook's sheets. The list is kept in the
version's snapshot under ``shape``; a version without one is the usual document for its kind, drawn exactly as before parts
existed. ``render/{deck,pages,sheets}.py`` draw each part type; a new type is one entry in ``TYPES`` here and one function in
each of ``deck.SLIDES``, ``pages.SECTIONS`` and ``sheets.SHEETS``. A new kind is its lists in ``USUAL``.

Nothing here reads the database or draws a file: the data is the snapshot's own.
"""

from __future__ import annotations

from typing import NamedTuple

from api.agent import dashboard

MAX_PARTS, MAX_OWN, TEXT_CHARS, HEADING_CHARS = 40, 10, 4000, 120


class PartType(NamedTuple):
    name: str
    rows: tuple[int, int] | None = None  # how few and how many rows it can show
    detail: tuple[str, ...] = ()  # "short", "full": what else than usual it can be
    add: bool = True  # a person can add it
    needs: str = ""  # why there may be nothing to show


TYPES: dict[str, PartType] = {
    "cover": PartType("Cover", add=False),
    "stand": PartType("Where you stand"),
    "top_risks": PartType("Top risks", (3, 30), ("short", "full"), needs="there is no open risk"),
    "map": PartType("Likelihood and impact", needs="there is no open risk"),
    "suppliers": PartType("Suppliers", (3, 30), ("short",), needs="no supplier has been added"),
    "compare": PartType("Suppliers side by side", (2, 12), needs="it takes two suppliers or more"),
    "spend": PartType("Spend at risk", (3, 10), needs="no supplier reached by an open risk has a yearly spend"),
    "reaches": PartType("What reaches each supplier", add=False),
    "actions": PartType("What to do", (1, 20), ("short", "full"), needs="no step is suggested for any open risk"),
    "tasks": PartType("What is under way", (3, 30), needs="no team task is open"),
    "changes": PartType("What changed", (3, 20), needs="no score has moved, or there is no earlier score to compare with"),
    "whatifs": PartType("What-ifs", (1, 12), needs="no scenario has been run"),
    "scenarios": PartType("Each scenario", add=False),
    "gaps": PartType("Open gaps", add=False),
    "compliance_tasks": PartType("Compliance tasks", add=False),
    "regulations": PartType("All regulations", add=False),
    "evidence": PartType("Evidence", (1, 30), ("short", "full"), needs="no report with a source is stored for these risks"),
    "text": PartType("Your words"),
    "about": PartType("Sources and method"),
    # The continuity plan's own parts (render/plans.py).
    "purpose": PartType("Purpose and what it covers", add=False),
    "depend": PartType("What you depend on most", (3, 30), add=False),
    "threats": PartType("What could stop them", (3, 30), add=False),
    "first_hour": PartType("The first hour", add=False),
    "first_day": PartType("The first day", add=False),
    "first_week": PartType("The first week", add=False),
    "normal": PartType("Back to normal", add=False),
    "alternatives": PartType("Other ways to get it", (1, 30), add=False),
    "roles": PartType("Who does what", add=False),
    "underway": PartType("What is under way", (3, 30), add=False),
    "testing": PartType("How this plan is tested and reviewed", add=False),
    "method": PartType("Sources and method", add=False),
    # The incident playbook's own parts.
    "situation": PartType("What is happening", add=False),
    "hit": PartType("Who and what is hit", (1, 30), add=False),
    "levels": PartType("When to act", add=False),
    "contain": PartType("Contain", add=False),
    "assess": PartType("Assess", add=False),
    "act": PartType("Act", add=False),
    "tell": PartType("Tell people", add=False),
    "recover": PartType("Recover", add=False),
    "messages": PartType("Messages ready to send", add=False),
    "deciders": PartType("Who decides", add=False),
    "log": PartType("Incident log", add=False),
    # The sheets of the supplier comparison and the financial exposure analysis (render/exposure.py).
    "side": PartType("Side by side", add=False),
    "by_supplier": PartType("Risks by supplier", add=False),
    "missing": PartType("What is missing", add=False),
    "x_summary": PartType("Summary", add=False),
    "x_supplier": PartType("By supplier", add=False),
    "x_country": PartType("By country", add=False),
    "x_kind": PartType("By kind of risk", add=False),
    "x_deliveries": PartType("Deliveries due", add=False),
    "whatif": PartType("What if", add=False),
    "heat": PartType("Heat map", add=False),
    "mail": PartType("Email", add=False),
    # The research report's parts (render/research.py).
    "r_summary": PartType("Summary", add=False),
    "r_findings": PartType("Key findings", add=False),
    "r_timeline": PartType("Timeline", add=False),
    "r_exposure": PartType("Your exposure", add=False),
    "r_disagree": PartType("Where sources disagree", add=False),
    "r_reliability": PartType("How reliable the sources are", add=False),
    "r_actions": PartType("What to do", add=False),
    "r_open": PartType("Open questions", add=False),
    "r_sources": PartType("Sources", add=False),
}  # fmt: skip
# The tiles of a dashboard (api/agent/dashboard.py).
TYPES |= {t: PartType(tile.name) for t, tile in dashboard.TILES.items()}

# What each kind is made of, for each way it is drawn. The first entry of PRIMARY is what parts are counted in.
USUAL: dict[tuple[str, str], tuple[str, ...]] = {
    ("deck", "board_deck"): ("cover", "stand", "top_risks", "map", "suppliers", "actions", "changes", "about", "evidence"),
    ("deck", "executive_brief"): ("cover", "stand", "top_risks", "changes", "about", "evidence"),
    ("deck", "scenario_report"): ("cover", "scenarios"),
    ("pages", "executive_brief"): ("stand", "changes", "top_risks", "evidence", "about"),
    ("pages", "risk_register"): ("stand", "top_risks", "about"),
    ("pages", "supplier_report"): ("stand", "suppliers", "reaches", "about"),
    ("pages", "mitigation_plan"): ("stand", "tasks", "actions", "evidence", "about"),
    ("pages", "compliance_report"): ("stand", "gaps", "compliance_tasks", "regulations", "about"),
    ("pages", "scenario_report"): ("stand", "scenarios", "about"),
    ("sheets", "executive_brief"): ("stand", "top_risks", "changes", "about", "evidence"),
    ("sheets", "risk_register"): ("top_risks", "suppliers", "about"),
    ("sheets", "supplier_report"): ("suppliers", "reaches", "about"),
    ("sheets", "mitigation_plan"): ("actions", "tasks", "about", "evidence"),
    ("sheets", "compliance_report"): ("stand", "gaps", "compliance_tasks", "regulations"),
    ("sheets", "scenario_report"): ("stand", "scenarios", "about"),
    ("pages", "continuity_plan"): ("purpose", "depend", "threats", "first_hour", "first_day", "first_week", "normal", "alternatives",
                                   "roles", "underway", "testing", "evidence", "method"),
    ("pages", "incident_playbook"): ("situation", "hit", "levels", "contain", "assess", "act", "tell", "recover", "messages",
                                     "deciders", "log", "evidence", "method"),
}
USUAL |= {
    ("sheets", "supplier_comparison"): ("side", "by_supplier", "missing", "about"),
    ("sheets", "financial_exposure"): ("x_summary", "x_supplier", "x_country", "x_kind", "x_deliveries", "whatif", "about"),
    ("pages", "research_report"): ("r_summary", "r_findings", "r_timeline", "r_exposure", "r_disagree", "r_reliability",
                                   "r_actions", "r_open", "r_sources"),
}
USUAL |= {("pages", "risk_heatmap"): ("heat",), ("pages", "dashboard"): dashboard.USUAL_TILES, ("pages", "supplier_email"): ("mail",)}
# Kinds whose parts are all their own: only a person's words can be added to them.
OWN_KINDS = ("continuity_plan", "incident_playbook", "supplier_comparison", "financial_exposure", "research_report",
             "risk_heatmap", "dashboard", "supplier_email")
PRIMARY = {"board_deck": "deck", "risk_register": "sheets", "supplier_comparison": "sheets", "financial_exposure": "sheets"}
# Names a part goes by when it is not the usual one for its kind.
NAMED = {("risk_register", "top_risks"): "Risks", ("risk_register", "stand"): "Summary", ("mitigation_plan", "actions"): "Steps for each risk",
         ("compliance_report", "about"): "How the index is counted", ("scenario_report", "stand"): "The scenarios side by side"}  # fmt: skip
# How many rows a part shows when nobody said.
DEFAULT_ROWS = {("executive_brief", "top_risks"): 5, ("board_deck", "top_risks"): 8, ("board_deck", "suppliers"): 8,
                ("board_deck", "actions"): 5, ("executive_brief", "actions"): 5, ("supplier_report", "suppliers"): 500,
                ("board_deck", "evidence"): 8, ("continuity_plan", "evidence"): 5,
                ("continuity_plan", "depend"): 10, ("continuity_plan", "threats"): 8, ("executive_brief", "evidence"): 5}  # fmt: skip
ANY_ROWS = {"top_risks": 10, "suppliers": 10, "compare": 8, "spend": 6, "actions": 5, "tasks": 10, "changes": 8, "whatifs": 6, "evidence": 10}
NOT_IN = {"map": ("pages", "sheets"), "cover": ("pages", "sheets")}  # media that cannot draw it


def fits(kind: str, part_type: str) -> bool:
    """Whether this kind of document can have such a part: a dashboard holds tiles, a heat map and an email
    nothing else, and no other document holds a tile."""
    if kind == "dashboard":
        return part_type in dashboard.TILES
    return kind not in ("risk_heatmap", "supplier_email") and part_type not in dashboard.TILES


def medium(kind: str) -> str:
    return PRIMARY.get(kind, "pages")


def name_of(kind: str, part: dict) -> str:
    """What the person reads for a part: its own heading, or its plain name."""
    if part.get("title"):
        return part["title"]
    return NAMED.get((kind, part["type"]), TYPES[part["type"]].name)


def details(kind: str, part_type: str) -> tuple[str, ...]:
    """What else than usual a part of this kind of document can be: only what changes the file."""
    on = medium(kind)
    if on == "sheets" or part_type == "suppliers" and on != "deck":
        return ()
    if part_type == "actions" and kind == "mitigation_plan":
        return ("short",)  # it shows every step already
    return TYPES[part_type].detail


def usual(kind: str) -> list[dict]:
    """The parts of an untouched document, every medium's merged into one list in order."""
    order = list(USUAL[medium(kind), kind])
    for m in ("deck", "pages", "sheets"):
        before = 0
        for t in USUAL.get((m, kind), ()):
            if t in order:
                before = order.index(t) + 1
            else:
                order.insert(before, t)
                before += 1
    return [{"id": f"p{i}", "type": t} for i, t in enumerate(order, 1)]


def parts(snap: dict) -> list[dict]:
    """The document's parts as they are kept, removed ones included."""
    return [dict(p) for p in snap["shape"]] if snap.get("shape") else usual(snap["kind"])


def active(snap: dict, on: str) -> list[dict]:
    """The parts to draw in ``on`` ("deck", "pages" or "sheets"), in order."""
    kind = snap["kind"]
    native = USUAL.get((on, kind), ())
    if not snap.get("shape"):
        return [{"id": next((p["id"] for p in usual(kind) if p["type"] == t), None), "type": t} for t in native]
    out = [p for p in snap["shape"] if not p.get("off") and (p.get("added") or p["type"] in native) and on not in NOT_IN.get(p["type"], ())]
    if on == "deck" and not any(p["type"] == "cover" for p in out):
        out.insert(0, {"id": None, "type": "cover"})
    return out


def listed(snap: dict) -> list[dict]:
    """The parts a person is shown: those of the usual medium, and what they added; removed ones too."""
    kind = snap["kind"]
    native = USUAL.get((medium(kind), kind), ())
    return [p for p in parts(snap) if p.get("added") or p["type"] in native]


# --- the data a part draws on --------------------------------------------------------------------------------------


def view(snap: dict) -> dict:
    """The snapshot, with the risk figures a kind without its own keeps aside for added parts."""
    base = (snap.get("more") or {}).get("base")
    return {**base, **snap} if base else snap


def risk_list(snap: dict, rows: int) -> list[dict]:
    snap = view(snap)
    have = snap.get("risks") or []
    if rows > len(have):
        have = (snap.get("more") or {}).get("risks") or have
    return have[:rows]


def supplier_list(snap: dict) -> list[dict]:
    """Every supplier the version knows, the most exposed first."""
    snap = view(snap)
    every = (snap.get("more") or {}).get("suppliers")
    return every if every is not None else snap.get("suppliers") or []


def change_data(snap: dict) -> dict | None:
    return snap.get("changes") or (snap.get("more") or {}).get("changes")


def task_list(snap: dict) -> list[dict]:
    """Open team tasks: title, risk, who, due, status, late."""
    found = (snap.get("more") or {}).get("tasks")
    if found is not None:
        return found
    return [{**t, "risk": r["name"]} for r in view(snap).get("risks") or [] for t in r.get("tasks", []) if not t["done"]]


def scenario_items(snap: dict) -> list[dict]:
    own = snap.get("scenarios") or (snap.get("more") or {}).get("scenarios") or {}
    return own.get("items") or []


def evidence_for(snap: dict) -> dict:
    return (snap.get("more") or {}).get("evidence") or {}


def spend_at_risk(snap: dict) -> dict | None:
    """Yearly spend with suppliers an open risk reaches, by country and by kind of risk, in one currency."""
    reached = [s for s in supplier_list(snap) if s["risks"] and s["spend"] and s["currency"]]
    if not reached:
        return None
    count: dict[str, int] = {}
    for s in reached:
        count[s["currency"]] = count.get(s["currency"], 0) + 1
    main = max(count, key=lambda c: (count[c], c))
    by_country: dict[str, float] = {}
    by_kind: dict[str, float] = {}
    both = False
    for s in (x for x in reached if x["currency"] == main):
        by_country[s.get("country") or "Country not set"] = by_country.get(s.get("country") or "Country not set", 0.0) + s["spend"]
        kinds = list(dict.fromkeys(r["category"] for r in s["risks"] if r.get("category")))
        both = both or len(kinds) > 1
        for k in kinds:
            by_kind[k] = by_kind.get(k, 0.0) + s["spend"]
    order = lambda d: sorted(d.items(), key=lambda kv: (-kv[1], kv[0]))  # noqa: E731
    mine = [s for s in reached if s["currency"] == main]
    return {
        "currency": main, "total": sum(s["spend"] for s in mine), "suppliers": len(mine),
        "by_country": order(by_country), "by_kind": order(by_kind), "both": both,
        "unknown": sum(1 for s in supplier_list(snap) if s["risks"] and not s["spend"]),
        "other": sum(1 for s in reached if s["currency"] != main),
    }  # fmt: skip


def has(snap: dict, kind_of_part: str) -> bool:
    """Whether a part of this type would have something to show."""
    if snap["kind"] == "dashboard":
        return True  # a tile with nothing to show says why
    if snap["kind"] in OWN_KINDS:
        return kind_of_part == "text"
    v = view(snap)
    risks = v.get("risks") or []
    if kind_of_part in ("top_risks", "map"):
        return bool(risks)
    if kind_of_part == "actions":
        return any(r["steps"] for r in risks)
    if kind_of_part == "suppliers":
        return bool(supplier_list(snap))
    if kind_of_part == "compare":
        return len(supplier_list(snap)) > 1
    if kind_of_part == "spend":
        return spend_at_risk(snap) is not None
    if kind_of_part == "tasks":
        return bool(task_list(snap))
    if kind_of_part == "changes":
        moved = change_data(snap)
        return bool(moved and any(moved.get(k) for k in ("new", "up", "down", "closed")))
    if kind_of_part == "whatifs":
        return bool(scenario_items(snap))
    if kind_of_part == "evidence":
        found = evidence_for(snap)
        return any(found.get(r["id"], {}).get("items") for r in risks)
    if kind_of_part == "stand":
        return "totals" in v
    return True


def can_add(snap: dict) -> list[str]:
    """Part types that can be added now: they have something to show and are not there already."""
    here = {p["type"] for p in listed(snap) if not p.get("off")}
    on = medium(snap["kind"])
    return [t for t, info in TYPES.items()
            if info.add and fits(snap["kind"], t) and on not in NOT_IN.get(t, ()) and (t == "text" or t not in here and has(snap, t))]  # fmt: skip


def needs_data(snap: dict, changes: list[dict]) -> bool:
    """Whether these changes ask for data a version made before parts existed does not have."""
    if snap.get("more") is not None:
        return False
    return any(c["do"] == "add" and c.get("add") not in ("text", "about") or c["do"] == "rows" for c in changes)


# --- changing the parts ----------------------------------------------------------------------------------------------


class Result(NamedTuple):
    shape: list[dict]
    done: list[str]  # what was done, part by part
    not_done: list[str]  # what could not be, and why


def _quote(text: str) -> str:
    return f"“{text}”"


def _clean(text: str | None, limit: int) -> str:
    return " ".join(str(text or "").split())[:limit].strip()


def clean_text(text: str | None) -> str:
    """A person's own paragraphs: blank lines and odd spaces go, lines stay."""
    lines = [" ".join(line.split()) for line in str(text or "").splitlines()]
    return "\n".join(line for line in lines if line)[:TEXT_CHARS].strip()


def _next_id(shape: list[dict]) -> str:
    return f"p{max((int(p['id'][1:]) for p in shape), default=0) + 1}"


def _place(shape: list[dict], after: str | None) -> int:
    """Where a new part goes: after the one named, else before the sources and the evidence."""
    if after == "start":
        return 1 if shape and shape[0]["type"] == "cover" else 0
    if after and after != "end":
        at = next((i for i, p in enumerate(shape) if p["id"] == after), None)
        if at is not None:
            return at + 1
    if after != "end":
        for i, p in enumerate(shape):
            if p["type"] in ("about", "evidence") and not p.get("off"):
                return i
    return len(shape)


def apply(snap: dict, changes: list[dict]) -> Result:
    """The parts after ``changes``, in order. A change is ``{"do", "part", "to", "add", "title", "text", "rows", "after"}``;
    parts are named by id. A change that cannot be made is said, and the others are still made."""
    kind = snap["kind"]
    shape, done, not_done = parts(snap), [], []
    on = medium(kind)

    def shown() -> list[dict]:
        return [p for p in shape if not p.get("off") and (p.get("added") or p["type"] in USUAL.get((on, kind), ()))]

    for c in changes:
        do = c["do"]
        if do == "add":
            what = c.get("add") or ("text" if c.get("text") else "")
            if kind == "dashboard":
                what = dashboard.ALIASES.get(what, what)
            info = TYPES.get(what)
            if info is None or not info.add or on in NOT_IN.get(what, ()) or not fits(kind, what):
                not_done.append(f"There is no part like that for this kind of document ({what or 'none named'}).")
                continue
            if len(shown()) >= MAX_PARTS:
                not_done.append(f"A document holds at most {MAX_PARTS} parts.")
                continue
            if what == "text":
                text, title = clean_text(c.get("text")), _clean(c.get("title"), HEADING_CHARS)
                if not text:
                    not_done.append("There are no words to add.")
                    continue
                if sum(1 for p in shape if p["type"] == "text" and not p.get("off")) >= MAX_OWN:
                    not_done.append(f"A document holds at most {MAX_OWN} parts in your own words.")
                    continue
                shape.insert(_place(shape, c.get("after")), {"id": _next_id(shape), "type": "text", "added": True,
                                                            "title": title or "Note", "text": text})  # fmt: skip
                done.append(f"Added {_quote(title or 'Note')} in your words")
                continue
            old = next((p for p in shape if p["type"] == what), None)
            if old is not None and not old.get("off") and old in shown():
                not_done.append(f"{name_of(kind, old)} is already there.")
                continue
            if kind in OWN_KINDS and kind != "dashboard" and what != "text":
                not_done.append(f"{info.name} is not a part of this kind of document. You can add your own words to it.")
                continue
            if not has(snap, what):
                not_done.append(f"{info.name} was not added: {info.needs or 'there is nothing to show'}.")
                continue
            part = {**(old or {"id": _next_id(shape), "type": what}), "added": True}
            part.pop("off", None)
            if what in dashboard.TILES and c.get("size") in dashboard.SIZES:
                part["size"] = c["size"]
            if old is not None:
                shape.remove(old)
            shape.insert(_place(shape, c.get("after")), part)
            done.append(f"Added {name_of(kind, part).lower()}")
            continue

        part = next((p for p in shape if p["id"] == c.get("part")), None)
        if part is None:
            not_done.append("That part is not in this document.")
            continue
        label = name_of(kind, part)
        info = TYPES[part["type"]]
        if do == "remove":
            if part["type"] == "cover":
                not_done.append("The cover stays: it carries the title.")
            elif part.get("off"):
                not_done.append(f"{_quote(label)} was already removed.")
            elif len([p for p in shown() if p["type"] != "cover"]) <= 1:
                not_done.append(f"{_quote(label)} is the only part left, so it stays.")
            else:
                part["off"] = True
                done.append(f"Removed {_quote(label)}")
        elif do == "restore":
            if part.pop("off", None):
                done.append(f"Put back {_quote(label)}")
            else:
                not_done.append(f"{_quote(label)} is already there.")
        elif do == "move":
            if part["type"] == "cover":
                not_done.append("The cover stays first.")
                continue
            before = [p["id"] for p in shape]
            visible = [p for p in shown() if p is not part]
            shape.remove(part)
            to = c.get("to")
            if isinstance(to, int):
                first = 1 if visible and visible[0]["type"] == "cover" else 0
                at = max(first, min(to - 1, len(visible)))
                shape.insert(shape.index(visible[at]) if at < len(visible) else len(shape), part)
            else:
                shape.insert(_place(shape, c.get("after") or "end"), part)
            if [p["id"] for p in shape] == before:
                not_done.append(f"{_quote(label)} is already there.")
            else:
                done.append(f"Moved {_quote(label)}")
        elif do == "rename":
            title = _clean(c.get("title"), HEADING_CHARS)
            if part["type"] == "cover":
                not_done.append("To change what the cover says, change the document's name.")
            elif part["type"] == "text" and not title:
                not_done.append("A part in your words keeps a heading.")
            elif title:
                part["title"] = title
                done.append(f"Renamed {_quote(label)} to {_quote(title)}")
            elif part.pop("title", None):
                done.append(f"{_quote(label)} has its usual heading again")
        elif do == "size":
            tile, size = dashboard.TILES.get(part["type"]), c.get("size")
            if tile is None or size not in dashboard.SIZES:
                not_done.append(f"{_quote(label)} cannot be made wider or narrower.")
            elif (part.get("size") or tile.size) == size:
                not_done.append(f"{_quote(label)} is already {size}.")
            else:
                part["size"] = size
                done.append(f"Made {_quote(label)} {size}")
        elif do == "rows":
            if info.rows is None:
                not_done.append(f"{_quote(label)} has no rows to count.")
                continue
            low, high = info.rows
            now = part.get("rows") or DEFAULT_ROWS.get((kind, part["type"]), ANY_ROWS.get(part["type"], 10))
            wanted = max(low, min(int(c.get("rows") or now), high))
            if wanted == now:
                not_done.append(f"{_quote(label)} cannot show {'more' if (c.get('rows') or 0) > now else 'fewer'} rows.")
                continue
            part["rows"] = wanted
            done.append(f"{label}: up to {wanted} {'risks' if part['type'] in ('top_risks', 'evidence', 'actions') else 'rows'}")
        elif do in ("shorter", "fuller"):
            want = "short" if do == "shorter" else "full"
            now = part.get("detail")
            if part["type"] == "text":
                not_done.append(f"{_quote(label)} is in your words: tell me the new words.")
            elif now == want:
                not_done.append(f"{_quote(label)} is already as {'short' if do == 'shorter' else 'full'} as it gets.")
            elif now is not None:  # back to usual
                part.pop("detail")
                done.append(f"{label}: back to its usual length")
            elif want in details(kind, part["type"]):
                part["detail"] = want
                how = {("actions", "short"): "one line for each step", ("actions", "full"): "every step",
                       ("evidence", "short"): "one report for each risk", ("evidence", "full"): "up to five reports for each risk"}  # fmt: skip
                done.append(f"{label}: {how.get((part['type'], want), 'shorter' if want == 'short' else 'fuller')}")
            elif do == "shorter" and info.rows:
                now_rows = part.get("rows") or DEFAULT_ROWS.get((kind, part["type"]), ANY_ROWS.get(part["type"], 10))
                part["rows"] = max(info.rows[0], min(now_rows, 10) // 2 + 1)
                done.append(f"{label}: up to {part['rows']} rows")
            else:
                not_done.append(f"{_quote(label)} cannot be made {'shorter' if do == 'shorter' else 'fuller'}.")
        elif do == "set_text":
            if part["type"] != "text":
                not_done.append(f"{_quote(label)} is drawn from your data, so its words cannot be typed over. You can rename it, or add your own words.")
                continue
            text = clean_text(c.get("text")) if c.get("text") is not None else part.get("text", "")
            title = _clean(c.get("title"), HEADING_CHARS) if c.get("title") is not None else part.get("title", "")
            if not text or not title:
                not_done.append("A part in your words needs a heading and some text.")
                continue
            if (text, title) != (part.get("text"), part.get("title")):
                part["text"], part["title"] = text, title
                done.append(f"Changed the words of {_quote(title)}")
        else:
            not_done.append("That change is not one I know.")
    return Result(shape, done, not_done)


def template_of(snap: dict) -> list[dict]:
    """The parts to keep as a template: no data, only the shape and the person's own words."""
    keep = ("type", "title", "rows", "detail", "text", "added", "size")
    return [{k: p[k] for k in keep if k in p} for p in listed(snap) if not p.get("off")]


def from_template(kind: str, wanted: list[dict]) -> list[dict]:
    """A shape with a template's parts in its order; the kind's other parts stay removed, so they can be put back."""
    native = USUAL.get((medium(kind), kind), ())
    shape = [{"id": f"p{i}", **{k: v for k, v in p.items() if k != "id"}, **({"added": True} if p["type"] not in native else {})}
             for i, p in enumerate(wanted, 1) if p["type"] in TYPES]  # fmt: skip
    if medium(kind) == "deck" and not any(p["type"] == "cover" for p in shape):
        shape.insert(0, {"id": _next_id(shape), "type": "cover"})
    used = {p["type"] for p in shape}
    for p in usual(kind):
        if p["type"] not in used:
            extra = {"id": _next_id(shape), "type": p["type"]}
            if p["type"] in native:
                extra["off"] = True
            shape.append(extra)
    return shape
