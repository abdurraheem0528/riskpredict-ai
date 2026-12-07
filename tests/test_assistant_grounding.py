"""api/assistant/grounding.py: the number and id check on the assistant's replies.

No database and no FastAPI (the main test job runs without them). Every input is test data.
"""

from __future__ import annotations

import pytest

from api.assistant import grounding as g

RISK_ID = "3f1c2a9e-5b7d-4e21-9c0a-7d6e5f4a3b21"
OTHER_ID = "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b"
SNAPSHOT = {
    "workspace": {"name": "Atlas", "entities": 4},
    "open_stories_followed": {"total": 3, "low": 3, "medium": 0, "high": 0, "critical": 0},
    "top_stories": [
        {"id": RISK_ID, "title": "Taiwan tightens export controls on advanced chips", "score": 26.123, "level": "low",
         "last_seen_at": "2026-12-06T21:14:00Z", "share": 0.87},
        {"id": OTHER_ID, "title": "Bab el-Mandeb transits fall", "score": 15.22, "spend": 4213000},
    ],
}  # fmt: skip


def check(text: str, *inputs) -> g.Check:
    return g.check(text, g.Sources.of(*(inputs or (SNAPSHOT,))))


@pytest.mark.parametrize("text", [
    "The highest risk is at 26.1, a Low.",
    "It scores 26 out of 100.",
    "Bab el-Mandeb is at 15.2, or about 15.",
    "Formosa Microcircuits has $4.2M of annual spend (about $4M).",
    "That is 87% of the signals.",
    "3 risks touch Atlas; all 3 are Low (below 40).",
    "It was last seen on 6 December 2026 at 21:14.",
    "Last seen December 6.",
    "Seen on 2026-12-06.",
    "In December 2026 the 2nd story rose.",
])  # fmt: skip
def test_numbers_from_the_inputs_pass_with_rounding(text):
    assert check(text).ok, check(text).unsupported


@pytest.mark.parametrize("text, bad", [
    ("Taiwan is at 31.", ["31"]),
    ("The score rose 12% this week.", ["12%"]),
    ("A closure costs $9M.", ["$9M"]),
    ("Bab el-Mandeb is at 15.3.", ["15.3"]),  # 15.22 rounds to 15.2, not 15.3
    ("It was seen on 9 December.", ["9 December"]),
    ("A 14-day closure adds 10 days.", ["14", "10"]),
])  # fmt: skip
def test_made_up_numbers_and_dates_fail(text, bad):
    chk = check(text)
    assert not chk.ok and sorted(chk.unsupported) == sorted(bad)


def test_money_matches_its_mantissa_and_percent_matches_a_share():
    assert check("$15.2M", {"spend": 15.22}).ok
    assert check("87%", {"share": 0.87}).ok and not check("88%", {"share": 0.87}).ok
    assert check("4,213,000 USD", SNAPSHOT).ok


def test_quoted_headlines_ids_and_list_numbering_are_not_checked():
    text = ('Reuters reported "M6.4 quake hits 37km off the coast, 3 dead".\n'
            "1. CVE-2026-12345 and GHSA-atls-0001 affect requests.\n"
            "2. COVID-19 and G7 rules are names, not numbers.")  # fmt: skip
    assert check(text).ok, check(text).unsupported
    assert not check("A quake hit 37km off the coast.").ok  # a number with a unit, outside quotes, needs a source
    assert check("A quake hit 37km off the coast.", {"distance_km": 37}).ok


def test_ids_must_come_from_a_tool_result_and_lowercase_matches():
    assert check(f"See risk {RISK_ID.upper()}.").ok
    chk = check("See risk 11111111-2222-4333-8444-555555555555.")
    assert chk.unknown_ids == ["11111111-2222-4333-8444-555555555555"] and not chk.unsupported


def test_the_users_own_numbers_count_and_ordinals_are_ranks():
    assert check("If Bab el-Mandeb closes for 14 days, the engine models the closure itself.", SNAPSHOT,
                 "What if Bab el-Mandeb closes for 14 days?").ok  # fmt: skip
    assert check("The 2nd story is lower.").ok  # SNAPSHOT lists 2 top stories
    assert not check("The 7th story is lower.").ok


def test_lowercase_may_is_not_a_month_and_trailing_full_stops_are_fine():
    assert check("3 may be affected.").ok
    assert check("Spend is $4.2M.").ok


def test_the_summary_carries_counts_only():
    chk = check("Taiwan is at 31 on 9 December, see 11111111-2222-4333-8444-555555555555.")
    assert chk.summary() == "2 unsupported numbers, 1 unknown ids"
    assert "31" not in chk.summary() and "Taiwan" not in chk.summary()

