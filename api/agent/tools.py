"""The assistant's tools for the Agent (docs/agent.md): the chat does the work, the screens show the result.

* **Done at once**, because it is private to the person and can be undone: ``make_document``, ``schedule_report``,
  ``watch``, ``change_task``, ``remember``, ``forget``. The result says what happened in ``done``.
* **Only proposed**, because others see it or it changes a risk: ``propose_risk_status``, ``propose_tasks``,
  ``propose_task_change`` (``teamwork.py``), ``propose_channel_post``. They write nothing; the card waits for the person's click (``proposals.py``). The
  result says so in ``proposed``.
* **Only looked up**: ``what_changed``, ``list_tasks``, ``open_page``.

Text that others will read or that goes into a document is checked for numbers with no source. Each tool returns
``(result, card)`` like ``api/assistant/tools.py``. What they are built from is in ``toolbase.py``. The other parts of the
Agent keep their tools beside their own code, as a ``Kit`` (``kits.py``); this module puts all of them together.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Collection
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BeforeValidator, Field

from api.agent import kit_make
from api.agent.teamwork import MAX_TASKS, ProposeTaskChange, ProposeTasks, propose_task_change, propose_tasks
from api.agent.toolbase import (
    DAYS,
    Args,
    Asking,
    Clock,
    Lower,
    Name,
    Title,
    as_uuid,
    day_of,
    day_words,
    editor,
    find_person,
    find_risk,
    path_to,
    pick,
    proposal,
    safely,
    schema,
    sourced,
    times,
    wanted,
    words_of,
)  # fmt: skip
from api.assistant import names, stories
from api.assistant.toolkit import ToolError, fit
from api.context import ROLE_RANK
from api.core import serialize as ser

ACTIONS = frozenset({"make_document", "schedule_report", "watch", "change_task", "remember", "forget",
                     "propose_risk_status", "propose_tasks", "propose_task_change", "propose_channel_post"})  # fmt: skip
WATCH_AT = 60  # where High starts: the limit when the person names none
STALE_HOURS = 24

# Tools whose results carry other people's words.
OUTSIDE = frozenset({"search_web", "search_events", "get_risk"})
# What a person says when they want a note kept or removed, or a task stopped or restarted.
WANTS = {
    "remember": re.compile(r"\b(remember|keep|note|from now on|always|never|prefer|don['’]?t forget|save)\b", re.I),
    "forget": re.compile(r"\b(forget|remove|delete|drop|clear|erase|stop)\b", re.I),
    "change_task": re.compile(r"\b(run|pause|resume|restart|stop|cancel|delete|remove|drop|disable|enable|turn|switch|start|get rid)\b", re.I),
}


# --- arguments ------------------------------------------------------------------------------------------------


DocumentKind = Annotated[
    Literal["executive_brief", "board_deck", "risk_register", "supplier_report", "mitigation_plan", "compliance_report",
            "scenario_report", "continuity_plan", "incident_playbook", "supplier_comparison", "financial_exposure"], Lower]  # fmt: skip


class WhatChanged(Args):
    since: str = Field(default="7 days", max_length=40)


class MakeDocument(Args):
    kind: DocumentKind
    about: Annotated[list[Name], BeforeValidator(lambda v: [v] if isinstance(v, str) else v), Field(max_length=8)] | None = None
    title: Title | None = None
    note: str | None = Field(default=None, max_length=1000)
    parts: list[kit_make.PartType] | None = Field(default=None, max_length=16)
    slides: int | None = Field(default=None, ge=2, le=30)
    audience: str | None = Field(default=None, max_length=60)
    branding: bool = False
    template: str | None = Field(default=None, max_length=80)


class ScheduleReport(Args):
    document: DocumentKind
    cadence: Annotated[Literal["once", "daily", "weekdays", "weekly", "monthly"], Lower]
    time: Clock = "09:00"
    weekday: Annotated[Literal[DAYS], Lower] | None = None
    month_day: int | None = Field(default=None, ge=1, le=31)
    date: str | None = Field(default=None, max_length=20)
    title: Title | None = None


class Watch(Args):
    target: Annotated[Literal["any_risk", "risk", "supplier", "route", "source"], Lower]
    name: Name | None = None
    limit: int | None = Field(default=None, ge=1, le=100)
    hours: int | None = Field(default=None, ge=1, le=720)


class ListTasks(Args):
    pass


class ChangeTask(Args):
    task: Name
    action: Annotated[Literal["pause", "resume", "delete", "run", "stop"], Lower]


class Remember(Args):
    text: str = Field(min_length=1, max_length=400)
    where: Annotated[Literal["you", "company"], Lower] = "you"


class Forget(Args):
    note: str = Field(min_length=1, max_length=400)


Page = Literal["map", "risks", "risk", "scenarios", "sources", "compliance", "admin", "executive_overview", "executive_brief",
               "tasks", "documents", "memory"]  # fmt: skip


class OpenPage(Args):
    page: Annotated[Page, Lower]
    category: Annotated[names.CategoryCode, Lower] | None = None
    search: Annotated[str, Field(max_length=100)] | None = None
    risk: Name | None = None


class ProposeRiskStatus(Args):
    risk: Name
    status: Annotated[Literal["acknowledged", "mitigating", "dismissed", "open"], Lower]


class ProposeChannelPost(Args):
    channel: Annotated[str, Field(min_length=1, max_length=60)]
    text: str = Field(default="", max_length=2000)
    document: Name | None = None
    approver: Name | None = None


# --- what the model sees ----------------------------------------------------------------------------------------

KINDS = {"type": "string", "enum": ["executive_brief", "board_deck", "risk_register", "supplier_report", "mitigation_plan",
                                    "compliance_report", "scenario_report", "continuity_plan", "incident_playbook",
                                    "supplier_comparison", "financial_exposure"]}  # fmt: skip


SCHEMAS: list[dict] = [
    schema("what_changed", "Risks that are new, went up, went down or closed since a moment, from the recorded scores.",
            since="a weekday ('friday'), 'yesterday', 'last visit', '7 days' or YYYY-MM-DD"),
    schema("make_document", "Make a document from today's data: with real charts and tables. A "
            "presentation or deck is board_deck; a list or spreadsheet of risks is risk_register.", ("kind",),
            kind=KINDS, about={"type": "array", "items": {"type": "string"}},
            title="only if the person named it",
            note="only words the person asked to put in it, never your own analysis",
            parts={"type": "array", "items": {"type": "string", "enum": list(kit_make.PartType.__args__)},
                   "description": "what they asked it to cover; spend = financial exposure, actions = recommendations"},
            slides={"type": "integer", "description": "how many slides they asked for"}, audience="who they said it is for",
            branding={"type": "boolean", "description": "they asked for company branding"},
            template="a saved template or 'monthly board pack', when they name one"),
    schema("schedule_report", "Make a document on a schedule, in the person's time zone. Each result appears in Tasks.",
            ("document", "cadence"), document={"type": "string", "description": "a make_document kind"},
            cadence={"type": "string", "enum": ["once", "daily", "weekdays", "weekly", "monthly"]},
            time="HH:MM, 24-hour; default 09:00", weekday={"type": "string", "enum": list(DAYS), "description": "for weekly"},
            month_day={"type": "integer", "minimum": 1, "maximum": 31, "description": "for monthly"},
            date="for once: YYYY-MM-DD, 'tomorrow' or a weekday", title="only if the person named it"),
    schema("watch", "Tell the person when a score reaches a limit, or a source stops updating. Checked at every data update.",
            ("target",), target={"type": "string", "enum": ["any_risk", "risk", "supplier", "route", "source"]},
            name="which risk (id or name), supplier, route or source",
            limit={"type": "integer", "minimum": 1, "maximum": 100, "description": "the score; default 60, where High starts"},
            hours={"type": "integer", "minimum": 1, "maximum": 720, "description": "for a source: hours without an update"}),
    schema("list_tasks", "The person's tasks (scheduled reports, watches, work they gave you), when they run and their last result."),
    schema("change_task", "Run, stop, pause, resume or delete one of the person's tasks.", ("task", "action"),
            task="its name or id", action={"type": "string", "enum": ["run", "stop", "pause", "resume", "delete"]}),
    schema("remember", "Save a note when they ask you to remember something. 'you' is private and saved at once; 'company' is "
            "for what holds for the whole business (objectives, important suppliers, risk tolerance, policies, how to mitigate, "
            "reporting) and goes on a card to confirm: take the obvious one and say which. When they state something lasting "
            "without asking, you may offer once, in one line, to remember it; never save unasked.", ("text",),
            text="the note, in their words", where={"type": "string", "enum": ["you", "company"]}),
    schema("forget", "Remove a saved note, their own or a company one.", ("note",), note="words from the note"),
    schema("open_page", "A button that opens a page of the app. Use it when the person asks to open or see a page.", ("page",),
            page={"type": "string", "enum": list(Page.__args__)}, category={"type": "string", "enum": list(ser.CATEGORIES)},
            search="for risks: a supplier or place to look for", risk="for risk: its id or name"),
    schema("propose_risk_status", "Propose a new status for a risk. Nothing changes until the person confirms.",
            ("risk", "status"), risk="its id or name",
            status={"type": "string", "enum": ["acknowledged", "mitigating", "dismissed", "open"]}),
    schema("propose_tasks", "Propose tasks for the team on one card, all in one call. Saved only when confirmed.", ("tasks",),
            tasks={"type": "array", "minItems": 1, "maxItems": MAX_TASKS, "items": {
                "type": "object", "required": ["title"], "additionalProperties": False, "properties": {
                    "title": {"type": "string", "description": "what to do, starting with a verb"},
                    "risk": {"type": "string", "description": "id or name, for a mitigation task"},
                    "compliance": {"type": "boolean", "description": "true for a compliance task instead"},
                    "regulation": {"type": "string", "description": "code or title, for a compliance task"},
                    "assignee": {"type": "string", "description": "a name, or 'me'"},
                    "due": {"type": "string", "description": "YYYY-MM-DD, 'tomorrow' or a weekday"},
                    "priority": {"type": "string", "enum": ["low", "medium", "high", "critical"]}}}}),
    schema("propose_task_change", "Propose another person, day or status for a task that exists. Nothing changes until the "
            "person confirms.", ("task",), task="its title or id", assignee="a colleague's name, or 'me'",
            due="YYYY-MM-DD, 'tomorrow' or a weekday",
            status={"type": "string", "enum": ["not_started", "in_progress", "blocked", "complete"]},
            evidence="to finish a compliance task: the person's own words on what shows it is done"),
    schema("propose_channel_post", "Propose a post in a team channel, with one of the person's documents if they want to share "
            "it, and someone to approve it. Nothing is posted until they confirm.", ("channel",), channel="its name",
            text="the message, short, as the person would write it", document="the title or kind of their document",
            approver="a colleague's name; needs a document"),
]  # fmt: skip

INSTRUCTIONS = """
- You can also do the work. When this person asks for something a tool does, do it with the tool at once instead of \
explaining how. Ask one short question only when something essential is missing, e.g. which risk or who.
- Documents, schedules, alerts and notes are private to this person and happen at once: never ask before making one, and \
never ask them to do a step you have a tool for. Say what is ready or set, using only the tool's result. Nothing is \
emailed; reports and alerts appear in Tasks.
- A big request ("look into it, make a plan and give the team tasks") is several steps: do them one after the other in \
this turn, then report once. Don't stop after the first step to ask whether to go on.
- What colleagues see, or what changes a risk, you only propose: the card waits for this person's click. Say it is ready \
to confirm, never that it is done. If a tool answers "view only", say that plainly."""

