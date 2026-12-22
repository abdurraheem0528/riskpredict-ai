"""What the Agent says when it is opened, from what is really in the workspace: no model writes this.

    Good morning, Sana. While you were away, 2 new risks came up and 2 got worse. The one to look at is shipping
    through the Taiwan Strait: it went from 27 to 37 (Low).
    ---
    Two things are waiting for you: ...
    ---
    Want me to walk you through it?

``compose`` returns ``{messages, replies, links}`` (``AgentHome.opening``). ``GET /v1/agent/home`` keeps the last one in
``biz.agent_prefs``, and a chat that begins as an answer to it starts with it (``AssistantAsk.opening``), so "yes" means
yes to this question.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from api.assistant import links, names, stories
from api.assistant.plain import BETWEEN
from api.routes import data

SHOWN = 2  # results named; the rest are counted
WALK = "Walk me through what changed and what needs me"
IDEAS = ["Make a board deck", "Brief me every Monday at 9", "What if the Suez Canal closes?"]
# By role: what to offer when nothing is waiting (the question, then answers, the first of which is "yes"), and beside
# "walk me through it" when something is. A risk manager's, and anyone's without a role, are above.
ROLE_OFFERS = {
    "executive": ("Want the one-page brief on it?",
                  ["Make an executive brief", "What does this mean for the business?", "Brief me every Monday at 9"]),
    "compliance_officer": ("Want me to check where compliance stands?",
                           ["Which compliance gaps are open?", "Check my suppliers against the sanctions lists", "Make a compliance report"]),
    "analyst": ("Want the figures behind it?",
                ["Show me the figures behind my highest risk", "What data is missing or old?", "What changed this week?"]),
    "system_admin": ("Want me to check your sources and data?",
                     ["What data is missing or old?", "Are my sources up to date?", "What changed this week?"]),
}  # fmt: skip
NUMBERS = ("Two", "Three", "Four", "Five")


def compose(conn, ctx, *, name: str | None, now: datetime, moved: dict | None, results: list[dict], unread: int) -> dict:
    """``now`` is in the person's time zone; ``moved`` is ``changes.measure`` since their last visit, or None."""
    hello = f"{_part(now.hour)}, {name.split()[0]}." if name and name.split() else f"{_part(now.hour)}."
    ws = conn.execute("SELECT name, interests FROM biz.workspaces WHERE id = %s", (ctx.workspace_id,)).fetchone()
    suppliers = conn.execute("SELECT count(*) AS n FROM biz.entities").fetchone()["n"]
    if not suppliers:
        return {"messages": [f"{hello} I watch the world for risks that touch your suppliers and routes, and I don't know yours yet.",
                             "Give me your supplier list and I'll take it from there."], "replies": [], "links": []}  # fmt: skip
    followed = names.followed(ws["interests"])
    levels = stories.level_counts(data.story_scores(conn), followed)
    top = stories.top_stories(conn, followed, 3) if levels["total"] else []
    named = [(s["name"], links.risk(ctx, s["id"], s["level"])) for s in top]
    if moved:
        named += [(x["name"], links.risk(ctx, x["risk_id"], x["level"])) for k in ("new", "up", "down", "closed") for x in moved[k]]

    first = f"{hello} {_news(moved, levels, top, ws['name'])}"
    waiting, more = _waiting(conn, ctx.user_id, results, unread)
    named += more
    messages = [first]
    if len(waiting) == 1:
        messages.append(waiting[0].replace("**", ""))
    elif waiting:
        listed = "\n".join(f"{i}. {line}" for i, line in enumerate(waiting, 1))
        messages.append(f"{NUMBERS[len(waiting) - 2]} things are waiting for you:\n{listed}")
    question, ideas = ROLE_OFFERS.get(ctx.portal_role or "", ("Want me to put today's picture into a board deck?", IDEAS))
    if waiting or (moved and moved["total"]):
        messages.append("Want me to walk you through it?")
        replies = [WALK, ideas[0]]
    else:
        messages.append(question)
        replies = list(ideas)
    return {"messages": messages, "replies": replies, "links": links.match(BETWEEN.join(messages), named)}


