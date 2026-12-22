"""The business continuity plan and the incident response playbook, as the blocks ``pdf.py`` and ``word.py``
draw (``render/pages.py``). The figures and names are the snapshot's (``api/agent/plans.py``); the steps written
here are the standard ones for a stop in supply, made concrete with the company's own names. No model writes."""

from __future__ import annotations

import re

from api.agent import naming, plans
from api.agent.render import pages as pg
from api.agent.render import words
from api.agent.render.paint import Run, par

WIDE = pg.PORTRAIT


def _text(*lines: str, after: float = 8, size: float = 10.5) -> pg.Text:
    return pg.Text([par(line, size, after=4) for line in lines if line], after)


def _cell(text: str, **more) -> list:
    return pg.cell(text, **more)


def _or_not_set(text: str | None) -> list:
    return pg.cell(text or "Not set", colour=words.INK if text else words.GREY)


def _score(score: float | None, level: str | None) -> list:
    return [pg.score(score, level)] if level else pg.cell("No open risk", colour=words.GREY)


def _few(named: list[str], most: int = 3) -> str:
    """"Formosa, Pearl River, Rhein and 4 more"."""
    rest = len(named) - most
    return words.join_words([*named[:most], *([f"{rest:,} more"] if rest > 0 else [])])


def _people(snap: dict, role: str) -> list[dict]:
    return [p for p in snap["people"] if p["role"] == role]


def who(snap: dict, role: str) -> str:
    """The person who does a step, or the open line for a role nobody has."""
    found = _people(snap, role)
    label = next(label for code, label, _ in plans.ROLES if code == role)
    return found[0]["name"] if found else f"________ ({label.lower()})"


def _checklist(snap: dict, steps: list[tuple], when: str = "") -> pg.Table:
    """``(step, role, by when[, note])``: a box, the step, who and by when."""
    rows = [pg.head("", "Step", "Who", "By when")]
    for step, role, by, *note in steps:
        rows.append([[pg.Box()], _cell(step, under=note[0] if note else ""), _cell(who(snap, role)), _cell(by or when)])
    return pg.Table([20.0, 285.0, 106.0, 76.0], rows, after=10)


# --- the continuity plan ----------------------------------------------------------------------------------------


def _purpose(snap: dict, part: dict, **_) -> pg.Section:
    totals = snap["supplier_totals"]
    if totals["suppliers"]:
        first = (f"What {snap['company']} does when a supplier can no longer deliver: what it depends on, what could stop it,"
                 " who does what and in which order.")  # fmt: skip
        covers = (f"It covers {naming.plural(totals['suppliers'], 'supplier')}, {totals['sole']:,} of them marked as your only source,"
                  f" and {naming.plural(len(snap['threats']), 'open risk')} that {'reaches' if len(snap['threats']) == 1 else 'reach'} them.")  # fmt: skip
    else:
        first = f"What {snap['company']} does when a supplier can no longer deliver."
        covers = "No suppliers have been added yet, so this plan cannot name them. Add them under Sources, then update this plan."
    out = [pg.Heading("Purpose and what it covers"), _text(first, covers, words.left_out(snap))]
    missing = plans.open_roles(snap["people"])
    if missing:
        out.append(pg.Text([par((Run("Open before you rely on this plan: ", "semibold"), Run(
            f"nobody has the role of {words.join_words([m.lower() for m in missing])}. Set it under Admin, or write a name on each open line.")),
            10.5)], 10))  # fmt: skip
    return pg.Section(out)


def _depend(snap: dict, part: dict, **_) -> pg.Section | None:
    listed = snap["profiles"][: part.get("rows") or 10]
    if not listed:
        return None
    rows = [pg.head("", "Supplier", "Why it is here", "Next delivery", "Highest risk")]
    for i, s in enumerate(listed, 1):
        rows.append([_cell(str(i), colour=words.GREY), _cell(s["name"], weight="semibold", under=s["place"] or "Place not set"),
                     _cell(plans.depends(s)), pg.cell(words.table_day(s["due"]) or "Not set", colour=words.INK if s["due"] else words.GREY,
                                                       under=words.delivery_note(s, snap["date"])), _score(s["score"], s["level"])])  # fmt: skip
    out = [pg.Heading("What you depend on most"),
           pg.small("Your only sources first, then by importance, then by share of spend."), pg.Table([22.0, 113.0, 202.0, 76.0, 74.0], rows)]
    if len(snap["profiles"]) > len(listed):
        out.append(pg.small(f"Shows {len(listed)} of {len(snap['profiles']):,} suppliers. The others are in your supplier list."))
    return pg.Section(out)


