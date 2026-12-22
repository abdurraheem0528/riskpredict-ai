"""The slides of a board deck, an executive brief and a scenario report.

Each slide says one thing, and says it in its title. A slide with nothing to show is left out, so a deck
has as many slides as there is something to say. Which slides, in what order, is the document's list of parts
(``api/agent/shape.py``): each part type is one function in ``SLIDES``. Drawn by ``paint.py`` as PowerPoint or PDF,
so the two are the same deck.
"""

from __future__ import annotations

from datetime import datetime

from api.agent import naming, shape
from api.agent.naming import money, plural, score_text
from api.agent.render import words
from api.agent.render.paint import PAD, H, W, Bar, Pages, Par, Run, Slides, Tally, fit, height, inner, par, row_height, shrink
from api.agent.render.words import GREY, HAIR, INK, MARK, PALE, TINT

M = 48  # the side margins
CW = W - 2 * M
FOOT = 506
BOTTOM = 488  # where a slide's content ends
QUIET = "#C7C7CC"  # a bar that is not the point
SP = "\u00a0"  # a space that neither wraps nor collapses


def pptx(snap: dict) -> bytes:
    return _draw(snap, Slides(snap["title"], snap["prepared_by"] or snap["company"], words.kind_name(snap),
                              datetime.fromisoformat(snap["as_of"])))  # fmt: skip


def pdf(snap: dict) -> bytes:
    return _draw(snap, Pages(snap["title"], snap["prepared_by"] or snap["company"], words.kind_name(snap)))


def layout(snap: dict) -> list[tuple[dict, list[str]]]:
    """Each part with the titles of its slides, in order: what a person counts."""
    on, out = Tally(), []
    for part, first in _slides(snap, on):
        out.append((part, on.titles[first:]))
    return out


def _slides(snap: dict, on):
    """Draws the parts one by one, giving each with the number of slides there were before it."""
    snap = shape.view(snap)
    for part in shape.active(snap, "deck"):
        before = len(on.titles) if isinstance(on, Tally) else 0
        on.heading = part.get("title") or "" if part["type"] not in ("cover", "text") else ""
        SLIDES[part["type"]](on, snap, part)
        yield part, before


def _draw(snap: dict, on: Pages | Slides) -> bytes:
    on.rule = words.accent(snap) or GREY
    for _ in _slides(snap, on):
        pass
    return on.save()


# --- the frame of a slide --------------------------------------------------------------------------------


def _page(on, snap: dict, title: str) -> float:
    """A new slide with its title and foot; returns where the content starts."""
    title, on.heading = on.heading or title, ""  # theirs heads the part's first slide only
    text, size = shrink(title, CW, (28, 26, 24), rows=2)
    on.page(text)
    tall = height([par(text, size, weight="bold")], CW)
    on.text(M, 34, CW, tall, [par(text, size, weight="bold")], title=True)
    mark = words.logo(snap, 64, 16)
    room = CW - 60 - (mark[1] + 16 if mark else 0)
    on.text(M, FOOT, room, 14, [par(fit(f"{snap['company']} · {words.day(snap['date'])}", room, 9), 9, colour=GREY)])
    if mark:
        on.image(W - M - 48 - mark[1], FOOT + 6 - mark[2] / 2, mark[1], mark[2], mark[0], f"{snap['company']} logo")
    on.number(W - M - 40, FOOT, 40, 14, 9)
    return 34 + tall + 22


def level_runs(level: str | None, *, weight: str = "regular", colour: str = INK) -> tuple[Run, ...]:
    """"● High": the mark in the level's colour, the word in ink."""
    return (Run("●" + SP, "regular", MARK[level]), Run(words.level_name(level), weight, colour)) if level else ()


def _cover(on, snap: dict, part: dict | None = None) -> None:
    text, size = shrink(snap["title"], CW - 40, (48, 42, 36, 30), rows=3)
    on.page(text)
    if words.accent(snap):
        on.rect(0, 0, 14, H, words.accent(snap))
    if mark := words.logo(snap, 200, 60):
        on.image(M, 48, mark[1], mark[2], mark[0], f"{snap['company']} logo")
    note = [par(line, 14, colour=GREY, after=4) for line in words.lines(snap["note"])[:4]]
    if note:
        note = [Par((Run(fit(p.runs[0].text, 640, 14, rows=2), "regular", GREY),), 14, 4) for p in note]
    tall = height([par(text, size, weight="bold")], CW - 40)
    y = min(196, 300 - tall / 2)
    on.text(M, y, CW - 40, tall, [par(text, size, weight="bold")], title=True)
    y += tall + 16
    company = fit(snap["company"], CW - 40, 20)
    on.text(M, y, CW - 40, 28, [par(company, 20)])
    y += 48
    if snap.get("audience"):
        on.text(M, y - 18, CW - 40, 22, [par(fit(snap["audience"], CW - 40, 14), 14, colour=GREY)])
        y += 16
    by = [par(words.day(snap["date"]), 14)] + ([par(fit(words.prepared(snap), 640, 14), 14, colour=GREY)] if snap["prepared_by"] else [])
    on.text(M, y, 640, height(by, 640), by)
    if note:
        on.text(M, y + height(by, 640) + 22, 640, height(note, 640), note)


