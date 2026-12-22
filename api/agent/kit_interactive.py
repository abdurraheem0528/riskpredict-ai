"""The Agent's tools for what is looked at and used rather than read: the heat map, a dashboard and an email to a
supplier (``dashboard.py``, ``emails.py``).

All three are the person's own documents, so they are made at once and any change can be undone. The model writes an
email's words; every number in them must have a source, no other supplier may be named, and an address is used only when
the person gave it. **Nothing here sends anything.**
"""

from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import BeforeValidator, Field

from api.agent import dashboard, emails, naming
from api.agent.toolbase import Args, Asking, Kit, Lower, Name, Title, Tool, ToolError, pick, schema, sourced
from api.core import serialize as ser

Many = BeforeValidator(lambda v: [v] if isinstance(v, str) else v)
TileName = Literal["d_levels", "d_highest", "d_exposed", "d_spend", "d_overdue", "d_quiet", "d_history", "d_kinds", "d_countries",
                   "d_compare", "d_top", "d_deliveries", "d_changes", "d_team", "d_reports", "d_map"]  # fmt: skip


def _made(doc: dict, more: str = "") -> dict:
    from api.agent.tools import KIND_WORDS

    return {"done": f"**{doc['title']}** is ready: {doc['summary']}. It is in Documents.{more}", "title": doc["title"],
            "kind": KIND_WORDS[doc["kind"]], "from_todays_data": doc["summary"]}  # fmt: skip


class HeatMap(Args):
    kinds: Annotated[list[Name], Many, Field(max_length=9)] | None = None
    country: str | None = Field(default=None, max_length=80)
    title: Title | None = None


def make_heatmap(ctx, args: HeatMap, asked: Asking) -> tuple[dict, dict]:
    from api.agent import documents

    with ctx.tx() as conn:
        about = dashboard.about_of(conn, args.kinds, args.country)
        said = dashboard.narrowed_words(about)
        doc = documents.create(conn, ctx, "risk_heatmap", title=args.title or (f"Risk heat map: {said}" if said else None),
                               origin="chat", timezone=asked.timezone, about=about)  # fmt: skip
        _, data = documents.load(conn, doc["id"])
    points = dashboard.narrowed(data["heat"], (about or {}).get("categories"), (about or {}).get("country"))
    cells = sorted(dashboard.cells(points).items(), key=lambda kv: (-kv[0][0] * kv[0][1], -len(kv[1])))
    result = _made(doc, " It shows today's data each time it is opened, and downloads as a PNG picture or a PDF.")
    result["cells"] = [{"likelihood": dashboard.LIKELIHOOD[l - 1], "impact": dashboard.IMPACT[i - 1], "risks": len(inside),
                        "names": [p["name"] for p in inside[:3]]} for (l, i), inside in cells[:6]]  # fmt: skip
    return result, {"kind": "document", "document": doc}


class MakeDashboard(Args):
    title: Title | None = None
    audience: str | None = Field(default=None, max_length=80)
    tiles: Annotated[list[Annotated[TileName, Lower]], Many, Field(max_length=16)] | None = None


def make_dashboard(ctx, args: MakeDashboard, asked: Asking) -> tuple[dict, dict]:
    from api.agent import documents

    with ctx.tx() as conn:
        data = documents.prepare(conn, ctx, "dashboard", title=args.title, timezone=asked.timezone)
        chosen = args.tiles or dashboard.pick(f"{args.title or ''} {args.audience or ''}", getattr(ctx, "portal_role", None))
        data["shape"] = dashboard.parts_for(chosen)
        doc = documents.store(conn, ctx, data, origin="chat")
    result = _made(doc, " It shows today's data each time it is opened.")
    result["tiles"] = [dashboard.TILES[t].name for t in dict.fromkeys(chosen)]
    result["nothing_to_show"] = [f"{dashboard.TILES[t].name}: {why}" for t in dict.fromkeys(chosen) if (why := data["board"][t].get("empty"))]
    return result, {"kind": "document", "document": doc}


class DraftEmail(Args):
    supplier: Name
    purpose: Annotated[Literal["delivery", "event", "certificate", "second_plant", "change", "other"], Lower] = "other"
    subject: str = Field(min_length=1, max_length=emails.SUBJECT_CHARS)
    body: str = Field(min_length=1, max_length=emails.BODY_CHARS)
    language: str = Field(default="English", max_length=40)
    to: str | None = Field(default=None, max_length=emails.ADDRESS_CHARS)
    rewrite: bool = False


