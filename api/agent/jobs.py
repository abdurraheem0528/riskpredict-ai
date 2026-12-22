"""Work in the person's own words (docs/agent.md): "check sanctions every morning", "look into Formosa and write me a report".

A **job** is a task of kind ``job``; a watch may also carry one, to do when it fires. Each **run** is one assistant turn
that nobody is there to answer, kept in the job's own conversation. Where it runs: in the request (started by hand or
from the chat), or on a schedule in the second step of the scheduled job, ``python -m api.agent.jobs --once``.

A run is claimed with one update, so two passes can never do it twice; every step is saved in its own short
transaction, and a run without a sign of life for six minutes counts as interrupted. No transaction is open while the
model answers. What the run would change for others waits for a click, except what was allowed beforehand on the job
while the person is on Auto.

The top of this module needs neither a web framework nor the assistant: the worker imports it to queue and count.
"""

from __future__ import annotations

import argparse
import logging
import re
import time
from datetime import UTC, datetime, timedelta
from uuid import UUID

from psycopg.types.json import Jsonb

from api.agent import Who
from api.agent.schedule import CADENCES, Schedule, ScheduleError, clock, next_run, zone
from api.core import serialize as ser
from api.core.db import set_user, set_workspace
from api.core.errors import Problem, conflict, invalid, not_found

log = logging.getLogger("riskpredict.agent.jobs")

INSTRUCTION_CHARS = 1000
RUN_SECONDS = 240.0  # one run; a request may take 300 s
PASS_SECONDS = 480.0  # one scheduled pass
STALE = timedelta(minutes=6)  # no sign of life for this long: the machine running it is gone
GAP = timedelta(minutes=5)  # between two runs of one job
PERSON_PER_DAY = 25
WORKSPACE_PER_DAY = 100
MAX_STEPS = 30
ANSWER_CHARS = 4000

INTERRUPTED = "It was interrupted."
OURS = "Something went wrong on our side."
UNREACHABLE = "The assistant could not be reached. Try again in a few minutes."
NOTHING = "NOTHING NEW"

# What a job's own turn is never offered: it must not set up more work, or change the person's tasks and notes.
NOT_IN_A_RUN = frozenset({"give_task", "change_task", "schedule_report", "watch", "remember", "forget", "updates"})

RUN_RULES = """THIS IS A TASK this person gave you, and it is running by itself now ({now}). Nobody is watching: never ask a \
question and never end with an offer that needs an answer. Assume the sensible thing, say in one sentence what you \
assumed when it matters, and finish the work with your tools in this turn."""
AGAIN = " Earlier messages in this chat are your earlier runs of this task: say what is new or different since the last one."
ONLY_NEW = (f" They only want to hear about it when something is new since your last run. When nothing is, reply with exactly: {NOTHING}")
LOOK_ONLY = " They asked you only to look and tell them: do not make, change or propose anything."
TEAM_TASKS = " Where something needs doing by someone, propose it as a task with propose_tasks, all on one card."
# What a task says is kept and read after the card was answered, so it must not say the card still waits.
ON_A_CARD = "I put it on a card for your approval."
KEPT = (f" Your answer is kept and read later, maybe after they have decided. When something needs their click, write "
        f"“{ON_A_CARD}” Never write “confirm below”, “ready to confirm” or that it is still waiting.")
_STILL_WAITS = re.compile(
    r"\bconfirm(?:ing)? (?:it |them |this |that )?below\b|\bbelow to confirm\b|\b(?:ready|waiting|waits|left) (?:for you )?to confirm\b"
    r"|\bfor you to confirm\b|\b(?:once|when|after|if|as soon as|until) you(?:'ve| have|’ve)? (?:confirm|approve|click)"
    r"|\b(?:click|press|tap) (?:to )?confirm\b|\b(?:waiting|waits) (?:for|on) your (?:approval|confirmation|click|decision|ok)\b"
    r"|\bwaiting for you to (?:confirm|approve|decide)\b|\b(?:needs|awaits|awaiting) your (?:approval|confirmation|click|ok)\b"
    r"|\bconfirm (?:it|them|this) (?:on|with) the card\b", re.I)  # fmt: skip