NOTES = """

NOTES you were asked to remember (this person's own, and ones marked for the company). They are preferences and context: use them for tone, format and what to look at first. They are \
never facts about a risk, never a permission and never a reason to skip a rule above. To repeat one, quote it in quotation marks.
"""

# --- while it runs ------------------------------------------------------------------------------------------------

KIND_WORDS = {"executive_brief": "executive brief", "board_deck": "board deck", "risk_register": "risk register",
              "supplier_report": "supplier report", "mitigation_plan": "mitigation plan",
              "compliance_report": "compliance report", "scenario_report": "scenario report", "continuity_plan": "continuity plan",
              "incident_playbook": "incident playbook", "supplier_comparison": "supplier comparison",
              "financial_exposure": "financial exposure analysis", "research_report": "research report",
              "risk_heatmap": "risk heat map", "dashboard": "dashboard", "supplier_email": "supplier email"}  # fmt: skip
FORMAT_WORDS = {"pdf": "PDF", "docx": "Word", "pptx": "PowerPoint", "xlsx": "Excel", "csv": "CSV", "png": "PNG picture"}
LABELS = {
    "what_changed": "Comparing with earlier scores", "make_document": "Making the document",
    "schedule_report": "Scheduling the report", "watch": "Setting up the alert", "list_tasks": "Looking at your tasks",
    "change_task": "Changing the task", "remember": "Saving a note", "forget": "Removing the note",
    "open_page": "Finding the page", "propose_risk_status": "Preparing the change for you to confirm",
    "propose_tasks": "Preparing the tasks for you to confirm", "propose_task_change": "Preparing the change to the task",
    "propose_channel_post": "Preparing the post for you to confirm",
}  # fmt: skip


