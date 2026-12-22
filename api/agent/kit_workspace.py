"""The app beside the conversation: ``show_in_app`` opens a page filtered or filled in as asked.

``open_page`` (``tools.py``) opens a page as it is, and is all a small model is offered. The model gives names here; every
id and code in an address is looked up in the person's own transaction, so it can never invent a path, and every number
in the sentence that comes back is counted from the rows.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field

from api.agent import channels, chats, naming
from api.agent.toolbase import (
    VIEW_ONLY, Args, Asking, Kit, Lower, Name, Tool, day_of, day_words, find_person, find_risk, path_to, pick, proposal, schema,
    sourced,
    words_of,
)  # fmt: skip
from api.assistant import names
from api.assistant.toolkit import ToolError
from api.core import engine as engine_iface
from api.core import serialize as ser
from api.routes import data

QUIET_HOURS = 24
LEVEL_CODES = {"critical": "crit", "high": "high", "medium": "med", "low": "low"}  # as the Risks list names them
KIND_WORDS = {"supplier": "supplier", "site": "site", "customer": "customer", "route": "route", "port": "port"}
OTHER_NAMES = {  # how people write a country, beside its own name
    "usa": "USA", "us": "USA", "united states of america": "USA", "america": "USA", "american": "USA",
    "uk": "GBR", "britain": "GBR", "great britain": "GBR", "british": "GBR", "england": "GBR",
    "uae": "ARE", "emirates": "ARE", "korea": "KOR", "korean": "KOR", "chinese": "CHN", "taiwanese": "TWN",
    "japanese": "JPN", "german": "DEU", "indian": "IND", "malaysian": "MYS", "vietnamese": "VNM", "thai": "THA",
    "mexican": "MEX", "dutch": "NLD", "french": "FRA", "italian": "ITA", "turkish": "TUR", "polish": "POL",
    "pakistani": "PAK", "indonesian": "IDN", "singaporean": "SGP",
}  # fmt: skip


def and_list(words: list[str]) -> str:
    return words[0] if len(words) == 1 else f"{', '.join(words[:-1])} and {words[-1]}"


def counted(rows: list[dict]) -> str:
    """"2 suppliers", "1 supplier and 1 site": what the rows are, by kind."""
    kinds: dict[str, int] = {}
    for r in rows:
        kinds[KIND_WORDS.get(r["kind"], "place")] = kinds.get(KIND_WORDS.get(r["kind"], "place"), 0) + 1
    order = list(KIND_WORDS.values())
    return and_list([f"{n} {k}{'' if n == 1 else 's'}" for k, n in sorted(kinds.items(), key=lambda kv: order.index(kv[0])
                                                                        if kv[0] in order else 9)])  # fmt: skip


def _entities(conn) -> list[dict]:
    return conn.execute("SELECT id, kind, name, countries, ports, city FROM biz.entities ORDER BY name, id LIMIT 2000").fetchall()


def _map(ctx, **query: str) -> str:
    return path_to(ctx, "/executive" if ctx.portal_role == "executive" else "/dashboard", **query)


def _country(text: str, rows: list[dict]) -> str | None:
    """The alpha-3 code a country's name means: one of the workspace's, or a common other name."""
    wanted = text.casefold().strip().removeprefix("the ").removesuffix(".")
    here = {c for r in rows for c in r["countries"]}
    for code in sorted(here):
        if wanted in (code.casefold(), engine_iface.country_name(code).casefold()):
            return code
    return OTHER_NAMES.get(wanted)


def _chokepoint(text: str) -> tuple[str, str] | None:
    wanted = words_of(text) - {"canal", "strait", "straits", "of", "channel"}
    for c in engine_iface.chokepoints():
        for name in (c.name, c.id.replace("_", " "), *c.aliases):
            if wanted and wanted == words_of(name) - {"canal", "strait", "straits", "of", "channel"}:
                return c.id, naming.chokepoint_words(c.id, c.name)
    return None


def _passing(rows: list[dict], conn, chokepoint: str) -> list[dict]:
    """The risks' reach at a chokepoint: what the workspace's open risks there touch."""
    risks = [ser.risk(r) for r in data.risk_rows(conn, limit=200)]
    ids = {r["entity"]["id"] for r in risks
           if (r.get("where") or {}).get("match_type") == "chokepoint" and r["where"]["match_value"] == chokepoint}  # fmt: skip
    return [e for e in rows if str(e["id"]) in ids]


def _ids(rows: list[dict]) -> str:
    return ",".join(str(r["id"]) for r in rows[:25])


def _country_view(ctx, rows: list[dict], text: str) -> tuple[str, str, str]:
    code = _country(text, rows)
    there = [r for r in rows if code and code in r["countries"]]
    if not there:
        have = sorted({engine_iface.country_name(c) for r in rows if r["kind"] == "supplier" for c in r["countries"]})
        raise ToolError(f"you have nothing in {text}. " + (f"Your suppliers are in: {', '.join(have[:12])}" if have
                        else "No supplier has a country yet"))  # fmt: skip
    name = engine_iface.country_name(code)
    suppliers = [r for r in there if r["kind"] == "supplier"]
    shown = suppliers or there
    said = f"Your {counted(shown)} in {name} {'is' if len(shown) == 1 else 'are'} on the map."
    return f"Show {name} on the map", _map(ctx, country=code), said


def _named_view(ctx, rows: list[dict], wanted: list[str]) -> tuple[str, str, str]:
    found = [pick("supplier or site", n, rows, lambda r: r["name"]) for n in wanted]
    found = list({r["id"]: r for r in found}.values())
    listed = and_list([r["name"] for r in found])
    return (f"Show {listed} on the map" if len(found) <= 2 else f"Show {len(found)} suppliers on the map",
            _map(ctx, supplier=_ids(found)), f"{listed} {'is' if len(found) == 1 else 'are'} on the map.")  # fmt: skip


def _place_view(ctx, conn, rows: list[dict], text: str) -> tuple[str, str, str]:
    """A route of the workspace, a strait or canal, a port, a country or a city, by name."""
    routes = [r for r in rows if r["kind"] == "route"]
    wanted = words_of(text) - {"route"}
    if hits := [r for r in routes if r["name"].casefold() == text.casefold() or (wanted and wanted <= words_of(r["name"]))]:
        route = pick("route", text, hits, lambda r: r["name"])
        return f"Show {route['name']} on the map", _map(ctx, route=str(route["id"])), f"The route {route['name']} is marked on the map."
    if found := _chokepoint(text):
        chokepoint, words = found
        touched = _passing(rows, conn, chokepoint)
        said = f"The map is turned to {words}."
        if touched:
            said += f" Open risks there touch {counted(touched)}."
        return f"Show {words} on the map", _map(ctx, gate=chokepoint), said
    ports = {p: engine_iface.port_name(p) for r in rows for p in r["ports"]}
    name = text.casefold().removeprefix("port of ").removesuffix(" port").strip()
    for locode, port in sorted(ports.items()):
        if name in (port.casefold(), locode.casefold()):
            there = [r for r in rows if locode in r["ports"]]
            return (f"Show the port of {port} on the map", _map(ctx, port=locode),
                    f"The port of {port} is marked on the map: {counted(there)} use it.")  # fmt: skip
    if _country(text, rows):
        return _country_view(ctx, rows, text)
    if there := [r for r in rows if (r["city"] or "").casefold() == text.casefold().strip()]:
        said = f"Your {counted(there)} in {there[0]['city']} {'is' if len(there) == 1 else 'are'} on the map."
        return f"Show {there[0]['city']} on the map", _map(ctx, supplier=_ids(there)), said
    known = sorted([r["name"] for r in routes] + list(ports.values()))
    raise ToolError(f"there is no route, port or strait called “{text[:60]}” here. "
                    + (f"Routes and ports here: {', '.join(known[:12])}" if known else "Ask which place they mean"))  # fmt: skip


def _risk_view(ctx, conn, rows: list[dict], ref: str) -> tuple[str, str, str]:
    """Where a risk is: its route, strait or port, else what it reaches."""
    risk = find_risk(conn, ref)
    reached = {e["id"] for e in risk["story"]["entities"]} | {risk["entity"]["id"]}
    touched = [r for r in rows if str(r["id"]) in reached]
    words, name = f"Show {risk['name']} on the map", risk["name"]
    also = f" It touches {counted(touched)}." if touched else ""
    if routes := [r for r in touched if r["kind"] == "route"]:
        return words, _map(ctx, route=str(routes[0]["id"])), f"The route {routes[0]['name']}, affected by {name}, is marked on the map."
    where = risk.get("where") or {}
    if where.get("match_type") == "chokepoint":
        return words, _map(ctx, gate=where["match_value"]), f"The map is turned to {naming.chokepoint_words(where['match_value'])}.{also}"
    if where.get("match_type") == "port":
        port = engine_iface.port_name(where["match_value"])
        return words, _map(ctx, port=where["match_value"]), f"The port of {port} is marked on the map.{also}"
    if touched:
        return words, _map(ctx, supplier=_ids(touched)), f"What {name} touches is on the map: {counted(touched)}."
    if risk["countries"]:
        return words, _map(ctx, country=risk["countries"][0]), f"{engine_iface.country_name(risk['countries'][0])} is marked on the map."
    raise ToolError(f"“{name}” has no place on the map. Offer to open the risk instead")


def _at_level(conn, level: str, category: str | None) -> tuple[str, list[dict], str]:
    """``(level shown, its risks, what to say first)``: the level asked for, else the highest there is.

    A level word needs a score of that level in its own sentence, or the reply check takes it for a claim."""
    categories = (category,) if category else ser.CATEGORIES
    risks = [ser.risk(r) for r in data.risk_rows(conn, categories=categories, group="story", limit=200)]
    of = f" {names.category_name(category).lower()}" if category else ""
    if not risks:
        raise ToolError(f"there are no open{of} risks, so there is nothing to highlight")
    by: dict[str, list[dict]] = {}
    for r in risks:
        by.setdefault(names.level(r["score"]), []).append(r)
    top = max(r["score"] for r in risks)
    shown = level if level in by else names.level(top)
    word = names.LEVEL_NAMES[shown]
    if level in by:
        n = len(by[shown])
        highest = max(r["score"] for r in by[shown])
        return shown, by[shown], f"{n}{of} {'risk is' if n == 1 else 'risks are'} {word}, the highest at {highest:g}. "
    floor = {"critical": 80, "high": 60, "medium": 40}.get(level)
    none = f"none scores {floor} or more" if floor else "every one scores 40 or more"
    return shown, by[shown], f"No{of} risk is {level}: {none}. The highest scores {top:g} ({word}). "


def _level_view(ctx, conn, rows: list[dict], level: str, category: str | None, on_map: bool) -> tuple[str, str, str]:
    shown, risks, before = _at_level(conn, level, category)
    word = names.LEVEL_NAMES[shown].lower()
    if on_map:
        reached = {e["id"] for r in risks for e in r["story"]["entities"]} | {r["entity"]["id"] for r in risks}
        if touched := [r for r in rows if str(r["id"]) in reached]:
            said = f"{before}What {'it touches' if len(risks) == 1 else 'they touch'} is on the map: {counted(touched)}."
            return f"Show {word} risks on the map", _map(ctx, supplier=_ids(touched)), said
    path = path_to(ctx, "/register", category=category, level=LEVEL_CODES[shown])
    return f"Open {word} risks", path, f"{before}The Risks list shows {'it' if len(risks) == 1 else 'them'}."


def _down(conn) -> list[str]:
    """Sources that failed or went quiet, each with what is wrong: the same rule as the Sources page."""
    out = []
    broken = conn.execute("SELECT id, provider, display_name, status_reason FROM biz.connections"
                          " WHERE status IN ('needs_reauth', 'error') ORDER BY display_name, id").fetchall()  # fmt: skip
    for c in broken:
        why = (c["status_reason"] or "it stopped syncing").rstrip(".")
        out.append(f"{'Uploaded files' if c['provider'] == 'upload' else c['display_name']}: {why}")
    old = datetime.now(UTC) - timedelta(hours=QUIET_HOURS)
    rows = conn.execute(
        "SELECT s.name, s.kind, s.status, s.status_reason, s.last_synced_at, s.created_at FROM biz.sources s"
        " JOIN biz.connections c ON c.workspace_id = s.workspace_id AND c.id = s.connection_id"
        " WHERE c.status = 'active' ORDER BY s.name, s.id").fetchall()  # fmt: skip
    for s in rows:
        if s["status"] == "error":
            out.append(f"{s['name']}: {(s['status_reason'] or 'the last sync failed').rstrip('.')}")
        elif s["kind"] != "upload" and (seen := s["last_synced_at"] or s["created_at"]) < old:
            days = (datetime.now(UTC) - seen).days
            out.append(f"{s['name']}: not updated for {days} {'day' if days == 1 else 'days'}")
    return out


def _sources_down(ctx, conn) -> tuple[str, str, str]:
    down = _down(conn)
    if not down:
        return "Open Sources", path_to(ctx, "/connect"), "All your sources are up to date: none failed or went quiet."
    said = (f"Sources shows the {len(down)} that need{'s' if len(down) == 1 else ''} attention. " if len(down) > 1
            else "Sources shows the one that needs attention. ")  # fmt: skip
    return "Show sources that need attention", path_to(ctx, "/connect", state="down"), said + "; ".join(down[:8]) + "."


def _compliance_form(ctx, conn, args, asked: Asking) -> tuple[str, str, str]:
    if not (ctx.role in ("owner", "admin") or ctx.portal_role in ("compliance_officer", "system_admin")) or (
        ctx.role == "viewer" or ctx.portal_role == "executive"
    ):
        raise ToolError(VIEW_ONLY if ctx.role == "viewer" or ctx.portal_role == "executive" else
                        "compliance tasks are added by owners, admins and compliance officers; this person is none of these. "
                        "Offer to post the request in a channel")  # fmt: skip
    title = (args.title or "").strip()
    if not title:
        raise ToolError("ask what the task is")
    title = title[:1].upper() + title[1:]
    sourced(asked, title, "title")
    if args.about:
        sourced(asked, args.about, "description")
    due = day_of(args.due, asked.now().date()) if args.due else None
    who = None
    if args.assignee:
        try:
            who = find_person(conn, ctx, args.assignee)["name"]
        except ToolError:
            who = args.assignee  # the form takes any name or email: not everyone who does the work has an account
    path = path_to(ctx, "/compliance", new="task", title=title, due=due.isoformat() if due else None, assignee=who,
                   priority=args.priority, about=args.about)  # fmt: skip
    filled = [f"“{title}”"] + ([f"for {who}"] if who else []) + ([f"due {day_words(due)}"] if due else [])
    said = (f"The new task form on Compliance is filled in: {', '.join(filled)}. "
            "Nothing is saved until the person presses Create task there.")  # fmt: skip
    return "Open the new task form", path, said


class Show(Args):
    view: Annotated[Literal["map", "risks", "sources_down", "compliance_task"], Lower]
    country: Name | None = None
    suppliers: list[Name] | None = Field(default=None, max_length=8)
    place: Name | None = None
    risk: Name | None = None
    level: Annotated[Literal["critical", "high", "medium", "low"], Lower] | None = None
    category: Annotated[names.CategoryCode, Lower] | None = None
    # compliance_task
    title: str | None = Field(default=None, max_length=300)
    due: str | None = Field(default=None, max_length=20)
    assignee: Name | None = None
    priority: Annotated[Literal["low", "medium", "high", "critical"], Lower] | None = None
    about: str | None = Field(default=None, max_length=500)


def _view(ctx, conn, args: Show, asked: Asking) -> tuple[str, str, str]:
    """``(button, address, sentence)``."""
    if args.view == "compliance_task":
        return _compliance_form(ctx, conn, args, asked)
    if args.view == "sources_down":
        return _sources_down(ctx, conn)
    if args.view == "risks":
        if not args.level:
            raise ToolError("give the level, or use open_page for the whole list")
        return _level_view(ctx, conn, [], args.level, args.category, on_map=False)
    rows = _entities(conn)
    if args.suppliers:
        return _named_view(ctx, rows, args.suppliers)
    if args.place:
        return _place_view(ctx, conn, rows, args.place)
    if args.country:
        return _country_view(ctx, rows, args.country)
    if args.risk:
        return _risk_view(ctx, conn, rows, args.risk)
    if args.level:
        return _level_view(ctx, conn, rows, args.level, args.category, on_map=True)
    raise ToolError("say what to show: a country, suppliers, a place, a risk or a level; open_page opens the whole map")


def show_in_app(ctx, args: Show, asked: Asking) -> tuple[dict, dict]:
    with ctx.tx() as conn:
        words, to, said = _view(ctx, conn, args, asked)
    result = {"showing": said, "card": "the card opens it; on a computer it is already open beside the conversation"}
    return result, {"kind": "open", "link": {"label": words, "to": to}}


class ThisChat(Args):
    action: Annotated[Literal["folder", "branch", "export", "share"], Lower]
    folder: str | None = Field(default=None, max_length=chats.NAME_CHARS)
    question: str | None = Field(default=None, max_length=1000)  # what the branch starts with
    format: Annotated[Literal["pdf", "docx", "txt"], Lower] | None = None
    channel: str | None = Field(default=None, max_length=60)


def this_chat(ctx, args: ThisChat, asked: Asking) -> tuple[dict, dict]:
    """What is private happens at once; sharing waits for the person's click."""
    if asked.chat_id is None:
        raise ToolError("this chat has just started: there is nothing to organise yet")
    here = f"/agent?chat={asked.chat_id}"
    with ctx.tx() as conn:
        if args.action == "folder":
            if not args.folder:
                raise ToolError("ask which folder")
            folder = chats.add_folder(conn, ctx, args.folder)
            chats.move(conn, asked.chat_id, UUID(folder["id"]))
            return {"done": f"This chat is in the folder “{folder['name']}” now."}, {
                "kind": "open", "link": {"label": "Open this chat", "to": here}}
        if args.action == "branch":
            new = chats.branch(conn, ctx, asked.chat_id)
            card = {"kind": "open", "link": {"label": "Open the branch", "to": f"/agent?chat={new['id']}"}}
            if args.question:
                card["ask"] = args.question
            return {"done": f"Made the branch “{new['title']}”. This chat stays as it is."
                    + (" The question is asked there." if args.question else "")}, card  # fmt: skip
        if args.action == "export":
            fmt = args.format or "pdf"
            word = {"pdf": "PDF", "docx": "Word file", "txt": "text file"}[fmt]
            return {"ready": f"the button on the card downloads this chat as a {word}"}, {
                "kind": "open", "link": {"label": f"Download as {word}", "to": f"{here}&export={fmt}"}}
        if not args.channel:
            raise ToolError("ask which channel")
        channel = channels.find(conn, ctx, args.channel)
        if channel is None:
            seen = ", ".join(f"#{c['name']}" for c in channels.visible(conn, ctx)[:12])
            raise ToolError(f"there is no channel called “{args.channel}”. " + (f"There are: {seen}" if seen else "There are none yet"))
        copy = chats.copy_of(conn, ctx, asked.chat_id)
        last = conn.execute("SELECT id FROM biz.chat_messages WHERE chat_id = %s ORDER BY created_at DESC, id DESC LIMIT 1",
                            (asked.chat_id,)).fetchone()  # fmt: skip
    others = [m["name"] for m in channel["members"] if str(m["id"]) != str(ctx.user_id)]
    who = and_list(others[:8]) + (f" and {len(others) - 8} more" if len(others) > 8 else "") if others else "nobody else yet"
    detail = f"A copy of “{copy['title']}” as it is now. Seen by {who}. The chat itself stays yours."
    card = proposal("chat_share", title=f"Share to #{channel['name']}", detail=detail, confirm=f"Share to #{channel['name']}",
                    done="Shared", link={"label": f"Open #{channel['name']}", "to": f"/agent?channel={channel['id']}"},
                    payload={"chat_id": str(asked.chat_id), "channel_id": str(channel["id"]), "message_id": str(last["id"])})  # fmt: skip
    return {"proposed": f"{card['title']}: {detail}", "waiting_for": "the person's click on the card"}, card