def _part(hour: int) -> str:
    return "Good morning" if 5 <= hour < 12 else "Good afternoon" if 12 <= hour < 18 else "Good evening"


def _scored(score: float, level: str) -> str:
    return f"{score:.0f} ({names.LEVEL_NAMES[level]})"


def _news(moved: dict | None, levels: dict, top: list[dict], company: str) -> str:
    if not levels["total"] and not (moved and moved["total"]):
        return f"No open risk touches {company} right now."
    if moved and moved["total"]:
        said = f"While you were away, {_moves(moved['counts'])}."
        worst = max(moved["up"], key=lambda x: x["after"], default=None)
        if worst:
            return (f"{said} The one to look at is {_inside(worst['name'])}: it went from {worst['before']:.0f} to "
                    f"{_scored(worst['after'], worst['level'])}.")  # fmt: skip
        if moved["new"]:
            new = max(moved["new"], key=lambda x: x["after"])
            return f"{said} The one to look at is {_inside(new['name'])}, at {_scored(new['after'], new['level'])}."
        return said
    lead = top[0]
    if moved:
        return f"Nothing has changed {moved['when']}. Your highest risk is still {_inside(lead['name'])}, at {_scored(lead['score'], lead['level'])}."
    total, at = levels["total"], [lv for lv in names.LEVELS if levels[lv]]
    count = f"{total:,} open risk{'' if total == 1 else 's'} touch{'es' if total == 1 else ''} {company}"
    same = f", {'all of them' if total > 1 else 'and it is'} {names.LEVEL_NAMES[at[0]].lower()}" if len(at) == 1 and total > 1 else ""
    return f"{count}{same}. The highest is {_inside(lead['name'])}, at {_scored(lead['score'], lead['level'])}."


def _inside(name: str) -> str:
    """A risk's name in the middle of a sentence: "shipping through the Taiwan Strait"."""
    return name if name[:2].isupper() else name[:1].lower() + name[1:]


def _moves(n: dict) -> str:
    parts = []
    for count, one, many in ((n["new"], "new risk came up", "new risks came up"), (n["up"], "got worse", "got worse"),
                             (n["down"], "eased", "eased"), (n["closed"], "closed", "closed")):  # fmt: skip
        if count:
            noun = "" if parts or one.startswith("new") else "risk " if count == 1 else "risks "
            parts.append(f"{count:,} {noun}{one if count == 1 else many}")
    return names.join_words(parts)


def _waiting(conn, user_id: UUID, results: list[dict], unread: int) -> tuple[list[str], list[links.Named]]:
    lines: list[str] = []
    named: list[links.Named] = []
    asked = conn.execute(
        "SELECT p.author_name AS who, p.document->>'title' AS title, p.channel_id, count(*) OVER () AS n FROM biz.agent_approvals a"
        " JOIN biz.agent_posts p ON p.workspace_id = a.workspace_id AND p.id = a.post_id"
        " WHERE a.approver_id = %s AND a.decision IS NULL ORDER BY p.created_at DESC LIMIT 1", (user_id,)).fetchone()  # fmt: skip
    if asked:
        rest = f", and {asked['n'] - 1} more wait for you" if asked["n"] > 1 else ""
        lines.append(f"**{asked['title']}:** {asked['who']} is waiting for your approval{rest}.")
        named.append((asked["title"], {"to": f"/agent?channel={asked['channel_id']}", "kind": "channel"}))
    from api.agent import channels

    if at := channels.mentioned(conn, user_id):
        times = "once" if at["n"] == 1 else f"{at['n']} times"
        lines.append(f"**#{at['name']}:** you were mentioned {times}.")
        named.append((f"#{at['name']}", {"to": f"/agent?channel={at['id']}", "kind": "channel"}))
    for r in results[:SHOWN]:
        lines.append(f"**{r['task_title']}:** {r['headline']}")
        named.append((r["task_title"], links.document(r["document_id"]) if r["document_id"] else links.task(r["task_id"])))
    if unread > SHOWN:
        lines.append(f"**Tasks:** {unread - SHOWN} more {'result is' if unread - SHOWN == 1 else 'results are'} new.")
    return lines, named

