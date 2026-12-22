"""Documents: making one to a shape, changing one by asking, templates and the company's look.

A person names a part as they see it, by number ("slide four") or by what it is ("the recommendations"). Those
names are turned into part ids once, against the document as it is, so every change in one request means what it
meant when they said it. The changes then make one new version, which "undo that" takes back.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import Field

from api.agent import shape
from api.agent.toolbase import Args, Asking, Kit, Tool, ToolError, proposal, schema, sourced, words_of
from api.context import ROLE_RANK

PartType = Literal["cover", "stand", "top_risks", "map", "suppliers", "compare", "spend", "reaches", "actions", "tasks",
                   "changes", "whatifs", "scenarios", "gaps", "compliance_tasks", "regulations", "evidence", "about"]  # fmt: skip
ADDABLE = [t for t, info in shape.TYPES.items() if info.add and t != "text"]

# --- making one to a shape -------------------------------------------------------------------------------------------

# Where a part that was asked for goes: after the last of these that the document has.
AFTER = {"stand": ("cover",), "top_risks": ("stand",), "map": ("top_risks",), "spend": ("map", "top_risks"),
         "suppliers": ("spend", "map", "top_risks"), "compare": ("suppliers", "spend"), "actions": ("compare", "suppliers"),
         "tasks": ("actions",), "whatifs": ("tasks", "actions"), "changes": ("whatifs", "tasks", "actions")}  # fmt: skip
MORE = ("spend", "compare", "tasks", "whatifs", "changes", "map", "suppliers", "actions", "top_risks")
LESS = ("map", "changes", "whatifs", "tasks", "evidence", "about", "compare", "spend", "suppliers", "actions", "top_risks")


def _total(data: dict) -> int:
    from api.agent import render

    return max((last for _, last, _ in render.layout(data).values()), default=0)


def _with(data: dict, changes: list[dict]) -> dict | None:
    result = shape.apply(data, changes)
    return data | {"shape": result.shape} if result.done else None


def _add(data: dict, kind_of_part: str) -> dict | None:
    have = {p["type"]: p["id"] for p in shape.listed(data) if not p.get("off")}
    if kind_of_part in have:
        return None
    after = next((have[t] for t in AFTER.get(kind_of_part, ()) if t in have), None)
    return _with(data, [{"do": "add", "add": kind_of_part, **({"after": after} if after else {})}])


def plan(data: dict, wanted: list[str], slides: int | None) -> tuple[dict, list[str]]:
    """The snapshot with the parts asked for and, for a deck, as near ``slides`` slides as there is something to say,
    and what to tell the person. It lays files out: call it with no transaction open."""
    said = []
    for kind_of_part in wanted:
        if (added := _add(data, kind_of_part)) is not None:
            data = added
        elif not any(p["type"] == kind_of_part and not p.get("off") for p in shape.listed(data)):
            info = shape.TYPES[kind_of_part]
            said.append(f"{info.name} is not in it: {info.needs or 'this kind of document has no such part'}.")
    if not slides:
        return data, said
    if shape.medium(data["kind"]) != "deck":
        return data, said + ["Only a presentation is counted in slides."]
    total = _total(data)
    for kind_of_part in MORE:
        if total >= slides:
            break
        if (added := _add(data, kind_of_part)) is not None and total < (n := _total(added)) <= slides:
            data, total = added, n
    for kind_of_part, do in (("evidence", "fuller"), ("top_risks", "rows")):
        part = next((p for p in shape.listed(data) if p["type"] == kind_of_part and not p.get("off")), None)
        for rows in (10, 15, 20, 30) if part and total < slides else ():
            change = {"do": do, "part": part["id"], **({"rows": rows} if do == "rows" else {})}
            if (more := _with(data, [change])) is not None and total < (n := _total(more)) <= slides:
                data, total = more, n
    keep = {"cover", "stand", *wanted}
    for kind_of_part in LESS:
        if total <= slides:
            break
        part = next((p for p in shape.listed(data) if p["type"] == kind_of_part and not p.get("off")), None)
        if part is None:
            continue
        for do in ("shorter", "remove"):
            if total <= slides or do == "remove" and kind_of_part in keep:
                continue
            if (less := _with(data, [{"do": do, "part": part["id"]}])) is not None and _total(less) < total:
                data, total = less, _total(less)
    if total < slides:
        said.append(f"It has {total} slides, not {slides}: that is all there is to show without empty or repeated slides.")
    elif total > slides:
        said.append(f"It has {total} slides, not {slides}: fewer would leave out what was asked for.")
    return data, said


def compose(ctx, args, asked: Asking, note: str, about=None) -> tuple[dict, list[str]]:
    """A new document for ``make_document``: ``(AgentDocument, what to tell the person)``."""
    from api.agent import documents, templates

    with ctx.tx() as conn:
        if args.template:
            fits = templates.by_name(conn, ctx, args.template)
            if len(fits) != 1:
                names = "; ".join(t["name"] for t in (fits or templates.listing(conn, ctx))[:8])
                raise ToolError(f"{'more than one template fits' if fits else 'there is no such template'}. Ask which: {names}")
            data = templates.prepare(conn, ctx, fits[0]["id"], title=args.title, timezone=asked.timezone)
            if note:
                data["note"] = note
        else:
            data = documents.prepare(conn, ctx, args.kind, title=args.title, note=note, timezone=asked.timezone,
                                     about=about(conn, args.kind) if about else None)
    if args.audience and words_of(args.audience) <= words_of(asked.said):
        who = re.sub(r"^(for )?(the |our )?", "", args.audience.strip(), flags=re.I)
        data["audience"] = f"For the {who}"
    data, said = plan(data, list(args.parts or []), args.slides)
    if args.branding and not data.get("look"):
        said.append("No company look is set yet, so it is plain. An admin can set it in Documents under Company look, "
                    "or by asking, for example “use our green #1B7F4D”.")  # fmt: skip
    with ctx.tx() as conn:
        return documents.store(conn, ctx, data, origin="chat"), said


# --- changing one ----------------------------------------------------------------------------------------------------

ORDINALS = ("first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh",
            "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth")  # fmt: skip
NUMBERS = ("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
           "thirteen", "fourteen", "fifteen", "sixteen")  # fmt: skip
# What people call a part, when it is not its name or heading.
CALLED = {
    "actions": r"recommend\w*|action\w*|next steps?|steps?|what to do|mitigations?",
    "compare": r"compar\w*|side by side",
    "spend": r"(financial )?exposure|spend\w*|money",
    "top_risks": r"(top |biggest |key )?risks?",
    "stand": r"(executive )?summary|overview|where (we|you) stand",
    "evidence": r"evidence|reports?",
    "about": r"sources?( and method)?|method\w*|about",
    "map": r"heat ?map|matrix|likelihood( and impact)?",
    "suppliers": r"(affected )?suppliers?",
    "tasks": r"(what is )?under ?way|tasks?",
    "changes": r"(what )?changed|changes",
    "whatifs": r"what.?ifs?|scenarios?",
    "cover": r"cover|title (slide|page)",
    # The tiles of a dashboard.
    "d_map": r"heat ?map|matrix|map",
    "d_reports": r"(latest )?(news|reports?)",
    "d_history": r"score( over time)?|trend|history",
    "d_deliveries": r"(next |coming )?deliver(y|ies)",
    "d_countries": r"(spend by )?countr(y|ies)|spend",
    "d_top": r"(top |biggest )?risks?",
    "d_team": r"(team )?tasks?",
    "d_changes": r"(what )?changed|changes",
    "d_compare": r"compar\w*|side by side|suppliers? side by side",
    "d_quiet": r"(quiet )?sources?|sources? that went quiet",
    "d_overdue": r"overdue( tasks?)?|late tasks?",
    "d_kinds": r"(risks? by )?kinds?|categor(y|ies)",
}
FILLER = re.compile(r"^(the |a |an |our |my )+|\b(slide|page|section|sheet|part|chart|table|tile)s?\b|\bnumber\b", re.I)


def find_part(ref: str, parts: list[dict]) -> dict:
    """The one of ``parts`` (``AgentPart``) a person means by ``ref``. Otherwise an error that says what there is."""
    text = " ".join(str(ref).casefold().split())
    bare = " ".join(FILLER.sub(" ", text).split())
    listing = "; ".join(f"{p['number'] or '-'}. {p['name']}" for p in parts)
    number = None
    if found := re.fullmatch(r"(\d+)(st|nd|rd|th)?", bare):
        number = int(found[1])
    elif bare in ORDINALS or bare in NUMBERS:
        number = (ORDINALS if bare in ORDINALS else NUMBERS).index(bare) + 1
    elif bare == "last":
        number = max((p["last"] or 0 for p in parts), default=0)
    if number is not None:
        hits = [p for p in parts if p["number"] and p["number"] <= number <= p["last"]]
        if hits:
            return hits[0]
        raise ToolError(f"there is no number {number}. There are: {listing}")
    hits = [p for p in parts if bare and bare in (p["name"].casefold(), (p["heading"] or "").casefold().rstrip("."))]
    hits = hits or [p for p in parts if p["id"] == text]
    hits = hits or [p for p in parts if p["type"] in CALLED and re.fullmatch(CALLED[p["type"]], bare)]
    wanted = words_of(bare)
    hits = hits or [p for p in parts if wanted and wanted <= words_of(f"{p['name']} {p['heading'] or ''}")]
    if len(hits) == 1:
        return hits[0]
    raise ToolError(f"“{ref}” {'fits more than one part; ask which' if hits else 'is not a part of it'}. There are: {listing}")


class Change(Args):
    do: Literal["remove", "put_back", "move", "rename", "rows", "shorter", "fuller", "add", "add_text", "set_text",
                "title", "note", "apply_look", "update", "undo", "size"]  # fmt: skip
    part: str | int | None = None
    to: int | None = Field(default=None, ge=1, le=100)
    add: str | None = Field(default=None, max_length=30)
    title: str | None = Field(default=None, max_length=1000)
    text: str | None = Field(default=None, max_length=4000)
    rows: int | None = Field(default=None, ge=1, le=500)
    size: Literal["small", "wide", "tall"] | None = None


class EditDocument(Args):
    document: str | None = Field(default=None, max_length=200)
    changes: Annotated[list[Change], Field(min_length=1, max_length=20)]


ASKS_TO_WRITE = re.compile(r"\b(write|draft|add|say|saying|note|paragraph|text|words?|explain|summar\w+|slide|section)\b", re.I)


def _own_words(c: Change, asked: Asking) -> None:
    """Words that go into a document are the person's, or ones they asked to have written; numbers have a source."""
    for text, where in ((c.text, "text"), (c.title, "heading")):
        if not text:
            continue
        given = words_of(text)
        if len(given & words_of(asked.said)) < 0.6 * len(given) and not ASKS_TO_WRITE.search(asked.said):
            raise ToolError("only words the person gave, or asked you to write, go into a document")
        sourced(asked, text, where)