# --- where we stand -------------------------------------------------------------------------------------------


def _stand(on, snap: dict, part: dict | None = None) -> None:
    if "totals" not in snap:
        return
    y = _page(on, snap, words.takeaway(snap))
    totals = snap["totals"]
    about = [par(fit(words.because(snap), 760, 16, rows=3), 16)]
    tall = height(about, 760)
    on.text(M, y, 760, tall, about)
    y = max(y + tall + 40, 212)
    _figures(on, y, words.figures(snap))
    if totals["risks"]:
        _levels(on, y + 160, snap)
    note = words.left_out(snap)
    if note:
        on.text(M, 456, CW, 30, [par(fit(note, CW, 11, rows=2), 11, colour=GREY)], anchor="bottom")


def _figures(on, y: float, figures: list[words.Figure]) -> None:
    gap = 24
    w = (CW - gap * (len(figures) - 1)) / len(figures)
    sizes = [shrink(f.value, w, (38, 32, 27, 22, 18), rows=1)[1] for f in figures]
    size = min(sizes)
    for i, f in enumerate(figures):
        x = M + i * (w + gap)
        on.line(x, y, x + w, y, on.rule if on.rule != GREY else HAIR)
        on.text(x, y + 14, w, 48, [par(fit(f.value, w, size, weight="bold"), size, weight="bold")], anchor="bottom")
        under = [par(naming.humanise(f.label) if not f.label[:1].isupper() else f.label, 13, after=2)]
        if f.level:
            under.append(par(level_runs(f.level), 12))
        elif f.note:
            under.append(par(fit(f.note, w, 12, rows=2), 12, colour=GREY))
        on.text(x, y + 68, w, height(under, w), under)


def _levels(on, y: float, snap: dict) -> None:
    """How many open risks there are at each level: one bar in four parts, and the counts under it."""
    counts, total, gap = words.level_counts(snap), snap["totals"]["risks"], 3
    some = [(level, n) for level, n in counts if n]
    room, x = CW - gap * (len(some) - 1), M
    small = [n for _, n in some if n / total * room < 10]
    for level, n in some:
        w = 10 if n / total * room < 10 else (room - 10 * len(small)) * n / (total - sum(small))
        on.rect(x, y, w, 10, MARK[level], radius=5 if len(some) == 1 else 2.5)
        x += w + gap
    w = (CW - 72) / 4
    for i, (level, n) in enumerate(counts):
        runs = (*level_runs(level), Run(f"{SP * 2}{n:,}", "semibold"))
        on.text(M + i * (w + 24), y + 22, w, 20, [par(runs, 13)])


# --- the top risks ------------------------------------------------------------------------------------------------


def _head(*names: str) -> list[list[Par]]:
    return [[par(n, 11, colour=GREY)] for n in names]


def score_runs(score: float | None, level: str | None) -> tuple[Run, ...]:
    return (Run(score_text(score), "semibold"), Run(SP * 3), *level_runs(level))


def _top_risks(on, snap: dict, part: dict | None = None) -> None:
    part = part or {}
    brief, detail = snap["kind"] == "executive_brief", part.get("detail")
    total, asked = snap["totals"]["risks"], part.get("rows") or bool(detail)
    if not total or total == 1 and not (asked or part.get("added")):  # one risk is all on the slide before
        return
    most = part.get("rows") or (5 if brief or detail == "short" else 10 if detail == "full" else 8)
    risks = shape.risk_list(snap, most)
    steps = detail == "full" or brief and detail != "short"
    short = detail == "short"
    widths = [30, 214, 100, 268, 252] if steps else [30, 620, 214] if short else [30, 276, 116, 442]
    room = inner(widths)
    header = _head("", "Risk", "Score", *([] if short else ["Why it matters"]), *(["First step"] if steps else []))
    pages, rows, used = [], [header], row_height(header, widths)
    tallest = BOTTOM - 100  # as many as fit on a page, whole
    for r in risks:
        more = f" and {len(r['also']):,} more" if r["also"] else ""
        reach = fit(r["entity"], room[1] - 7 * len(more), 12) + more  # the count is never what gets cut
        cells = [[par(str(r["rank"]), 13, colour=GREY)],
                 [par(fit(r["name"], room[1], 14, rows=2, weight="semibold"), 14, weight="semibold", after=1),
                  par(reach, 12, colour=GREY)],
                 [par(score_runs(r["score"], r["level"]), 13)]]  # fmt: skip
        if not short:
            cells.append([par(fit(r["why"] or r["what"], room[3], 12, rows=4 if steps else 3), 12)])
        if steps:
            cells.append([par(fit(r["steps"][0] if r["steps"] else "No step suggested yet", room[4], 12, rows=4), 12)])
        tall = row_height(cells, widths)
        if used + tall > tallest:
            if not asked:  # the usual slide shows what fits on one page
                break
            pages.append(rows)
            rows, used = [header], row_height(header, widths)
        rows.append(cells)
        used += tall
    pages.append(rows)
    shown = sum(len(p) - 1 for p in pages)
    title = f"All {total} open risks, highest score first" if shown == total else f"The top {shown} risks, highest score first"
    for i, rows in enumerate(pages):
        y = _page(on, snap, title if not i else "The top risks, continued")
        y = on.table(M, y - 8, widths, rows, "The highest open risks with their scores and why they matter")
    if shown < total and y < BOTTOM - 8:
        on.text(M, y + 7, CW, 16, [par(f"{plural(total - shown, 'more open risk')} scored {score_text(risks[shown - 1]['score'])} or less.",
                                        11, colour=GREY)])  # fmt: skip


