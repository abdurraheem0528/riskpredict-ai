"""Risk-engine runs per workspace, then alerts, live-update events and advice.

The engine (``engine/``) is called only through the interface in
``docs/contracts/risk-engine.md``: ``run_workspace`` inside one transaction that
has ``app.workspace_id`` set (§9). It takes the engine's per-workspace advisory
lock, so two passes over one workspace queue instead of racing, and its
``RunResult`` carries the assessments and entities the advice and watch-term
steps need. Nothing here computes a score.

Groq only words advice (contracts decision 9). Its reply is checked: at most
1,200 characters, no links, no digits that were not in the prompt, at most 3
non-empty lines of at most 20 words each and at most 60 words in all. Otherwise,
or when Groq is down or out of quota, the engine's template text is stored.

Every advice text is stored with ``engine.ADVICE_VERSION``, the prompt it was
written under. On a worker run (not inside an API request), open risks whose Groq
advice has another version (or none) are worded again, highest score first, in
the Groq calls the run has left within ``ADVICE_PER_RUN``. Their old text stays
until a new text replaces it: while Groq is unavailable it is kept as it is.
"""

from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from api.core import engine as engine_iface
from api.core import serialize as ser
from api.core.groq import GroqUnavailable, chat
from worker.sync import Ctx, create_alert

log = logging.getLogger("riskpredict.worker.scoring")
URL_RE = re.compile(r"(https?://|www\.|\b[a-z0-9-]+\.(com|org|net|io|gov)\b)", re.I)
NUM_RE = re.compile(r"\d+(?:[.,]\d+)*")
# The dashboard shows one step per line, bullet or number dropped (web adviceSteps), and fits
# three of at most 20 words on the risk page (risk-engine.md §8). The prompt asks for 16.
BULLET_RE = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s*")
MAX_STEPS, MAX_STEP_WORDS, MAX_WORDS = 3, 20, 60
ADVICE_BATCH = 250
INLINE_WORDING_SECONDS = 10.0


@dataclass
class RunSummary:
    workspace_id: UUID
    engine_version: str
    counts: dict
    alerts: int
    advice_groq: int
    advice_template: int
    advice_reworded: int = 0  # of advice_groq: stored advice of an older ADVICE_VERSION worded again


def valid_advice(text: str, messages: list[dict]) -> bool:
    if not text or len(text) > 1200 or URL_RE.search(text):
        return False
    steps = [w for w in (len(BULLET_RE.sub("", line).split()) for line in text.splitlines()) if w]
    if len(steps) > MAX_STEPS or any(w > MAX_STEP_WORDS for w in steps) or sum(steps) > MAX_WORDS:
        return False
    given = " ".join(str(m.get("content", "")) for m in messages)
    return all(n in given for n in NUM_RE.findall(text))


def sanctions_name_match(risk: dict) -> bool:
    """A risk driven by a sanctions-*list* name match (rule ``sanctions_name``, risk-engine.md
    §5.2), not by sanctions news about a country: its fingerprint's driver follows the
    strongest item's match (§5.7), ``<entity>|sanctions|sanctions_name:<name>``."""
    parts = str(risk.get("fingerprint") or "").split("|", 2)
    return len(parts) == 3 and parts[1] == "sanctions" and parts[2].startswith("sanctions_name:")


# Alerts whose risk is no longer active, or "possible sanctions match" alerts that were raised
# (before this rule) for sanctions news rather than a list match: marked read on every pass.
STALE_ALERTS_SQL = """
UPDATE biz.alerts a SET read_at = now()
FROM biz.risks r
WHERE a.read_at IS NULL AND r.workspace_id = a.workspace_id AND r.id = a.risk_id
  AND (r.status IN ('resolved', 'dismissed')
       OR (a.kind = 'sanctions_match'
           AND NOT (split_part(r.fingerprint, '|', 2) = 'sanctions'
                    AND left(split_part(r.fingerprint, '|', 3), 15) = 'sanctions_name:')))
"""


def _alerts_for(change: Any, risk: dict, threshold: float) -> list[tuple[str, str, str, str]]:
    """(kind, severity, title, dedupe key) for one RiskChange (risk-engine.md §9).

    Only a sanctions-list name match is a "Possible sanctions match"; sanctions news about a
    country is an ordinary new or escalated risk, above the workspace's threshold.
    """
    kind = getattr(change, "change", "")
    new, old = getattr(change, "new_score", None), getattr(change, "old_score", None)
    rid = risk["id"]
    sev = "critical" if (new or 0) >= 80 else "warning"
    out = []
    if kind == "created" and sanctions_name_match(risk):
        out.append(("sanctions_match", "critical", f"Possible sanctions match: {risk['title']}", f"sanctions_match:{rid}"))
    elif kind == "created" and (new or 0) >= threshold:
        out.append(("risk_new", sev, f"New risk: {risk['title']}", f"risk_new:{rid}"))
    elif kind in ("rescored", "reopened") and (new or 0) >= threshold and (old is None or old < threshold):
        out.append(("risk_escalated", sev, f"Risk escalated: {risk['title']}",
                    f"risk_escalated:{rid}:{datetime.now(timezone.utc):%Y-%m-%d}"))  # fmt: skip
    return out


