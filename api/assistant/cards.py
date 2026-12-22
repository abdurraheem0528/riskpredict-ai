"""Cards, focus, suggestions and the template text: all built by the server from tool results,
never from the model's text. The dashboard draws its numbers from the cards.

Card kinds (openapi.yaml ``AssistantCard``):

* ``risks``     story rows, as ``list_risks`` returns them, with the total and what interests left out
* ``risk``      one risk with its evidence (``get_risk``)
* ``scenario``  a what-if as the engine returned it (``run_scenario``), with ``scenario_id``
* ``sources``   the connected sources and the feed health (``get_sources``)
* ``web``       the web pages a live search found (``search_web``): title, link, site and date
* ``changes``   what moved since a moment (``what_changed``)
* ``document``, ``task``, ``note``  something the Agent made or removed for the person (``api/agent/tools.py``)
* ``proposal``  a change that waits for the person's click (``api/agent/proposals.py``)
* ``open``      a button that opens a page of the app
"""

from __future__ import annotations

import functools
import itertools

from api.assistant import names
from api.assistant.plain import BETWEEN

MAX_FOCUS = 25
MAX_CARDS = 6
MAX_PAGES = 6  # in one web card (openapi.yaml)
# Cards of something done or proposed: never dropped, because the person must see it, and a proposal is confirmed on its card.
KEPT = frozenset({"document", "task", "note", "proposal"})


@functools.lru_cache(maxsize=1)
def chokepoint_names() -> dict[str, str]:
    from api.core import engine as engine_iface

    return {c.id: c.name for c in engine_iface.chokepoints()}


def num(v: float | None) -> str:
    """26.0 → "26", 26.4 → "26.4": a score as the cards show it."""
    if v is None:
        return "–"
    return f"{float(v):.1f}".removesuffix(".0")


def add(cards: list[dict], card: dict) -> list[dict]:
    """The cards with one more, at most ``MAX_CARDS``: a full reply drops what was only looked up to
    make room for something done. A second web search adds its pages to the first one's card."""
    first = next((c for c in cards if c["kind"] == "web"), None) if card["kind"] == "web" else None
    if first is not None:
        # Turn about, so the later searches (worded differently) are not pushed out by the first.
        pages = [p for pair in itertools.zip_longest(first["results"], card["results"]) for p in pair if p]
        once: dict[str, dict] = {}
        for p in pages:
            once.setdefault(p["url"], p)
        first["results"] = list(once.values())[:MAX_PAGES]
        return cards
    if card["kind"] == "document":  # changed twice in one answer: its card once, as it is now, with both changes
        was = next((c for c in cards if c["kind"] == "document" and c["document"]["id"] == card["document"]["id"]), None)
        if was is not None:
            both = "; ".join(x for x in (was.get("change"), card.get("change")) if x)
            return [{**card, **({"change": both[:300]} if both else {})} if c is was else c for c in cards]
    if len(cards) < MAX_CARDS:
        return [*cards, card]
    spare = next((i for i, c in enumerate(cards) if c["kind"] not in KEPT), None)
    if spare is None and card["kind"] == "proposal":  # it is confirmed on its card; what was made is also in its own screen
        spare = next((i for i, c in enumerate(cards) if c["kind"] != "proposal"), None)
    if card["kind"] not in KEPT or spare is None:
        return cards
    return [*cards[:spare], *cards[spare + 1:], card]


def memo(cards: list[dict]) -> list[dict]:
    """What a reply's cards made or proposed, for the next turns: so "share it" has a name to look for, and the
    model knows whether a proposal was confirmed."""
    out: list[dict] = []
    for c in cards:
        if c["kind"] == "document":
            out.append({"made_document": c["document"]["title"]})
        elif c["kind"] == "task":
            out.append({"task": c["task"]["title"], "when": c["task"]["summary"]})
        elif c["kind"] == "note":
            out.append({"note_removed" if c["removed"] else "note_saved": c["note"]["text"]})
        elif c["kind"] == "proposal":
            out.append({"proposed": c["title"], "state": c["state"]})
    return out