# --- likelihood and impact -----------------------------------------------------------------------------------------


def _map(on, snap: dict, part: dict | None = None) -> None:
    if not snap.get("risks"):
        return
    y = _page(on, snap, words.map_takeaway(snap))
    left, top, cell_w, cell_h, gap = M + 40, y, 78.0, min((BOTTOM - 34 - y) / 5, 68.0), 3.0
    for i in range(5):  # impact, 5 at the top
        for j in range(5):
            middle = 100 * (j + 0.5) / 5 * (4.5 - i) / 5
            level = "critical" if middle >= 80 else "high" if middle >= 60 else "medium" if middle >= 40 else "low"
            on.rect(left + j * cell_w, top + i * cell_h, cell_w - gap, cell_h - gap, TINT[level] if level != "low" else PALE, radius=5)
    numbered: dict[tuple[int, int], list[dict]] = {}
    for r in snap["risks"]:
        numbered.setdefault((r["i5"], r["l5"]), []).append(r)
    d = 20.0
    for i in range(1, 6):
        for j in range(1, 6):
            count, here = snap["grid"][i - 1][j - 1], numbered.get((i, j), [])
            if not count:
                continue
            most = 6 if count <= 6 else 5
            shown, rest = here[:most], count - len(here[:most])
            marks = len(shown) + (1 if rest else 0)
            per = 3 if marks != 4 else 2
            lines = (marks + per - 1) // per
            x0, y0 = left + (j - 1) * cell_w, top + (5 - i) * cell_h
            for k in range(marks):
                row, col = divmod(k, per)
                in_row = min(per, marks - row * per)
                cx = x0 + (cell_w - gap) / 2 + (col - (in_row - 1) / 2) * (d + 4)
                cy = y0 + (cell_h - gap) / 2 + (row - (lines - 1) / 2) * (d + 4)
                if k < len(shown):
                    on.oval(cx - d / 2, cy - d / 2, d, MARK[shown[k]["level"]], str(shown[k]["rank"]), 10)
                else:
                    on.text(cx - d / 2 - 4, cy - d / 2, d + 8, d, [par(f"+{rest}", 11, weight="semibold", align="center")], anchor="middle")
    for k in range(5):
        on.text(left + k * cell_w, top + 5 * cell_h + 1, cell_w - gap, 14, [par(str(k + 1), 10, colour=GREY, align="center")])
        on.text(left - 18, top + (4 - k) * cell_h, 12, cell_h - gap, [par(str(k + 1), 10, colour=GREY, align="right")], anchor="middle")
    on.text(left, top + 5 * cell_h + 16, 5 * cell_w - gap, 16, [par("Likelihood, 1 to 5", 11, align="center")])
    on.text(M - 2, top, 16, 5 * cell_h - gap, [par("Impact, 1 to 5", 11, align="center")], turn=True)

    x, w = left + 5 * cell_w + 34, W - M - (left + 5 * cell_w + 34)
    row = min((BOTTOM - y) / max(len(snap["risks"]), 1), 38.0)
    for k, r in enumerate(snap["risks"]):
        top_y = y + k * row
        on.oval(x, top_y + 1, d, MARK[r["level"]], str(r["rank"]), 10)
        on.text(x + d + 10, top_y + 1, w - d - 104, d, [par(fit(r["name"], w - d - 104, 12.5), 12.5)], anchor="middle")
        on.text(W - M - 84, top_y + 1, 84, d, [par(score_runs(r["score"], r["level"]), 12)], anchor="middle")
    rest = snap["totals"]["risks"] - len(snap["risks"])
    if rest > 0 and y + len(snap["risks"]) * row + 16 < BOTTOM:
        note = f"Not listed: {plural(rest, 'open risk')} with lower scores, counted as + in the grid."
        on.text(x, y + len(snap["risks"]) * row + 2, w, 16, [par(note, 11, colour=GREY)])