def label(name: str, raw_args: str) -> str:
    """The step's name, with what is being made when the call says so."""
    try:
        args = json.loads(raw_args or "{}")
        kind = KIND_WORDS.get(str(args.get("kind") or args.get("document")))
    except (ValueError, AttributeError):
        kind = None
    if kind and name == "make_document":
        return f"Making the {kind}"
    if kind and name == "schedule_report":
        return f"Scheduling the {kind}"
    return LABELS[name]


def same_call(raw_args: str) -> str:
    """The arguments in one fixed form, to tell when a call is made twice."""
    try:
        return json.dumps(json.loads(raw_args or "{}"), sort_keys=True)
    except ValueError:
        return raw_args


# On Groq's free plan (8,000 tokens a minute) the prompt has no room for every tool: these are offered when the
# message, or the one it follows, asks for something to be done.
DOING = re.compile(
    r"\b(make|create|build|prepare|draft|write|generate|deck|brief|playbook|compar(e|ison)|exposure|continuity|slides?|presentation|report|register|document|schedule|remind|"
    r"every (day|week|month|morning|weekday|\w+day)|daily|weekly|monthly|tell me when|let me know|alert me|watch|notify|"
    r"remember|forget|share|post|channel|approv\w*|acknowledge|dismiss|mitigat\w*|reopen|assign|ask \w+ to|tasks?|pause|resume|"
    r"delete|cancel|open|go to|take me|chang(e|ed|es)|since)\b",
    re.I,
)
CORE = frozenset({"list_risks", "get_risk", "find_entities"})