def _resolve(c: Change, parts: list[dict], asked: Asking) -> dict:
    """One change as ``documents.change`` takes it."""
    _own_words(c, asked)
    here = [p for p in parts if not p["removed"]]
    out = {"do": {"put_back": "restore", "add_text": "add", "apply_look": "look"}.get(c.do, c.do)}
    out |= {k: v for k, v in (("title", c.title), ("text", c.text), ("rows", c.rows), ("size", c.size)) if v is not None}
    if c.do == "add_text":
        out["add"] = "text"
    elif c.do == "add":
        out["add"] = c.add if c.add in ADDABLE else find_part_type(c.add or str(c.part or ""))
    if c.do in ("add", "add_text"):
        if c.part is not None and c.add:  # "add it after slide 3"
            out["after"] = find_part(str(c.part), here)["id"]
    elif c.do not in ("title", "note", "apply_look", "update"):
        if c.part is None:
            raise ToolError(f"say which part to {c.do.replace('_', ' ')}")
        found = find_part(str(c.part), [p for p in parts if p["removed"]] if c.do == "put_back" else here)
        out["part"] = found["id"]
        if c.do == "move" and c.to:
            upto = c.to + (bool(found["number"]) and found["number"] < c.to)  # moving down: past the one that is there now
            out["to"] = 1 + sum(1 for p in here if p is not found and p["number"] and p["number"] < upto)
    if c.do in ("note",) and c.text and not c.title:
        out["title"] = out.pop("text")
    return out