# --- suppliers -----------------------------------------------------------------------------------------------------------


def money_format(currency: str) -> str:
    """The chart's own number format: "$4.2M", "$380K"."""
    symbol = naming.money(0, currency)[:-1]
    return f'[>=999500]"{symbol}"#,##0.0,,"M";[>=1000]"{symbol}"#,##0,"K";"{symbol}"0'


def bar_money(amount: float, currency: str) -> str:
    """As ``money_format`` writes it, so the PDF and the chart say the same: whole thousands."""
    return money(round(amount, -3) if 1000 <= amount < 999_500 else max(amount, 1_000_000) if amount >= 999_500 else round(amount), currency)


def _suppliers(on, snap: dict, part: dict | None = None) -> None:
    part = part or {}
    if not snap.get("suppliers"):
        return
    y = _page(on, snap, words.supplier_takeaway(snap))
    totals, facts = snap["supplier_totals"], words.supplier_facts(snap)
    spend = totals["spend"][0] if totals["spend"] else None
    listed = [s for s in snap["suppliers"] if spend and s["spend"] and s["currency"] == spend["currency"]]
    most = part.get("rows") or (5 if part.get("detail") == "short" else None)
    if most and spend:
        every = [s for s in shape.supplier_list(snap) if s["spend"] and s["currency"] == spend["currency"]]
        listed = sorted(every, key=lambda s: (-s["spend"], s["name"]))[:most]
    if part.get("detail") == "short":
        facts = facts[:2]
    if listed:  # one supplier is one bar: the chart is still the place its spend is read, and edited
        plain = words.accent(snap) or INK
        bars = [Bar(s["name"], s["spend"], bar_money(s["spend"], s["currency"]), plain if s["risks"] else QUIET) for s in listed]
        mixed = any(b.colour == QUIET for b in bars) and any(b.colour == plain for b in bars)
        what = "Yearly spend by supplier" if len(bars) == spend["suppliers"] else "The largest supplier by yearly spend" if len(bars) == 1 else f"The {len(bars)} largest suppliers by yearly spend"
        if len(totals["spend"]) > 1:
            what += f", of those paid in {spend['currency']}"
        tall = min(BOTTOM - y - (48 if mixed else 26), 44.0 * max(len(bars), 2))
        on.text(M, y, 560, 18, [par(what, 12, weight="semibold")])
        on.bars(M, y + 26, 560, tall, bars, money_format(spend["currency"]), "Yearly spend", f"Bar chart. {what}")
        if mixed:
            key = (Run("■" + SP, colour=plain), Run("Exposed to an open risk" + SP * 5, colour=GREY), Run("■" + SP, colour=QUIET),
                   Run("Not exposed", colour=GREY))  # fmt: skip
            on.text(M, y + 26 + tall + 8, 560, 16, [par(key, 11)])
        x, w = M + 600, CW - 600
    else:
        x, w = M, 640
        facts = facts + ([] if spend else [f"{plural(totals['suppliers'], 'supplier')} added, and none has a yearly spend yet."])
    for fact in facts:
        cells = [par(fact, 13.5)]
        tall = height(cells, w)
        on.line(x, y, x + w, y, HAIR)
        on.text(x, y + 12, w, tall, cells)
        y += tall + 28


# --- what to do ------------------------------------------------------------------------------------------------------------


def _recommend(on, snap: dict, part: dict | None = None) -> None:
    part = part or {}
    if not words.actions(snap):
        return
    if part.get("detail") == "full":
        return _every_step(on, snap, part.get("rows") or 5)
    short = part.get("detail") == "short"
    most = part.get("rows") or 5
    actions = words.actions(snap if most <= len(snap["risks"]) else {**snap, "risks": shape.risk_list(snap, most)}, most)
    if short or most > 5:
        return _brief_steps(on, snap, actions, short)
    y = _page(on, snap, words.steps_title(len(actions), snap["totals"]["risks"]))
    w, rows, told = CW - 40, [], set()
    for step, risk in actions:
        about = [Run(f"{risk['name']}, {risk['entity']}{SP * 3}", colour=GREY), *score_runs(risk["score"], risk["level"])]
        cells = [par(fit(step, w, 16, rows=2), 16, after=4), par(about, 12, after=1)]
        task = next((t for t in risk["tasks"] if not t["done"]), None)
        if task and risk["rank"] not in told:
            told.add(risk["rank"])
            due = f"{'was due' if task['late'] else 'due'} {words.day(task['due'])}" if task["due"] else ""
            who = ", ".join(x for x in (task["who"], due) if x)
            cells.append(par(fit(f"Under way: {task['title']}" + (f" ({who})" if who else ""), w, 12), 12, colour=GREY))
        rows.append((cells, height(cells, w)))
    space = min((BOTTOM - y - sum(tall for _, tall in rows)) / len(rows), 40.0)
    for i, (cells, tall) in enumerate(rows, 1):
        on.line(M, y, W - M, y, HAIR)
        on.text(M, y + space * 0.4, 30, 24, [par(str(i), 16, colour=GREY)])
        on.text(M + 40, y + space * 0.4, w, tall, cells)
        y += tall + space


