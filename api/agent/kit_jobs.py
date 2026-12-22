"""Work handed over: jobs in the person's own words, run at once, on a schedule or when something happens; and which new
risks the Agent tells them about by itself."""

from __future__ import annotations

import re
from datetime import timedelta
from typing import Annotated, Literal

from pydantic import Field

from api.agent import jobs, notices, schedule
from api.agent.toolbase import DAYS, Args, Clock, Kit, Lower, Name, Title, Tool, day_of, find_risk, pick, schema, times
from api.assistant.toolkit import ToolError

When = Literal["now", "once", "daily", "weekdays", "weekly", "monthly", "when_limit"]
Level = Annotated[Literal["now", "daily", "weekly", "never"], Lower] | None


class GiveTask(Args):
    instruction: str = Field(min_length=1, max_length=jobs.INSTRUCTION_CHARS)
    when: Annotated[When, Lower] = "now"
    time: Clock = "09:00"
    weekday: Annotated[Literal[DAYS], Lower] | None = None
    month_day: int | None = Field(default=None, ge=1, le=31)
    date: str | None = Field(default=None, max_length=20)
    watch: Annotated[Literal["any_risk", "risk", "supplier", "route"], Lower] | None = None
    watch_name: Name | None = None
    limit: int | None = Field(default=None, ge=1, le=100)
    research: bool = False
    only_new: bool = False
    post_to: Name | None = None
    give_tasks: bool = False
    title: Title | None = None


class Updates(Args):
    critical: Level = None
    high: Level = None
    medium: Level = None
    low: Level = None


def _watch(conn, args: GiveTask) -> dict:
    target = args.watch or "any_risk"
    if target != "any_risk" and not args.watch_name:
        raise ToolError(f"ask which {target}")
    target_id = None
    if target == "risk":
        target_id = find_risk(conn, args.watch_name)["id"]
    elif target != "any_risk":
        rows = conn.execute("SELECT id, name FROM biz.entities WHERE kind = %s ORDER BY name, id LIMIT 2000", (target,))
        target_id = str(pick(target, args.watch_name, rows.fetchall(), lambda r: r["name"])["id"])
    return {"target": target, "target_id": target_id, "threshold": args.limit or 60}


def give_task(ctx, args: GiveTask, asked) -> tuple[dict, dict]:
    from api.agent import channels, tasks

    now = asked.now()
    if args.when == "weekly" and args.weekday is None:
        raise ToolError("ask which day of the week")
    if args.when == "monthly" and args.month_day is None:
        raise ToolError("ask which day of the month")
    job: dict = {"instruction": args.instruction, "research": args.research, "only_new": args.only_new,
                 "give_tasks": args.give_tasks, "timezone": asked.timezone}  # fmt: skip
    if args.when not in ("now", "when_limit"):
        day = None
        if args.when == "once":
            later_today = args.time > f"{now:%H:%M}"
            day = day_of(args.date, now.date()) if args.date else now.date() + timedelta(days=not later_today)
            if day == now.date() and not later_today:
                raise ToolError(f"{args.time} today has passed; it is {now:%H:%M}. Ask for another time")
        job |= {"cadence": args.when, "time": args.time, "date": day.isoformat() if day else None,
                "weekday": DAYS.index(args.weekday) if args.weekday and args.when == "weekly" else None,
                "month_day": args.month_day if args.when == "monthly" else None}  # fmt: skip
    with ctx.tx() as conn:
        if args.post_to:
            channel = channels.find(conn, ctx, args.post_to)
            if channel is None:
                seen = ", ".join(f"#{c['name']}" for c in channels.visible(conn, ctx)[:12])
                raise ToolError(f"there is no channel called “{args.post_to}”. " + (f"There are: {seen}" if seen else "There are none yet"))
            job["post_channel_id"] = str(channel["id"])
        watch = _watch(conn, args) if args.when == "when_limit" else None
        for t in tasks.listing(conn)["items"]:
            same = t["job"] and t["state"] == "active" and t["job"]["instruction"] == args.instruction.strip()
            if same and (t["watch"] is None) == (watch is None) and t["job"]["cadence"] == job.get("cadence"):
                raise ToolError(f"this is set up already: “{t['title']}”, {t['summary']}. Tell the person; nothing new was made")
        task = tasks.create(conn, ctx, title=args.title, watch=watch, job=job)
        mode = conn.execute("SELECT mode FROM biz.agent_prefs WHERE user_id = biz.current_user_id()").fetchone()
    first = task["next_run_at"]
    out = {"title": task["title"], "when": task["summary"], "where": "Tasks"}
    if args.when == "now":
        done = f"Started “{task['title']}”. It goes on if you leave; the result will be in Tasks and in its own conversation."
    elif args.when == "when_limit":
        done = f"Set up “{task['title']}”: {task['summary'][:1].lower()}{task['summary'][1:]}. It is checked at every data update."
        if task["run"]:
            done += " It is over that limit now, so the work starts right away."
    else:
        out["first_run"] = schedule.moment(schedule.dt.datetime.fromisoformat(first), asked.timezone)
        done = f"Set up “{task['title']}”: {task['summary'][:1].lower()}{task['summary'][1:]}."
        out |= times(args.time)
    if (args.post_to or args.give_tasks) and (mode or {}).get("mode") != "auto":
        done += " What it would post or give the team waits for your OK; on Auto it goes by itself."
    return {"done": done, **out}, {"kind": "task", "task": task}