def _threats(snap: dict, part: dict, **_) -> pg.Section | None:
    if not snap["profiles"]:
        return None
    out: list = [pg.Heading("What could stop them")]
    threats = snap["threats"][: part.get("rows") or 8]
    if threats:
        rows = [pg.head("Open risk", "Reaches", "Score")]
        rows += [[_cell(t["name"], weight="semibold"), _cell(_few(t["reaches"])), _score(t["score"], t["level"])] for t in threats]
        out.append(pg.Table([215.0, 194.0, 78.0], rows))
        if len(snap["threats"]) > len(threats):
            out.append(pg.small(f"Shows the {len(threats)} highest of {len(snap['threats']):,} open risks that reach a supplier."))
    else:
        out.append(_text("No open risk reaches a supplier today. The straits and ports below are still where a stop could start."))
    ways = snap["passages"][:8]
    if ways:
        rows = [pg.head("On the way", "Suppliers whose goods pass it", "Open risk there")]
        for p in ways:
            found = [pg.score(p["score"], p["level"])] if p["level"] else _cell("None today", colour=words.GREY)
            rows.append([_cell(p["name"], weight="semibold", under=p["type"]), _cell(_few(p["suppliers"])), found])
        out.append(pg.Table([170.0, 239.0, 78.0], rows))
    else:
        out.append(pg.small("No strait or port is recorded for your suppliers. Add them to each supplier's row under Sources."))
    return pg.Section(out)


def _names(snap: dict, only_sole: bool = False) -> str:
    by_id = {s["id"]: s for s in snap["profiles"]}
    found = [by_id[i]["name"] for i in snap["critical"] if not only_sole or by_id[i]["sole"]]
    return _few(found) if found else "the affected supplier"


def _hour(snap: dict, part: dict, **_) -> pg.Section:
    return pg.Section([pg.Heading("The first hour"), _checklist(snap, [
        ("Write down what has stopped: which supplier, route or site, and since when.", "risk_manager", "15 minutes"),
        ("Call the supplier, then confirm in writing: is it operating, what is late, what is at its dock or on the water.", "risk_manager", "1 hour"),
        ("Start the incident log: time, what happened, who did what.", "risk_manager", "1 hour"),
        ("Tell the person who decides that this plan is in use.", "risk_manager", "1 hour"),
        ("If sanctions or a legal ban may be involved, hold orders and payments to the supplier until checked.", "compliance_officer", "1 hour"),
    ])])  # fmt: skip


def _day(snap: dict, part: dict, **_) -> pg.Section:
    second = [a["others"][0]["name"] for a in snap["alternatives"] if a["others"]]
    none = [a["name"] for a in snap["alternatives"] if not a["others"]]
    ask = (f"Ask the second sources for price, quantity and lead time, starting with {_few(list(dict.fromkeys(second)))}." if second else
           "Search for a second source: your list has none for your critical suppliers.")  # fmt: skip
    return pg.Section([pg.Heading("The first day"), _checklist(snap, [
        (f"Count the stock you hold of what {_names(snap)} supply, and how many days it lasts.", "analyst", "Day 1"),
        ("List open purchase orders and the customer orders that need those items.", "analyst", "Day 1"),
        ("Get a date from the supplier for when it can ship again, in writing.", "risk_manager", "Day 1"),
        (ask, "risk_manager", "Day 1", f"No second source in your list for {_few(none)}." if none else ""),
        ("Send the team a short status: what is known, what is not, when the next update comes.", "risk_manager", "End of day 1"),
    ])])  # fmt: skip


def _week(snap: dict, part: dict, **_) -> pg.Section:
    ways = [p["name"] for p in snap["passages"] if p["risk"]]
    freight = (f"Ask your forwarder for another route or air freight for goods passing {_few(ways)}." if ways else
               "Ask your forwarder for another route or air freight for anything that cannot wait.")  # fmt: skip
    return pg.Section([pg.Heading("The first week"), _checklist(snap, [
        ("Decide whether to order from a second source, and how much it may cost.", "executive", "Day 3"),
        ("Check any new supplier for sanctions, and read the delivery and force majeure terms of the contracts.", "compliance_officer", "Day 3"),
        (freight, "risk_manager", "Day 3"),
        ("Tell customers whose orders will be late, with new dates you can keep.", "executive", "Day 5"),
        ("Record the status and the tasks on the risk in RiskPredict.", "risk_manager", "Day 7"),
    ])])  # fmt: skip