def _brief_steps(on, snap: dict, actions: list, short: bool) -> None:
    """One line for each step and one for its risk; as many slides as they need."""
    w, rows = CW - 40, []
    for step, risk in actions:
        said = words.concise(step) if short else step
        size = 16 if height([par(said, 16)], w) <= par("", 16).leading + 0.1 else 14
        cells = [par(fit(said, w, size, rows=1 if short else 2), size, after=3),
                 par((Run(fit(risk["name"], w - 130, 12) + SP * 3, colour=GREY), *score_runs(risk["score"], risk["level"])), 12)]  # fmt: skip
        rows.append((cells, height(cells, w)))
    title = words.steps_title(len(actions), snap["totals"]["risks"])
    pages = _stack(rows, BOTTOM - 110, 18)
    n = 0
    for i, page in enumerate(pages):
        y = _page(on, snap, title if not i else "What to do, continued")
        for cells, tall in page:
            n += 1
            on.line(M, y, W - M, y, HAIR)
            on.text(M, y + 8, 30, 24, [par(str(n), 16, colour=GREY)])
            on.text(M + 40, y + 8, w, tall, cells)
            y += tall + 20


def _stack(rows: list, room: float, gap: float) -> list[list]:
    """``[(thing, height)]`` in pages of at most ``room``; a thing too tall for one gets its own."""
    pages, used = [[]], 0.0
    for row in rows:
        if pages[-1] and used + row[1] + gap > room:
            pages.append([])
            used = 0.0
        pages[-1].append(row)
        used += row[1] + gap
    return pages


def _every_step(on, snap: dict, most: int) -> None:
    """Each of the highest risks with every step suggested for it."""
    w, blocks = (CW - 36) / 2, []
    for r in [r for r in shape.risk_list(snap, most) if r["steps"]]:
        pars = [par(fit(f"{r['rank']}. {r['name']}", w, 14, rows=2, weight="semibold"), 14, weight="semibold", after=2),
                par(score_runs(r["score"], r["level"]), 11, after=5)]
        pars += [par(fit(step, w - 15, 12, rows=4), 12, after=4, bullet=f"{i}.") for i, step in enumerate(r["steps"][:6], 1)]
        blocks.append(pars)
    _columns(on, snap, f"Every step for the {plural(len(blocks), 'highest risk')}" if len(blocks) > 1 else "Every step for the highest risk", blocks)


def _columns(on, snap: dict, title: str, blocks: list[list[Par]]) -> None:
    """Blocks of text set in two columns, on as many slides as they need."""
    w, gap = (CW - 36) / 2, 20
    column, y, top = 2, 0.0, 0.0
    for pars in blocks:
        tall = height(pars, w)
        if column > 1 or y + tall > BOTTOM:
            column, y = column + 1 if column < 2 else 0, top
            if column > 1 or not top:
                top = y = _page(on, snap, title if not top else f"{title}, continued")
                column = 0
        on.text(M + column * (w + 36), y, w, tall, pars)
        y += tall + gap


def _changed(on, snap: dict, part: dict | None = None) -> None:
    part = part or {}
    snap = {**snap, "changes": shape.change_data(snap)}
    most = min(part.get("rows") or (4 if part.get("detail") == "short" else 9), 12)
    widths, moved = [90, 340, 260, 174], words.change_rows(snap, most)
    if not moved:
        return
    y = _page(on, snap, words.changed_title(snap))
    pad = 13 if len(moved) <= 6 else PAD
    rows = [_head("", "Risk", "Reaches", "Score")]
    for c in moved:
        rows.append([[par(c.what, 13, weight="semibold")], [par(fit(c.name, inner(widths)[1], 14), 14)],
                     [par(fit(c.entity, inner(widths)[2], 13), 13, colour=GREY)],
                     [par((Run(words.move(c), "semibold"), Run(SP * 3), *level_runs(c.level)), 13)]])  # fmt: skip
    y = on.table(M, y - 8, widths, rows, "What changed in the last seven days", pad)
    more = snap["changes"]["total"] - (len(rows) - 1)
    note = "A score counts as up or down when it moves by 3 points or more."
    if y < BOTTOM - 18:
        on.text(M, y + 10, CW, 16, [par((f"{plural(more, 'more change')} not shown. " if more > 0 else "") + note, 11, colour=GREY)])


# --- sources and method ----------------------------------------------------------------------------------------------------------