def share(ctx, conn, payload: dict) -> None:
    """The click on a ``chat_share`` card."""
    copy = chats.copy_of(conn, ctx, UUID(payload["chat_id"]), UUID(payload["message_id"]))
    channels.post_cards(conn, ctx, UUID(payload["channel_id"]), "", [chats.card_of(copy)])


KIT = Kit(
    tools=(
        Tool(Show, show_in_app, schema(
            "show_in_app",
            "Show the person something in the app, filtered, marked or filled in, beside the conversation: what is in a "
            "country, named suppliers, a route, port or strait, where a risk is, risks of one level, sources that failed or "
            "stopped, or the new compliance task form.",
            ("view",),
            view={"type": "string", "enum": ["map", "risks", "sources_down", "compliance_task"]},
            country="map: what is in this country",
            suppliers={"type": "array", "items": {"type": "string"}, "description": "map: these suppliers or sites"},
            place="map: a route, port, strait or canal",
            risk="map: a risk's id or name, to show where it is",
            level={"type": "string", "enum": ["critical", "high", "medium", "low"], "description": "map or risks"},
            category={"type": "string", "enum": list(ser.CATEGORIES)},
            title="compliance_task: the task, starting with a verb", due="compliance_task: YYYY-MM-DD or a weekday",
            assignee="compliance_task: who, or 'me'",
            priority={"type": "string", "enum": ["low", "medium", "high", "critical"]},
            about="compliance_task: a short description",
        ), "Finding it in the app"),
        Tool(ThisChat, this_chat, schema(
            "this_chat",
            "Organise the chat being held: put it in a folder, branch it (a copy to take another way), download it, or "
            "share a copy to a team channel.",
            ("action",),
            action={"type": "string", "enum": ["folder", "branch", "export", "share"]},
            folder="folder: its name", question="branch: what to ask in the new branch, as the person would",
            format={"type": "string", "enum": ["pdf", "docx", "txt"]}, channel="share: the channel's name",
        ), "Organising this chat", acts=True,
            wants=re.compile(r"\b(put|move|file|folder|branch|fork|export|download|save|share|send|post)\b", re.I)),
    ),
    confirmed={"chat_share": share},
    instructions=(
        "- To show, highlight or take the person to something, or to create a compliance task, use show_in_app. 'This', "
        "'these two' and 'the affected route' mean what the conversation was about. When comparing suppliers, also show them "
        "on the map. Tell the person what is now shown, from the result.\n"
        "- 'Put this in …', 'branch this and …', 'export this' and 'share this chat' are this_chat."
    ),
)
