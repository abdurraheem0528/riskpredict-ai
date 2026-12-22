"""The heat map as a picture (PNG, 2,400 px wide) or a PDF, and the dashboard as a PDF.

One layout, drawn on a ``_Sheet`` of 1,200 units across: ``_Png`` puts it on a Pillow image at two pixels a unit,
``_Pdf`` on a reportlab page, so its words stay words there. Colour means severity only, always with a shape or a
word; everything else is grey and white, or grey and black on a light picture. Dates are the person's own.
"""

from __future__ import annotations

import base64
import io
import re
from datetime import datetime
from pathlib import Path

from api.agent import changes, dashboard, naming, shape
from api.agent.render import fonts
from api.assistant import names

WIDE, SCALE = 1200, 2
SEVERITY = {"critical": "#FF4245", "high": "#FF9230", "medium": "#FFD600", "low": "#8E8E93"}
THEMES = {
    "dark": {"page": "#191919", "card": "#262626", "empty": "#222222", "line": "#474747", "ink": "#FFFFFF", "muted": "#ABABAB",
             "mark": "#D8D8D8", "tint": (0.30, 0.15)},
    "light": {"page": "#FFFFFF", "card": "#F4F4F5", "empty": "#F4F4F5", "line": "#D9D9DE", "ink": "#17181A", "muted": "#5F646C",
              "mark": "#55585F", "tint": (0.18, 0.12)},
}  # fmt: skip
# The dashboard's grid: four tiles across.
COLUMNS, EDGE, GAP, ROW = 4, 32, 12, 160
PAGE_HIGH = 848  # an A4 page turned on its side, in units


def when_words(snap: dict) -> str:
    """"22 December 2026, 2:30 pm"."""
    at = datetime.fromisoformat(snap["as_of"]).astimezone(changes.zone(snap.get("timezone")))
    return f"{naming.long_date(at)}, {at.hour % 12 or 12}:{at.minute:02d} {'am' if at.hour < 12 else 'pm'}"


def heatmap(snap: dict, fmt: str, theme: str = "light", categories: list[str] | None = None, country: str | None = None) -> bytes:
    """``fmt`` "png" or "pdf". ``categories`` and ``country`` narrow it as the screen is narrowed."""
    about = snap.get("about") or {}
    categories = categories if categories is not None else about.get("categories")
    country = country if country is not None else about.get("country")
    points = dashboard.narrowed(snap["heat"], categories, country)
    found = dashboard.cells(points)
    look = THEMES["dark" if theme == "dark" else "light"]
    left, label, gap, high = 40, 128, 8, 112
    cell = (WIDE - 2 * left - label - 5 * gap) / 5
    top = 158
    notes = [dashboard.left_out(snap["scope"]), None if points else "No open risk matches this."]
    height = top + 5 * (high + gap) + 118 + 18 * sum(1 for n in notes if n)

    def draw(sheet: _Sheet) -> None:
        said = dashboard.narrowed_words({"categories": categories, "country": country})
        count = naming.plural(len(points), "open risk")
        _header(sheet, snap, look, f"{count}{' · ' + said if said else ''} · as of {when_words(snap)}")
        sheet.text(left, top - 24, "Likelihood", 12, look["muted"], "semibold")
        for row, likelihood in enumerate((5, 4, 3, 2, 1)):
            y = top + row * (high + gap)
            sheet.text(left, y + high / 2 - 9, dashboard.LIKELIHOOD[likelihood - 1], 13, look["ink"])
            for impact in range(1, 6):
                x = left + label + gap + (impact - 1) * (cell + gap)
                inside = found.get((likelihood, impact), [])
                _cell(sheet, look, x, y, cell, high, dashboard.zone(likelihood, impact), inside)
        y = top + 5 * (high + gap)
        for impact, word in enumerate(dashboard.IMPACT):
            sheet.text(left + label + gap + impact * (cell + gap) + cell / 2, y, word, 13, look["ink"], anchor="c")
        sheet.text(WIDE - left, y + 22, "Impact", 12, look["muted"], "semibold", anchor="r")
        y += 52
        x = left
        for level in reversed(names.LEVELS):
            _glyph(sheet, level, x, y, 14, look)
            sheet.text(x + 20, y - 1, names.LEVEL_NAMES[level], 13, look["ink"])
            x += 40 + sheet.width(names.LEVEL_NAMES[level], 13)
        sheet.text(x + 16, y - 1, "Colour shows likelihood times impact. The number is the open risks in a cell.", 13, look["muted"])
        for note in (n for n in notes if n):
            y += 24
            sheet.text(left, y, note, 13, look["muted"])

    sheet = (_Pdf if fmt == "pdf" else _Png)(height, look["page"], snap)
    draw(sheet)
    return sheet.done()