def draft_email(ctx, args: DraftEmail, asked: Asking) -> tuple[dict, dict]:
    from api.agent import documents

    if args.to and args.to.casefold() not in asked.said.casefold():
        raise ToolError("leave out the address: the person did not give it. The one on file is filled in by itself")
    with ctx.tx() as conn:
        rows = conn.execute("SELECT id, name FROM biz.entities WHERE kind = 'supplier' ORDER BY name, id LIMIT 2000").fetchall()
        row = pick("supplier", args.supplier, rows, lambda r: r["name"])
    words = f"{args.subject}\n{args.body}"
    if re.search(r"\[[^\]\n]{2,40}\]", args.body):
        raise ToolError(f"no gaps in brackets: sign it as {_name(ctx)}, and leave out what you do not know")
    sourced(asked, words, "email")
    _only_them(words, row, rows, asked)
    about = {"supplier_id": str(row["id"]), "purpose": args.purpose, "language": args.language, "subject": args.subject,
             "body": args.body, **({"to": args.to} if args.to else {})}  # fmt: skip
    with ctx.tx() as conn:
        last = _last_draft(conn, str(row["id"])) if args.rewrite else None
        if last:
            doc = documents.edit_about(conn, ctx, last, emails.KIND, {k: v for k, v in about.items() if k != "supplier_id"})
        else:
            doc = documents.create(conn, ctx, emails.KIND, origin="chat", timezone=asked.timezone, about=about)
        _, data = documents.load(conn, doc["id"])
    email = data["email"]
    result = {"done": f"The email to {email['to_name']} is ready to check and send yourself. Nothing was sent.", "title": doc["title"],
              "kind": "supplier email", "to": email["to"] or f"No address on file for {email['to_name']}", "where": "Documents"}  # fmt: skip
    return result, {"kind": "document", "document": doc, **({"change": "Rewrote the email"} if last else {})}


def _name(ctx) -> str:
    with ctx.tx() as conn:
        row = conn.execute("SELECT coalesce(nullif(btrim(u.display_name), ''), u.email) AS name, w.name AS company FROM biz.users u,"
                           " biz.workspaces w WHERE u.id = %s AND w.id = %s", (ctx.user_id, ctx.workspace_id)).fetchone()  # fmt: skip
    return f"{row['name']}, {row['company']}"


def _only_them(words: str, row: dict, rows: list[dict], asked: Asking) -> None:
    """A supplier must not read who the others are, unless the person said to name them."""
    text, said = words.casefold(), asked.said.casefold()
    for other in rows:
        name = other["name"].casefold()
        if other["id"] != row["id"] and len(name) > 3 and name not in row["name"].casefold() and name not in said and re.search(
            rf"(?<!\w){re.escape(name)}(?!\w)", text
        ):
            raise ToolError(f"do not name another supplier ({other['name']}) in an email to {row['name']}. Write it without")


def _last_draft(conn, supplier_id: str):
    row = conn.execute(
        "SELECT d.id FROM biz.agent_documents d JOIN biz.agent_document_versions v ON v.document_id = d.id AND v.version = d.version"
        " WHERE d.kind = %s AND v.snapshot -> 'about' ->> 'supplier_id' = %s ORDER BY d.updated_at DESC LIMIT 1", (emails.KIND, supplier_id),
    ).fetchone()  # fmt: skip
    return row["id"] if row else None


KIT = Kit(
    tools=(
        Tool(HeatMap, make_heatmap,
             schema("make_heatmap", "The risk heat map (likelihood by impact) as something to look at, choose cells in and "
                    "download as a picture. All open risks, or some kinds or one country.",
                    kinds={"type": "array", "items": {"type": "string", "enum": [naming.category_label(c) for c in ser.CATEGORIES]}},
                    country="only if they named one", title="only if the person named it"),
             "Drawing the heat map", acts=True),
        Tool(MakeDashboard, make_dashboard,
             schema("make_dashboard", "A dashboard of tiles that shows today's data whenever it is opened. Leave tiles out to use "
                    "the ones that fit the audience. To change one that exists use edit_document (add, remove, move, size).",
                    title="only if the person named it", audience="who they said it is for, e.g. 'the board'",
                    tiles={"type": "array", "items": {"type": "string", "enum": list(dashboard.TILES)},
                           "description": "only if they named what to show: " + "; ".join(f"{k} {t.name}" for k, t in dashboard.TILES.items())}),
             "Building the dashboard", acts=True),
        Tool(DraftEmail, draft_email,
             schema("draft_email", "Write an email to one supplier for the person to check and send from their own mail app. The app "
                    "never sends it. One call for each supplier, at most five.", ("supplier", "subject", "body"),
                    supplier="its name", purpose={"type": "string", "enum": list(emails.PURPOSES)}, subject="short",
                    body="the whole email, with greeting and the person's name at the end; short and polite",
                    language="the language asked for; default English", to="only an address the person typed",
                    rewrite={"type": "boolean", "description": "true to change the last draft to them (shorter, firmer, another language)"}),
             "Writing the email", acts=True,
             wants=re.compile(r"\b(e-?mails?|mail|write|draft|message|letter|ask|tell|contact|shorter|longer|firmer|softer|rewrite|"
                              r"in \w+)\b", re.I)),
    ),
    instructions=(
        "- A heat map, matrix or picture of the risks is make_heatmap; a dashboard is make_dashboard; an email or message to a "
        "supplier is draft_email. Do not write an email out in the chat: the card shows it.\n"
        "- An email to a supplier holds only what they may know: never a risk score, another supplier's name, the spend or what "
        "the company thinks of them. Look up the facts first (delivery date, what they make).\n"
        "- Never say or suggest that an email was sent. They send it from their own mail app."
    ),
)
