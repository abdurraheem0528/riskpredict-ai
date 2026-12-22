"""The company's look on documents: a logo, one accent colour and the name to print.

One row for the workspace (``biz.agent_looks``). A version of a document keeps a copy of the look it was made with,
logo included, so it stays as it was and a copy shared in a channel needs nothing else. An uploaded picture is never
kept as sent: it is decoded and written again as a small PNG.
"""

from __future__ import annotations

import base64
import binascii
import io
import re

from api.core import serialize as ser
from api.core.errors import invalid

MAX_UPLOAD = 512 * 1024  # bytes of the file a person picks
MAX_SIDE = 6000  # pixels: a picture larger than this is not decoded
MAX_KEPT = 90 * 1024  # bytes of the PNG kept, as every version carries it
BOX = (600, 220)  # pixels: enough for print at the size a logo is drawn
PLATE = (29, 29, 31)  # behind a logo drawn in white, which the white page would hide
CONTRAST = 4.5  # against white, as text needs (WCAG AA)


def current(conn, workspace_id) -> dict | None:
    """``{name, accent, logo, logo_w, logo_h}`` as a snapshot keeps it, or None."""
    row = conn.execute("SELECT name, accent, logo, logo_w, logo_h FROM biz.agent_looks WHERE workspace_id = %s",
                       (workspace_id,)).fetchone()  # fmt: skip
    if row is None or not (row["name"] or row["accent"] or row["logo"]):
        return None
    logo = base64.b64encode(bytes(row["logo"])).decode() if row["logo"] else None
    return {"name": row["name"], "accent": row["accent"], "logo": logo, "logo_w": row["logo_w"], "logo_h": row["logo_h"]}


def apply(snap: dict, look: dict | None) -> dict:
    """Gives a snapshot this look: the name to print, and what the renderers draw."""
    snap.pop("look", None)
    if look:
        snap["look"] = look
    if "workspace" in snap or (look and look.get("name")):
        snap.setdefault("workspace", snap.get("company"))
        snap["company"] = (look or {}).get("name") or snap["workspace"]
    return snap


def same(snap: dict, look: dict | None) -> bool:
    """Whether a snapshot already wears ``look``."""
    return (snap.get("look") or None) == (look or None)


def as_json(conn, workspace_id, *, can_edit: bool) -> dict:
    """``AgentLook``."""
    look = current(conn, workspace_id) or {}
    ws = conn.execute("SELECT name FROM biz.workspaces WHERE id = %s", (workspace_id,)).fetchone()
    row = conn.execute("SELECT updated_at FROM biz.agent_looks WHERE workspace_id = %s", (workspace_id,)).fetchone()
    return {
        "name": look.get("name"), "accent": look.get("accent"), "company": look.get("name") or ws["name"],
        "logo": f"data:image/png;base64,{look['logo']}" if look.get("logo") else None,
        "can_edit": can_edit, "updated_at": ser.ts(row["updated_at"]) if row and look else None,
    }  # fmt: skip


_KEEP = object()


def save(conn, who, *, name=_KEEP, accent=_KEEP, logo=_KEEP) -> None:
    """Sets what is given; ``None`` removes it. ``logo`` is the result of ``picture``. The caller checks the role."""
    was = conn.execute("SELECT name, accent, logo, logo_w, logo_h FROM biz.agent_looks WHERE workspace_id = %s FOR UPDATE",
                       (who.workspace_id,)).fetchone() or {}  # fmt: skip
    name = was.get("name") if name is _KEEP else (" ".join((name or "").split())[:80] or None)
    accent = was.get("accent") if accent is _KEEP else (colour(accent) if accent else None)
    if logo is _KEEP:
        png, w, h = was.get("logo"), was.get("logo_w"), was.get("logo_h")
    else:
        png, w, h = logo if logo else (None, None, None)
    conn.execute(
        "INSERT INTO biz.agent_looks (workspace_id, name, accent, logo, logo_w, logo_h, updated_by) VALUES (%s, %s, %s, %s, %s, %s, %s)"
        " ON CONFLICT (workspace_id) DO UPDATE SET name = excluded.name, accent = excluded.accent, logo = excluded.logo,"
        " logo_w = excluded.logo_w, logo_h = excluded.logo_h, updated_by = excluded.updated_by, updated_at = now()",
        (who.workspace_id, name, accent, png, w, h, who.user_id),
    )