def focus(cards: list[dict]) -> dict:
    """``{countries, ports, chokepoints, entity_ids, risk_ids}``: the places and things the cards are
    about, so the globe follows the chat."""
    out: dict[str, list[str]] = {"countries": [], "ports": [], "chokepoints": [], "entity_ids": [], "risk_ids": []}

    def add(key: str, values) -> None:
        for v in values or ():
            if v and v not in out[key] and len(out[key]) < MAX_FOCUS:
                out[key].append(v)

    def story(s: dict) -> None:
        add("risk_ids", [s.get("id")])
        add("entity_ids", [(s.get("entity") or {}).get("id")])
        add("countries", s.get("countries"))
        add("ports", s.get("ports"))
        add("chokepoints", [s.get("chokepoint")])

    for c in cards:
        if c["kind"] == "risks":
            for s in c["items"]:
                story(s)
        elif c["kind"] == "risk":
            story(c["risk"])
        elif c["kind"] == "scenario":
            for shock in c.get("shocks") or []:
                add("countries", shock.get("countries"))
                add("ports", shock.get("ports"))
                add("chokepoints", shock.get("chokepoints"))
            for ch in c.get("top_changes") or []:
                add("risk_ids", [ch.get("risk_id")])
                add("entity_ids", [ch.get("entity_id")])
                add("countries", ch.get("countries"))
        elif c["kind"] == "changes":
            for k in ("new", "up", "down"):
                add("risk_ids", [x["risk_id"] for x in c["changes"][k]])
        elif c["kind"] == "task":
            target = c["task"].get("watch") or {}
            key = {"risk": "risk_ids", "supplier": "entity_ids", "route": "entity_ids"}.get(target.get("target"))
            if key:
                add(key, [target.get("target_id")])
        elif c["kind"] == "proposal":
            add("risk_ids", [(c.get("payload") or {}).get("risk_id")])
    return out


def card_stories(cards: list[dict]) -> list[dict]:
    out: list[dict] = []
    for c in cards:
        if c["kind"] == "risks":
            out.extend(c["items"])
        elif c["kind"] == "risk":
            out.append(c["risk"])
    return out


def _next_steps(cards) -> list[str]:
    """What people do next with something the Agent just made."""
    kinds = {c["kind"] for c in cards}
    out: list[str] = []
    if "document" in kinds:
        made = next(c["document"] for c in cards if c["kind"] == "document")
        title, kind = made["title"], made["kind"]
        if kind == "supplier_email":
            out += ["Make the email shorter", "Make the email firmer"]
        elif kind == "dashboard":  # always today's: there is nothing to schedule
            out += ["Add the next deliveries to the dashboard", f"Share “{title}” in a channel"]
        elif kind == "risk_heatmap":
            out.append(f"Share “{title}” in a channel")
        else:
            out += [f"Make “{title}” every Monday at 9:00", f"Share “{title}” in a channel"]
    if "task" in kinds:
        out.append("What else have I scheduled?")
    if "changes" in kinds:
        out.append("Make a board deck")
    return out


def suggestions(stories: list[dict], *, asked: str | None = None, limit: int = 3, cards=()) -> list[str]:
    """Deterministic follow-ups: what to do next with something just made (``cards``), a what-if for a
    shipping story at a chokepoint, "why" for the top story, and always "What changed this week?"."""
    out: list[str] = _next_steps(cards)
    cp = next((s["chokepoint"] for s in stories if s.get("category") == "logistics" and s.get("chokepoint")), None)
    if cp:
        out.append(f"What if {chokepoint_names().get(cp, cp.replace('_', ' ').title())} closes?")
    if stories:
        top = stories[0]
        place = top.get("place") or (top.get("entity") or {}).get("name")
        if place and top.get("score") is not None:
            out.append(f"Why is {place} at {num(top['score'])}?")
    out.append("What changed this week?")
    seen = (asked or "").strip().casefold().rstrip("?")
    return [q for q in dict.fromkeys(out) if q.casefold().rstrip("?") != seen][:limit]


def _story_line(s: dict) -> str:
    where = f" ({s['place']})" if s.get("place") and s["place"] not in s["title"] else ""
    return f"- **{s['title']}{where}:** {num(s['score'])} ({names.LEVEL_NAMES[s['level']]})"