def _sources(on, snap: dict, part: dict | None = None) -> None:
    y = _page(on, snap, "Sources and method")
    w = (CW - 56) / 2
    left = [_topic("How a score is made")]
    left += [par(line, 12, after=8) for line in words.method(snap)]
    left += [_topic("Levels")]
    left += [par((*level_runs(level), Run(f"{SP * 2}{words.RANGES[level]}", colour=GREY)), 12, after=4) for level in words.LEVELS]
    if words.left_out(snap):
        left += [_topic("What is covered"), par(words.left_out(snap), 12)]
    left = _spaced(left)
    on.text(M, y, w, height(left, w), left)

    x, src = M + w + 56, snap["sources"]
    if src["reports"]:
        on.text(x, y, w, 20, [_topic("Public reports behind these risks")])
        rows = [[[par((Run(r["name"]), Run(f", {r['about']}" if r["about"] else "", colour=GREY)), 12)],
                 [par(f"{r['reports']:,}", 12, weight="semibold", align="right")]] for r in src["reports"][:8]]  # fmt: skip
        y = on.table(x, y + 24, [w - 60, 60], rows, "How many reports each source gave", 5, head=False) + 22
    if src["own"]:
        own = [_topic("Your data")]
        for r in src["own"][:4]:
            when = f", updated {words.day(r['updated'])}" if r["updated"] else ""
            own.append(par((Run(fit(r["name"], w, 12)), Run(f", {plural(r['rows'], 'row')}{when}", colour=GREY)), 12, after=4))
        on.text(x, y, w, height(own, w), own)


def _topic(text: str) -> Par:
    return par(text, 14, weight="semibold", after=6)


def _spaced(pars: list[Par]) -> list[Par]:
    """More room above each heading but the first."""
    return [p._replace(after=18) if i + 1 < len(pars) and pars[i + 1].size == 14 else p for i, p in enumerate(pars)]


# --- the parts a person adds ------------------------------------------------------------------------------------------


def _compare(on, snap: dict, part: dict | None = None) -> None:
    """Spend and score side by side, the same suppliers in the same order."""
    most = (part or {}).get("rows") or 8
    every = shape.supplier_list(snap)
    if len(every) < 2:
        return
    listed = sorted(every, key=lambda s: (-(s["score"] or 0), -(s["spend"] or 0), s["name"]))[:most]
    paid: dict[str, int] = {}
    for s in listed:
        if s["spend"] and s["currency"]:
            paid[s["currency"]] = paid.get(s["currency"], 0) + 1
    main = max(paid, key=lambda c: (paid[c], c)) if paid else None
    title = f"{plural(len(listed), 'supplier')} side by side: yearly spend and highest open risk"
    y = _page(on, snap, title if len(listed) < len(every) else "Your suppliers side by side: yearly spend and highest open risk")
    plain, w = words.accent(snap) or INK, (CW - 40) / 2
    tall = min(BOTTOM - y - 30, 40.0 * len(listed))
    spend = [Bar(s["name"], s["spend"] if s["currency"] == main else 0,
                 bar_money(s["spend"], s["currency"]) if s["spend"] else "Not set", plain) for s in listed]  # fmt: skip
    on.text(M, y, w, 18, [par(f"Yearly spend{f' in {main}' if main and len(paid) > 1 else ''}", 12, weight="semibold")])
    if main:
        on.bars(M, y + 24, w, tall, spend, money_format(main), "Yearly spend", "Bar chart of yearly spend by supplier")
    else:
        on.text(M, y + 24, w, 40, [par("None of these has a yearly spend yet.", 13, colour=GREY)])
    scores = [Bar(s["name"], s["score"] or 0, f"{score_text(s['score'])}, {words.level_name(s['level'])}" if s["risks"] else "No risk",
                  MARK[s["level"]] if s["level"] else QUIET) for s in listed]  # fmt: skip
    on.text(M + w + 40, y, w, 18, [par("Highest open risk score, out of 100", 12, weight="semibold")])
    on.bars(M + w + 40, y + 24, w, tall, scores, "0", "Highest score", "Bar chart of the highest open risk score by supplier", most=100)


def _spend_at_risk(on, snap: dict, part: dict | None = None) -> None:
    spend = shape.spend_at_risk(snap)
    if not spend:
        return
    most = (part or {}).get("rows") or 6
    y = _page(on, snap, words.spend_takeaway(spend))
    plain, w = words.accent(snap) or INK, (CW - 40) / 2
    for i, (what, rows) in enumerate((("By the supplier's country", spend["by_country"]), ("By kind of risk", spend["by_kind"]))):
        x, shown = M + i * (w + 40), rows[:most]
        on.text(x, y, w, 18, [par(what + (f", the {len(shown)} largest" if len(rows) > len(shown) else ""), 12, weight="semibold")])
        bars = [Bar(name, amount, bar_money(amount, spend["currency"]), plain) for name, amount in shown]
        if bars:
            on.bars(x, y + 24, w, min(BOTTOM - y - 72, 44.0 * max(len(bars), 2)), bars, money_format(spend["currency"]),
                    "Yearly spend", f"Bar chart of spend at risk. {what}")  # fmt: skip
    note = " ".join(words.spend_notes(spend))
    if note:
        on.text(M, BOTTOM - 30, CW, 30, [par(fit(note, CW, 11, rows=2), 11, colour=GREY)], anchor="bottom")