# The top 5 evidence keys of each risk's previous scoring (risk-engine.md §8), read before the run.
# Only the rows that scoring linked count: a row left over from an earlier run keeps its old,
# often higher, contribution and would make the advice look out of date on every run.
PREVIOUS_TOP_SQL = """
SELECT * FROM (
    SELECT ev.*, row_number() OVER (PARTITION BY ev.risk_id ORDER BY ev.contribution DESC, ev.id) AS n
    FROM biz.risk_evidence ev
    JOIN biz.risks r ON r.workspace_id = ev.workspace_id AND r.id = ev.risk_id
    WHERE ev.last_linked_at >= r.last_scored_at
) x WHERE n <= 5
"""


def previous_top_keys(conn) -> dict[UUID, set[str]]:
    out: dict[UUID, set[str]] = {}
    for r in conn.execute(PREVIOUS_TOP_SQL).fetchall():
        out.setdefault(r["risk_id"], set()).add(ser.evidence_key(r))
    return out


SSE_FOR = {"created": "risk.created", "rescored": "risk.updated", "reopened": "risk.updated", "resolved": "risk.resolved"}


# Open risks whose Groq advice was written under another prompt (or before versions were kept).
STALE_ADVICE_SQL = """
SELECT id, fingerprint FROM biz.risks
WHERE status IN ('open', 'acknowledged', 'mitigating') AND advice_source = 'groq'
  AND advice_version IS DISTINCT FROM %s
ORDER BY score DESC, id
"""


def groq_advice_on(settings) -> bool:
    return bool(settings.groq_api_key and settings.groq_advice_model)