def _normal(snap: dict, part: dict, **_) -> pg.Section:
    return pg.Section([pg.Heading("Back to normal"), _checklist(snap, [
        ("Check that the first delivery after the stop arrives complete and passes inspection.", "analyst", "First delivery"),
        ("Decide whether to move orders back or to keep the second source.", "executive", "Within 2 weeks"),
        ("Write down what happened, what worked and what to change. Update this plan.", "risk_manager", "Within 2 weeks"),
        ("Update supplier data in RiskPredict: only source, spend, routes and next delivery.", "system_admin", "Within 2 weeks"),
    ])])  # fmt: skip


def _alternatives(snap: dict, part: dict, **_) -> pg.Section | None:
    if not snap["alternatives"]:
        return None
    by_id = {s["id"]: s for s in snap["profiles"]}
    rows = [pg.head("If this one stops", "Others in your list that make the same (country, highest open risk)")]
    for a in snap["alternatives"][: part.get("rows") or 15]:
        lines = []
        for o in a["others"][:4]:
            risk = f"score {naming.score_text(o['score'])}, {words.level_name(o['level']).lower()}" if o["level"] else "no open risk"
            same = "; reached by the same risk" if o["same_risk"] else ""
            lines.append(par(f"{o['name']} ({o['country'] or 'country not set'}, {risk}{same})", 9.5, after=2))
        if not lines:
            lines = [par("No second source in your list", 9.5, weight="semibold")]
        rows.append([_cell(a["name"], weight="semibold", under=a["makes"] or "What it makes is not set"), lines])
    out = [pg.Heading("Other ways to get it"), pg.Table([170.0, 317.0], rows)]
    rest = len(snap["alternatives"]) - len(rows) + 1
    if rest > 0:
        out.append(pg.small(f"{naming.plural(rest, 'more critical supplier')} not shown."))
    if any(not by_id[a["id"]]["makes"] for a in snap["alternatives"]):
        out.append(pg.small("Where what a supplier makes is not set, no match can be found. Add it under Sources."))
    return pg.Section(out)


def _roles(snap: dict, part: dict, **_) -> pg.Section:
    rows = [pg.head("Role", "Name and e-mail", "What they do")]
    for code, label, does in plans.ROLES:
        found = _people(snap, code)
        lines = [par(f"{p['name']}, {p['email']}" + (" (view only)" if p["view_only"] else ""), 9.5, after=2) for p in found[:4]]
        if len(found) > 4:
            lines.append(par(f"and {len(found) - 4} more", 9.5, colour=words.GREY))
        if not found:
            lines = [par("Open: ________________", 9.5, weight="semibold")]
        rows.append([_cell(label, weight="semibold"), lines, _cell(does)])
    return pg.Section([pg.Heading("Who does what"), pg.Table([98.0, 219.0, 170.0], rows),
                       pg.small("The first name in a role leads it; the next one stands in.")])  # fmt: skip


def _underway(snap: dict, part: dict, **_) -> pg.Section:
    tasks = snap["tasks_open"]
    if not tasks:
        return pg.Section([pg.Heading("What is under way"), _text("No team task is open on a risk today.")])
    rows = [pg.head("Task", "Risk", "Who", "Due", "Status")]
    for t in tasks[: part.get("rows") or 10]:
        rows.append([_cell(t["title"], weight="semibold"), _cell(t["risk"]), _or_not_set(t["who"]), _or_not_set(words.table_day(t["due"])),
                     _cell(t["status"], under="Late" if t["late"] else "")])  # fmt: skip
    out = [pg.Heading("What is under way"), pg.Table([155.0, 116.0, 72.0, 74.0, 70.0], rows)]
    if len(tasks) > len(rows) - 1:
        out.append(pg.small(f"Shows {len(rows) - 1} of {len(tasks):,} open tasks."))
    return pg.Section(out)


def _blank(*names: str, widths: list[float], lines: int) -> pg.Table:
    return pg.Table(widths, [pg.head(*names), *[[_cell(" ") for _ in names] for _ in range(lines)]], pad=7)