def _rows_slides(on, snap: dict, title: str, widths: list, header: list, rows: list, about: str, note: str = "") -> None:
    """A table over as many slides as it needs."""
    room = BOTTOM - 110 - row_height(header, widths)
    pages = _stack([(r, row_height(r, widths)) for r in rows], room, 0)
    y = 0.0
    for i, page in enumerate(pages):
        y = _page(on, snap, title if not i else f"{title}, continued")
        y = on.table(M, y - 8, widths, [header, *[r for r, _ in page]], about)
    if note and y < BOTTOM - 16:
        on.text(M, y + 10, CW, 16, [par(note, 11, colour=GREY)])


def _tasks(on, snap: dict, part: dict | None = None) -> None:
    every = shape.task_list(snap)
    if not every:
        return
    part = part or {}
    most = part.get("rows") or (5 if part.get("detail") == "short" else 10)
    widths = [300, 250, 130, 90, 94]
    room = inner(widths)
    rows = [[[par(fit(t["title"], room[0], 13, rows=2, weight="semibold"), 13, weight="semibold")],
             [par(fit(t["risk"], room[1], 12, rows=2), 12, colour=GREY)],
             [par(fit(t["who"] or "Nobody yet", room[2], 12), 12)],
             [par(words.table_day(t["due"]) or "No date", 12)],
             [par("Late" if t["late"] else t["status"], 12, weight="semibold" if t["late"] else "regular")]] for t in every[:most]]  # fmt: skip
    rest = len(every) - len(rows)
    late = sum(1 for t in every if t["late"])
    title = f"{plural(len(every), 'task is', 'tasks are')} under way" + (f", {late:,} of them late" if late else "")
    _rows_slides(on, snap, title, widths, _head("Task", "Risk", "Who", "Due", "Status"), rows, "Team tasks with their owner and day",
                 f"{plural(rest, 'more task')} not shown." if rest else "")  # fmt: skip


def _whatifs(on, snap: dict, part: dict | None = None) -> None:
    items = shape.scenario_items(snap)
    if not items:
        return
    most = (part or {}).get("rows") or 6
    widths = [330, 170, 170, 194]
    rows = [[[par(fit(s["name"], inner(widths)[0], 13, rows=2, weight="semibold"), 13, weight="semibold")],
             [par((Run(f"{score_text(s['index'][0])} → ", colour=GREY), Run(score_text(s["index"][1]), "semibold")), 13)],
             [par((Run(f"{score_text(s['highest'][0])} → ", colour=GREY), Run(score_text(s["highest"][1]), "semibold")), 13)],
             [par(f"{s['reached']:,}", 13)]] for s in items[:most]]  # fmt: skip
    worst = words.scenario_takeaway({"scenarios": {"items": items}})
    _rows_slides(on, snap, worst, widths, _head("Scenario", "Risk index", "Highest score", "Suppliers and sites hit harder"), rows,
                 "Each scenario with the risk index before and after", words.INDEX_NOTE)  # fmt: skip


def _evidence(on, snap: dict, part: dict | None = None) -> None:
    """The reports behind each risk shown, numbered as the risk is elsewhere."""
    part = part or {}
    found, detail = shape.evidence_for(snap), part.get("detail")
    most = part.get("rows") or (5 if snap["kind"] == "executive_brief" else 8)
    per = 1 if detail == "short" else 5 if detail == "full" else 2
    risks = shape.risk_list(snap, most)
    if not any(found.get(r["id"], {}).get("items") for r in risks):
        return
    w, blocks = (CW - 36) / 2, []
    for r in risks:
        got = found.get(r["id"])
        if not got:
            continue
        pars = [par(fit(f"{r['rank']}. {r['name']}", w, 12, rows=2, weight="semibold"), 12, weight="semibold", after=3)]
        for item in got["items"][:per]:
            pars.append(par((Run(fit(item["title"], w - 8, 10.5, rows=2), url=item["url"] or ""),), 10.5, after=1))
            pars.append(par(words.report_line(item), 9, colour=GREY, after=4))
        rest = got["total"] - len(got["items"][:per])
        if not got["items"]:
            pars.append(par(words.DATA_ONLY, 10.5, colour=GREY))
        elif rest:
            pars.append(par(words.more_reports(rest), 9, colour=GREY))
        blocks.append(pars)
    _columns(on, snap, "The reports behind each risk", blocks)