def _cell(sheet, look: dict, x: float, y: float, w: float, h: float, zone: str, inside: list[dict]) -> None:
    if not inside:
        sheet.rect(x, y, w, h, look["empty"], radius=10)
        _glyph(sheet, zone, x + w - 22, y + 10, 11, look, faint=True)
        return
    step, more = look["tint"]
    sheet.rect(x, y, w, h, _mix(SEVERITY[zone], look["card"], min(0.9, step + more * min(len(inside), 4))), radius=10)
    sheet.text(x + 10, y + 6, str(len(inside)), 24, look["ink"], "bold")
    _glyph(sheet, zone, x + w - 24, y + 10, 14, look, on_tint=True)
    shown = inside[:3] if len(inside) <= 3 else inside[:2]
    for n, point in enumerate(shown):
        sheet.text(x + 10, y + 42 + n * 19, sheet.fit(point["name"], 12, "regular", w - 20), 12, look["ink"])
    if len(inside) > len(shown):
        sheet.text(x + 10, y + 42 + len(shown) * 19, f"and {len(inside) - len(shown)} more", 12, look["ink"], "semibold")


# --- the dashboard ----------------------------------------------------------------------------------------------------


def span(part: dict) -> tuple[int, int]:
    """(columns, rows) a tile takes. A heat map is always two rows high, to be read."""
    size = part.get("size") or dashboard.TILES[part["type"]].size
    columns, rows = {"small": (1, 1), "wide": (2, 1), "tall": (1, 2)}[size]
    return columns, max(rows, 2 if part["type"] == "d_map" else 1)


def place(spans: list[tuple[int, int]], rows_on: list[int]) -> list[tuple[int, int, int]]:
    """``(page, column, row)`` of each tile: the first free place that holds it, as the screen's grid places them.
    ``rows_on`` is how many rows the first and each later page hold."""
    pages: list[set] = [set()]
    out = []
    for columns, rows in spans:
        page = 0
        while True:
            if page == len(pages):
                pages.append(set())
            high = rows_on[min(page, 1)]
            spot = next(((c, r) for r in range(high - rows + 1) for c in range(COLUMNS - columns + 1)
                         if not any((c + i, r + j) in pages[page] for i in range(columns) for j in range(rows))), None)  # fmt: skip
            if spot:
                break
            page += 1
        pages[page].update((spot[0] + i, spot[1] + j) for i in range(columns) for j in range(rows))
        out.append((page, *spot))
    return out


