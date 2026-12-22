"""The team's work, in the app's own two task systems: mitigation tasks on risks and compliance tasks.

Read together for the Agent (``team_tasks`` in ``kit_lookups.py``) and proposed to it (``propose_tasks``,
``propose_task_change`` in ``tools.py``). Nothing here writes: a proposal waits for the click and ``proposals.py``
carries it out with the normal endpoints.

An open task on the same risk or regulation that already says the same is never made a second time: the person is told
who has it and when it is due instead.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import Field

from api.agent import naming
from api.agent.toolbase import (
    Args, Asking, Lower, Name, as_uuid, day_of, day_words, editor, find_person, find_risk, path_to, pick, proposal, sourced, words_of,
)  # fmt: skip
from api.assistant.toolkit import ToolError
from api.core import serialize as ser

READ = 500  # tasks of each kind: more than a small team has open
MAX_TASKS = 8
STATUS = {"not_started": "Not started", "in_progress": "In progress", "blocked": "Blocked", "complete": "Done"}
SAME_ENOUGH = 0.7  # of the words of two titles together, shared: the same task


# --- reading ----------------------------------------------------------------------------------------------------------


def story_rows(conn, risk_id: str) -> list[dict]:
    """The rows (``id``, ``status``) of one risk as the app shows it, a kind of risk at one place; the given one first."""
    key = ser.place_key_sql
    return conn.execute(
        f"SELECT r.id, r.status FROM biz.risks r JOIN biz.entities e ON e.workspace_id = r.workspace_id AND e.id = r.entity_id"
        f" JOIN (SELECT a.category, {key('a', 'b')} AS key FROM biz.risks a JOIN biz.entities b"
        "        ON b.workspace_id = a.workspace_id AND b.id = a.entity_id WHERE a.id = %(id)s) s"
        f"   ON s.category = r.category AND s.key = {key('r', 'e')}"
        " ORDER BY r.id = %(id)s DESC, r.score DESC, r.id",
        {"id": risk_id},
    ).fetchall()


def risk_names(conn, ids: list[str]) -> dict[str, str]:
    """A mitigation task's risk, by the name the app shows. A task whose risk is gone has no name here."""
    wanted = [str(u) for u in (as_uuid(i) for i in ids) if u]
    if not wanted:
        return {}
    rows = conn.execute(ser.RISK_SELECT + " WHERE r.id = ANY(%s::uuid[])", (wanted,)).fetchall()
    return {str(r["id"]): naming.story_name(ser.risk(r)) for r in rows}


def load(conn, *, done: bool = False) -> list[dict]:
    """Both kinds of task together, open ones only unless ``done``; the soonest due first."""
    where = "" if done else " WHERE t.status <> 'complete'"
    risk = conn.execute(f"SELECT t.* FROM biz.mitigation_tasks t{where} ORDER BY t.due_date NULLS LAST, t.created_at, t.id"
                        " LIMIT %s", (READ,)).fetchall()  # fmt: skip
    rules = conn.execute("SELECT t.*, r.code, r.title AS regulation FROM biz.compliance_tasks t"
                         " LEFT JOIN biz.compliance_regulations r ON r.id = t.regulation_id"
                         f"{where} ORDER BY t.due_date NULLS LAST, t.created_at, t.id LIMIT %s", (READ,)).fetchall()  # fmt: skip
    called = risk_names(conn, [t["risk_id"] for t in risk])

    def one(t: dict, kind: str, about: str, to: str) -> dict:
        return {"id": str(t["id"]), "kind": kind, "title": t["title"], "who": t["assignee_name"] or None, "due": t["due_date"],
                "status": t["status"], "about": about, "to": to, "risk_id": t.get("risk_id"),
                "regulation_id": str(t["regulation_id"]) if t.get("regulation_id") else None,
                "priority": t.get("priority"), "evidence": t.get("evidence_note")}  # fmt: skip

    out = [one(t, "risk", called.get(t["risk_id"], "A risk that is gone"),
               f"/risks/{t['risk_id']}" if t["risk_id"] in called else "/register") for t in risk]  # fmt: skip
    out += [one(t, "compliance", t["code"] or "Compliance", "/compliance?tab=tasks") for t in rules]
    return sorted(out, key=lambda t: (t["status"] == "complete", t["due"] or date.max))


