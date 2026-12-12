"""Cards, focus, suggestions and the template text: all built by the server from tool results,
never from the model's text. The dashboard draws its numbers from the cards.

Card kinds (openapi.yaml ``AssistantCard``):

* ``risks``     story rows, as ``list_risks`` returns them, with the total and what interests left out
* ``risk``      one risk with its evidence (``get_risk``)
* ``scenario``  a what-if as the engine returned it (``run_scenario``), with ``scenario_id``
* ``sources``   the connected sources and the feed health (``get_sources``)
* ``web``       the web pages a live search found (``search_web``): title, link, site and date
"""

from __future__ import annotations

import functools

from api.assistant import names

MAX_FOCUS = 25
MAX_CARDS = 4


@functools.lru_cache(maxsize=1)
def chokepoint_names() -> dict[str, str]:
    from api.core import engine as engine_iface

    return {c.id: c.name for c in engine_iface.chokepoints()}


def num(v: float | None) -> str:
    """26.0 → "26", 26.4 → "26.4": a score as the cards show it."""
    if v is None:
        return "–"
    return f"{float(v):.1f}".removesuffix(".0")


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
    return out


def card_stories(cards: list[dict]) -> list[dict]:
    out: list[dict] = []
    for c in cards:
        if c["kind"] == "risks":
            out.extend(c["items"])
        elif c["kind"] == "risk":
            out.append(c["risk"])
    return out


def suggestions(stories: list[dict], *, asked: str | None = None, limit: int = 3) -> list[str]:
    """Deterministic follow-ups from the stories shown: a what-if for a shipping story at a
    chokepoint, "why" for the top story, and always "What changed this week?"."""
    out: list[str] = []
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
    return f"- {s['title']}{where}: {num(s['score'])}, {names.LEVEL_NAMES[s['level']]}"


def template_text(cards: list[dict]) -> str:
    """The reply when the model's text failed the grounding check (or the turn ran out of time):
    "Here's what I found:" and one short line per card, from the cards' own numbers."""
    if not cards:
        return ("I couldn't put together an answer I could check against your data this time. "
                "Try asking about a specific risk, place or supplier.")  # fmt: skip
    lines = ["Here's what I found:"]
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
    return "\n".join(lines)