def _own_words(on, snap: dict, part: dict) -> None:
    w, pars = 760, []
    for line in words.lines(part.get("text", "")):
        while line:  # a paragraph longer than a slide goes on to the next
            piece = line if len(line) <= 900 else words.cut(line, 900).rstrip("…")
            pars.append(par(piece, 16, after=12))
            line = line[len(piece):].strip()
    pages = _stack([(p, height([p], w) + p.after) for p in pars], BOTTOM - 110, 0)
    title = part.get("title") or "Note"
    for i, page in enumerate(pages):
        y = _page(on, snap, title if not i else f"{title}, continued")
        on.text(M, y, w, sum(t for _, t in page), [p for p, _ in page])


# --- scenarios ---------------------------------------------------------------------------------------------------------------------


def _scenarios(on, snap: dict, part: dict | None = None) -> None:
    items = snap["scenarios"]["items"]
    if not items:
        y = _page(on, snap, "No scenarios have been run yet")
        on.text(M, y, 640, 60, [par("Run one in Scenarios, or ask the Agent “what if the Suez Canal closes?”", 16)])
        return
    if len(items) == 1:  # its own slide says it all
        _scenario(on, snap, items[0], alone=True)
        return
    y = _page(on, snap, words.scenario_takeaway(snap))
    widths = [330, 170, 170, 194]
    rows = [_head("Scenario", "Risk index", "Highest score", "Suppliers and sites hit harder")]
    used = row_height(rows[0], widths)
    for s in items:
        cells = [[par(fit(s["name"], inner(widths)[0], 13, rows=2, weight="semibold"), 13, weight="semibold")],
                 [par((Run(f"{score_text(s['index'][0])} → ", colour=GREY), Run(score_text(s["index"][1]), "semibold")), 13)],
                 [par((Run(f"{score_text(s['highest'][0])} → ", colour=GREY), Run(score_text(s["highest"][1]), "semibold")), 13)],
                 [par(f"{s['reached']:,}", 13)]]  # fmt: skip
        used += row_height(cells, widths)
        if used > BOTTOM - y - 24:
            break
        rows.append(cells)
    y = on.table(M, y - 8, widths, rows, "Each scenario with the risk index before and after")
    on.text(M, y + 10, CW, 16, [par(words.INDEX_NOTE, 11, colour=GREY)])
    for s in items[:6]:
        _scenario(on, snap, s)


def _scenario(on, snap: dict, s: dict, *, alone: bool = False) -> None:
    y = _page(on, snap, words.scenario_line(s))
    lines = [par(fit(s["about"], 760, 14, rows=2), 14, after=6)] if s["about"] else []
    lines += [par((Run("We assumed: ", colour=GREY), Run(fit("; ".join(s["assumes"]), 700, 14, rows=2))), 14, after=6)] if s["assumes"] else []
    if alone:
        lines.append(par((Run("Highest score: ", colour=GREY), Run(words.then_now(s["highest"])),
                          Run(f"{SP * 6}Suppliers and sites hit harder: ", colour=GREY), Run(f"{s['reached']:,}")), 14))  # fmt: skip
    if lines:
        on.text(M, y, 760, height(lines, 760), lines)
        y += height(lines, 760) + 24
    if not s["changes"]:
        on.text(M, y, 640, 40, [par("No score would change.", 16)])
        return
    widths = [360, 170, 130, 204]
    rows = [_head("Reaches", "Kind of risk", "Score now", "In this scenario")]
    used = row_height(rows[0], widths)
    room = BOTTOM - y - (34 if alone else 20)
    for c in s["changes"]:
        cells = [[par(fit(c["entity"], inner(widths)[0], 13), 13)], [par(c["category"], 12, colour=GREY)],
                 [par(score_text(c["before"]) if c["before"] is not None else "No risk", 12)],
                 [par(score_runs(c["after"], words.level_of(c["after"])) if c["after"] is not None else "No risk", 12)]]  # fmt: skip
        used += row_height(cells, widths)
        if used > room:
            break
        rows.append(cells)
    y = on.table(M, y - 8, widths, rows, "The scores that would change the most")
    more = s["changed"] - (len(rows) - 1)
    notes = [f"{plural(more, 'more score')} would change."] if more > 0 else []
    if alone:  # the figure in the title is explained on the same slide
        notes.append(words.INDEX_NOTE)
    if notes and y < BOTTOM - 16:
        on.text(M, y + 10, CW, 16, [par(" ".join(notes), 11, colour=GREY)])


SLIDES = {
    "cover": _cover, "stand": _stand, "top_risks": _top_risks, "map": _map, "suppliers": _suppliers, "actions": _recommend,
    "changes": _changed, "about": _sources, "scenarios": _scenarios, "compare": _compare, "spend": _spend_at_risk, "tasks": _tasks,
    "whatifs": _whatifs, "evidence": _evidence, "text": _own_words,
}  # fmt: skip