def days_late(task: dict, today: date) -> int:
    return max((today - task["due"]).days, 0) if task["due"] and task["status"] != "complete" else 0


def day_line(task: dict, today: date) -> str:
    """"4 days late", "Due Friday 26 December", "No day set", "Done"."""
    if task["status"] == "complete":
        return "Done"
    if late := days_late(task, today):
        return f"{late} day{'' if late == 1 else 's'} late"
    if not task["due"]:
        return "No day set"
    return "Due today" if task["due"] == today else f"Due {day_words(task['due'])}"


def _said(title: str) -> set[str]:
    return {w.removesuffix("s") if len(w) > 3 else w for w in words_of(title)}


def says_the_same(a: str, b: str) -> bool:
    one, two = _said(a), _said(b)
    if not one or not two:
        return a.strip().casefold() == b.strip().casefold()
    short, long = sorted((one, two), key=len)
    return (len(short) >= 3 and short <= long) or len(one & two) / len(one | two) >= SAME_ENOUGH


def already(conn, tasks: list[dict], item: dict) -> dict | None:
    """The open task that already says what ``item`` (a proposed one, as it is in a payload) says."""
    if item["kind"] == "risk":
        ids = {str(r["id"]) for r in story_rows(conn, item["risk_id"])}
        near = [t for t in tasks if t["kind"] == "risk" and t["risk_id"] in ids]
    else:
        near = [t for t in tasks if t["kind"] == "compliance"
                and (not item["regulation_id"] or t["regulation_id"] in (None, item["regulation_id"]))]  # fmt: skip
    return next((t for t in near if t["status"] != "complete" and says_the_same(t["title"], item["title"])), None)


def has_it(task: dict) -> str:
    """"Bilal Khan has it, due Friday 26 December"."""
    who = f"{task['who']} has it" if task["who"] else "nobody has it yet"
    return who + (f", due {day_words(task['due'])}" if task["due"] else ", with no day set")


# --- proposing tasks ------------------------------------------------------------------------------------------------


class TaskItem(Args):
    title: str = Field(min_length=1, max_length=300)
    risk: Name | None = None
    compliance: bool = False
    regulation: Name | None = None
    assignee: Name | None = None
    due: str | None = Field(default=None, max_length=20)
    priority: Annotated[Literal["low", "medium", "high", "critical"], Lower] | None = None


class ProposeTasks(Args):
    tasks: list[TaskItem] = Field(min_length=1, max_length=MAX_TASKS)


def _regulation(conn, ref: str) -> dict:
    rows = conn.execute("SELECT id, code, title FROM biz.compliance_regulations ORDER BY code, id LIMIT 500").fetchall()
    return pick("regulation", ref, rows, lambda r: r["code"], lambda r: r["title"]) if not (
        hit := [r for r in rows if r["title"].casefold() == ref.casefold()]) else hit[0]


def _item(conn, ctx, one: TaskItem, asked: Asking) -> tuple[dict, str]:
    """One task as it will be saved, and what it is about in words."""
    sourced(asked, one.title, "task")
    for_rules = one.compliance or bool(one.regulation)
    if bool(one.risk) == for_rules:
        raise ToolError(f"“{one.title[:60]}” needs one of the two: `risk` for a task on a risk, or `compliance` "
                        "(with `regulation` if one was named) for a compliance task")  # fmt: skip
    person = find_person(conn, ctx, one.assignee) if one.assignee else None
    due = day_of(one.due, asked.now().date()) if one.due else None
    title = one.title[:1].upper() + one.title[1:]
    out = {"kind": "compliance" if for_rules else "risk", "title": title, "assignee_name": person["name"] if person else None,
           "due_date": due.isoformat() if due else None, "risk_id": None, "regulation_id": None, "priority": None}  # fmt: skip
    if for_rules:
        rule = _regulation(conn, one.regulation) if one.regulation else None
        out.update(regulation_id=str(rule["id"]) if rule else None, priority=one.priority or "medium")
        return out, rule["code"] if rule else "Compliance"
    risk = find_risk(conn, one.risk)
    out["risk_id"] = risk["id"]
    return out, risk["name"]