def _testing(snap: dict, part: dict, **_) -> pg.Section:
    return pg.Section([pg.Heading("How this plan is tested and reviewed"), _text(
        "Twice a year, run a table-top exercise: pick one critical supplier, say it has stopped, and walk through the first hour and the first day."
        " Check that every name and address still works, and that the stock and second-source answers can be found in a day.",
        "After a real stop or an exercise, change what did not work.",
        f"Look at this plan again by {words.day(snap['review_by'])}, and sooner when a critical supplier or a person in a role changes."),
        _blank("Exercise date", "What was tried", "What to change", widths=[90.0, 190.0, 207.0], lines=3),
        _blank("Approved by", "Signature", "Date", widths=[190.0, 207.0, 90.0], lines=1)])  # fmt: skip


def _method(snap: dict, part: dict, **_) -> pg.Section:
    lines = [words.left_out(snap), *words.method(snap), words.level_line(),
             "Suppliers, roles and tasks are as your company entered them on the day this was made. The checklist steps are standard ones"
             " for a stop in supply; adapt them to your business.", *words.data_lines(snap)]  # fmt: skip
    return pg.Section([pg.Together([pg.Heading(part.get("title") or "Sources and method"), pg.small(*lines)])])


# --- the incident playbook ------------------------------------------------------------------------------------------

LEVELS = ((40, "Watch", "Ask the supplier for its status, note open orders, look at the score each day."),
          (60, "Act", "Start this playbook: contain and assess. Contact second sources."),
          (80, "Full response", "All phases. The executive decides daily. Customers are told."))  # fmt: skip
# Which phase one of the engine's suggested steps belongs to; the first pattern that fits.
_PHASE = (("act", r"alternative|another source|second source"),
          ("contain", r"bring forward|split|buffer|hold|pause|limit|stop |before new orders|plan for delays"),
          ("assess", r"^(ask|contact|check|monitor|confirm|review)\b"),
          ("tell", r"\b(tell|notify|inform)\b"))  # fmt: skip


def phase_of(step: str) -> str:
    return next((phase for phase, pattern in _PHASE if re.search(pattern, step, re.IGNORECASE)), "act")


def _hit_names(snap: dict) -> str:
    named = [s["name"] for s in snap["hit"]] or [e["name"] for e in snap["also_hit"]]
    return _few(named) if named else "the supplier concerned"


def _phase(snap: dict, phase: str, title: str, standard: list[tuple]) -> pg.Section:
    """The engine's steps for this risk first, then the standard ones."""
    owner = {"contain": "risk_manager", "assess": "analyst", "act": "risk_manager", "tell": "risk_manager", "recover": "risk_manager"}[phase]
    note = "Suggested by RiskPredict for this risk"
    own = [(s, "compliance_officer" if "compliance" in s.lower() else owner, standard[0][2], note)
           for s in snap["story_steps"] if phase_of(s) == phase]  # fmt: skip
    return pg.Section([pg.Heading(title), _checklist(snap, [*own, *standard])])


def _situation(snap: dict, part: dict, **_) -> pg.Section:
    r = snap["risk"]
    if not r:
        return pg.Section([pg.Heading("What is happening"), _text(
            "There is no open risk today, so there is nothing to write steps for. Update this playbook when one appears.")])
    figure = par((Run(f"Score {naming.score_text(r['score'])} of 100   ", "bold"), *pg.level(r["level"], 12).runs), 12, after=6)
    lines = [figure, par(r["what"], 10.5, after=4)]
    if r["why"]:
        lines.append(par((Run("Why it matters here: ", "semibold"), Run(r["why"])), 10.5, after=4))
    lines.append(par(f"Likelihood {100 * r['likelihood']:.0f}%, impact {100 * r['impact']:.0f}%. {r['status']}."
                     + (f" First seen {words.day(r['first_seen'])}." if r["first_seen"] else ""), 9, colour=words.GREY, after=4))  # fmt: skip
    if r["headline"]:
        lines.append(par((Run("Latest report: ", "semibold"), Run(r["headline"], url=r["url"] or ""), Run(
            "  " + " · ".join(x for x in (r["reported_by"], words.day(r["reported_on"])) if x), colour=words.GREY)), 10, after=4))
    return pg.Section([pg.Heading(f"What is happening: {r['name']}"), pg.Text(lines, 8)])