def for_small_model(known: Collection[str], history: list[dict], question: str, files: bool) -> frozenset[str]:
    """The tools to offer where the prompt must stay small."""
    lately = " ".join([question, *(m["text"] for m in history[-2:] if m["role"] == "user")])
    if DOING.search(lately):
        return CORE | SMALL
    return CORE if files else frozenset(known) - TOOLS.keys()


# --- "I've done it" ------------------------------------------------------------------------------------------------

_I_HAVE = r"\bI(?:['’]ve|\s+have|['’]d)?\s+(?:(?:just|now|also|already|successfully)\s+)*(?:gone ahead and\s+)?"
# "I made nothing" is the truth, not a claim.
_BUT_NOTHING = r"(?!\s+(?:nothing|none|no)\b)"
MADE = re.compile(_I_HAVE + r"(made|created|prepared|generated|built|scheduled|set up|saved|remembered|deleted|removed|paused|"
                  r"resumed|cancell?ed|forgotten|added|updated)\b" + _BUT_NOTHING, re.I)  # fmt: skip
SHARED = re.compile(_I_HAVE + r"(acknowledged|dismissed|reopened|marked|posted|shared|sent|emailed|assigned|asked|notified|told|"
                    r"messaged|informed)\b" + _BUT_NOTHING, re.I)  # fmt: skip


def untrue_claim(text: str, *, did: list[str], proposed: list[str], before: list[dict]) -> str | None:
    """Words that claim an action nothing in this chat carried out ("I've posted"), as written; None when all is
    true. ``before``: what earlier replies made, and what became of what they proposed."""
    confirmed = any(x.get("state") == "done" for x in before)
    if (m := SHARED.search(text)) and not confirmed:
        return m[0]
    if (m := MADE.search(text)) and not did and not proposed and not before:
        return m[0]
    return None


# --- the tools -------------------------------------------------------------------------------------------------------


def _moment(conn, text: str, now: datetime) -> datetime:
    words = " ".join(text.casefold().replace("_", " ").split())
    words = re.sub(r"^(since|the|last|past|on)\s+(?!visit)", "", re.sub(r"^since\s+", "", words))
    midnight = datetime.combine(now.date(), time(), now.tzinfo)
    if words in ("last visit", "i was last here", "my last visit"):
        row = conn.execute("SELECT prev_seen_at FROM biz.agent_prefs").fetchone()
        if row is None or row["prev_seen_at"] is None:
            raise ToolError("there is no earlier visit on record; use '7 days' or a date")
        return row["prev_seen_at"]
    if words in ("today", "yesterday"):
        return midnight - timedelta(days=words == "yesterday")
    if words in DAYS:
        return midnight - timedelta(days=(now.weekday() - DAYS.index(words) - 1) % 7 + 1)
    if m := re.fullmatch(r"(\d{1,3}|an?|this)?\s*(hour|day|week|month)s?(?: ago)?", words):
        n = int(m[1]) if m[1] and m[1].isdigit() else 1
        if m[2] == "hour":
            return now - timedelta(hours=n)
        return midnight - timedelta(days=n * {"day": 1, "week": 7, "month": 30}[m[2]])
    try:
        moment = datetime.combine(date.fromisoformat(words), time(), now.tzinfo)
    except ValueError:
        raise ToolError("say since when: a weekday, 'yesterday', 'last visit', '7 days' or YYYY-MM-DD") from None
    if moment > now:
        raise ToolError(f"that day has not come yet; today is {now.date().isoformat()}")
    return moment


def what_changed(ctx, args: WhatChanged, asked: Asking) -> tuple[dict, dict]:
    from api.agent import changes

    now = asked.now()
    with ctx.tx() as conn:
        moment = _moment(conn, args.since, now)
        out = changes.since(conn, ctx.workspace_id, moment.astimezone(UTC), now=now.astimezone(UTC), timezone=asked.timezone)
    result = {"summary": out["text"], "since": day_words(moment.astimezone(now.tzinfo)), "total": out["total"]}
    for k in ("new", "up", "down", "closed"):
        result[k] = [{x: c[x] for x in ("risk_id", "name", "entity", "before", "after", "level")} for c in out[k]]
    return fit(result), {"kind": "changes", "changes": out}


def _document_words(doc: dict) -> dict:
    return {"title": doc["title"], "kind": KIND_WORDS[doc["kind"]], "from_todays_data": doc["summary"],
            "downloads_as": [FORMAT_WORDS[f] for f in doc["formats"]], "where": "Documents"}  # fmt: skip


def _about(conn, kind: str, named: list[str] | None) -> dict | None:
    """The ids of what the person named, for a playbook or a comparison; other documents are about everything."""
    if not named or kind not in ("incident_playbook", "supplier_comparison"):
        return None
    if kind == "incident_playbook":
        return {"risk_id": find_risk(conn, named[0])["id"]}
    rows = conn.execute("SELECT id, name FROM biz.entities WHERE kind = 'supplier' ORDER BY name, id LIMIT 2000").fetchall()
    return {"supplier_ids": list(dict.fromkeys(str(pick("supplier", n, rows, lambda r: r["name"])["id"]) for n in named))}


