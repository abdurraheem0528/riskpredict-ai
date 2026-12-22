"""The research tools the Agent brings to the assistant: reading pages, asking specialists and writing the report
(``research.py``, ``specialists.py``). They are offered only in research (``api/assistant/turn.py``)."""

from __future__ import annotations

from api.agent import research, specialists
from api.agent.toolbase import Asking, Kit, Tool, schema
from api.assistant.toolkit import ToolError

TOOLS = frozenset({"ask_specialists", "read_pages", "write_report"})


def _desk(asked: Asking) -> research.Desk:
    if asked.desk is None:
        raise ToolError("research is not switched on here")
    return asked.desk


def read_pages(ctx, args, asked: Asking):
    return research.read_pages(ctx, _desk(asked), args)


def ask_specialists(ctx, args, asked: Asking):
    return specialists.ask(_desk(asked), args)


def write_report(ctx, args, asked: Asking):
    desk = _desk(asked)
    if desk.written:
        raise ToolError("the report is written; now answer in two or three short messages")
    return research.write_report(ctx, desk, args, asked)


_SOURCES = {"type": "array", "items": {"type": "string"},
            "description": "source_number of the pages that say it, or \"riskpredict\" for the company's own data"}  # fmt: skip
_LINES = {"type": "array", "items": {"type": "string"}}


def _object(required: tuple[str, ...], **properties) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


def _list(item: dict, description: str = "") -> dict:
    return {"type": "array", "items": item, **({"description": description} if description else {})}


_TEXT = {"type": "string"}
_SIDE = _object(("says", "sources"), says=_TEXT, sources=_SOURCES)

KIT = Kit(
    tools=(
        Tool(
            specialists.AskSpecialists, ask_specialists,
            schema("ask_specialists", "Ask up to four specialists at once, each one clear question with the names and "
                   "period in it. Only for an investigation with several angles. They answer with sourced findings. "
                   + " ".join(f"{k}: {s.covers}." for k, s in specialists.ALL.items()), ("questions",),
                   questions=_list(_object(("specialist", "question"),
                                           specialist={"type": "string", "enum": list(specialists.ALL)}, question=_TEXT))),
            "Asking the specialists", outside=True,
        ),
        Tool(
            research.ReadPages, read_pages,
            schema("read_pages", "Read up to five pages a web search of this turn returned, to get more than excerpts.",
                   ("pages",), pages={"type": "array", "items": {"type": "string"}, "description": "their source_number"},
                   looking_for="what to look for in them"),
            "Reading the pages", outside=True,
        ),
        Tool(
            research.WriteReport, write_report,
            schema("write_report", "Keep the research as a report, once, after gathering. The server adds how reliable "
                   "each source is, the company's exposure from its own rows and the source list, so don't write those.",
                   ("title", "summary", "findings"),
                   title="short, e.g. 'Top five suppliers: what could stop them'",
                   summary={**_LINES, "description": "2 to 4 sentences: the answer"},
                   findings=_list(_object(("heading", "text", "sources"), heading=_TEXT, text=_TEXT, sources=_SOURCES)),
                   timeline=_list(_object(("date", "what", "sources"), date={"type": "string", "description": "YYYY-MM-DD"},
                                          what=_TEXT, sources=_SOURCES)),
                   disagreements=_list(_object(("about", "one", "other"), about=_TEXT, one=_SIDE, other=_SIDE),
                                       "only where sources really say different things"),
                   suppliers={**_LINES, "description": "the suppliers it is about, by name"},
                   actions={**_LINES, "description": "what to do"}, open_questions=_LINES,
                   new_report={"type": "boolean", "description": "true only for a different subject than this chat's report"}),
            "Writing the report", acts=True,
        ),
    ),
    instructions="""
- An investigation: if it has several angles (suppliers, politics, money, compliance), ask_specialists once; search and \
read_pages yourself for what is left. Then write_report once, and answer in two or three short messages: what you found, \
what matters most to them, what is uncertain. No bracket numbers or addresses in the chat; the report holds them.
- Keep what the web says apart from what RiskPredict's engine scored.
- "Go deeper" on a report: gather more, then write_report with the whole report again (REPORT SO FAR plus what is new); \
it becomes its next version.""",
)
