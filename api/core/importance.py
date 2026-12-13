"""How much a supplier matters to the business, suggested by AI (contracts decision 9, job 4;
risk-engine.md §6, engine 1.4.0).

When a supplier row has no criticality, the sync asks the model once, for a batch of rows,
to rate it low, medium, high or critical from what the sheet says about it (what it makes,
its HS codes and commodities, whether it is the only supplier, where it is). The answer is
stored on the entity as ``attrs.importance_ai = {level, why, key}``. It is a label, not a
number: the engine turns the stored label into a weight exactly as it does a level a person
set, and a level a person sets always wins. ``key`` is a hash of the facts that were sent, so
an unchanged row keeps its rating and is never sent again.

When the model cannot answer, nothing is stored: the supplier counts as medium, and its
``sole_source`` answer still counts in its own right.
"""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Iterable
from typing import Any

from api.core.config import Settings
from api.core.groq import GroqUnavailable, chat_json

log = logging.getLogger("riskpredict.importance")

LEVELS = ("low", "medium", "high", "critical")
MAX_BATCH = 25  # rows per request: keeps the prompt well under the mapping budget
MAX_WHY = 160

_SYSTEM = """You rate how much a company depends on each of its suppliers.
Reply with one JSON object: {"ratings": [{"id": <id as given>, "level": "low"|"medium"|"high"|"critical",
"why": <one short sentence, under 120 characters, naming the fact that decided it>}]}.
critical: the company cannot build or sell its main product without this supplier and cannot switch quickly
(the only source of a key part, or a custom part). high: an important part with few alternatives.
medium: a useful part or service that other suppliers could provide within weeks. low: generic goods
(packaging, fasteners, office supplies) that many suppliers sell.
Judge only from the fields given (name, what they make, HS codes, commodities, only_supplier, country).
When only_supplier is true, rate at least high unless the part is clearly generic.
Rate every id exactly once. Do not invent facts."""


def facts(e: Any) -> dict:
    """What is sent for one row (and hashed into its key)."""
    attrs = e.attrs or {}
    return {
        "name": e.name,
        "makes": attrs.get("makes"),
        "hs_codes": list(e.hs_codes)[:5],
        "commodities": list(e.commodities)[:5],
        "only_supplier": attrs.get("sole_source"),
        "country": (list(e.countries) or [None])[0],
    }


def key(e: Any) -> str:
    return hashlib.sha256(json.dumps(facts(e), sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def needs_rating(e: Any) -> bool:
    return e.kind == "supplier" and not e.criticality


def suggest(settings: Settings, rows: Iterable[Any], previous: dict[str, Any]) -> int:
    """Set ``attrs.importance_ai`` on supplier rows with no criticality. ``previous`` maps a
    row key to the rating stored now; a rating whose key still matches is kept as it is.
    Returns how many rows the model rated in this call."""
    ask: list[tuple[str, Any]] = []
    for e in rows:
        if not needs_rating(e):
            e.attrs.pop("importance_ai", None)
            continue
        k = key(e)
        prev = previous.get(e.row_key)
        if isinstance(prev, dict) and prev.get("key") == k and prev.get("level") in LEVELS:
            e.attrs["importance_ai"] = prev
            continue
        ask.append((k, e))
    rated = 0
    for start in range(0, len(ask), MAX_BATCH):
        batch = ask[start : start + MAX_BATCH]
        try:
            got = _ask(settings, [(str(i), e) for i, (_, e) in enumerate(batch)])
        except GroqUnavailable as exc:
            log.info("importance not rated: %s", exc)
            return rated
        for i, (k, e) in enumerate(batch):
            r = got.get(str(i))
            if r is not None:
                e.attrs["importance_ai"] = {"level": r[0], "why": r[1], "key": k}
                rated += 1
    return rated


def _ask(settings: Settings, batch: list[tuple[str, Any]]) -> dict[str, tuple[str, str]]:
    if not settings.groq_mapping_model:
        raise GroqUnavailable("no model")
    payload = [{"id": i, **facts(e)} for i, e in batch]
    data = chat_json(settings, settings.groq_mapping_model, [
        {"role": "system", "content": _SYSTEM},
        {"role": "user", "content": json.dumps({"suppliers": payload}, ensure_ascii=False)},
    ])  # fmt: skip
    out: dict[str, tuple[str, str]] = {}
    ids = {i for i, _ in batch}
    for r in data.get("ratings") or []:
        if not isinstance(r, dict):
            continue
        rid, level, why = str(r.get("id")), r.get("level"), r.get("why")
        if rid in ids and rid not in out and level in LEVELS:
            out[rid] = (level, " ".join(str(why or "").split())[:MAX_WHY])
    return out