def _place(ctx, item: dict) -> dict:
    """Where a task lives once it is added."""
    if item["kind"] == "compliance":
        return {"label": "Open Compliance", "to": path_to(ctx, "/compliance", tab="tasks")}
    return {"label": "Open the risk", "to": path_to(ctx, f"/risks/{item['risk_id']}")}


def propose_tasks(ctx, args: ProposeTasks, asked: Asking) -> tuple[dict, dict]:
    with ctx.tx() as conn:
        editor(ctx)
        open_now = load(conn)
        new: list[tuple[dict, str]] = []
        there: list[dict] = []
        for one in args.tasks:
            item, about = _item(conn, ctx, one, asked)
            if found := already(conn, open_now, item):
                there.append({**found, "asked": item["title"]})
            elif not any(n["risk_id"] == item["risk_id"] and n["regulation_id"] == item["regulation_id"]
                         and says_the_same(n["title"], item["title"]) for n, _ in new):  # fmt: skip
                new.append((item, about))
    today = asked.now().date()
    told = [{"title": t["title"], "on": t["about"], "who": t["who"], "due": day_words(t["due"]) if t["due"] else None,
             "say": f"“{t['title']}” is on the list already: {has_it(t)}."} for t in there]  # fmt: skip
    if not new:
        rows = [{"title": t["title"], "person": t["who"] or "Nobody yet", "day": day_line(t, today), "late": bool(days_late(t, today)),
                 "about": t["about"], "link": {"label": "Open", "to": t["to"]}} for t in there]  # fmt: skip
        return {"already": told, "note": "nothing new was proposed; say who has each one and when it is due"}, {
            "kind": "team_tasks", "title": "Already on the team's list", "total": len(rows), "rows": rows}  # fmt: skip

    items, listed = [], []
    for item, about in new:
        due = date.fromisoformat(item["due_date"]) if item["due_date"] else None
        parts = [item["assignee_name"] or "Nobody yet", f"due {day_words(due)}" if due else "no day set", about]
        items.append({"title": item["title"], "detail": " · ".join(parts), "link": _place(ctx, item)})
        listed.append({"title": item["title"], "who": item["assignee_name"], "due": day_words(due) if due else None, "on": about})
    n = len(new)
    people = {i["assignee_name"] for i, _ in new}
    one_person = next(iter(people)) if len(people) == 1 else None
    if n == 1:
        title = f"Add a task for {one_person}" if one_person else "Add a task"
    else:
        title = f"Give {one_person or 'the team'} {n} tasks"
    places = {i["link"]["to"]: i["link"] for i in items}
    link = next(iter(places.values())) if len(places) == 1 else {"label": "Open Risks", "to": path_to(ctx, "/register")}
    card = proposal("tasks", title=title, detail=None, confirm=f"Add {n} tasks" if n > 1 else "Add task",
                    done="Tasks added" if n > 1 else "Task added", link=link, payload={"tasks": [i for i, _ in new]})  # fmt: skip
    card["items"] = items
    result = {"proposed": title, "count": n, "tasks": listed, "waiting_for": "the person's click on the card"}
    if told:
        result["already"] = told
    return result, card


# --- proposing a change to a task -----------------------------------------------------------------------------------


class ProposeTaskChange(Args):
    task: Annotated[str, Field(min_length=1, max_length=300)]
    assignee: Name | None = None
    due: str | None = Field(default=None, max_length=20)
    status: Annotated[Literal["not_started", "in_progress", "blocked", "complete"], Lower] | None = None
    evidence: str | None = Field(default=None, max_length=1000)


