"""The research report as the blocks ``pdf.py`` and ``word.py`` draw (``render/pages.py``). Its content is the
snapshot's (``api/agent/research.py``): the model's words, each with its sources' numbers, and the server's own parts
(exposure, how reliable each source is, the source list)."""

from __future__ import annotations

from api.agent.naming import money
from api.agent.render import pages as pg
from api.agent.render import words
from api.agent.render.paint import Run, par

GREY = words.GREY
NO_WEB = ("I could not search the web for this, so it comes from the feeds RiskPredict collects and from your own "
          "data only.")  # fmt: skip
HOW = ("How reliable a source is comes from who published it (an official body, a news agency, the trade press, the company "
       "itself or another publisher), how old it is, and how many separate publishers say the same. It is not a check "
       "of what they say.")  # fmt: skip


def _cites(refs: list) -> str:
    numbers = [str(r) for r in refs if r != "riskpredict"]
    out = ([f"Source{'s' if len(numbers) > 1 else ''} {', '.join(numbers)}"] if numbers else []) + (
        ["your data" if numbers else "Your data"] if "riskpredict" in refs else [])  # fmt: skip
    return " and ".join(out)


def _small(text: str, after: float = 0) -> "pg.Par":
    return par(text, 8.5, colour=GREY, after=after)


def _summary(snap: dict, part: dict, **_) -> pg.Section:
    r = snap["research"]
    first, *rest = r["summary"]
    out: list = []
    notes = ([] if r["web"] else [NO_WEB]) + r["gaps"]
    if notes:
        out.append(pg.Text([par(line, 10.5, weight="semibold", after=3) for line in notes], 12))
    out.append(pg.Text([par(first, 14, weight="semibold", after=8), *(par(line, 10.5, after=5) for line in rest)], 8))
    out.append(pg.Text([_small(f"Asked: {r['question']}")], 14))
    return pg.Section(out)


def _findings(snap: dict, part: dict, **_) -> pg.Section:
    rows = []
    for i, f in enumerate(snap["research"]["findings"], 1):
        rows.append([pg.cell(str(i), colour=GREY, size=10.5),
                     [par(f["heading"], 11, weight="semibold", after=2), par(f["text"], 10, after=3),
                      _small(f"{_cites(f['sources'])}. {f['strength']}." if f["sources"] != ["riskpredict"] else f"{f['strength']}.")]])  # fmt: skip
    return pg.Section([pg.Heading("Key findings"), pg.Table([24.0, 463.0], rows, head=False, after=10, pad=7)])


def _timeline(snap: dict, part: dict, **_) -> pg.Section | None:
    events = snap["research"]["timeline"]
    if not events:
        return None
    rows = [pg.head("Date", "What happened", "Sources")]
    rows += [[pg.cell(e["date"], weight="semibold"), pg.cell(e["what"]), pg.cell(_cites(e["sources"]), colour=GREY, size=8.5)] for e in events]
    return pg.Section([pg.Heading("Timeline"), pg.Table([108.0, 304.0, 75.0], rows, after=10)])


def _exposure(snap: dict, part: dict, **_) -> pg.Section | None:
    suppliers = snap["research"]["exposure"]
    if not suppliers:
        return None
    rows = [pg.head("Supplier", "Engine score", "Open risks", "Yearly spend", "Next delivery")]
    for s in suppliers:
        under = ", ".join(x for x in (s["place"], "your only source" if s["sole"] else "") if x)
        spend = money(s["spend"], s["currency"]) if s["spend"] else "Not set"
        rows.append([pg.cell(s["name"], weight="semibold", under=under),
                     [pg.score(s["score"], s["level"])] if s["level"] else pg.cell("No open risk", colour=GREY),
                     pg.cell("; ".join(s["risks"]) or "None", colour=words.INK if s["risks"] else GREY, size=9),
                     pg.cell(spend), pg.cell(words.table_day(s["due"]) or "Not set", colour=words.INK if s["due"] else GREY)])  # fmt: skip
    note = pg.Text([par("From your own supplier list and RiskPredict's engine. What the web says does not change these scores.",
                        9.5, colour=GREY)], 6)  # fmt: skip
    return pg.Section([pg.Heading("Your exposure"), note, pg.Table([137.0, 70.0, 130.0, 80.0, 70.0], rows, after=10)])


def _disagree(snap: dict, part: dict, **_) -> pg.Section | None:
    found = snap["research"]["disagreements"]
    if not found:
        return None
    out: list = [pg.Heading("Where sources disagree")]
    for d in found:
        sides = [[par(x["says"], 10, after=3), _small(f"{x['date']}. {_cites(x['sources'])}.")] for x in (d["one"], d["other"])]
        out.append(pg.Together([pg.Text([par(d["about"], 11, weight="semibold")], 2),
                                pg.Table([243.0, 244.0], [sides], head=False, after=10)]))  # fmt: skip
    return pg.Section(out)


def _reliability(snap: dict, part: dict, **_) -> pg.Section | None:
    sources = snap["research"]["sources"]
    if not sources:
        return None
    rows = [pg.head("Source", "Publisher", "What it is", "How old")]
    rows += [[pg.cell(str(s["n"]), colour=GREY), pg.cell(s["site"]), pg.cell(s["publisher"]), pg.cell(s["age"].capitalize())] for s in sources]
    return pg.Section([pg.Heading("How reliable the sources are"), pg.Table([48.0, 203.0, 120.0, 116.0], rows, after=6, pad=3.5),
                       pg.Text([par(HOW, 9, colour=GREY)], 10)])  # fmt: skip


def _numbered(title: str, lines: list[str], mark) -> pg.Section | None:
    if not lines:
        return None
    rows = [[pg.cell(mark(i), colour=GREY, size=10), pg.cell(line, size=10)] for i, line in enumerate(lines, 1)]
    return pg.Section([pg.Heading(title), pg.Table([24.0, 463.0], rows, head=False, after=10, pad=4)])


def _actions(snap: dict, part: dict, **_) -> pg.Section | None:
    return _numbered("What to do", snap["research"]["actions"], str)


def _open(snap: dict, part: dict, **_) -> pg.Section | None:
    return _numbered("Open questions", snap["research"]["open_questions"], lambda _: "•")


def _sources(snap: dict, part: dict, **_) -> pg.Section:
    r = snap["research"]
    rows = []
    for s in r["sources"]:
        how = "Read in full" if s["read"] else "From RiskPredict's feeds" if s["feed"] else "Search excerpt only"
        rows.append([pg.cell(str(s["n"]), colour=GREY),
                     [par((Run(s["title"], url=s["url"] if s["url"].startswith("https://") else ""),), 9.5, after=1), _small(f"{s['site']}, {s['date_words']}. {how}.")]])  # fmt: skip
    cited_own = any("riskpredict" in x["sources"] for x in
                    (*r["findings"], *r["timeline"], *(d[k] for d in r["disagreements"] for k in ("one", "other"))))  # fmt: skip
    if cited_own or r["exposure"]:
        rows.append([pg.cell("", colour=GREY), [par("Your data in RiskPredict", 9.5, after=1),
                                                _small(f"Your suppliers and the engine's risks, as of {words.day(snap['date'])}.")]])  # fmt: skip
    return pg.Section([pg.Heading("Sources"), pg.Table([24.0, 463.0], rows, head=False, after=8, pad=4)])


pg.SECTIONS.update({
    "r_summary": _summary, "r_findings": _findings, "r_timeline": _timeline, "r_exposure": _exposure, "r_disagree": _disagree,
    "r_reliability": _reliability, "r_actions": _actions, "r_open": _open, "r_sources": _sources,
})  # fmt: skip
