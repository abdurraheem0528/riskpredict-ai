"""The names in a reply that open something: a risk, a document, a task, a simulation, a web page.

The model writes names, never addresses. ``find`` looks for the names of what this turn actually showed or made, so a
link always leads somewhere real. Each target is linked once, where its name first appears; the conversation draws
the link in the sentence (``web/src/assistant/say.tsx``).
"""

from __future__ import annotations

import re
from collections.abc import Iterable

MOST = 4  # in one reply: more would be a page of links
SHORTEST = 4  # characters: a name shorter than this is too easily another word
PLACES = ("chokepoint", "port")  # "Taiwan Strait" alone means its risk; "China" alone could mean anything

Named = tuple[str, dict]  # the name as it may be written, and {to, kind, level?}


def risk(ctx, risk_id: str, level: str) -> dict:
    view = "?view=executive" if ctx.portal_role == "executive" else ""
    return {"to": f"/risks/{risk_id}{view}", "kind": "risk", "level": level}


def document(doc_id: str) -> dict:
    return {"to": f"/agent?view=documents&id={doc_id}", "kind": "document"}


def task(task_id: str) -> dict:
    return {"to": f"/agent?view=tasks&id={task_id}", "kind": "task"}


def find(ctx, text: str, cards: list[dict], top: Iterable[dict] = ()) -> list[dict]:
    """``AssistantLink`` for the names in ``text`` that this turn's cards or the top risks explain."""
    return match(text, [*_from_cards(ctx, cards), *_stories(ctx, top)])


def match(text: str, named: Iterable[Named]) -> list[dict]:
    """``[{text, to, kind, level?}]`` in the order they appear, each ``text`` exactly as written."""
    out: list[tuple[int, dict]] = []
    taken: list[tuple[int, int]] = []
    seen: set[str] = set()
    for name, link in sorted(named, key=lambda n: -len(n[0])):
        if len(name) < SHORTEST or link["to"] in seen or len(out) == MOST:
            continue
        for m in re.finditer(rf"(?<!\w){re.escape(name)}(?!\w)", text, re.I):
            if all(m.end() <= a or m.start() >= b for a, b in taken):
                taken.append(m.span())
                seen.add(link["to"])
                out.append((m.start(), {"text": m[0], **link}))
                break
    return [link for _, link in sorted(out, key=lambda x: x[0])]


def _stories(ctx, rows: Iterable[dict]) -> list[Named]:
    rows = [r for r in rows if r.get("id") and r.get("level")]
    out = [(r.get("name") or r.get("title") or "", risk(ctx, r["id"], r["level"])) for r in rows]
    spots = [((r.get("where") or {}).get("label") or "", r) for r in rows if (r.get("where") or {}).get("match_type") in PLACES]
    names = [label for label, _ in spots]
    return out + [(label, risk(ctx, r["id"], r["level"])) for label, r in spots if names.count(label) == 1]


def _from_cards(ctx, cards: list[dict]) -> list[Named]:
    out: list[Named] = []
    for c in cards:
        kind = c["kind"]
        if kind == "document":
            out.append((c["document"]["title"], document(c["document"]["id"])))
        elif kind == "task":
            out.append((c["task"]["title"], task(c["task"]["id"])))
        elif kind == "risks":
            out += _stories(ctx, c["items"])
        elif kind == "risk":
            out += _stories(ctx, [c["risk"]])
        elif kind == "changes":
            out += [(x["name"], risk(ctx, x["risk_id"], x["level"])) for k in ("new", "up", "down", "closed") for x in c["changes"][k]]
        elif kind == "scenario" and c.get("id"):
            out.append((c["name"], {"to": f"/scenarios?id={c['id']}", "kind": "scenario"}))
        elif kind == "web":
            for r in c["results"]:
                site = (r.get("site") or "").removeprefix("www.")
                out += [(name, {"to": r["url"], "kind": "web"}) for name in (site, site.split(".")[0]) if r.get("url")]
    return out