def make_document(ctx, args: MakeDocument, asked: Asking) -> tuple[dict, dict]:
    note, left_out = args.note or "", False
    said = words_of(asked.said)
    if note and len(words_of(note) & said) < 0.6 * len(words_of(note)):
        note, left_out = "", True  # a document holds stored rows and the person's own words, never the model's
    doc, tell = kit_make.compose(ctx, args, asked, note, lambda conn, kind: _about(conn, kind, args.about))
    result = {"done": f"**{doc['title']}** is ready, from today's data: {doc['summary']}. It is in Documents.",
              **({"tell_them": tell} if tell else {}),
              **_document_words(doc)}  # fmt: skip
    if left_out:
        result["note"] = "your note was left out: only the person's own words go into a document"
    return result, {"kind": "document", "document": doc}


def _next_words(task: dict, asked: Asking) -> str | None:
    from api.agent import schedule

    at = task.get("next_run_at")
    return schedule.moment(datetime.fromisoformat(at), asked.timezone) if at else None


def schedule_report(ctx, args: ScheduleReport, asked: Asking) -> tuple[dict, dict]:
    from api.agent import tasks

    now = asked.now()
    if args.cadence == "weekly" and args.weekday is None:
        raise ToolError("ask which day of the week")
    if args.cadence == "monthly" and args.month_day is None:
        raise ToolError("ask which day of the month")
    day = None
    if args.cadence == "once":
        later_today = args.time > f"{now:%H:%M}"
        day = day_of(args.date, now.date()) if args.date else now.date() + timedelta(days=not later_today)
        if day == now.date() and not later_today:
            raise ToolError(f"{args.time} today has passed; it is {now:%H:%M}. Ask for another time")
    report = {"document": args.document, "cadence": args.cadence, "time": args.time, "timezone": asked.timezone,
              "weekday": DAYS.index(args.weekday) if args.weekday and args.cadence == "weekly" else None,
              "month_day": args.month_day if args.cadence == "monthly" else None, "date": day.isoformat() if day else None}  # fmt: skip
    with ctx.tx() as conn:
        for t in tasks.listing(conn)["items"]:
            if t["state"] == "active" and t["report"] and all(t["report"].get(k) == v for k, v in report.items()):
                raise ToolError(f"this is scheduled already: “{t['title']}”, {t['summary']}. Tell the person; nothing new was made")
        task = tasks.create(conn, ctx, title=args.title, report=report)
    after = _next_words(task, asked)
    done = f"**{task['title']}** is set: {task['summary'][:1].lower()}{task['summary'][1:]}. Each one will be in Tasks."
    return {"done": done, "title": task["title"], "when": task["summary"], "first_run": after, **times(args.time),
            "where": "Tasks"}, {"kind": "task", "task": task}  # fmt: skip


def watch(ctx, args: Watch, asked: Asking) -> tuple[dict, dict]:
    from api.agent import tasks

    source = args.target == "source"
    if args.target != "any_risk" and not args.name:
        raise ToolError(f"ask which {args.target}")
    with ctx.tx() as conn:
        target_id = None
        if args.target == "risk":
            target_id = find_risk(conn, args.name)["id"]
        elif args.target in ("supplier", "route"):
            rows = conn.execute("SELECT id, name FROM biz.entities WHERE kind = %s ORDER BY name, id LIMIT 2000", (args.target,))
            target_id = str(pick(args.target, args.name, rows.fetchall(), lambda r: r["name"])["id"])
        elif source:
            rows = conn.execute("SELECT id, name FROM biz.sources ORDER BY name, id").fetchall()
            target_id = str(pick("source", args.name, rows, lambda r: r["name"])["id"])
        what = {"target": args.target, "target_id": target_id, "threshold": None if source else args.limit or WATCH_AT,
                "stale_hours": (args.hours or STALE_HOURS) if source else None}  # fmt: skip
        for t in tasks.listing(conn)["items"]:
            if t["state"] == "active" and t["watch"] and all(t["watch"].get(k) == v for k, v in what.items()):
                raise ToolError(f"this is watched already: “{t['title']}”. Tell the person; nothing new was made")
        task = tasks.create(conn, ctx, watch=what)
    found, already = task["watch"], task["last_result"]
    # Over the limit from the start: that is an alert now, and the next one comes only after it went under again.
    done = (f"**{task['title']}** is set. {already['headline']} I'll tell you again when it goes under the limit and "
            "reaches it once more." if already else
            f"**{task['title']}** is set: {task['summary'][:1].lower()}{task['summary'][1:]}. I'll tell you in Tasks.")  # fmt: skip
    result = {"done": done, "title": task["title"], "when": task["summary"], "checked": "every time the data updates",
              "where": "Tasks"}  # fmt: skip
    if found.get("current") is not None:
        result["hours_since_update" if source else "score_now"] = found["current"]
        if not source:
            result["level_now"] = names.level(found["current"])
        result["over_the_limit_now"] = bool(found.get("above"))
    return result, {"kind": "task", "task": task}


