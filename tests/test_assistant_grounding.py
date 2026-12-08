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
    assert chk.summary() == "2 unsupported numbers, 1 unknown ids, 0 level words"
    assert "31" not in chk.summary() and "Taiwan" not in chk.summary()


# --- level words -------------------------------------------------------------------------------

# The live what-if (Bab el-Mandeb closes): the index went 20.4 -> 35.7 (Low), the routes 19.0 -> 59.4
# (Medium), and the reply called them "high-risk" and "the medium range".
WHAT_IF = {"index": {"before": 20.4, "before_level": "low", "after": 35.7, "after_level": "low"},
           "top_changes": [{"title": "Penang Semicon → Rotterdam", "before": 19.0, "before_level": "low",
                            "after": 59.4, "after_level": "medium"}]}  # fmt: skip
LIVE = ("So a Bab el-Mandeb closure would turn several of your key logistics links into high-risk items and push "
        "the workspace's risk index into the medium range.")  # fmt: skip


def test_the_live_what_if_sentence_fails_on_its_level_words():
    chk = check(LIVE, WHAT_IF)
    assert chk.levels == ["high-risk", "medium range"] and not chk.unsupported and not chk.ok


@pytest.mark.parametrize("text", [
    "The overall risk index would rise from 20.4 to 35.7 (Low).",
    "Penang Semicon → Rotterdam climbs from 19.0 to 59.4 (Medium).",
    "The routes climb to 59.4 (Medium) and the index stays Low at 35.7.",
    "The index goes from 20.4 (Low) to 35.7 (Low); the routes reach 59.4, Medium.",
    "The index is 35.7, still in the low range.",
    "It sits at 59.4: a medium-risk route.",
])  # fmt: skip
def test_a_level_word_beside_a_score_of_that_level_passes(text):
    assert check(text, WHAT_IF).ok, check(text, WHAT_IF).levels


def test_taiwan_at_its_score_passes():
    assert check("Taiwan is at 25.6 (Low).", {"score": 25.6}).ok


@pytest.mark.parametrize("text, bad", [
    ("Push the risk index into the medium range.", ["medium range"]),  # no number
    ("The routes climb to 59.4, high-risk.", ["high-risk"]),  # 59.4 is Medium
    ("The index is at 35.7 (Medium).", ["(Medium)"]),  # 35.7 is Low
    ("The routes become High at 59.4.", ["become High"]),
    ("Several routes are now High.", ["are now High"]),
    ("It reaches 59.4. That is a high risk for you.", ["high risk"]),  # the number is in another sentence
    ("Taiwan is at 31 (Low).", ["(Low)"]),  # 31 has no source, so it backs up no level
])  # fmt: skip
def test_a_level_word_without_a_matching_score_fails(text, bad):
    chk = check(text, WHAT_IF)
    assert chk.levels == bad


@pytest.mark.parametrize("text", [
    "Formosa has low inventory, and high demand means higher costs.",
    "A medium-sized supplier in Penang ships most of it.",
    "High-level talks resumed in Geneva.",
    "There is a high level of demand for chips.",
    "Formosa is a critical supplier, and its inventory is low.",
    "Critical infrastructure in the Red Sea is affected.",
    "Prices are high and stocks are low.",
    "The port at High Wycombe is unaffected, as are the Low Countries.",
    "Lead times are at their highest since the spring.",
    "A low-cost carrier and a high-value cargo.",
])  # fmt: skip
def test_plain_english_is_not_a_level_word(text):
    assert check(text, WHAT_IF).ok, check(text, WHAT_IF).levels


def test_quoted_headlines_are_not_checked_for_level_words():
    text = 'Reuters reported "Red Sea shipping now high-risk, insurers say", and the index is 35.7 (Low).'
    assert check(text, WHAT_IF).ok
    assert check("Red Sea shipping is now high-risk, insurers say.", WHAT_IF).levels == ["high-risk"]


def test_level_misses_are_counted_separately_in_the_summary():
    chk = check(LIVE + " The index reaches 41.", WHAT_IF)
    assert chk.summary() == "1 unsupported numbers, 0 unknown ids, 2 level words"
    assert "medium" not in chk.summary() and "high" not in chk.summary()


# --- plain text (api/assistant/plain.py) ------------------------------------------------------------


def test_markdown_from_the_live_reply_is_removed():
    from api.assistant.plain import plain

    live = ("The overall risk index would jump from **20.4 to 35.7**. … **Penang Semicon → Rotterdam** … all climb "
            "from a score of **19.0 to 59.4**.")  # fmt: skip
    assert plain(live) == ("The overall risk index would jump from 20.4 to 35.7. … Penang Semicon → Rotterdam … all "
                           "climb from a score of 19.0 to 59.4.")  # fmt: skip


@pytest.mark.parametrize("raw, clean", [
    ("## What changes\nThe index rises.", "What changes\nThe index rises."),
    ("# Summary", "Summary"),
    ("* Suez\n* Bab el-Mandeb\n• Hormuz", "- Suez\n- Bab el-Mandeb\n- Hormuz"),
    ("  * nested", "  - nested"),
    ("It is *very* likely, and __Formosa__ is _the_ supplier.", "It is very likely, and Formosa is the supplier."),
    ("The chokepoint `bab_el_mandeb` closes.", "The chokepoint bab_el_mandeb closes."),
    ("Ids stay: bab_el_mandeb, taiwan_strait, risk_score_v2.", "Ids stay: bab_el_mandeb, taiwan_strait, risk_score_v2."),
    ("2*3*4 and a * b stay; so does C# and #1 on a line.", "2*3*4 and a * b stay; so does C# and #1 on a line."),
    ("- already a list\n- line", "- already a list\n- line"),
    ("A reply cut short **20.4", "A reply cut short 20.4"),
    ("Plain text stays exactly as written: 35.7 (Low), “quoted”.", "Plain text stays exactly as written: 35.7 (Low), “quoted”."),
])  # fmt: skip
def test_plain_removes_only_markdown_markers(raw, clean):
    from api.assistant.plain import plain

    assert plain(raw) == clean