def _hit(snap: dict, part: dict, **_) -> pg.Section:
    out: list = [pg.Heading("Who and what is hit")]
    if snap["hit"]:
        rows = [pg.head("Supplier", "What you buy and how much it matters", "Next delivery", "Second source")]
        others = {a["id"]: a["others"] for a in snap["alternatives"]}
        for s in snap["hit"][: part.get("rows") or 12]:
            second = _few([o["name"] for o in others.get(s["id"], [])], 2) or "None in your list"
            rows.append([_cell(s["name"], weight="semibold", under=s["place"] or ""), _cell(plans.depends(s)),
                         pg.cell(words.table_day(s["due"]) or "Not set", colour=words.INK if s["due"] else words.GREY,
                                 under=words.delivery_note(s, snap["date"])), _cell(second)])  # fmt: skip
        out.append(pg.Table([125.0, 189.0, 76.0, 97.0], rows))
        if len(snap["hit"]) > len(rows) - 1:
            out.append(pg.small(f"Shows {len(rows) - 1} of {len(snap['hit']):,} suppliers hit."))
    else:
        out.append(_text("No supplier in your list is hit directly."))
    if snap["also_hit"]:
        out.append(_text("Also reached: " + _few([f"{e['name']} ({e['kind']})" for e in snap["also_hit"]], 6) + "."))
    return pg.Section(out)


def _levels(snap: dict, part: dict, **_) -> pg.Section:
    score = snap["risk"]["score"]
    now = max((at for at, *_ in LEVELS if score >= at), default=0)
    rows = [pg.head("From score", "Level", "What it means", "Today")]
    for at, name, means in LEVELS:
        rows.append([_cell(str(at), weight="semibold"), _cell(name, weight="semibold"), _cell(means),
                     _cell(f"● {naming.score_text(score)} is here" if at == now else "", weight="semibold")])  # fmt: skip
    out: list = [pg.Heading("When to act"), pg.Table([62.0, 85.0, 260.0, 80.0], rows)]
    if not now:
        out.append(_text(f"Today’s score is {naming.score_text(score)}, below the watch level of 40. Keep an eye on it;"
                         " start sooner if the supplier says it cannot deliver."))  # fmt: skip
    return pg.Section(out)


def _contain(snap: dict, part: dict, **_) -> pg.Section:
    names_, category = _hit_names(snap), snap["risk"]["category"].lower()
    steps = [(f"Note every open order with {names_}: what, how much, when due and where it is now.", "analyst", "First hours"),
             (f"Count the stock of what {names_} supply and set it aside for the customers it matters most to.", "analyst", "Day 1")]
    if "sanction" in category:
        steps.append((f"Hold new orders and payments to {names_} until the check is done.", "compliance_officer", "First hours"))
    if "cyber" in category:
        steps.append((f"Turn off or limit the access {names_} have to your systems and data.", "system_admin", "First hours"))
    return _phase(snap, "contain", "1. Contain", steps)


def _assess(snap: dict, part: dict, **_) -> pg.Section:
    names_ = _hit_names(snap)
    return _phase(snap, "assess", "2. Assess", [
        (f"Get from {names_}, in writing: is it operating, which orders are late, by how much.", "risk_manager", "Day 1"),
        ("Work out how many days the stock lasts, and which customer orders are short after that.", "analyst", "Day 1"),
        ("Look at the score again against the levels above, and decide the level of response.", "risk_manager", "Each day"),
    ])


def _act(snap: dict, part: dict, **_) -> pg.Section:
    second = list(dict.fromkeys(o["name"] for a in snap["alternatives"] for o in a["others"] if not o["same_risk"]))
    none = [a["name"] for a in snap["alternatives"] if not a["others"]]
    steps = [(f"Ask {_few(second)} for price, quantity and lead time." if second else
              "Find a second source: your list has none that this risk does not also reach.", "risk_manager", "Day 2",
              f"No second source in your list for {_few(none)}." if none else "")]  # fmt: skip
    steps.append(("Ask your forwarder for another route or air freight for what cannot wait.", "risk_manager", "Day 2"))
    steps.append(("Decide what to order from where, and what it may cost.", "executive", "Day 3"))
    return _phase(snap, "act", "3. Act", steps)


def _tell(snap: dict, part: dict, **_) -> pg.Section:
    return _phase(snap, "tell", "4. Tell people", [
        (f"Send {_hit_names(snap)} the message below and set a time for the answer.", "risk_manager", "First hours"),
        ("Send the team the message below; after that, one update a day at a set time.", "risk_manager", "Day 1"),
        ("Tell customers whose orders may be late. Say only what is confirmed.", "executive", "Day 3"),
    ])


def _recover(snap: dict, part: dict, **_) -> pg.Section:
    return _phase(snap, "recover", "5. Recover", [
        (f"Get dates from {_hit_names(snap)} for shipping again, and check the first delivery.", "analyst", "When it restarts"),
        ("Decide whether to move orders back or keep the second source.", "executive", "Within 2 weeks"),
        ("Write down what happened and what to change, and update this playbook.", "risk_manager", "Within 2 weeks"),
        ("Update the risk’s status in RiskPredict.", "risk_manager", "Within 2 weeks"),
    ])