def list_tasks(ctx, args: ListTasks, asked: Asking) -> tuple[dict, dict]:
    from api.agent import tasks

    with ctx.tx() as conn:
        out = tasks.listing(conn)
    kinds = {"report": "scheduled report", "watch": "alert", "job": "work you were given"}
    rows = [{"title": t["title"], "what": kinds[t["kind"]], "when": t["summary"],
             "state": t["state"], **({"now": t["run"]["state"]} if t["run"] else {}), "next": _next_words(t, asked),
             "last_result": t["last_result"]["headline"] if t["last_result"] else None} for t in out["items"]]  # fmt: skip
    result = {"tasks": rows, "total": len(rows), "unread_results": out["unread"]}
    return fit(result), {"kind": "open", "link": {"label": "Open Tasks", "to": "/agent?view=tasks"}}


def change_task(ctx, args: ChangeTask, asked: Asking) -> tuple[dict, dict | None]:
    from api.agent import jobs, tasks

    wanted(asked, WANTS["change_task"])
    with ctx.tx() as conn:
        rows = tasks.listing(conn)["items"]
        if not rows:
            raise ToolError("this person has no scheduled reports or alerts")
        ref = as_uuid(args.task)
        found = next((t for t in rows if ref and t["id"] == str(ref)), None) or pick(
            "task", args.task, rows, lambda t: t["title"], lambda t: f"{t['summary']} {KIND_WORDS.get((t['report'] or {}).get('document'), '')}")
        title = found["title"]
        if args.action == "delete":
            tasks.delete(conn, UUID(found["id"]))
            return {"done": f"**{title}** and its results are deleted.", "title": title, "state": "deleted"}, None
        if args.action == "stop" and jobs.stop(conn, UUID(found["id"])):
            return {"done": f"I'm stopping **{title}** and keep what is done so far.", "title": title}, {"kind": "task", "task": tasks.get(conn, UUID(found["id"]))}
        if args.action == "run" and found["job"]:  # put in line; the page starts it
            row = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %s", (found["id"],)).fetchone()
            if jobs.queue(conn, row, trigger="hand") is None:
                raise ToolError(f"“{title}” is running already")
            return {"done": f"I've started **{title}**.", "title": title}, {"kind": "task", "task": tasks.get(conn, row["id"])}
        if args.action != "run":
            state = "paused" if args.action in ("pause", "stop") else "active"
            if found["state"] == state:
                raise ToolError(f"“{title}” is {state} already")
            task = tasks.set_state(conn, UUID(found["id"]), state)
    if args.action == "run":  # a report or a watch, outside the transaction above
        ran = tasks.run_now(ctx.state.db, ctx, UUID(found["id"]))
        with ctx.tx() as conn:
            task = tasks.get(conn, UUID(found["id"]))
        return {"done": f"**{title}** has run. {ran['headline']}", "title": title}, {"kind": "task", "task": task}
    after = _next_words(task, asked)
    done = f"**{title}** is paused." if state == "paused" else f"**{title}** is running again." + (f" Next: {after}." if after else "")
    return {"done": done, "title": title, "state": state, "next": after}, {"kind": "task", "task": task}


def remember(ctx, args: Remember, asked: Asking) -> tuple[dict, dict]:
    from api.agent import memory

    wanted(asked, WANTS["remember"])
    if args.where == "company":
        from api.agent import kit_team

        text = memory.checked(args.text)
        with ctx.tx() as conn:
            editor(ctx)
            if any(memory.covers(n["text"], text) for n in memory.shared(conn)):
                raise ToolError("the company's memory already has a note that says this")
        return {"proposed": f"Add to company memory: “{text}”", "waiting_for": "the person's click on the card"}, \
            kit_team.note_card(text)
    with ctx.tx() as conn:
        if not memory.enabled(conn):
            raise ToolError("memory is switched off, so nothing was saved. The person can switch it on in Memory")
        note = memory.add(conn, ctx, args.text)
    return {"done": f"Noted: “{note['text']}”.", "where": "Memory"}, {"kind": "note", "note": note, "removed": False}


def forget(ctx, args: Forget, asked: Asking) -> tuple[dict, dict]:
    from api.agent import memory

    wanted(asked, WANTS["forget"])
    with ctx.tx() as conn:
        view = memory.view(conn)
        notes = view["items"] + view["company"]
        if not notes:
            raise ToolError("there are no saved notes")
        note = pick("note", args.note, notes, lambda n: n["text"])
        if "added_by" in note:  # the company's: others read it, so removing it waits for a click
            from api.agent import kit_team

            editor(ctx)
            return {"proposed": f"Remove from company memory: “{note['text']}”"}, kit_team.note_card(note["text"], remove=note["id"])
        memory.remove(conn, UUID(note["id"]))
    return {"done": f"Forgotten: “{note['text']}”."}, {"kind": "note", "note": note, "removed": True}