def updates(ctx, args: Updates, asked) -> tuple[dict, dict]:
    wanted = args.model_dump(exclude_none=True)
    with ctx.tx() as conn:
        chosen = notices.set_settings(conn, ctx, wanted) if wanted else notices.settings(conn)
    words = notices.in_words(chosen)
    done = f"{'From now on' if wanted else 'As it is set'}, I tell you about {words}."
    link = {"label": "Change in Tasks", "to": "/agent?view=tasks&updates=1"}
    return {"done": done, **chosen}, {"kind": "open", "link": link}


KIT = Kit(
    tools=(
        Tool(
            GiveTask, give_task,
            schema("give_task", "Take on work the person describes, to do later, on a schedule, when a score reaches a limit, "
                   "or in the background now (“I'll be back later”). Not for a plain scheduled document (schedule_report) "
                   "or for only being told when a limit is passed (watch).", ("instruction", "when"),
                   instruction="the work, as one clear request in their words, without the timing",
                   when={"type": "string", "enum": list(When.__args__)},
                   time="HH:MM, 24-hour; default 09:00", weekday={"type": "string", "enum": list(DAYS), "description": "for weekly"},
                   month_day={"type": "integer", "description": "for monthly"}, date="for once: YYYY-MM-DD, 'tomorrow' or a weekday",
                   watch={"type": "string", "enum": ["any_risk", "risk", "supplier", "route"], "description": "for when_limit"},
                   watch_name="which risk, supplier or route", limit={"type": "integer", "description": "for when_limit: “above 60” is 60; default 60"},
                   research={"type": "boolean", "description": "it needs the web"},
                   only_new={"type": "boolean", "description": "only when they want to hear just what is new"},
                   post_to="channel to post the result in, only if they asked",
                   give_tasks={"type": "boolean", "description": "only if they asked for tasks to go to the team"},
                   title="only if they named it"),
            "Taking on the task", acts=True,
            wants=re.compile(r"\b(task|every|check|look|investigate|monitor|follow|prepare|when|daily|weekly|later|background|"
                             r"watch|remind|compare|run|tell)\b", re.I),
        ),
        Tool(
            Updates, updates,
            schema("updates", "Set or show which new risks you tell this person about by yourself: for each level at once, "
                   "daily, weekly or never. “Only critical” means critical now and the others never.",
                   **{x: {"type": "string", "enum": ["now", "daily", "weekly", "never"]} for x in reversed(notices.LEVELS)}),
            "Changing what I tell you", acts=True,
            wants=re.compile(r"\b(tell|alert|notif\w*|updates?|summar\w*|only|stop|critical|high|medium|low)\b", re.I),
        ),
    ),
    instructions="""
- Work the person wants done later, again and again, when something happens, or while they are away: give_task, at once, \
without asking them to confirm. When they want it now and are waiting, just do it yourself.
- “Any supplier”, “a supplier's score” or “whenever something goes above 60” is any_risk, which covers every supplier: set it, \
without asking which one.""",
)