def find_part_type(said: str) -> str:
    bare = " ".join(FILLER.sub(" ", said.casefold()).split())
    for kind_of_part, pattern in CALLED.items():
        if kind_of_part in ADDABLE and (re.fullmatch(pattern, bare) or bare == shape.TYPES[kind_of_part].name.casefold()):
            return kind_of_part
    raise ToolError("there is no such part to add. There are: " + "; ".join(f"{t} ({shape.TYPES[t].name})" for t in ADDABLE))


def outline(parts: list[dict]) -> list[str]:
    return [f"{p['number'] if p['number'] == p['last'] else str(p['number']) + '-' + str(p['last'])}. {p['name']}"
            for p in parts if not p["removed"] and p["number"]]  # fmt: skip


def _latest(conn, ref: str | None) -> dict:
    """The document named, else the one changed last: the one just made or worked on."""
    from api.agent import documents, tools

    if ref:
        return tools._own_document(conn, ref)
    rows = documents.listing(conn)
    if not rows:
        raise ToolError("this person has no documents yet; make one with make_document")
    return rows[0]


def edit_document(ctx, args: EditDocument, asked: Asking) -> tuple[dict, dict]:
    from api.agent import documents

    with ctx.tx() as conn:
        doc = _latest(conn, args.document)
        _, data = documents.detail(conn, doc["id"])
    parts = documents.parts_of(data)
    undo = any(c.do == "undo" for c in args.changes)
    changes = [_resolve(c, parts, asked) for c in args.changes if c.do != "undo"]
    done, not_done = [], []
    with ctx.tx() as conn:
        if undo:
            doc, said = documents.restore(conn, ctx, doc["id"])
            done.append(said)
        if changes:
            doc, more, not_done = documents.change(conn, ctx, doc["id"], changes)
            done += more
    with ctx.tx() as conn:
        _, data = documents.detail(conn, doc["id"])
    parts = documents.parts_of(data)
    wrote = [c.text for c in args.changes if c.text and c.do in ("add_text", "set_text")]
    result = {"document": doc["title"], "version": doc["version"], "not_done": not_done, "parts": outline(parts),
              **({"wrote": wrote} if wrote else {})}  # fmt: skip
    if not done:
        return result | {"nothing_changed": True}, None
    change = "; ".join(done)
    result = {"done": f"Changed “{doc['title']}”, now version {doc['version']}: {change}. “Undo that” takes it back.", **result}
    return result, {"kind": "document", "document": doc, "change": change[:300]}