def _done_line(c: dict) -> str:
    """One sentence for something made, removed or proposed, from its card."""
    if c["kind"] == "document":
        d = c["document"]
        return f"**{d['title']}** is ready: {d['summary'][:1].lower()}{d['summary'][1:]}."
    if c["kind"] == "task":
        t = c["task"]
        if t["state"] == "paused":
            return f"**{t['title']}** is paused."
        now = f" {t['last_result']['headline']}" if t["kind"] == "watch" and t["last_result"] else ""
        return f"**{t['title']}** is set: {t['summary'][:1].lower()}{t['summary'][1:]}.{now}"
    if c["kind"] == "note":
        return f"{'Forgotten' if c['removed'] else 'Noted'}: “{c['note']['text']}”."
    return f"{c['title']}: ready for your OK below. Nothing happens until you confirm."


def _moved(x: dict) -> str:
    level = names.LEVEL_NAMES[x["level"]]
    if x["before"] is None:
        return f"new, {num(x['after'])} ({level})"
    if x["after"] is None:
        return f"closed, was {num(x['before'])} ({level})"
    return f"{num(x['before'])} → {num(x['after'])} ({level})"


def template_text(cards: list[dict], did: list[str] | tuple[str, ...] = ()) -> str:
    """The reply when the model's text failed the check, the turn ran out of time, or the model stopped
    answering. First what was done or proposed, so that nobody asks for it twice (``did``: also what has no
    card, e.g. a deleted task); then "This is what I found." and one short line per card, from its own numbers."""
    done = [_done_line(c) for c in cards if c["kind"] in KEPT]
    if len(did) > sum(1 for c in cards if c["kind"] in KEPT and c["kind"] != "proposal"):
        done = [*did, *(_done_line(c) for c in cards if c["kind"] == "proposal")]
    cards = [c for c in cards if c["kind"] not in KEPT]
    if done:
        return BETWEEN.join(["\n".join(done), *([_found(cards)] if cards else [])])
    return _found(cards)


def _found(cards: list[dict]) -> str:
    if not cards:
        return ("I couldn't put together an answer I could check against your data this time. "
                "Try asking about a specific risk, place or supplier.")  # fmt: skip
    lines = ["This is what I found."]
    for c in cards:
        if c["kind"] == "risks":
            lines.extend(_story_line(s) for s in c["items"][:5])
            if not c["items"]:
                lines.append("- No open risks match.")
            if c.get("left_out"):
                lines.append(f"- {c['left_out']} more in categories you don't follow.")
        elif c["kind"] == "risk":
            lines.append(_story_line(c["risk"]))
        elif c["kind"] == "scenario":
            if c.get("status") != "completed":
                lines.append(f"- The what-if “{c['name']}” could not be run.")
                continue
            lines.append(f"- What-if “{c['name']}”: risk index {num(c['index']['before'])} → "
                         f"{num(c['index']['after'])}, stories {c['stories']['before']} → {c['stories']['after']}.")  # fmt: skip
        elif c["kind"] == "sources":
            lines.append(f"- {len(c['sources'])} connected sources; {c['feeds']['line']}.")
        elif c["kind"] == "web":
            if c["results"]:
                top = c["results"][0]
                when = f", {top['date']}" if top.get("date") else ""
                lines.append(f"- From the web: “{top['title']}” ({top['site']}{when}).")
            else:
                lines.append("- The web search found nothing new.")
        elif c["kind"] == "changes":
            lines.append(f"- {c['changes']['text']}")
            lines.extend(f"- {x['name']}: {_moved(x)}" for k in ("new", "up", "down", "closed") for x in c["changes"][k][:3])
        elif c["kind"] == "team_tasks":
            lines.append(f"- **{c['title']}:** {c['total']}" if c["total"] else f"- **{c['title']}:** none")
            lines.extend(f"- {r['title']}: {r['person']}, {r['day'][:1].lower()}{r['day'][1:]}" for r in c["rows"][:3])
        elif c["kind"] == "comparison":
            top = next(r for r in c["rows"] if r["label"] == "Highest open risk")
            lines.extend(f"- **{col['name']}:** {value}" for col, value in zip(c["columns"], top["values"], strict=False))
        elif c["kind"] == "open":
            lines.append(f"- {c['link']['label']}: the button below takes you there.")
    return "\n".join(lines)