def board(snap: dict) -> bytes:
    look = THEMES["light"]
    parts = [p for p in shape.listed(snap) if not p.get("off")]
    head = 140
    rows_on = [(PAGE_HIGH - head - 24 + GAP) // (ROW + GAP), (PAGE_HIGH - EDGE - 24 + GAP) // (ROW + GAP)]
    spots = place([span(p) for p in parts], rows_on)
    width = (WIDE - 2 * EDGE - (COLUMNS - 1) * GAP) / COLUMNS
    sheet = _Pdf(PAGE_HIGH, look["page"], snap)
    for page in range(max(s[0] for s in spots) + 1 if spots else 1):
        if page:
            sheet.turn()
        else:
            _header(sheet, snap, look, f"Figures as of {when_words(snap)}. This copy does not update.", left=EDGE)
        for part, (on, column, row) in zip(parts, spots, strict=True):
            if on != page:
                continue
            columns, rows = span(part)
            x = EDGE + column * (width + GAP)
            y = (head if not page else EDGE) + row * (ROW + GAP)
            _tile(sheet, snap, look, part, x, y, columns * width + (columns - 1) * GAP, rows * ROW + (rows - 1) * GAP)
        note = dashboard.left_out(snap["scope"])
        if note:
            sheet.text(EDGE, PAGE_HIGH - 20, note, 11, look["muted"])
    return sheet.done()


def _tile(sheet, snap: dict, look: dict, part: dict, x: float, y: float, w: float, h: float) -> None:
    data = snap["board"][part["type"]]
    form = dashboard.TILES[part["type"]].form
    sheet.rect(x, y, w, h, look["card"], radius=12)
    sheet.text(x + 14, y + 10, sheet.fit(shape.name_of(snap["kind"], part), 14, "semibold", w - 28), 14, look["ink"], "semibold")
    top, inner = y + 36, w - 28
    if data["empty"]:
        for n, line in enumerate(sheet.wrap(data["empty"], 13, "regular", inner, 3)):
            sheet.text(x + 14, top + n * 18, line, 13, look["muted"])
        return
    if form == "figure":
        value_w = sheet.width(data["value"], 38, "bold")
        sheet.text(x + 14, top, data["value"], 38, look["ink"], "bold")
        if data.get("level"):
            _glyph(sheet, data["level"], x + 24 + value_w, top + 8, 14, look)
            sheet.text(x + 44 + value_w, top + 6, names.LEVEL_NAMES[data["level"]], 13, look["ink"], "semibold")
        for n, line in enumerate(sheet.wrap(data["sub"], 13, "regular", inner, 2)):
            sheet.text(x + 14, top + 48 + n * 17, line, 13, look["ink"])
        if data.get("levels"):
            at = x + 14
            for item in data["levels"]:
                text = f"{item['n']} {names.LEVEL_NAMES[item['level']]}"
                if at + 16 + sheet.width(text, 11) > x + w - 8:
                    break
                _glyph(sheet, item["level"], at, top + 70, 10, look)
                sheet.text(at + 13, top + 69, text, 11, look["muted"])
                at += 22 + sheet.width(text, 11)
        if data["was"]:
            sheet.text(x + 14, y + h - 22, sheet.fit(data["was"], 11, "regular", inner), 11, look["muted"])
    elif form == "line":
        _line(sheet, look, data, x + 14, top, inner, h - 46)
    elif form == "bars":
        _bars(sheet, look, data, x + 14, top, inner, h - 44)
    elif form == "list":
        for n, row in enumerate(data["rows"][: int((h - 40) // 30)]):
            at = top + n * 30
            left = x + 14
            if row["level"]:
                _glyph(sheet, row["level"], left, at + 3, 10, look)
                left += 16
            value = sheet.fit(row["value"], 12, "semibold", inner * 0.35)
            sheet.text(x + w - 14, at, value, 12, look["ink"], "semibold", anchor="r")
            room = x + w - 24 - sheet.width(value, 12, "semibold") - left
            sheet.text(left, at - 1, sheet.fit(row["title"], 12, "regular", room), 12, look["ink"])
            sheet.text(left, at + 13, sheet.fit(row["sub"], 10, "regular", room), 10, look["muted"])
    else:
        _small_map(sheet, snap, look, x + 14, top, inner, h - 46)


def _line(sheet, look: dict, data: dict, x: float, y: float, w: float, h: float) -> None:
    from datetime import date

    points = data["points"]
    high = max(20, *(p["value"] for p in points))
    plot = h - 18
    spots = [(x + 26 + i * (w - 30) / (len(points) - 1), y + plot - p["value"] / high * (plot - 6)) for i, p in enumerate(points)]
    for value in (0, high):
        at = y + plot - value / high * (plot - 6)
        sheet.line([(x + 26, at), (x + w, at)], look["line"], 1)
        sheet.text(x + 20, at - 7, naming.score_text(value), 10, look["muted"], anchor="r")
    sheet.line(spots, look["mark"], 2)
    sheet.circle(*spots[-1], 3.5, look["mark"])
    for point, anchor, at in ((points[0], "l", x + 26), (points[-1], "r", x + w)):
        sheet.text(at, y + plot + 6, naming.short_date(date.fromisoformat(point["day"])), 10, look["muted"], anchor=anchor)


def _bars(sheet, look: dict, data: dict, x: float, y: float, w: float, h: float) -> None:
    rows = data["bars"][: int(h // 27)]
    most = max([1, *(b["value"] for b in data["bars"])])
    for n, bar in enumerate(rows):
        at = y + n * 27
        text = sheet.fit(bar["text"], 11, "semibold", w * 0.55)
        sheet.text(x + w, at - 1, text, 11, look["ink"], "semibold", anchor="r")
        left = x
        if bar.get("level"):
            _glyph(sheet, bar["level"], x, at + 1, 9, look)
            left += 14
        sheet.text(left, at - 1, sheet.fit(bar["label"], 11, "regular", x + w - 10 - sheet.width(text, 11, "semibold") - left),
                   11, look["ink"])  # fmt: skip
        sheet.rect(x, at + 15, w, 5, look["line"], radius=2)
        if bar["value"]:
            sheet.rect(x, at + 15, max(5, w * bar["value"] / most), 5, look["mark"], radius=2)


def _small_map(sheet, snap: dict, look: dict, x: float, y: float, w: float, h: float) -> None:
    found = dashboard.cells(snap["heat"])
    label, gap = 82, 3
    wide, high = (w - label) / 5 - gap, (h - 18) / 5 - gap
    for row, likelihood in enumerate((5, 4, 3, 2, 1)):
        at = y + row * (high + gap)
        sheet.text(x, at + high / 2 - 7, dashboard.LIKELIHOOD[likelihood - 1], 10, look["muted"])
        for impact in range(1, 6):
            left = x + label + (impact - 1) * (wide + gap)
            n, zone = len(found.get((likelihood, impact), [])), dashboard.zone(likelihood, impact)
            step, more = look["tint"]
            fill = _mix(SEVERITY[zone], look["page"], step + more * min(n, 4) if n else 0.07)
            sheet.rect(left, at, wide, high, fill, radius=4)
            if n:
                sheet.text(left + wide / 2, at + high / 2 - 9, str(n), 13, look["ink"], "bold", anchor="c")
    sheet.text(x, y + h - 12, "Likelihood up", 10, look["muted"])
    sheet.text(x + w, y + h - 12, "Impact, negligible to severe", 10, look["muted"], anchor="r")


# --- the drawing --------------------------------------------------------------------------------------------------------


def _header(sheet, snap: dict, look: dict, line: str, left: int = 40) -> None:
    worn = snap.get("look") or {}
    sheet.text(left, 26, snap["company"], 13, look["muted"], "semibold")
    sheet.text(left, 48, sheet.fit(snap["title"], 30, "bold", WIDE - 2 * left - 240), 30, look["ink"], "bold")
    sheet.text(left, 92, sheet.fit(line, 14, "regular", WIDE - 2 * left), 14, look["muted"])
    if audience := snap.get("audience"):
        sheet.text(WIDE - left, 92, audience, 14, look["muted"], anchor="r")
    sheet.rect(left, 116, 64, 4, worn.get("accent") or look["mark"], radius=2)
    if worn.get("logo") and worn.get("logo_w") and worn.get("logo_h"):
        high = 44
        wide = min(200, high * worn["logo_w"] / worn["logo_h"])
        high = wide * worn["logo_h"] / worn["logo_w"]
        if look is THEMES["dark"]:  # a logo drawn for white paper keeps its paper
            sheet.rect(WIDE - left - wide - 8, 30, wide + 16, high + 12, "#FFFFFF", radius=8)
        sheet.image(base64.b64decode(worn["logo"]), WIDE - left - wide, 36, wide, high)


def _mix(colour: str, under: str, amount: float) -> str:
    a, b = (tuple(int(c[i : i + 2], 16) for i in (1, 3, 5)) for c in (colour, under))
    return "#" + "".join(f"{round(x * amount + y * (1 - amount)):02X}" for x, y in zip(a, b, strict=True))


def _glyph(sheet, level: str, x: float, y: float, size: float, look: dict, *, faint: bool = False, on_tint: bool = False) -> None:
    """The app's severity shapes: an eight-sided stop, a triangle, a disc and a ring. ``y`` is the top."""
    colour = SEVERITY[level]
    if faint:
        colour = _mix(colour, look["empty"], 0.45)
    elif on_tint:  # on its own colour the shape needs the other ink to show
        colour = look["ink"]
    u = size / 20
    cut = look["card"] if not on_tint else SEVERITY[level]
    if level == "critical":
        sheet.polygon([(x + a * u, y + b * u) for a, b in ((7, 2), (13, 2), (18, 7), (18, 13), (13, 18), (7, 18), (2, 13), (2, 7))], colour)
    elif level == "high":
        sheet.polygon([(x + 10 * u, y + 2 * u), (x + 19 * u, y + 18 * u), (x + u, y + 18 * u)], colour)
    elif level == "medium":
        sheet.circle(x + 10 * u, y + 10 * u, 8 * u, colour)
        if not faint:
            sheet.rect(x + 6 * u, y + 9 * u, 8 * u, 2.4 * u, cut)
    else:
        sheet.circle(x + 10 * u, y + 10 * u, 8 * u, colour)
        sheet.circle(x + 10 * u, y + 10 * u, 5 * u, look["empty"] if faint else cut)


class _Sheet:
    """What the layouts draw on. ``y`` of a text is the top of its line."""

    def __init__(self) -> None:
        fonts.characters()

    def fit(self, text: str, size: float, weight: str, room: float) -> str:
        text = self.clean(text)
        if self.width(text, size, weight) <= room:
            return text
        while text and self.width(text + "…", size, weight) > room:
            text = text[:-1]
        return text.rstrip(" ,·") + "…" if text else ""

    def wrap(self, text: str, size: float, weight: str, room: float, most: int) -> list[str]:
        lines, words = [], self.clean(text).split()
        while words and len(lines) < most:
            line = words.pop(0)
            while words and self.width(f"{line} {words[0]}", size, weight) <= room:
                line += " " + words.pop(0)
            if words and len(lines) == most - 1:
                line = f"{line} {' '.join(words)}"
                words = []
            lines.append(self.fit(line, size, weight, room))
        return lines

    def clean(self, text: str) -> str:
        return fonts.clean(text)


_WEIGHTS = {"regular": fonts.REGULAR, "semibold": fonts.SEMIBOLD, "bold": fonts.BOLD}


class _Png(_Sheet):
    def __init__(self, height: float, page: str, snap: dict) -> None:
        from PIL import Image, ImageDraw

        super().__init__()
        self.image_ = Image.new("RGB", (WIDE * SCALE, int(height * SCALE)), page)
        self.pen = ImageDraw.Draw(self.image_)
        self.faces: dict = {}

    def face(self, size: float, weight: str):
        from PIL import ImageFont

        if (size, weight) not in self.faces:
            path = Path(fonts.__file__).parent / "fonts" / fonts._FILES[_WEIGHTS[weight]]
            self.faces[size, weight] = ImageFont.truetype(str(path), round(size * SCALE))
        return self.faces[size, weight]

    def clean(self, text: str) -> str:
        # The picture has one font; a script it lacks is not drawn as empty boxes.
        return re.sub(fonts._CJK, "—", fonts.clean(text))

    def width(self, text: str, size: float, weight: str = "regular") -> float:
        return self.face(size, weight).getlength(self.clean(text)) / SCALE

    def text(self, x, y, text, size, colour, weight="regular", anchor="l") -> None:
        text = self.clean(text)
        x -= {"l": 0, "c": self.width(text, size, weight) / 2, "r": self.width(text, size, weight)}[anchor]
        self.pen.text((x * SCALE, y * SCALE), text, font=self.face(size, weight), fill=colour)

    def rect(self, x, y, w, h, colour, radius=0) -> None:
        self.pen.rounded_rectangle([x * SCALE, y * SCALE, (x + w) * SCALE - 1, (y + h) * SCALE - 1], radius * SCALE, fill=colour)

    def circle(self, x, y, r, colour) -> None:
        self.pen.ellipse([(x - r) * SCALE, (y - r) * SCALE, (x + r) * SCALE, (y + r) * SCALE], fill=colour)

    def polygon(self, points, colour) -> None:
        self.pen.polygon([(x * SCALE, y * SCALE) for x, y in points], fill=colour)

    def line(self, points, colour, width) -> None:
        self.pen.line([(x * SCALE, y * SCALE) for x, y in points], fill=colour, width=round(width * SCALE), joint="curve")

    def image(self, data: bytes, x, y, w, h) -> None:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as logo:
            small = logo.convert("RGBA").resize((max(1, round(w * SCALE)), max(1, round(h * SCALE))), Image.LANCZOS)
        self.image_.paste(small, (round(x * SCALE), round(y * SCALE)), small)

    def done(self) -> bytes:
        out = io.BytesIO()
        self.image_.save(out, "PNG", optimize=True)
        return out.getvalue()


class _Pdf(_Sheet):
    """The same units as the picture, on a page as wide as A4 turned on its side."""

    K = 842 / WIDE

    def __init__(self, height: float, page: str, snap: dict) -> None:
        from reportlab.pdfgen import canvas

        super().__init__()
        self.out, self.height, self.page = io.BytesIO(), height, page
        self.pen = canvas.Canvas(self.out, pagesize=(WIDE * self.K, height * self.K), invariant=True)
        self.pen.setTitle(snap["title"])
        self.pen.setAuthor(snap.get("prepared_by") or snap["company"])
        self._start()

    def _start(self) -> None:
        self.rect(0, 0, WIDE, self.height, self.page)

    def turn(self) -> None:
        self.pen.showPage()
        self._start()

    def width(self, text: str, size: float, weight: str = "regular") -> float:
        return fonts.width(text, _WEIGHTS[weight], size)

    def text(self, x, y, text, size, colour, weight="regular", anchor="l") -> None:
        text = self.clean(text)
        x -= {"l": 0, "c": self.width(text, size, weight) / 2, "r": self.width(text, size, weight)}[anchor]
        self.pen.setFillColor(colour)
        baseline = (self.height - y - size * 0.97) * self.K
        for run in re.split(f"({fonts._CJK.pattern})", text):
            if not run:
                continue
            face = fonts._cjk_font("STSong-Light") if fonts._CJK.fullmatch(run) else _WEIGHTS[weight]
            self.pen.setFont(face, size * self.K)
            self.pen.drawString(x * self.K, baseline, run)
            x += self.width(run, size, weight)

    def rect(self, x, y, w, h, colour, radius=0) -> None:
        self.pen.setFillColor(colour)
        args = (x * self.K, (self.height - y - h) * self.K, w * self.K, h * self.K)
        if radius:
            self.pen.roundRect(*args, min(radius, w / 2, h / 2) * self.K, stroke=0, fill=1)
        else:
            self.pen.rect(*args, stroke=0, fill=1)

    def circle(self, x, y, r, colour) -> None:
        self.pen.setFillColor(colour)
        self.pen.circle(x * self.K, (self.height - y) * self.K, r * self.K, stroke=0, fill=1)

    def _path(self, points):
        path = self.pen.beginPath()
        path.moveTo(points[0][0] * self.K, (self.height - points[0][1]) * self.K)
        for x, y in points[1:]:
            path.lineTo(x * self.K, (self.height - y) * self.K)
        return path

    def polygon(self, points, colour) -> None:
        self.pen.setFillColor(colour)
        path = self._path(points)
        path.close()
        self.pen.drawPath(path, stroke=0, fill=1)

    def line(self, points, colour, width) -> None:
        self.pen.setStrokeColor(colour)
        self.pen.setLineWidth(width * self.K)
        self.pen.setLineJoin(1)
        self.pen.drawPath(self._path(points), stroke=1, fill=0)

    def image(self, data: bytes, x, y, w, h) -> None:
        from reportlab.lib.utils import ImageReader

        self.pen.drawImage(ImageReader(io.BytesIO(data)), x * self.K, (self.height - y - h) * self.K, w * self.K, h * self.K,
                           mask="auto")  # fmt: skip

    def done(self) -> bytes:
        self.pen.showPage()
        self.pen.save()
        return self.out.getvalue()