# --- templates and the look ------------------------------------------------------------------------------------------


class SaveTemplate(Args):
    name: str = Field(min_length=1, max_length=80)
    document: str | None = Field(default=None, max_length=200)
    share_with_team: bool = False


def save_template(ctx, args: SaveTemplate, asked: Asking) -> tuple[dict, dict | None]:
    from api.agent import templates

    with ctx.tx() as conn:
        doc = _latest(conn, args.document)
        kept = templates.save(conn, ctx, doc["id"], args.name)
    done = f"Saved the template “{kept['name']}”: {', '.join(kept['parts'])}. Only this person sees it."
    if not args.share_with_team:
        return {"done": done}, None
    card = proposal("share_template", title=f"Share the template “{kept['name']}” with the team",
                    detail="Everyone in the workspace can make documents from it. It holds no data.", confirm="Share",
                    done="Shared", link={"label": "Open Documents", "to": "/agent?view=documents"},
                    payload={"template_id": kept["id"]})  # fmt: skip
    return {"done": done, "proposed": "sharing it with the team waits for their click"}, card


def _share_template(ctx, conn, payload: dict) -> None:
    from api.agent import templates

    templates.update(conn, ctx, payload["template_id"], shared=True)


def _admin(ctx, conn) -> bool:
    row = conn.execute("SELECT role, portal_role FROM biz.memberships WHERE workspace_id = %s AND user_id = %s",
                       (ctx.workspace_id, ctx.user_id)).fetchone()  # fmt: skip
    return bool(row) and ROLE_RANK[row["role"]] >= ROLE_RANK["admin"] and row["portal_role"] != "executive"


ADMIN_ONLY = "Only a workspace admin can set the company look, so this was not done."


class CompanyLook(Args):
    colour: str | None = Field(default=None, max_length=9)
    name: str | None = Field(default=None, max_length=80)
    remove: bool = False