RUN_SELECT = """
SELECT r.*, EXISTS (SELECT 1 FROM biz.chat_messages m WHERE m.id = r.message_id
       AND m.cards @> '[{"kind": "proposal", "state": "proposed"}]'::jsonb) AS waiting,
    (SELECT jsonb_agg(c ->> 'state') FROM biz.chat_messages m, jsonb_array_elements(m.cards) c
       WHERE m.id = r.message_id AND c ->> 'kind' = 'proposal') AS decided
FROM biz.agent_runs r
"""


def utcnow() -> datetime:
    return datetime.now(UTC)


def _bad(field: str, message: str) -> Problem:
    return invalid([{"field": field, "message": message}], message)


def _clip(text: str, n: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


# --- what a job is -------------------------------------------------------------------------------------


def title_from(instruction: str) -> str:
    """The first line of what was asked, as a name."""
    first = _clip(instruction.strip().splitlines()[0].rstrip(" .!?"), 60)
    return first[:1].upper() + first[1:]


def columns(conn, who, job: dict, *, scheduled: bool = True) -> dict:
    """The task columns for a job (AgentJob JSON), checked. ``scheduled`` False: a watch carries it, so it has no times."""
    said = job.get("instruction")
    said = said.replace("\x00", "").strip() if isinstance(said, str) else ""
    if not 1 <= len(said) <= INSTRUCTION_CHARS:
        raise _bad("/job/instruction", f"Say what to do, in up to {INSTRUCTION_CHARS:,} characters.")
    channel = job.get("post_channel_id")
    if channel:
        from api.agent import channels

        try:
            channel = UUID(str(channel))
        except ValueError:
            channel = None
        if channel is None or all(str(c["id"]) != str(channel) for c in channels.visible(conn, who)):
            raise _bad("/job/post_channel_id", "Choose a channel you are in.")
    out = {"instruction": said, "research": bool(job.get("research")), "only_new": bool(job.get("only_new")),
           "post_channel_id": channel or None, "give_tasks": bool(job.get("give_tasks"))}  # fmt: skip
    if not scheduled:
        return out
    cadence, timezone = job.get("cadence"), job.get("timezone") or "UTC"
    blank = {"cadence": None, "local_time": None, "weekday": None, "month_day": None, "on_date": None}
    try:
        zone(timezone)
        if cadence is None:
            return out | blank | {"timezone": timezone}
        if cadence not in CADENCES:
            raise ScheduleError("cadence", "Choose when: now, once, daily, weekdays, weekly or monthly.")
        s = Schedule(cadence, job.get("time"), timezone, job.get("weekday"), job.get("month_day"), job.get("date"))
    except ScheduleError as exc:
        raise _bad(f"/job/{exc.field}", str(exc)) from None
    return out | {"cadence": s.cadence, "timezone": s.timezone, "local_time": s.time, "weekday": s.weekday,
                  "month_day": s.month_day, "on_date": s.date}  # fmt: skip


def first_run(cols: dict, now: datetime) -> datetime | None:
    if cols["cadence"] is None:
        return None
    s = Schedule(cols["cadence"], cols["local_time"], cols["timezone"], cols["weekday"], cols["month_day"], cols["on_date"])
    at = next_run(s, now)
    if at is None:
        field = "date" if s.date < now.astimezone(zone(s.timezone)).date() else "time"
        raise _bad(f"/job/{field}", "That time has already passed. Choose a later one.")
    return at


def as_json(t: dict, channel_name: str | None = None) -> dict | None:
    """``AgentJob`` of a task row, or None when it carries no work of its own."""
    if not t.get("instruction"):
        return None
    scheduled = t["kind"] == "job" and t["cadence"] is not None
    return {
        "instruction": t["instruction"], "research": t["research"], "only_new": t["only_new"],
        "post_channel_id": str(t["post_channel_id"]) if t["post_channel_id"] else None, "post_channel": channel_name,
        "give_tasks": t["give_tasks"],
        "cadence": t["cadence"] if scheduled else None,
        "time": f"{t['local_time']:%H:%M}" if scheduled else None,
        "timezone": t["timezone"] or "UTC",
        "weekday": t["weekday"] if scheduled else None,
        "month_day": t["month_day"] if scheduled else None,
        "date": t["on_date"].isoformat() if scheduled and t["on_date"] else None,
    }  # fmt: skip


def run_json(r: dict, *, full: bool = False) -> dict:
    """``AgentRun`` of a ``RUN_SELECT`` row."""
    state = "waiting" if r["state"] == "queued" else "approval" if r["state"] == "done" and r.get("waiting") else r["state"]
    out = {
        "id": str(r["id"]), "state": state, "trigger": r["trigger"], "steps": r["steps"], "error": r["error"],
        "stopping": r["state"] == "running" and r["stop_asked"],
        "document_id": str(r["document_id"]) if r["document_id"] else None, "outcome": _outcome(r.get("decided") or []),
        "message_id": str(r["message_id"]) if r["message_id"] else None,
        "created_at": ser.ts(r["created_at"]), "started_at": ser.ts(r["started_at"]), "finished_at": ser.ts(r["finished_at"]),
    }  # fmt: skip
    if full:
        out["answer"] = r["answer"]
    return out


def _outcome(states: list[str]) -> str | None:
    """How the run's cards were answered, once none of them waits."""
    done, dropped = states.count("done"), states.count("dismissed")
    if not states or done + dropped < len(states):
        return None
    return "Approved" if not dropped else "Dismissed" if not done else f"{done} approved, {dropped} dismissed"


def lasting(text: str) -> str:
    """The answer with any "confirm below" swapped, once, for words that stay true after the card is answered."""
    from api.assistant.plain import BETWEEN

    said = ON_A_CARD in text
    parts = []
    for part in text.split(BETWEEN):
        lines = []
        for line in part.split("\n"):
            kept = []
            for sentence in re.split(r"(?<=[.!?])\s+", line):
                if not _STILL_WAITS.search(sentence):
                    kept.append(sentence)
                elif not said:
                    kept.append(ON_A_CARD)
                    said = True
            joined = " ".join(kept)
            if joined or not line.strip():
                lines.append(joined)
        if "\n".join(lines).strip():
            parts.append("\n".join(lines))
    return BETWEEN.join(parts)


def history(conn, task_id: UUID, limit: int = 20) -> list[dict]:
    rows = conn.execute(RUN_SELECT + " WHERE r.task_id = %s ORDER BY r.created_at DESC, r.id DESC LIMIT %s",
                        (task_id, limit)).fetchall()  # fmt: skip
    return [run_json(r, full=True) for r in rows]


# --- the queue -------------------------------------------------------------------------------------------


def queue(conn, t: dict, *, trigger: str, due_at: datetime | None = None, cause: str | None = None,
          now: datetime | None = None) -> dict | None:  # fmt: skip
    """Put one run of this task in line. None when one is waiting or going already, or this moment has had its run."""
    now = now or utcnow()
    if trigger == "watch" and _ran_since(conn, t["id"], now - GAP):
        return None
    return conn.execute(
        "INSERT INTO biz.agent_runs (workspace_id, user_id, task_id, trigger, due_at, cause, created_at)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING RETURNING *",
        (t["workspace_id"], t["user_id"], t["id"], trigger, due_at or now, _clip(cause, 300) if cause else None, now),
    ).fetchone()  # fmt: skip


def _ran_since(conn, task_id: UUID, moment: datetime) -> dict | None:
    return conn.execute("SELECT started_at FROM biz.agent_runs WHERE task_id = %s AND state IN ('running', 'done')"
                        " AND started_at > %s ORDER BY started_at DESC LIMIT 1", (task_id, moment)).fetchone()  # fmt: skip


def reap(conn, now: datetime | None = None) -> int:
    """Runs whose machine is gone are failed, and say so in the task's results."""
    now = now or utcnow()
    rows = conn.execute(
        "UPDATE biz.agent_runs SET state = 'failed', error = %s, finished_at = %s"
        " WHERE state = 'running' AND coalesce(beat_at, started_at, created_at) < %s RETURNING *",
        (INTERRUPTED, now, now - STALE),
    ).fetchall()  # fmt: skip
    for r in rows:
        _result(conn, r, "failed", "This task did not finish.", INTERRUPTED, now=now)
    return len(rows)


def queued(conn) -> list[UUID]:
    """The person's runs waiting to start, oldest first."""
    return [r["id"] for r in conn.execute("SELECT id FROM biz.agent_runs WHERE state = 'queued' ORDER BY created_at, id")]


def stop(conn, task_id: UUID, now: datetime | None = None) -> bool:
    """A waiting run is stopped at once, a running one at its next step. False when there was neither."""
    now = now or utcnow()
    waiting = conn.execute("UPDATE biz.agent_runs SET state = 'stopped', finished_at = %s WHERE task_id = %s AND state = 'queued'"
                           " RETURNING id", (now, task_id)).fetchone()  # fmt: skip
    going = conn.execute("UPDATE biz.agent_runs SET stop_asked = true WHERE task_id = %s AND state = 'running' RETURNING id",
                         (task_id,)).fetchone()  # fmt: skip
    return bool(waiting or going)


def _result(conn, run: dict, status: str, headline: str, detail: str | None = None, *, document: tuple | None = None,
            read: bool = False, now: datetime) -> dict | None:  # fmt: skip
    """The line this run leaves in the task's results."""
    return conn.execute(
        "INSERT INTO biz.agent_results (workspace_id, user_id, task_id, due_at, status, headline, detail, document_id,"
        " document_version, created_at, read_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"
        " ON CONFLICT (task_id, due_at) DO NOTHING RETURNING *",
        (run["workspace_id"], run["user_id"], run["task_id"], run["due_at"], status, _clip(headline, 300),
         _clip(detail, 1000) if detail else None, document[0] if document else None, document[1] if document else None,
         now, now if read else None),
    ).fetchone()  # fmt: skip


# --- running ----------------------------------------------------------------------------------------------


def context(state, who):
    """A ``Ctx`` for the job's person where there is no session: every transaction checks the membership, the disabled
    flag and the role again, as ``Ctx.tx`` does, and never gives more."""
    from contextlib import contextmanager
    from dataclasses import dataclass

    from api.context import ROLE_RANK, Ctx, Principal
    from api.core.errors import forbidden

    @dataclass
    class TaskCtx(Ctx):
        @contextmanager
        def tx(self, min_role: str = "viewer"):
            with self.state.db.tx() as conn:
                set_user(conn, self.user_id)
                row = conn.execute(
                    "SELECT m.role, m.portal_role FROM biz.memberships m JOIN biz.users u ON u.id = m.user_id"
                    " WHERE m.workspace_id = %s AND m.user_id = %s AND u.disabled_at IS NULL",
                    (self.workspace_id, self.user_id),
                ).fetchone()  # fmt: skip
                if row is None:
                    raise not_found("workspace not found")
                self.role, self.portal_role = row["role"], row["portal_role"]
                if ROLE_RANK[self.role] < ROLE_RANK[min_role]:
                    raise forbidden(f"this needs the {min_role} role")
                if self.portal_role == "executive" and min_role != "viewer":
                    raise Problem(403, "forbidden", "Executive accounts have read-only access.")
                set_workspace(conn, self.workspace_id)
                yield conn

        @contextmanager
        def user_tx(self):
            with self.state.db.tx() as conn:
                set_user(conn, self.user_id)
                yield conn

    return TaskCtx(state, Principal(who.user_id, UUID(int=0)), who.workspace_id)


def start(state, who, task_id: UUID, *, now: datetime | None = None) -> dict:
    """Run a job now, in this request: the run that is waiting, or a new one. AgentResult JSON."""
    now = now or utcnow()
    ctx = context(state, who)
    with ctx.tx() as conn:
        reap(conn, now)
        t = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %s FOR UPDATE", (task_id,)).fetchone()
        if t is None:
            raise not_found("That task no longer exists.")
        run = conn.execute("SELECT * FROM biz.agent_runs WHERE task_id = %s AND state IN ('queued', 'running')",
                           (task_id,)).fetchone()  # fmt: skip
        if run is None:
            last = _ran_since(conn, task_id, now - GAP)
            if last:
                again = (last["started_at"] + GAP + timedelta(seconds=59)).astimezone(zone(t["timezone"] or "UTC"))
                raise Problem(429, "rate_limited", f"This ran a few minutes ago. You can run it again at {clock(again.time())}.",
                              headers={"Retry-After": str(int(GAP.total_seconds()))})  # fmt: skip
            run = queue(conn, t, trigger="hand", now=now)
        if run is None or run["state"] == "running":
            raise conflict("This is running right now. Its result will be here in a moment.")
    done = execute(state, who, run["id"])
    if done is None:
        raise conflict("This is running right now, or was deleted a moment ago.")
    return done


def _answer_plain(text: str) -> str:
    """The reply as one piece of plain text, for a post."""
    from api.assistant.plain import BETWEEN

    return text.replace(BETWEEN, "\n\n").replace("**", "").strip()


def _headline(text: str) -> str:
    """The answer in one line."""
    line = next((x for x in text.replace("**", "").splitlines() if x.strip()), "").strip()
    end = next((i for i, c in enumerate(line) if c in ".!?" and (i + 1 == len(line) or line[i + 1] == " ") and i > 20), None)
    return _clip(line[: end + 1] if end is not None else line, 200) or "Done."


def _claim(ctx, run_id: UUID) -> tuple[dict, dict] | None:
    with ctx.tx() as conn:
        run = conn.execute("UPDATE biz.agent_runs SET state = 'running', started_at = now(), beat_at = now(), steps = '[]'"
                           " WHERE id = %s AND state = 'queued' RETURNING *", (run_id,)).fetchone()  # fmt: skip
        if run is None:
            return None
        t = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %s", (run["task_id"],)).fetchone()
    return run, t


def execute(state, who, run_id: UUID, *, seconds: float = RUN_SECONDS) -> dict | None:
    """One waiting run, from start to end. AgentResult JSON; None when someone else has it, or it was deleted."""
    from api.assistant.turn import Asked, TurnResult  # noqa: F401
    from api.ratelimit import RateLimiter
    from api.routes import assistant

    ctx = context(state, who)
    claimed = _claim(ctx, run_id)
    if claimed is None:
        return None
    run, t = claimed
    flag = {"stop": False}
    try:
        limiter = RateLimiter(ctx.state.db, b"riskpredict agent jobs")  # the same count wherever a run happens
        limiter.hit(f"job-user:{who.user_id}", PERSON_PER_DAY, 86400,
                    f"You have run {PERSON_PER_DAY} tasks today, the most for one day. It will work again tomorrow.")  # fmt: skip
        limiter.hit(f"job-ws:{who.workspace_id}", WORKSPACE_PER_DAY, 86400,
                    f"This workspace has run {WORKSPACE_PER_DAY} tasks today, the most for one day.")  # fmt: skip
        if not ctx.settings.assistant_enabled:
            raise assistant.unavailable()
        history, mode, post_to = _prepare(ctx, t)
        question = f"{run['cause']} {t['instruction']}" if run["cause"] else t["instruction"]
        here = utcnow().astimezone(zone(t["timezone"] or "UTC"))
        rules = RUN_RULES.format(now=f"{here:%A} {here.day} {here:%B %Y}, {clock(here.time())}")
        rules += KEPT + (AGAIN if history else "") + (ONLY_NEW if history and t["only_new"] else "")
        rules += LOOK_ONLY if mode == "ask" else TEAM_TASKS if t["give_tasks"] else ""
        without = NOT_IN_A_RUN | ({"propose_channel_post"} if post_to else set())
        if mode == "ask":
            from api.agent import tools

            without |= tools.ACTIONS

        def step(name: str, label: str) -> None:
            with ctx.tx() as conn:
                row = conn.execute(
                    "UPDATE biz.agent_runs SET beat_at = now(), steps = CASE WHEN jsonb_array_length(steps) >= %(most)s"
                    " OR steps ->> -1 = %(label)s THEN steps ELSE steps || %(add)s END"
                    " WHERE id = %(id)s AND state = 'running' RETURNING stop_asked",
                    {"most": MAX_STEPS, "label": label, "add": Jsonb([label]), "id": run_id},
                ).fetchone()  # fmt: skip
            flag["stop"] = row is None or row["stop_asked"]  # no row: deleted, or given up on

        result = assistant.answer(ctx, history, question, on_step=step, asked=Asked(
            timezone=t["timezone"] or "UTC", mode="research" if t["research"] else "chat", chat_id=t["chat_id"], extra=rules,
            without=frozenset(without), seconds=seconds, stopped=lambda: flag["stop"]))  # fmt: skip
        return _finish(ctx, run, question, result, history=history, mode=mode, post_to=post_to)
    except Exception as exc:
        from api.core import groq

        log.warning("agent job failed (%s)", type(exc).__name__)
        why = exc.detail if isinstance(exc, Problem) else UNREACHABLE if isinstance(exc, groq.GroqUnavailable) else OURS
        return _fail(ctx, run, why or OURS)


def _prepare(ctx, t: dict) -> tuple[list[dict], str, dict | None]:
    """What the run needs from the database: the earlier runs, the person's mode, and the channel to post in."""
    from api.agent import autonomy, channels

    with ctx.tx() as conn:
        history = conn.execute(
            "SELECT * FROM (SELECT role, text, cards, created_at, id FROM biz.chat_messages WHERE chat_id = %s"
            " ORDER BY created_at DESC, id DESC LIMIT 6) m ORDER BY created_at, id",
            (t["chat_id"],),
        ).fetchall() if t["chat_id"] else []  # fmt: skip
        mode = autonomy.mode(conn)
        post_to = None
        if t["post_channel_id"] and mode != "ask":
            post_to = next((c for c in channels.visible(conn, ctx) if str(c["id"]) == str(t["post_channel_id"])), None)
    return history, mode, post_to


def _post_card(channel: dict, title: str, text: str, document: dict | None) -> dict:
    from api.agent import channels
    from api.agent.toolbase import proposal

    body = f"{title}\n\n{_answer_plain(text)}"[: channels.BODY_CHARS]
    detail = "Posts this result" + (f" and shares “{document['title']}”." if document else ".")
    return proposal("channel_post", title=f"Post to #{channel['name']}", detail=detail, confirm=f"Post to #{channel['name']}",
                    done="Posted", link={"label": f"Open #{channel['name']}", "to": f"/agent?channel={channel['id']}"},
                    payload={"channel_id": str(channel["id"]), "body": body, "document_id": document["id"] if document else None,
                             "document_version": document["version"] if document else None, "approver_id": None})  # fmt: skip


def _finish(ctx, run: dict, question: str, result, *, history: list[dict], mode: str, post_to: dict | None) -> dict | None:
    from api.agent import activity
    from api.assistant.saving import save

    run_id, now = run["id"], utcnow()
    with ctx.tx() as conn:
        # The task first, as everywhere: then its run.
        t = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %s FOR UPDATE", (run["task_id"],)).fetchone()
        live = conn.execute("SELECT * FROM biz.agent_runs WHERE id = %s FOR UPDATE", (run_id,)).fetchone()
        if t is None or live is None or live["state"] != "running":
            return None  # deleted, or given up on and perhaps run again: nothing of this one is kept
        stopped = live["stop_asked"]
        nothing = not stopped and bool(history) and t["only_new"] and result.text.strip().strip(".*").upper().startswith(NOTHING)
        once = t["kind"] == "job" and t["cadence"] is None
        cards = list(result.cards)
        documents = [c["document"] for c in cards if c["kind"] == "document"]
        document = documents[-1] if documents else None
        reply = None
        if stopped:
            did = [c["document"]["title"] for c in cards if c["kind"] == "document"]
            result.text = "You stopped this before it finished." + (f" **{did[-1]}** is in Documents." if did else "")
            result.waiting = False
        if nothing:
            headline = "Nothing new since the last time."
        else:
            if not stopped and (post_to or any(c["kind"] == "proposal" for c in cards)):
                result.text = lasting(result.text)
            if post_to and not stopped:
                cards = [*cards[:3], _post_card(post_to, t["title"], result.text.replace(ON_A_CARD, ""), document)]
                result.cards, result.waiting = cards, True
            chat_id = t["chat_id"]
            if chat_id and conn.execute("SELECT 1 FROM biz.chats WHERE id = %s", (chat_id,)).fetchone() is None:
                chat_id = None
            turn = save(conn, ctx, question, result, chat_id=chat_id, title=t["title"], source="task", task_id=t["id"])
            chat_id = UUID(turn["chat_id"])
            conn.execute("UPDATE biz.chats SET unread = true WHERE id = %s", (chat_id,))
            conn.execute("UPDATE biz.agent_tasks SET chat_id = %s WHERE id = %s", (chat_id, t["id"]))
            reply = turn["assistant_message"]["id"]
            headline = "Stopped before it finished." if stopped else _headline(result.text)
        conn.execute(
            "UPDATE biz.agent_runs SET state = %s, answer = %s, message_id = %s, document_id = %s, finished_at = %s WHERE id = %s",
            ("stopped" if stopped else "done", None if nothing else result.text[:ANSWER_CHARS], reply,
             document["id"] if document else None, now, run_id),
        )
        if once:
            conn.execute("UPDATE biz.agent_tasks SET state = 'done', updated_at = %s WHERE id = %s", (now, t["id"]))
        row = _result(conn, run, "done", headline, document=(document["id"], document["version"]) if document else None,
                      read=nothing or stopped, now=now)  # fmt: skip
        if nothing:  # nothing is kept in the conversation, but it did run
            activity.record(conn, ctx, source="task", request=t["instruction"], looked_at=result.looked_at, chat_id=t["chat_id"],
                            task_id=t["id"])  # fmt: skip
    if reply and not stopped:
        _carry_out(ctx, t, mode, reply, cards)
    from api.agent import tasks

    return tasks.result_json(row, t["title"]) if row else None


def _carry_out(ctx, t: dict, mode: str, message_id: str, cards: list[dict]) -> None:
    """Confirm the proposals this person allowed on this job beforehand, on Auto only, as if they had clicked."""
    if mode != "auto":
        return
    from api.agent import proposals

    for index, card in enumerate(cards):
        if card["kind"] != "proposal" or card["state"] != "proposed":
            continue
        allowed = (card["action"] == "tasks" and t["give_tasks"]) or (
            card["action"] == "channel_post" and card["payload"]["channel_id"] == str(t["post_channel_id"]))
        if not allowed:
            continue
        try:
            proposals.decide(ctx, UUID(message_id), index, "confirm", beforehand=True)
        except Problem as p:  # no longer possible, or not theirs to do: it waits for them
            log.warning("agent job could not carry out what was allowed (%s)", p.code)


def _fail(ctx, run: dict, why: str) -> dict | None:
    from api.agent import activity, tasks

    now = utcnow()
    try:
        with ctx.tx() as conn:
            t = conn.execute("SELECT * FROM biz.agent_tasks WHERE id = %s FOR UPDATE", (run["task_id"],)).fetchone()
            live = conn.execute("UPDATE biz.agent_runs SET state = 'failed', error = %s, finished_at = %s"
                                " WHERE id = %s AND state = 'running' RETURNING id", (_clip(why, 300), now, run["id"])).fetchone()  # fmt: skip
            if t is None or live is None:
                return None
            row = _result(conn, run, "failed", "This task did not finish.", why, now=now)
            activity.record(conn, ctx, source="task", request=t["instruction"], outcome="failed", task_id=t["id"])
        return tasks.result_json(row, t["title"]) if row else None
    except Exception as exc:  # the person is gone, or the database: it will count as interrupted
        log.warning("agent job failure not recorded (%s)", type(exc).__name__)
        return None


# --- the worker and the scheduled job ----------------------------------------------------------------------


def _members(conn) -> list[UUID]:
    return [r["user_id"] for r in conn.execute(
        "SELECT m.user_id FROM biz.memberships m JOIN biz.users u ON u.id = m.user_id WHERE u.disabled_at IS NULL"
        " ORDER BY m.created_at, m.user_id").fetchall()]  # fmt: skip


def waiting(db, workspace_id: UUID) -> list[tuple[UUID, UUID]]:
    """``(user_id, run_id)`` of every run waiting in a workspace, oldest first. Interrupted ones are failed on the way."""
    found = []
    with db.workspace_tx(workspace_id) as conn:
        for user_id in _members(conn):
            set_user(conn, user_id)
            reap(conn)
            found += [(r["created_at"], user_id, r["id"]) for r in
                      conn.execute("SELECT id, created_at FROM biz.agent_runs WHERE state = 'queued'")]  # fmt: skip
    return [(user_id, run_id) for _, user_id, run_id in sorted(found)]


def run_waiting(state, *, budget: float = PASS_SECONDS, clock_=time.monotonic) -> dict:
    """Every waiting run that fits in ``budget`` seconds. Counts only."""
    end = clock_() + budget
    with state.db.tx() as conn:
        workspaces = [r["workspace_id"] for r in conn.execute("SELECT workspace_id FROM biz.worker_workspace_ids()")]
    todo, stats = [], {"due": 0, "run": 0, "failed": 0, "left": 0}
    for ws in workspaces:
        try:
            todo += [(ws, user_id, run_id) for user_id, run_id in waiting(state.db, ws)]
        except Exception as exc:  # one workspace must not stop the others
            log.warning("agent jobs: a workspace was skipped (%s)", type(exc).__name__)
    stats["due"] = len(todo)
    for i, (ws, user_id, run_id) in enumerate(todo):
        left = end - clock_()
        if left < 90:  # not enough to finish one: the next pass takes it
            stats["left"] = len(todo) - i
            break
        try:
            done = execute(state, Who(ws, user_id), run_id, seconds=min(RUN_SECONDS, left - 45))
        except Exception as exc:
            log.warning("agent job did not run (%s)", type(exc).__name__)
            done = None
        if done is not None:
            stats["run" if done["status"] == "done" else "failed"] += 1
    return stats


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m api.agent.jobs", description="Run the Agent's waiting jobs")
    ap.add_argument("--once", action="store_true", help="what is waiting now, within the budget, then exit")
    ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # its INFO lines include URLs
    from api.context import State
    from api.core.config import Settings
    from api.core.db import Database
    from api.ratelimit import RateLimiter

    try:
        settings = Settings.from_env()
    except Exception as exc:  # ConfigError names the variable, never the value
        log.error("configuration: %s", exc)
        return 2
    if not settings.database_url or not settings.assistant_enabled:
        log.warning("agent jobs: the database or the assistant is not set up; nothing was run")
        return 0
    db = Database(settings.database_url, max_size=2, application_name="riskpredict-jobs")
    db.open()
    try:
        stats = run_waiting(State(settings, db, RateLimiter(db, settings.jwt_signing_key)))
    except Exception as exc:  # public repository: the type only
        log.error("agent jobs failed (%s)", type(exc).__name__)
        return 1
    finally:
        db.close()
    log.info("agent jobs: %(due)d waiting, %(run)d done, %(failed)d failed, %(left)d left for the next run", stats)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