def _find(tasks: list[dict], ref: str) -> dict:
    if not tasks:
        raise ToolError("there are no tasks yet")
    if found := next((t for t in tasks if t["id"] == ref.strip().casefold()), None):
        return found
    open_ones = [t for t in tasks if t["status"] != "complete"]
    for among in (open_ones, tasks):
        exact = [t for t in among if t["title"].casefold() == ref.strip().casefold()]
        if len(exact) == 1:
            return exact[0]
    wanted = words_of(ref)
    hits = [t for t in open_ones if wanted and wanted <= words_of(f"{t['title']} {t['about']} {t['who'] or ''}")]
    if len(hits) == 1:
        return hits[0]
    shown = hits or open_ones or tasks
    choices = "; ".join(f"{t['title']} ({t['about']}, {t['who'] or 'nobody yet'}; id {t['id']})" for t in shown[:8])
    raise ToolError(("that fits more than one task. Ask which one: " if hits else "there is no task like that. There are: ") + choices)


def propose_task_change(ctx, args: ProposeTaskChange, asked: Asking) -> tuple[dict, dict]:
    with ctx.tx() as conn:
        editor(ctx)
        task = _find(load(conn, done=True), args.task)
        person = find_person(conn, ctx, args.assignee) if args.assignee else None
    patch: dict = {}
    words: list[str] = []
    if person and person["name"] != task["who"]:
        patch["assignee_name"] = person["name"]
        words.append(f"Who: {task['who'] or 'nobody yet'} → {person['name']}")
    if args.due:
        due = day_of(args.due, asked.now().date())
        if due != task["due"]:
            patch["due_date"] = due.isoformat()
            words.append(f"Due: {day_words(task['due']) if task['due'] else 'no day set'} → {day_words(due)}")
    if args.status and args.status != task["status"]:
        patch["status"] = args.status
        words.append(f"Status: {STATUS[task['status']]} → {STATUS[args.status]}")
    if args.status == "complete" and task["kind"] == "compliance" and task["status"] != "complete":
        note = " ".join((args.evidence or "").split())
        if note and len(words_of(note) & words_of(asked.said)) >= 0.6 * len(words_of(note)):
            patch["evidence_note"] = note
            words.append(f"Evidence: {note}")
        elif not task["evidence"]:
            raise ToolError("a compliance task is only done with a note on the evidence: ask the person what shows it is done, "
                            "and give their words as `evidence`")  # fmt: skip
    if not patch:
        raise ToolError(f"“{task['title']}” is like that already: {has_it(task)}, {STATUS[task['status']].lower()}")

    name = task["title"] if len(task["title"]) <= 70 else task["title"][:69].rstrip() + "…"
    if list(patch) == ["assignee_name"]:
        title = f"Give “{name}” to {patch['assignee_name']}"
    elif list(patch) == ["due_date"]:
        title = f"Move “{name}” to {day_words(date.fromisoformat(patch['due_date']))}"
    elif patch.get("status") == "complete":
        title = f"Mark “{name}” as done"
    else:
        title = f"Change “{name}”"
    before = {"assignee_name": task["who"], "due_date": task["due"].isoformat() if task["due"] else None, "status": task["status"],
              "evidence_note": task["evidence"]}  # fmt: skip
    where = {"label": "Open Compliance", "to": path_to(ctx, "/compliance", tab="tasks")} if task["kind"] == "compliance" else {
        "label": "Open the risk" if task["to"].startswith("/risks/") else "Open Risks", "to": path_to(ctx, task["to"])}  # fmt: skip
    card = proposal("task_change", title=title, detail="\n".join([f"On {task['about']}.", *words]), confirm="Change the task",
                    done="Task changed", link=where,
                    payload={"kind": task["kind"], "task_id": task["id"], "title": task["title"], "patch": patch,
                             "before": {k: before[k] for k in patch}})  # fmt: skip
    return {"proposed": title, "changes": words, "on": task["about"], "waiting_for": "the person's click on the card"}, card