def set_company_look(ctx, args: CompanyLook, asked: Asking) -> tuple[dict, dict]:
    from api.agent import look

    with ctx.tx() as conn:
        admin = _admin(ctx, conn)
    if not admin:
        raise ToolError(ADMIN_ONLY)
    if not (args.colour or args.name or args.remove):
        raise ToolError("ask for the colour as a code like #1B7F4D, or the name to print. A logo is added in Documents, "
                        "under Company look")  # fmt: skip
    colour = look.colour(args.colour) if args.colour else None
    if colour and colour.lstrip("#").casefold() not in asked.said.casefold():
        raise ToolError("ask the person for their colour code; do not choose one")
    changes = [w for w in (colour and f"colour {colour}", args.name and f"name “{args.name}”") if w]
    title = "Take the company look off documents" if args.remove else f"Set the company look: {', '.join(changes)}"
    card = proposal("company_look", title=title, detail="It applies to everyone's new documents in this workspace.",
                    confirm="Apply", done="Applied", link={"label": "Company look", "to": "/agent?view=documents&look=1"},
                    payload={"accent": colour, "name": args.name, "remove": args.remove})  # fmt: skip
    return {"proposed": f"{title}. It waits for their click. A logo is added in Documents, under Company look."}, card


def _company_look(ctx, conn, payload: dict) -> None:
    from api.agent import look
    from api.core.errors import conflict

    if not _admin(ctx, conn):
        raise conflict(ADMIN_ONLY)
    if payload["remove"]:
        look.remove(conn, ctx)
    else:
        look.save(conn, ctx, **{k: payload[k] for k in ("accent", "name") if payload[k]})


CHANGE_SCHEMA = {
    "type": "object",
    "properties": {
        "do": {"type": "string", "enum": list(Change.model_fields["do"].annotation.__args__)},
        "part": {"type": "string", "description": "as the person said it: '4', 'recommendations', a heading"},
        "add": {"type": "string", "enum": ADDABLE, "description": "compare = comparison chart, spend = financial exposure"},
        "to": {"type": "integer", "description": "move: the new slide or section number"},
        "title": {"type": "string", "description": "new heading, name or note"},
        "text": {"type": "string", "description": "add_text, set_text"},
        "rows": {"type": "integer"},
        "size": {"type": "string", "enum": ["small", "wide", "tall"], "description": "size: a dashboard tile"},
    },
    "required": ["do"],
    "additionalProperties": False,
}

KIT = Kit(
    tools=(
        Tool(EditDocument, edit_document,
             schema("edit_document", "Change a document that exists: remove, add, move, rename, shorten or lengthen its "
                    "slides, sections or dashboard tiles, or undo. All the changes of one request in one call.", ("changes",),
                    document="its title or kind; leave out for the latest one",
                    changes={"type": "array", "items": CHANGE_SCHEMA}),
             "Changing your document", acts=True,
             wants=re.compile(r"\b(remove|delete|drop|add|include|change|move|rename|short\w*|concise|brief\w*|longer|fuller|more|"
                              r"less|fewer|wide\w*|small\w*|big\w*|tall\w*|first|last|undo|put|back|update|replace|take|cut|make|write|title|note|look|brand\w*)\b", re.I)),
        Tool(SaveTemplate, save_template,
             schema("save_template", "Save a document's parts and words, without its data, as a template.", ("name",),
                    name="what to call it", document="its title or kind; leave out for the latest one",
                    share_with_team={"type": "boolean"}),
             "Saving a template", acts=True, wants=re.compile(r"\b(template|save|keep)\b", re.I)),
        Tool(CompanyLook, set_company_look,
             schema("set_company_look", "Set the company colour or name used on everyone's documents (admins).",
                    colour="hex code the person gave", name="name to print", remove={"type": "boolean"}),
             "Setting the company look", acts=True, wants=re.compile(r"\b(colou?r|brand\w*|look|logo|name|green|blue|red)\b|#", re.I)),
    ),
    instructions=(
        "- To change a document that exists use edit_document, never make_document. Do every change asked for in one "
        "call, naming parts as the person did; do not ask which document unless two fit.\n"
        "- After making or changing a document, say what is in it or what changed in one or two lines; the card shows it.\n"
        "- When they ask for a number of slides, named content, an audience, branding or a template, pass it to make_document."
    ),
    confirmed={"company_look": _company_look, "share_template": _share_template},
)