def run_workspace(ctx: Ctx, ws: UUID, *, now: datetime | None = None, reword_advice: bool = False) -> RunSummary | None:
    """One engine run, then alerts, events and advice. ``reword_advice`` (the worker's runs, not
    a request's): also word again Groq advice of an older ``ADVICE_VERSION``, in the Groq calls
    this run's own advice leaves within ``ADVICE_PER_RUN``."""
    eng = engine_iface.load()
    if eng is None:
        return None
    now = now or datetime.now(timezone.utc)
    version = str(getattr(eng, "ADVICE_VERSION", "") or "") or None
    per_run = ctx.settings.advice_per_run
    groq_on = groq_advice_on(ctx.settings)
    with ctx.db.workspace_tx(ws) as conn:
        wsrow = conn.execute(
            "SELECT alert_min_score, share_watch_terms FROM biz.workspaces WHERE id = %s", (ws,)
        ).fetchone()
        if wsrow is None:
            return None
        before = {r["id"]: r for r in conn.execute("SELECT id, score, advice IS NOT NULL AS has_advice FROM biz.risks").fetchall()}
        old_keys = previous_top_keys(conn)

        result = eng.run_workspace(conn, ws, now=now)
        entities = list(result.entities)
        assessments = list(result.assessments)

        if wsrow["share_watch_terms"]:
            terms = list(eng.watch_terms_for(entities))
            if terms:
                with conn.cursor() as cur:
                    cur.executemany(
                        "INSERT INTO feeds.watch_terms (kind, term, scope, origin) VALUES (%s, %s, %s, 'workspace')"
                        " ON CONFLICT (kind, scope, term) DO NOTHING",
                        [(k, t, s) for k, t, s in terms],
                    )

        changes = list(getattr(result, "changes", ()) or ())
        ids = [c.risk_id for c in changes]
        risks = {r["id"]: r for r in conn.execute(ser.RISK_SELECT + " WHERE r.id = ANY(%s)", (ids,)).fetchall()} if ids else {}
        alerts = 0
        for c in changes:
            risk = risks.get(c.risk_id)
            if risk is None:
                continue
            body = ser.risk(risk)
            kind = getattr(c, "change", "")
            if kind == "rescored" and abs((c.new_score or 0) - (c.old_score or 0)) < 1:
                pass
            elif kind in SSE_FOR:
                ctx.outbox.add(ws, SSE_FOR[kind], {"risk": body, "previous_score": c.old_score})
            for akind, sev, title, key in _alerts_for(c, risk, float(wsrow["alert_min_score"])):
                create_alert(conn, ctx.outbox, ws, akind, sev, title,
                             f"{risk['entity_name']}: score {ser.r1(risk['score'])}", key, risk_id=risk["id"])  # fmt: skip
                alerts += 1
        conn.execute(STALE_ALERTS_SQL)

        # Which risks need (new) advice wording.
        by_fp = {a.fingerprint: a for a in assessments}
        ents = {e.id: e for e in entities}
        todo = []
        for c in changes:
            if getattr(c, "change", "") not in ("created", "rescored", "reopened"):
                continue
            a = by_fp.get(c.fingerprint)
            entity = ents.get(a.entity_id) if a else None
            if a is None or entity is None:
                continue
            prev = before.get(c.risk_id)
            old_score = prev["score"] if prev and prev["has_advice"] else None
            new_keys = {ev.evidence_key for ev in a.evidence[:5]}
            if eng.needs_new_advice(old_score, a.score, old_keys.get(c.risk_id, set()), new_keys):
                todo.append((c.risk_id, a, entity))
        # Risks that exist but never got advice (e.g. Groq was down last time).
        missing = [rid for rid, r in before.items() if not r["has_advice"]]
        if missing:
            fps = {r["id"]: r["fingerprint"] for r in conn.execute(
                "SELECT id, fingerprint FROM biz.risks WHERE id = ANY(%s) AND status IN ('open', 'acknowledged', 'mitigating')",
                (missing,)).fetchall()}  # fmt: skip
            queued = {t[0] for t in todo}
            for rid, fp in fps.items():
                a = by_fp.get(fp)
                if rid not in queued and a is not None and ents.get(a.entity_id) is not None:
                    todo.append((rid, a, ents[a.entity_id]))
        # Groq advice written under another prompt: worded again, highest score first, in the
        # Groq calls this run's own advice leaves (§8). Never past them: a risk beyond would get
        # the template in place of its Groq text.
        reword: set[UUID] = set()
        room = per_run - len(todo)
        if reword_advice and version and groq_on and room > 0:
            queued = {t[0] for t in todo}
            for r in conn.execute(STALE_ADVICE_SQL, (version,)).fetchall():
                a = by_fp.get(r["fingerprint"])
                entity = ents.get(a.entity_id) if a is not None else None
                if r["id"] in queued or entity is None:
                    continue
                todo.append((r["id"], a, entity))
                reword.add(r["id"])
                if len(reword) >= room:
                    break
    ctx.flush()

    groq_n = tmpl_n = reworded = kept = 0
    # A user is waiting on inline scoring. Leave rate-limit waits to scheduled
    # runs, and keep the engine's checked template when the time runs out.
    deadline = None if reword_advice else time.monotonic() + INLINE_WORDING_SECONDS
    updates = []
    for i, (rid, a, entity) in enumerate(todo):
        text, source, model = None, "template", None
        remaining = 30.0 if deadline is None else deadline - time.monotonic()
        if i < per_run and groq_on and remaining >= 1:
            messages = eng.advice_messages(a, entity)
            try:
                reply = chat(ctx.settings, ctx.settings.groq_advice_model, messages, purpose="advice",
                             may_wait=deadline is None, timeout=remaining).strip()  # fmt: skip
                if valid_advice(reply, messages):
                    text, source, model = reply, "groq", f"groq:{ctx.settings.groq_advice_model}"
                else:
                    log.info("advice falls back to the template (reply failed the checks)")
            except GroqUnavailable as exc:
                if rid in reword:  # its old Groq text stays; the next run asks again
                    kept += 1
                    log.info("advice keeps its older wording for now (%s)", exc)
                    continue
                log.info("advice falls back to the template (%s)", exc)
        if text is None:
            text = eng.template_advice(a, entity)
        if source == "groq":
            groq_n += 1
            reworded += int(rid in reword)
        else:
            tmpl_n += 1
        updates.append((text, source, model, version, rid, now))

    # Pipeline bounded batches in workspace-scoped transactions. Collect text
    # outside the pool, and leave any more recent scoring pass alone.
    for start in range(0, len(updates), ADVICE_BATCH):
        with ctx.db.workspace_tx(ws) as conn, conn.cursor() as cur:
            cur.executemany(
                "UPDATE biz.risks SET advice = %s, advice_source = %s, advice_model = %s, advice_version = %s,"
                " advice_generated_at = now() WHERE id = %s AND last_scored_at <= %s",
                updates[start : start + ADVICE_BATCH],
            )
    counts = dict(getattr(result, "counts", {}) or {})
    log.info("engine run: %s; %d alerts; advice %d groq (%d worded again) / %d template; %d older wordings kept",
             counts, alerts, groq_n, reworded, tmpl_n, kept)  # fmt: skip
    return RunSummary(ws, str(getattr(result, "engine_version", "")), counts, alerts, groq_n, tmpl_n, reworded)