def remove(conn, who) -> None:
    conn.execute("DELETE FROM biz.agent_looks WHERE workspace_id = %s", (who.workspace_id,))


# --- the colour ----------------------------------------------------------------------------------------------


def _contrast(rgb: tuple[int, int, int]) -> float:
    """Against white."""
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (v / 255 for v in rgb)]
    return 1.05 / (0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] + 0.05)


def colour(text: str) -> str:
    """"1b7f4d" -> "#1B7F4D". A colour too pale to read on white is refused, with a darker one of the same hue."""
    found = re.fullmatch(r"\s*#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\s*", str(text or ""))
    if not found:
        raise invalid([{"field": "/accent", "message": "Write the colour as a hex code, such as #1B7F4D."}])
    digits = found[1] if len(found[1]) == 6 else "".join(c * 2 for c in found[1])
    rgb = tuple(int(digits[i : i + 2], 16) for i in (0, 2, 4))
    if _contrast(rgb) < CONTRAST:
        darker = rgb
        while _contrast(darker) < CONTRAST:
            darker = tuple(int(v * 0.95) for v in darker)
        suggestion = "#" + "".join(f"{v:02X}" for v in darker)
        raise invalid([{"field": "/accent", "message": f"#{digits.upper()} is too pale to read on a white page. "
                        f"A darker shade of it is {suggestion}."}])  # fmt: skip
    return "#" + digits.upper()


# --- the logo ------------------------------------------------------------------------------------------------


def _refused(message: str):
    return invalid([{"field": "/logo", "message": message}])


def picture(encoded: str) -> tuple[bytes, int, int]:
    """A PNG or JPEG sent as base64, written again as a PNG that looks right on a white page: ``(png, width, height)``."""
    text = str(encoded or "")
    if text.startswith("data:"):
        text = text.partition(",")[2]
    if len(text) > MAX_UPLOAD * 4 // 3 + 8:
        raise _refused("The logo is larger than 512 kB. Save it smaller and try again.")
    try:
        data = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        raise _refused("That file could not be read. Choose a PNG or JPEG picture.") from None
    if len(data) > MAX_UPLOAD:
        raise _refused("The logo is larger than 512 kB. Save it smaller and try again.")
    return _again(data)


def _again(data: bytes) -> tuple[bytes, int, int]:
    from PIL import Image, ImageOps

    try:
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG")) as opened:
            if max(opened.size) > MAX_SIDE or opened.size[0] * opened.size[1] > 16_000_000:
                raise _refused("That picture is very large. Save it at most 6000 pixels wide.")
            opened.load()
            image = ImageOps.exif_transpose(opened).convert("RGBA")
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise _refused("That file could not be read. Choose a PNG or JPEG picture.") from None
    seen = image.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    if seen is None:
        raise _refused("That picture is completely transparent.")
    image = image.crop(seen)  # a logo with a wide empty margin would be drawn tiny
    image.thumbnail(BOX, Image.LANCZOS)
    if _made_for_dark(image):
        pad = max(8, image.height // 5)
        plate = Image.new("RGBA", (image.width + 2 * pad, image.height + 2 * pad), (*PLATE, 255))
        plate.alpha_composite(image, (pad, pad))
        image = plate
    while True:
        png = _png(image)
        if len(png) > MAX_KEPT:
            png = _png(image.quantize(255, method=Image.Quantize.FASTOCTREE))
        if len(png) <= MAX_KEPT or image.width <= 80:
            return png, image.width, image.height
        image = image.resize((int(image.width * 0.8), max(1, int(image.height * 0.8))), Image.LANCZOS)


def _made_for_dark(image) -> bool:
    """A logo in white on transparency: it needs something dark behind it."""
    small = image.copy()
    small.thumbnail((96, 96))
    pixels = small.load()
    seen = [pixels[x, y] for x in range(small.width) for y in range(small.height)]
    ink = [p for p in seen if p[3] > 128]
    if not ink or len(ink) > len(seen) * 0.9:
        return False
    return sum(1 for r, g, b, _ in ink if r > 215 and g > 215 and b > 215) > len(ink) * 0.85


def _png(image) -> bytes:
    out = io.BytesIO()
    image.save(out, "PNG", optimize=True)
    return out.getvalue()