def messages(snap: dict) -> list[tuple[str, str, list[str]]]:
    """``(to, subject, paragraphs)``: ready to send, with the names filled in and nothing that is not stored."""
    r, company = snap["risk"], snap["company"]
    about = words.inside(r["name"])
    sign = f"{who(snap, 'risk_manager')}, {company}"
    supplier = snap["hit"][0] if snap["hit"] else None
    to = supplier["name"] if supplier else "the supplier"
    due = f" In particular, please confirm our delivery due on {words.day(supplier['due'])}." if supplier and supplier["due"] and (
        supplier["due"] >= snap["date"]) else ""  # fmt: skip
    hit = _hit_names(snap)
    level = words.level_name(r["level"]).lower()
    return [
        (f"To {to}" + (" (and each other supplier hit)" if len(snap["hit"]) > 1 else ""), f"{r['name']}: please confirm your status", [
            "Hello,", f"We are following reports of {about}. Please tell us by the end of the next working day: whether your operations or"
            f" shipments are affected, which of our open orders will be late and by how much, and what you are doing about it.{due}",
            f"Thank you, {sign}"]),
        ("To the team", f"{r['name']}: what we know", [
            f"We are watching {about}. Score {naming.score_text(r['score'])} of 100 ({level}). It reaches {hit}.",
            "We are checking stock, open orders and the suppliers’ status. Please send anything you hear to me, with the time and who told you.",
            sign]),
        ("To customers (only if their orders may be late)", "An update on your order", [
            "Hello,", "We are following an event that may affect part of our supply. We have not confirmed a change to your order. We are checking"
            " and will write again within two working days.", f"{sign}"]),
    ]  # fmt: skip


def _messages(snap: dict, part: dict, **_) -> pg.Section:
    out: list = [pg.Heading("Messages ready to send")]
    for to, subject, body in messages(snap):
        lines = [par(to, 10.5, weight="semibold", after=2), par(f"Subject: {subject}", 9.5, colour=words.GREY, after=5),
                 *[par(line, 10, after=4) for line in body]]  # fmt: skip
        out.append(pg.Together([pg.Text(lines, 10)]))
    return pg.Section(out)


def _deciders(snap: dict, part: dict, **_) -> pg.Section:
    rows = [pg.head("Decision", "Who decides", "E-mail")]
    for decision, role in (("The level of response, and when the incident is over", "risk_manager"),
                           ("Money for a second source or other freight", "executive"),
                           ("What customers are told", "executive"),
                           ("Holding orders or payments; anything that must be reported", "compliance_officer")):  # fmt: skip
        found = _people(snap, role)
        rows.append([_cell(decision, weight="semibold"), _cell(who(snap, role)), _or_not_set(found[0]["email"] if found else None)])
    out: list = [pg.Heading("Who decides"), pg.Table([240.0, 112.0, 135.0], rows)]
    if missing := plans.open_roles(snap["people"]):
        out.append(pg.small(f"Nobody has the role of {words.join_words([m.lower() for m in missing])}. Name someone on each open line."))
    return pg.Section(out)


def _log(snap: dict, part: dict, **_) -> pg.Section:
    return pg.Section([pg.Heading("Incident log"), _blank("Time", "What happened or was done", "Who", widths=[80.0, 312.0, 95.0], lines=8)])


SECTIONS = {
    "purpose": _purpose, "depend": _depend, "threats": _threats, "first_hour": _hour, "first_day": _day, "first_week": _week,
    "normal": _normal, "alternatives": _alternatives, "roles": _roles, "underway": _underway, "testing": _testing, "method": _method,
    "situation": _situation, "hit": _hit, "levels": _levels, "contain": _contain, "assess": _assess, "act": _act, "tell": _tell,
    "recover": _recover, "messages": _messages, "deciders": _deciders, "log": _log,
}  # fmt: skip


def _about_a_risk(section):
    """A part that has nothing to say while there is no open risk."""
    return lambda snap, part, **more: section(snap, part, **more) if snap["risk"] else None


SECTIONS |= {k: _about_a_risk(SECTIONS[k]) for k in ("hit", "levels", "contain", "assess", "act", "tell", "recover", "messages",
                                                     "deciders", "log")}  # fmt: skip
pg.SECTIONS.update(SECTIONS)