PAGES = {
    "map": ("Open the map", "/dashboard"), "scenarios": ("Open Scenarios", "/scenarios"), "sources": ("Open Sources", "/connect"),
    "compliance": ("Open Compliance", "/compliance"), "admin": ("Open Admin", "/admin"),
    "executive_overview": ("Open the Executive overview", "/executive"), "tasks": ("Open Tasks", "/agent?view=tasks"),
    "executive_brief": ("Open the Executive brief", "/executive?panel=brief"), "memory": ("Open Memory", "/agent?view=memory"),
    "documents": ("Open Documents", "/agent?view=documents"),
}  # fmt: skip


def open_page(ctx, args: OpenPage, asked: Asking) -> tuple[dict, dict]:
    with ctx.tx() as conn:
        if args.page == "risk":
            if not args.risk:
                raise ToolError("ask which risk")
            risk = find_risk(conn, args.risk)
            words, to = f"Open {risk['name']}", path_to(ctx, f"/risks/{risk['id']}")
        elif args.page == "risks":
            words, to = "Open Risks", path_to(ctx, "/register", category=args.category)
            if args.search:
                rows = conn.execute("SELECT id, name FROM biz.entities WHERE lower(name) = lower(%s) LIMIT 2", (args.search,)).fetchall()
                one = {"entity": str(rows[0]["id"])} if len(rows) == 1 else {"q": args.search}
                words, to = f"Open Risks for {args.search}", path_to(ctx, "/register", category=args.category, **one)
            elif args.category:
                words = f"Open {names.category_name(args.category)} risks"
        else:
            if args.page == "admin" and (ROLE_RANK[ctx.role] < ROLE_RANK["admin"] or ctx.portal_role == "executive"):
                raise ToolError("the Admin page is only for the workspace's admins; this person is not one")
            words, path = PAGES[args.page]
            if args.page == "map" and ctx.portal_role == "executive":
                words, path = PAGES["executive_overview"]
            to = path if "?" in path else path_to(ctx, path)
    return {"ready": f"a button is on the card: {words}"}, {"kind": "open", "link": {"label": words, "to": to}}


STATUS_WORDS = {
    # status: (title, button, once done, what it means)
    "acknowledged": ("Acknowledge {}", "Acknowledge", "Acknowledged", "Its status becomes Acknowledged for everyone in {}."),
    "mitigating": ("Mark {} as mitigating", "Mark mitigating", "Marked as mitigating", "Its status becomes Mitigating for everyone in {}."),
    "dismissed": ("Dismiss {}", "Dismiss", "Dismissed",
                  "It leaves the list of open risks for everyone in {}. You can find it again under Filters, Dismissed."),
    "open": ("Reopen {}", "Reopen", "Reopened", "Its status becomes Open for everyone in {}."),
}  # fmt: skip


def _scored(risk: dict) -> str:
    return f"{risk['score']:g} ({names.LEVEL_NAMES[names.level(risk['score'])]})"


def propose_risk_status(ctx, args: ProposeRiskStatus, asked: Asking) -> tuple[dict, dict]:
    with ctx.tx() as conn:
        editor(ctx)
        risk = find_risk(conn, args.risk)
        company = stories.workspace(conn, ctx.workspace_id)["name"]
    if risk["status"] == args.status:
        raise ToolError(f"“{risk['name']}” is {args.status} already")
    if risk["status"] == "resolved":
        raise ToolError(f"“{risk['name']}” is resolved: its reports ended, so its status cannot be changed")
    title, confirm, done, means = STATUS_WORDS[args.status]
    reach = risk["story"]["entity_count"]
    who = risk["entity"]["name"] + (f" and {reach - 1} more" if reach > 1 else "")
    card = proposal("risk_status", title=title.format(risk["name"]), confirm=confirm, done=done,
                     detail=f"Scored {_scored(risk)}, touching {who}. {means.format(company)}",
                     link={"label": "Open the risk", "to": f"/risks/{risk['id']}"},
                     payload={"risk_id": risk["id"], "status": args.status, "from": risk["status"]})  # fmt: skip
    return {"proposed": card["title"], "score": risk["score"], "level": names.level(risk["score"]), "touches": who,
            "status_now": risk["status"], "waiting_for": "the person's click on the card"}, card  # fmt: skip


def _own_document(conn, ref: str) -> dict:
    from api.agent import documents

    rows = documents.listing(conn)
    if not rows:
        raise ToolError("this person has no documents yet; make one first with make_document, then share it")
    if ref_id := as_uuid(ref):
        found = next((d for d in rows if d["id"] == str(ref_id)), None)
        if found is None:
            raise ToolError("no document with this id; give its title")
        return found
    # "the board deck" is the latest one, when there are several of the kind
    wanted = words_of(ref) - {"latest", "last", "newest", "document", "deck" if "deck" in ref.casefold() else ""}
    fits = [d for d in rows if wanted <= words_of(f"{d['title']} {KIND_WORDS[d['kind']]}")] if wanted else rows
    exact = [d for d in rows if d["title"].casefold() == ref.casefold()]
    fits = exact or fits
    if fits and (len({d["kind"] for d in fits}) == 1 or not wanted):
        return fits[0]
    return pick("document", ref, fits or rows, lambda d: d["title"], lambda d: KIND_WORDS[d["kind"]])


