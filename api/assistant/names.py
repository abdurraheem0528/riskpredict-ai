"""What people see instead of codes: the risk categories' display names and the score levels.

One map, used by the briefing, the assistant's prompt and tool results, and the cards.
"""

from __future__ import annotations

from typing import Literal

from api.core.serialize import CATEGORIES

CategoryCode = Literal["natural_hazard", "logistics", "geopolitical", "sanctions", "trade_policy", "cyber", "financial",
                       "labour", "other"]  # fmt: skip

CATEGORY_NAMES = {
    "natural_hazard": "natural hazards",
    "logistics": "shipping and logistics",
    "geopolitical": "geopolitics",
    "sanctions": "sanctions",
    "trade_policy": "trade policy",
    "cyber": "cyber",
    "financial": "financial",
    "labour": "labour",
    "other": "other",
}
assert tuple(CATEGORY_NAMES) == CATEGORIES

# "4 geopolitical risks": the adjective for a count of one category's risks.
CATEGORY_ADJECTIVES = {
    "natural_hazard": "natural-hazard",
    "logistics": "shipping and logistics",
    "geopolitical": "geopolitical",
    "sanctions": "sanctions",
    "trade_policy": "trade-policy",
    "cyber": "cyber",
    "financial": "financial",
    "labour": "labour",
    "other": "other",
}

# The dashboard's bands (contracts README): Low < 40 ≤ Medium < 60 ≤ High < 80 ≤ Critical.
LEVELS = ("low", "medium", "high", "critical")
LEVEL_NAMES = {"low": "Low", "medium": "Medium", "high": "High", "critical": "Critical"}


def level(score: float | None) -> str:
    s = float(score or 0)
    return "critical" if s >= 80 else "high" if s >= 60 else "medium" if s >= 40 else "low"


def category_name(code: str) -> str:
    return CATEGORY_NAMES.get(code, code.replace("_", " "))


def ordered_interests(values: list[str] | None) -> list[str] | None:
    """Each category once, in the canonical order; None stays None (everything)."""
    if values is None:
        return None
    wanted = set(values)
    return [c for c in CATEGORIES if c in wanted]


def followed(interests: list[str] | None) -> list[str]:
    """The categories a workspace follows: every one when ``interests`` is null."""
    return list(CATEGORIES) if interests is None else [c for c in CATEGORIES if c in interests]


def interests_view(interests: list[str] | None) -> dict:
    """``{all, categories: [{category, name}]}`` for the API."""
    return {"all": interests is None,
            "categories": [{"category": c, "name": CATEGORY_NAMES[c]} for c in followed(interests)]}  # fmt: skip


def join_words(items: list[str]) -> str:
    """"a", "a and b", "a, b and c"."""
    items = [i for i in items if i]
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]