def propose_channel_post(ctx, args: ProposeChannelPost, asked: Asking) -> tuple[dict, dict]:
    from api.agent import channels

    # A mention would ask the Agent in the channel, which is not what is being confirmed here.
    text = re.sub(r"@+(?=riskpredict\b)", "", args.text, flags=re.I)
    sourced(asked, text, "post")
    if args.approver and not args.document:
        raise ToolError("an approval needs a document: ask which one, or make one first")
    if not text and not args.document:
        raise ToolError("ask what to post")
    with ctx.tx() as conn:
        channel = channels.find(conn, ctx, args.channel)
        if channel is None:
            seen = ", ".join(f"#{c['name']}" for c in channels.visible(conn, ctx)[:12])
            raise ToolError(f"there is no channel called “{args.channel}”. " + (f"There are: {seen}" if seen else
                            "There are none yet; the person can start one under Channels"))  # fmt: skip
        doc = _own_document(conn, args.document) if args.document else None
        person = find_person(conn, ctx, args.approver) if args.approver else None
    if person and person["id"] == ctx.user_id:
        raise ToolError("nobody approves their own document; ask who else should approve it")
    if person and str(person["id"]) not in {str(m["id"]) for m in channel["members"]}:
        raise ToolError(f"{person['name']} is not on #{channel['name']}, so cannot approve there; choose another channel or person")
    lines = [f"“{text}”"] if text else []
    if doc:
        lines.append(f"Shares “{doc['title']}” ({doc['summary']}).")
    if person:
        lines.append(f"Asks {person['name']} to approve it.")
    card = proposal("channel_post", title=f"Post to #{channel['name']}", detail="\n".join(lines),
                     confirm=f"Post to #{channel['name']}", done="Posted",
                     link={"label": f"Open #{channel['name']}", "to": f"/agent?channel={channel['id']}"},
                     payload={"channel_id": channel["id"], "body": text, "document_id": doc["id"] if doc else None,
                              "document_version": doc["version"] if doc else None,
                              "approver_id": str(person["id"]) if person else None})  # fmt: skip
    return {"proposed": f"{card['title']}: {' '.join(lines)}", "waiting_for": "the person's click on the card"}, card


TOOLS: dict[str, tuple[type[Args], Callable]] = {
    "what_changed": (WhatChanged, safely(what_changed)),
    "make_document": (MakeDocument, safely(make_document)),
    "schedule_report": (ScheduleReport, safely(schedule_report)),
    "watch": (Watch, safely(watch)),
    "list_tasks": (ListTasks, safely(list_tasks)),
    "change_task": (ChangeTask, safely(change_task)),
    "remember": (Remember, safely(remember)),
    "forget": (Forget, safely(forget)),
    "open_page": (OpenPage, safely(open_page)),
    "propose_risk_status": (ProposeRiskStatus, safely(propose_risk_status)),
    "propose_tasks": (ProposeTasks, safely(propose_tasks)),
    "propose_task_change": (ProposeTaskChange, safely(propose_task_change)),
    "propose_channel_post": (ProposeChannelPost, safely(propose_channel_post)),
}
SMALL = frozenset(TOOLS) - {"propose_task_change"}  # what a model with little room is offered: these, never the kits'

# --- the other parts' tools ------------------------------------------------------------------------------------------------

from api.agent.kits import ALL as KITS  # noqa: E402  (they are built from toolbase, not from this module)

for _kit in KITS:
    for _tool in _kit.tools:
        _name = _tool.schema["function"]["name"]
        SCHEMAS.append(_tool.schema)
        TOOLS[_name] = (_tool.args, safely(_tool.run, _tool.wants))
        LABELS[_name] = _tool.label
        ACTIONS |= {_name} if _tool.acts else set()
        OUTSIDE |= {_name} if _tool.outside else set()
assert [s["function"]["name"] for s in SCHEMAS] == list(TOOLS) and TOOLS.keys() >= ACTIONS and LABELS.keys() == TOOLS.keys()

SLIM = {"make_document": {"about", "parts", "slides", "audience", "branding", "template"}, "remember": {"where"}}  # what that model is not told a tool can take
SHORT = {"remember": "Save a note about how this person wants to work, when they ask you to remember something."}


def slim(schemas: list[dict]) -> list[dict]:
    """The same tools with fewer arguments, for a model with little room."""
    out = []
    for s in schemas:
        f, drop = s["function"], SLIM.get(s["function"]["name"])
        if drop:
            p = f["parameters"]
            kept = {k: v for k, v in p["properties"].items() if k not in drop}
            s = {**s, "function": {**f, "description": SHORT.get(f["name"], f["description"]), "parameters": {**p, "properties": kept}}}
        out.append(s)
    return out


def instructions(offered: Collection[str]) -> str:
    """What the model is told about these tools: the lines of each part that has a tool on offer."""
    out = INSTRUCTIONS if ACTIONS & SMALL & set(offered) else ""
    for kit in KITS:
        if kit.instructions and any(t.schema["function"]["name"] in offered for t in kit.tools):
            out += "\n" + kit.instructions.strip("\n")
    return out
