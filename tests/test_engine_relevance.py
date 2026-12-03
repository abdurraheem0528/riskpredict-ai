"""Engine 1.3.0: a news country must be central to the article (risk-engine.md §5.10), sanctions and
cyber need more than that, weak items add up less (§5.6), and commodity support is matched on the
entity's own HS heading (§5.3). Fixtures are constructed test data (tests/fixtures/README.md).

Engine 1.3.6 (§5.10 D, A, H, I, E, J): news that is no supply-chain event of its kind. Every row of the
29 Nov brief is a case (tests/engine_nov29_headlines.py, real headlines); the near misses that must
still pass are constructed probes, written for these tests.

Engine 1.3.7 (§5.10 "Engine 1.3.7"): H, I, D and J narrowed where 1.3.6 also dropped real supply-chain news.
The must-count headlines (``CONSTRUCTED_1_3_7``) and their near misses are constructed, not live rows.

Engine 1.3.8 (§5.10 "Engine 1.3.8", A, E, C, D, B): seven kinds of off-topic story that still reached suppliers on
1 Dec. Every row of the 1 Dec brief is a case (tests/engine_dec01_headlines.py, real headlines); the brief's near
misses are ``CONSTRUCTED_1_3_8`` there, and the further probes below are constructed too."""

from __future__ import annotations

import pytest

pytest.importorskip("rapidfuzz")  # the repository-wide job does not install the engine's dependencies

from engine import assess, relevance as R  # noqa: E402
from engine.reference import hs_keywords  # noqa: E402
from engine_fixtures import ent, news, snap, tag  # noqa: E402
from engine_nov29_headlines import CONFIG as NOV29_CONFIG  # noqa: E402
from engine_nov29_headlines import CONSTRUCTED as NOV29_CONSTRUCTED  # noqa: E402
from engine_nov29_headlines import ROWS as NOV29, SUPPLIERS as NOV29_SUPPLIERS, TAGS as NOV29_TAGS  # noqa: E402
from engine_nov29_headlines import item as nov29_item, links as nov29_links, reaches as nov29_reaches  # noqa: E402
from engine_sample import LIVE_NOV27, run, summary  # noqa: E402
from engine_dec01_headlines import C_AS_CONFLICT as DEC01_C_AS_CONFLICT  # noqa: E402
from engine_dec01_headlines import CONSTRUCTED_1_3_8, TAGS as DEC01_TAGS  # noqa: E402
from engine_dec01_headlines import ROWS as DEC01, item as dec01_item, links as dec01_links  # noqa: E402
from engine_dec01_headlines import reaches as dec01_reaches, supplier as dec01_supplier  # noqa: E402


def risks(entities, events):
    return assess(entities, snap(events), base_currency=None)


def by_entity(out, entity):
    return [a for a in out if a.entity_id == entity.id]


PCB = ent("pcb", "supplier", name="Pearl River PCB Works", countries=["CHN"], hs_codes=["8534"],
          commodities=["Printed circuit boards"], criticality="critical")  # fmt: skip
SENSORS = ent("sensors", "supplier", name="Rhein Sensorik GmbH", countries=["DEU"], hs_codes=["9031"],
              commodities=["Industrial sensors"],
              attrs={"notes": "Pressure and position sensors for the test rigs"})  # fmt: skip
HOUSINGS = ent("housings", "supplier", name="Ruhr Housings", countries=["DEU"], hs_codes=["7616"],
               commodities=["Machined housings"])  # fmt: skip
RUS = ent("rus", "supplier", name="Volga Metals", countries=["RUS"])


# --- the title vocabulary -----------------------------------------------------------------------


@pytest.mark.parametrize("title, countries", [
    ("US imposes new sanctions on Chinese chipmakers", {"USA", "CHN"}),
    ("Join us for the talks", set()),  # "us" is not the United States; "US" is
    ("Tensions rise in the South China Sea", set()),
    ("Indian Ocean shipping lanes reopen", set()),
    ("Beijing protests new rules", {"CHN"}),
    ("North Korea fires missile", {"PRK"}),
    ("South Korean exports rise", {"KOR"}),
    ("Papua New Guinea quake", {"PNG"}),
    ("Germany's data watchdog fines retailer", {"DEU"}),
    ("Georgia votes", set()),  # ambiguous names are refused, as in jobs/analyse/places.py
])  # fmt: skip
def test_title_countries(title, countries):
    assert set(R.title_facts(title).countries) == countries


@pytest.mark.parametrize("title, targets", [
    ("US imposes new sanctions on Chinese chipmakers", {"CHN"}),
    ("EU sanctions against Chinese firms", {"CHN"}),
    ("US sanctions Chinese firms", {"CHN"}),
    ("Washington adds Chinese circuit board makers to export blacklist", {"CHN"}),
    ("US widens chip export curbs on China; Nvidia among firms affected", {"CHN"}),
    ("China hit with EU sanctions over support for Russia's war", {"CHN"}),
    ("Beijing protests new US semiconductor sanctions", {"CHN"}),
    ("Sanctions on China and Russia widen", {"CHN", "RUS"}),
    ("Iran oil sanctions squeeze tanker traffic in the Gulf", {"IRN"}),
    ("North Korea sanctions evasion network exposed by UN panel", {"PRK"}),
    ("EU agrees new sanctions package against Russia", {"RUS"}),
    ("Singapore charges three over AI chips smuggling under US sanctions rules", set()),
    ("European Leaders Aren't Banal, They are Evil", set()),
    ("Do sanctions on semiconductors actually work? Analysts are divided", set()),
    # 1.3.1: "to <term>" needs a placing verb, never an infinitive; a list of countries shares its verb
    ("ASML: The Netherlands and China plan to coordinate export controls", set()),  # was CHN, NLD
    ("US adds Chinese firms to entity list", {"CHN"}),
    ("China added to US entity list", {"CHN"}),  # was USA
    ("Chinese firms added to the entity list", {"CHN"}),  # was none
    ("US moves Russian banks onto blacklist", {"RUS"}),  # was RUS, USA
    ("Japan to tighten export controls on chipmaking equipment", set()),  # was JPN
    ("China to blacklist US defence firms", {"USA"}),  # was CHN; 1.3.1–1.3.3 none; 1.3.4 (F) the US
    ("Netherlands and Japan agree to tighten chip export controls", set()),  # was JPN, NLD
    ("US and UK sanctions on Russia", {"RUS"}),  # was RUS, USA
    ("US, UK and Canada impose sanctions on Russia", {"RUS"}),
    ("Sanctions on Russia widen", {"RUS"}),  # the sanctions widen, not Russia
])  # fmt: skip
def test_sanction_targets(title, targets):
    assert R.sanction_targets(title) == frozenset(targets)


ASSEMBLY = ent("assembly", "site", name="Eindhoven Assembly Plant", countries=["NLD"], criticality="critical")
COORDINATE = "ASML: The Netherlands and China plan to coordinate export controls"


def test_a_country_imposing_export_controls_is_not_their_target():
    # Currents, 27 Nov: both countries impose the measure. Tagged sanctions, it reaches neither.
    item = news("n1", tag("sanctions", 0.8, companies=[("ASML", 0.9)], countries=["NLD", "CHN"]),
                countries=["NLD", "CHN"], title=COORDINATE)  # fmt: skip
    assert risks([ASSEMBLY, PCB], [item]) == []
    # Tagged trade policy, it still counts for a Dutch site, as before, and never says "aimed at".
    policy = news("n2", tag("trade_policy", 0.8, countries=["NLD", "CHN"]), countries=["NLD", "CHN"], title=COORDINATE)
    [a] = by_entity(risks([ASSEMBLY], [policy]), ASSEMBLY)
    assert a.category == "trade_policy"
    assert "aimed at" not in a.explanation


# --- matching -----------------------------------------------------------------------------------


def test_a_passing_mention_inside_a_long_article_does_not_count():
    # GDELT located China somewhere in the text (not first), the title does not name it
    evil = news("x1", tag("conflict", 0.8), countries=["RUS", "BEL", "CHN"],
                title="European Leaders Aren't Banal, They are Evil")  # fmt: skip
    assert by_entity(risks([PCB, RUS], [evil]), PCB) == []
    # 1.3.4 (C): no conflict word in the headline, so it reaches Russia (located first) no more either
    assert risks([PCB, RUS], [evil]) == []
    # the first located place of an article about few places is central (its evidence says why) ...
    depot = news("x3", tag("conflict", 0.8), countries=["RUS", "BEL", "CHN"], title="Drone attack sets fuel depot ablaze")
    [a] = risks([PCB, RUS], [depot])
    assert a.entity_id == RUS.id and a.evidence[0].snapshot["central"] == "first_place"
    # ... and (1.3.4, A) not of an article that GDELT located in more than three countries
    wide = news("x4", tag("conflict", 0.8), countries=["RUS", "BEL", "CHN", "USA"], title="Drone attack sets fuel depot ablaze")
    assert risks([PCB, RUS], [wide]) == []
    # and a country named in the title counts wherever GDELT located it
    named = news("x2", tag("conflict", 0.8), countries=["USA", "CHN"],
                 title="China holds live-fire drills near disputed islands")  # fmt: skip
    [b] = risks([PCB], [named])
    assert b.evidence[0].snapshot["central"] == "title"


def test_a_country_named_only_by_its_adjective_is_matched_from_the_title():
    # NewsData / DOC API articles have no countries, and the model does not tag "German" as a place
    strike = news("n1", tag("labour_action", 0.85), title="German rail freight strike to run for three days")
    [a] = risks([SENSORS], [strike])
    assert a.category == "labour" and a.evidence[0].match_value == "DEU"


def test_sanctions_need_the_country_to_be_the_target():
    passing = [
        news("e1", tag("sanctions", 0.66), countries=["BEL", "RUS", "UKR", "USA", "CHN"],
             title="European Leaders Aren't Banal, They are Evil"),
        news("e2", tag("sanctions", 0.58, countries=["ETH", "ERI"]), countries=["ETH", "ERI", "SAU", "CHN"],
             title="Ethiopia's Calculated Use of Maritime Diplomacy | Eritrea Ministry of Information"),
        news("e3", tag("sanctions", 0.9, countries=["RUS"]), countries=["RUS", "BEL", "CHN"],
             title="EU agrees new sanctions package against Russia"),
        news("e4", tag("sanctions", 0.82, commodities=[("AI chips", 0.84)], countries=["SGP"]),
             countries=["SGP", "USA", "CHN"],
             title="Singapore charges three over AI chips smuggling under US sanctions rules"),
    ]  # fmt: skip
    out = risks([PCB, RUS], passing)
    assert by_entity(out, PCB) == []
    [rus] = by_entity(out, RUS)  # Russia is the target of e3
    assert [e.event_raw_id for e in rus.evidence] == ["e3"]
    kept = news("k1", tag("sanctions", 0.9, countries=["USA"]), countries=["USA", "CHN"],
                title="US imposes new sanctions on Chinese chipmakers")  # fmt: skip
    [a] = risks([PCB], [*passing, kept])
    assert a.category == "sanctions" and [e.event_raw_id for e in a.evidence] == ["k1"]
    assert a.explanation == (
        "A recent news report describes sanctions aimed at China, where Pearl River PCB Works is based."
    )


def test_cyber_needs_a_national_incident_or_the_suppliers_sector():
    dropped = [
        news("c1", tag("cyber_incident", 0.9, companies=[("FIFA", 0.88)]), countries=["CHE", "USA", "DEU"],
             title="Hackers gain access to personal data at FIFA"),
        news("c2", tag("cyber_incident", 0.87), countries=["DEU", "USA", "GBR"],  # Germany first, still not national
             title="Ransomware attacks rose 40% worldwide this year, report finds"),
        news("c3", tag("cyber_incident", 0.74, countries=["DEU"]), countries=["DEU"],
             title="Germany's data watchdog fines online retailer over customer data leak"),
    ]  # fmt: skip
    assert risks([SENSORS, HOUSINGS], dropped) == []
    rail = news("k1", tag("cyber_incident", 0.91, countries=["DEU"]), countries=["DEU"],
                title="Germany hit by nationwide cyberattack on rail network")  # fmt: skip
    sensor = news("k2", tag("cyber_incident", 0.9), countries=["DEU", "AUT"],
                  title="Ransomware attack halts production at German sensor maker")  # fmt: skip
    out = risks([SENSORS, HOUSINGS], [*dropped, rail, sensor])
    [s] = by_entity(out, SENSORS)
    assert s.category == "cyber" and {e.event_raw_id for e in s.evidence} == {"k1", "k2"}
    [h] = by_entity(out, HOUSINGS)  # a housing maker is reached by the national incident only
    assert [e.event_raw_id for e in h.evidence] == ["k1"]


def test_non_news_events_keep_their_own_location():
    from engine_fixtures import event

    flood = event("gdacs", "FL-1", "hazard.flood", countries=["DEU", "CHN"], severity=0.66, title="Flood alert")
    assert {a.entity_id for a in risks([PCB, SENSORS], [flood])} == {PCB.id, SENSORS.id}


# --- commodity support on the HS heading (§5.3) ----------------------------------------------------


def _china(t, commodities, title="New sanctions on China"):
    return news(t, tag("sanctions", 0.85, commodities=commodities, countries=["CHN"]), countries=["CHN"], title=title)


def test_support_matches_the_entitys_own_heading_and_names_its_product():
    # "AI chips" is HS 8542; the supplier makes printed circuit boards (8534): no support, and no "like those"
    [a] = risks([PCB], [_china("n1", [("AI chips", 0.84)])])
    assert "supported_by" not in a.evidence[0].snapshot
    assert "like those" not in a.explanation and "chips" not in a.explanation
    # a circuit-board story strengthens it, and the sentence names the supplier's own product
    [b] = risks([PCB], [_china("n2", [("circuit boards", 0.8)])])
    assert b.evidence[0].snapshot["supported_by"]["match_value"] == "HS 8534"
    assert b.explanation == (
        "A recent news report describes sanctions aimed at China, and it mentions circuit boards, which is in the "
        "same product group (HS 8534) as the printed circuit boards Pearl River PCB Works supplies."
    )
    assert b.evidence[0].match_confidence > a.evidence[0].match_confidence
    # the exact product name: a plain sentence
    [c] = risks([PCB], [_china("n3", [("printed circuit boards", 0.8)])])
    assert c.evidence[0].snapshot["supported_by"]["match_value"] == "printed circuit boards"
    assert c.explanation.endswith("it mentions printed circuit boards, which Pearl River PCB Works supplies.")


def test_a_two_digit_code_still_matches_on_its_chapter():
    chapter_only = ent("ch", "supplier", name="Delta Electric", countries=["CHN"], hs_codes=["85"])
    [a] = risks([chapter_only], [_china("n1", [("AI chips", 0.84)])])
    assert a.evidence[0].snapshot["supported_by"]["match_value"] == "HS 85"
    assert a.explanation.endswith(
        "it mentions AI chips, which is in the product group (HS 85) that Delta Electric supplies."
    )
    six = ent("six", "supplier", name="Hsinchu Logic", countries=["CHN"], hs_codes=["854231"],
              commodities=["Processors"])  # fmt: skip
    [b] = risks([six], [_china("n2", [("AI chips", 0.84)])])
    assert b.evidence[0].snapshot["supported_by"]["match_value"] == "HS 8542"  # 6 digits → heading 8542


# --- the 27 Nov live sheet, before / after -----------------------------------------------------------

# Engine 1.2.0 on tests/fixtures/engine_live_nov27_feeds.json (recorded before the change):
# 12 risks, 12 stories, max likelihood 0.957, 1 risk ≥ 0.8 likely, top score 70.9, the China sanctions
# risk on 11 items ("11 recent news reports about sanctions involving China mention AI chips like those
# Pearl River PCB Works supplies (HS 8534)").
KEPT = {  # (supplier, category) → the items that still reach it
    ("Pearl River PCB Works", "sanctions"): {"k-us-chinese", "k-pcb-blacklist", "k-china-hit"},
    # 1.3.6 (§5.10 I): "China summons envoy over remarks on maritime dispute" (k-china-drills-4) is a
    # diplomatic act without fighting, so it no longer counts; the other six still do.
    ("Pearl River PCB Works", "geopolitical"): {f"k-china-drills-{i}" for i in range(1, 8)} - {"k-china-drills-4"},
    ("Pearl River PCB Works", "logistics"): {"k-shenzhen-port"},
    ("Rhein Sensorik GmbH", "cyber"): {"k-de-rail", "k-sensor-maker"},
    ("Rhein Sensorik GmbH", "labour"): {"k-de-rail-strike"},
    # Formosa is placed at its city, Hsinchu (§5.11): the M6.3 USGS quake near Hualien is 108 km away,
    # at the edge of its 123 km radius (confidence 0.13), so on its own it stays below the minimum score.
    ("Formosa Microcircuits", "natural_hazard"): {"k-tw-quake-news"},
    ("Formosa Microcircuits", "geopolitical"): {"k-china-drills-6"},
    ("Penang Semicon Assembly", "natural_hazard"): {"k-penang-flood"},
    ("Haiphong Cable & Harness", "natural_hazard"): {"FL-2001"},
    ("Haiphong Cable & Harness", "logistics"): {"k-haiphong"},
}


@pytest.fixture(scope="module")
def live():
    ents, out = run(LIVE_NOV27)
    return ents, out, {e.id: e.name for e in ents}


def test_live_sheet_keeps_the_relevant_stories_only(live):
    _, out, names = live
    got = {(names[a.entity_id], a.category): {e.event_raw_id for e in a.evidence} for a in out}
    assert got == KEPT
    every = {e.event_raw_id for a in out for e in a.evidence}
    assert not {r for r in every if r.startswith("x-")}  # no passing mention reaches anyone


def test_live_sheet_after_numbers(live):
    ents, out, _ = live
    s = summary(ents, out)
    assert (s["risks"], s["stories"], s["max_likelihood"], s["likely"]) == (10, 10, 0.458, 0)
    assert s["by_category"] == {"cyber": 1, "geopolitical": 2, "labour": 1, "logistics": 2, "natural_hazard": 3,
                                "sanctions": 1}  # fmt: skip
    [sanc] = [a for a in out if a.category == "sanctions"]
    assert sanc.explanation == (
        "3 recent news reports describe sanctions aimed at China, and one mentions circuit board, which is in the "
        "same product group (HS 8534) as the printed circuit boards Pearl River PCB Works supplies."
    )
    # seven (1.3.6: six) central but weak conflict stories: no longer "79% likely" (1.2.0), but corroborated
    [geo] = [a for a in out if a.category == "geopolitical" and len(a.evidence) == 6]
    assert 0.3 < geo.likelihood < 0.4
    for a in out:
        assert "like those" not in a.explanation


# --- engine 1.3.6: the 29 Nov table (tests/engine_nov29_headlines.py) ------------------------------

NOV29_DROP = [r for r in NOV29 if r.expect == "drop"]
NOV29_KEEP = [r for r in NOV29 if r.expect == "keep"]
NOV29_EITHER = [r for r in NOV29 if r.expect == "either"]


def _id29(r) -> str:
    return f"{r.category}-{r.country}-{r.title[:40]}"


@pytest.mark.parametrize("row", NOV29_DROP, ids=_id29)
def test_nov29_must_no_longer_count(row):
    assert not nov29_reaches(row)


@pytest.mark.parametrize("row", NOV29_KEEP + list(NOV29_CONSTRUCTED), ids=_id29)
def test_nov29_must_still_count(row):
    assert nov29_reaches(row)


# Either verdict is acceptable; these are the 1.3.6 results, recorded so a change shows (all four
# counted on 1.3.5 too).
NOV29_EITHER_RESULT = {
    "In Manipur": True,  # "ambushes" is armed force in action (also a 27 Nov must-keep row)
    "Fishers protest": True,  # fishers are no worker group outside supply chains (Vizhinjam is a port)
    "China enlists builders": True,  # "wartime" is no war placed elsewhere, and no court, budget or speech
    "Pro Consumidor sanctions": True,  # no rule tells a consumer agency's fines from sanctions on Chinese firms
}


@pytest.mark.parametrize("row", NOV29_EITHER, ids=_id29)
def test_nov29_either_way_results(row):
    [want] = [v for k, v in NOV29_EITHER_RESULT.items() if row.title.startswith(k)]
    assert nov29_reaches(row) is want


@pytest.mark.parametrize("row", NOV29_DROP, ids=_id29)
def test_nov29_each_drop_is_the_named_rule(row):
    """The 1.3.6 rule the table names for the row is one that rejects it."""
    head = R.headline(row.title, row.url)
    checks = {
        "D": lambda: R.not_current(head),
        "A": lambda: row.country not in R.central_countries(head, [], row.countries),
        "H": lambda: R.outside_supply_chain(head, NOV29_TAGS[row.category]),  # 1.3.7: read as its own tag
        "I": lambda: not R.fighting_in(head, row.country),
        "E": lambda: R.cyber_non_incident(head),
        "J": lambda: not R.shipping_disruption(head),
    }
    for rule in (f.strip() for f in row.fixes.split(",")):
        assert checks[rule](), rule


def test_nov29_rows_are_country_matches_except_the_chokepoint_rows():
    for r in NOV29:
        it = nov29_item(r)
        assert it.tag.entities["companies"] == []
        assert bool(it.tag.entities["places"]) is r.chokepoint
        if r.expect == "drop" or (r.expect == "keep" and not r.chokepoint):
            assert nov29_links(r) <= {"country"}  # the evidence (if any) is a country match


@pytest.mark.parametrize("tag_type", sorted(set(NOV29_TAGS.values())))
@pytest.mark.parametrize("row", [r for r in NOV29 if r.chokepoint], ids=_id29)
def test_chokepoint_matches_stay_whatever_the_tag(row, tag_type):
    # the 1.3.6 rules are for country matches: a chokepoint the tag names still counts, under any tag
    are = NOV29_SUPPLIERS["ARE"]
    it = news("cp", tag(tag_type, 0.8, places=[(row.place, 0.9)]), title=row.title)
    out = risks([are], [it])
    assert any(e.match_type == "chokepoint" for a in out for e in a.evidence)


# --- D (1.3.6): history pieces ------------------------------------------------------------------------


@pytest.mark.parametrize("title, old", [
    ("Buried in Sand Since the 1630s, a 6-Meter Piece of a Dutch Merchant Ship Has Just Reappeared After a Storm",
     True),
    ("Storm uncovers 17th-century shipwreck on Dutch beach", True),
    ("Storm uncovers seventeenth century shipwreck", True),
    ("Storm uncovers centuries-old shipwreck", True),
    ("Archaeologists find Roman port under flooded field", True),
    ("Medieval bridge reopens after flood repairs", True),
    # near misses: current news
    ("Worst flood since the 1890s hits Germany", False),  # a comparison with the past
    ("Record heat since the 19th century grips Spain", False),
    ("Germany Increases Military Spending to Historic Levels Amid Internal Criticism", False),  # "historic" is no era
    ("Floods hit 1,900 homes in the Netherlands", False),  # a number, no decade
    ("Typhoon hits Taiwan, worst in the 21st century", False),  # after 1900
    ("Centuries-old church damaged in quake", False),  # an old building damaged now
])  # fmt: skip
def test_history_pieces_are_not_current(title, old):
    assert R.not_current(title) is old


# --- A (1.3.6): a region, or a body that stands for one country -------------------------------------


@pytest.mark.parametrize("title, countries, central", [
    ("VW's Showdown With Labor Unions In Europe Is Getting Messy", ("CHN", "DEU"), {}),
    ("Strikes spread across the Middle East", ("ARE",), {}),
    ("Gulf states brace for higher shipping costs", ("ARE",), {}),
    ("IRGC, Army naval forces ready to powerfully respond to any aggression: IRGC chief", ("IND", "IRN", "ISR"),
     {"IRN": "title"}),
    ("FBI's former deputy cyber chief warns cyberattack and outages could become the 'new norm'", ("IND", "USA"),
     {"USA": "title"}),
    # near misses: no region, so the first place still stands
    ("Unionized rail workers launch work-to-rule campaign, 4 train services canceled", ("KOR",),
     {"KOR": "first_place"}),
    ("Cargo ship seized in Gulf of Aden", ("YEM",), {"YEM": "first_place"}),  # "Gulf of …" is no region
    ("Hurricane heads for Gulf Coast", ("USA",), {"USA": "first_place"}),
    ("Union Pacific rail workers strike", ("USA",), {"USA": "first_place"}),
])  # fmt: skip
def test_regions_and_bodies_change_the_first_place(title, countries, central):
    assert R.central_countries(title, [], countries) == central


def test_region_vocabulary():
    assert [m.code for m in R.title_facts("Middle East war: 9 UAE residents' updates").regions] == ["middle_east"]
    assert [m.code for m in R.title_facts("EU fines carmaker").regions] == ["europe"]
    assert R.title_facts("eu fines carmaker").regions == ()  # "EU" only in capitals
    assert "ARE" in R.region_members()["middle_east"] and "ARE" in R.region_members()["gulf"]
    assert R.region_members()["europe"] == frozenset()  # a continent: no restriction
    assert R.title_facts("Pentagon orders review").countries == {"USA"}
    assert R.title_facts("Kremlin rejects talks").countries == {"RUS"}


# --- H (1.3.6): strikes and protests outside supply chains ------------------------------------------


@pytest.mark.parametrize("title, outside", [
    ("Bread and milk: Strike disrupts regular meals at nearly 1 in 3 schools", True),
    ("Karnataka ASHA workers reject Rs 2000 honorarium hike, continue indefinite strike", True),
    ("You cannot blackmail govt: DK Shivakumar tells protesting ASHA workers", True),
    ("Junior doctors strike in England", True),
    ("Teachers protest pay cuts in Lagos", True),
    # near misses: supply-chain work, or unrest
    ("Rail strike halts freight across Germany", False),
    ("Port workers strike at Rotterdam", False),
    ("Dockworkers walk out at Busan port", False),
    ("School and rail workers strike, halting trains", False),
    ("Hospital and power workers strike, causing blackouts", False),
    ("Teachers' protest turns violent; curfew imposed", False),
    ("Unions call general strike; schools and factories shut", False),
    ("Students protest turns violent", False),  # students are not a workforce
    ("German Union Ver.di Calls For Strike At Amazon Sites On Black Friday", False),
])  # fmt: skip
def test_workers_outside_supply_chains(title, outside):
    assert R.outside_supply_chain(title) is outside


def test_rule_h_is_for_labour_and_protest_news_only():
    title = "Hospitals hit by floods across Kerala"
    assert R.outside_supply_chain(title)
    assert R.supply_chain_event(title, "natural_hazard")
    assert not R.supply_chain_event(title, "labour_action")
    # 1.3.7: a protest item is read by who protests, and a place is no protester (1.3.6 dropped this one as a
    # protest too; it has no protest cue, so it never counted as one either way)
    assert R.supply_chain_event(title, "protest")
    assert not R.supply_chain_event("Doctors protest attack on colleague in Kerala", "protest")


# --- I (1.3.6): fighting or an armed threat in or against the country --------------------------------


@pytest.mark.parametrize("title, code, fighting", [
    # near misses: armed force in action
    ("Missile attack on Kyiv kills five", "UKR", True),
    ("Troops clash on the border", "IND", True),
    ("India condemns terror attack in Pahalgam", "IND", True),  # an attack, though "condemns" is a statement word
    ("Chinese military patrols moving closer to Philippines, AFP says", "CHN", True),
    ("Armed men hijack UAE-owned cargo ship off Somali coast heightening tensions", "ARE", True),
    ("Israel strikes Gaza; war enters second year", "ISR", True),
    ("Military coup in Niger", "NER", True),
    ("China expands no-sail zone for naval exercise", "CHN", True),  # no court, budget or speech word
    # a war placed in a region counts for its members, in a continent for everyone
    ("Middle East war: 9 UAE residents' updates for November 26", "ARE", True),
    ("Middle East war: 9 UAE residents' updates for November 26", "IND", False),
    ("Fears of a European war grow", "DEU", True),
    # a war placed elsewhere
    ("Ukraine war India steps in - Daily Excelsior", "IND", False),
    ("Ukraine war India steps in - Daily Excelsior", "UKR", True),
    ("Indian refiners cut Russian oil amid Ukraine war", "IND", False),
    ("Iran-Israel war: residents flee Tehran", "ISR", True),
    ("War in Ukraine: grain prices climb in Egypt", "EGY", False),
    # court, budget, diplomacy, politics, speech
    ("Retired Navy petty officer sentenced to 6 years in China spying case", "CHN", False),
    ("Germany Increases Military Spending to Historic Levels Amid Internal Criticism", "DEU", False),
    ("Naval officers must uphold public trust and contribute to Viksit Bharat: President Droupadi Murmu", "IND", False),
    ("ForMin Neculaescu: I have requested a consistent German presence in Romania, including military capabilities",
     "DEU", False),
    ("Budget boosts pay for troops", "IND", False),
])  # fmt: skip
def test_fighting_in(title, code, fighting):
    assert R.fighting_in(title, code) is fighting


def test_rule_i_is_for_conflict_news_only():
    # a protest-tagged item is not judged by I; a conflict-tagged one is, per country
    sensors = ent("s2", "supplier", name="Rhein Sensorik GmbH", countries=["DEU"])
    spend = "Germany Increases Military Spending to Historic Levels Amid Internal Criticism"
    assert risks([sensors], [news("i1", tag("conflict", 0.8), countries=["DEU"], title=spend)]) == []
    rally = "Germany: protesters rally against military spending"
    [a] = risks([sensors], [news("i2", tag("protest", 0.8), countries=["DEU"], title=rally)])
    assert a.category == "geopolitical"


# --- E (1.3.6): a cyber incident, not a conference or a warning --------------------------------------


@pytest.mark.parametrize("title, not_incident", [
    ("CBI Holds National Conference On Human Trafficking, Focuses On Cyber Slavery, Organised Networks And Victim "
     "Rehabilitation", True),
    ("FBI's former deputy cyber chief warns cyberattack and outages could become the 'new norm'", True),
    ("Japan warns hackers could target elections", True),
    # near misses: incidents
    ("Ransomware hits national grid", False),
    ("Ransomware attack hits national grid, officials warn more outages may follow", False),  # it happened
    ("Government warns of ongoing cyberattack on ministries", False),  # no modal: a current incident
    ("Cyber security summit hit by DDoS attack", False),  # a gathering with an incident
    ("Taiwan weathers wave of cyberattacks ahead of Saturday's elections", False),
])  # fmt: skip
def test_cyber_conferences_and_warnings_are_no_incident(title, not_incident):
    assert R.cyber_non_incident(title) is not_incident


def test_a_national_grid_ransomware_attack_still_reaches_every_supplier():
    sensors = ent("s3", "supplier", name="Rhein Sensorik GmbH", countries=["DEU"])
    grid = news("e1", tag("cyber_incident", 0.9), countries=["DEU"], title="Ransomware hits national grid")
    [a] = risks([sensors], [grid])
    assert a.category == "cyber"


# --- J (1.3.6): a shipping disruption, not a shipping noun -------------------------------------------


@pytest.mark.parametrize("title, disruption", [
    ("K-Shipbuilding Shaken by China Even in High Value-Added Vessels", False),
    ("KCP Receives Approval for Gati Shakti Cargo Terminal at Muktyala Cement Plant; Closes Arakkonam Packaging Plant",
     False),  # the closure is in another clause
    ("Busan port records highest throughput", False),
    # near misses: a disruption
    ("Dockworkers walk out at Busan port", True),
    ("Port congestion delays cargo", True),
    ("Taiwan detains China-linked cargo ship over severed undersea cable", True),
    ("Attacks on shipping, seafarers unacceptable: EAM", True),
    ("136 Indian interest vessels impacted in troubled waters since March", True),
    ("Shanghai port reopens after typhoon", True),
    ("Taiwan warns China could impose a blockade", True),
    ("Insurers review cover for vessels crossing the Taiwan Strait", True),  # war-risk cover (engine_sample_feeds)
])  # fmt: skip
def test_shipping_needs_a_disruption(title, disruption):
    assert R.shipping_disruption(title) is disruption


def test_the_1_3_6_checks_are_for_country_matches_only():
    # a company named in a strike story by school workers still counts by name
    sup = ent("acme2", "supplier", name="Acme Parts", countries=["KOR"])
    company = news("j1", tag("labour_action", 0.9, companies=[("Acme Parts", 0.9)]), countries=["KOR"],
                   title="Acme Parts canteen staff join school workers strike")  # fmt: skip
    [a] = risks([sup], [company])
    assert a.evidence[0].match_type == "company_name"


# --- engine 1.3.7: three 1.3.6 rules narrowed (H, I, D and J) -------------------------------------------
# CONSTRUCTED: the brief's must-count headlines are written for these tests, not quotes of live news. Each is a
# country match (the headline names the country; no GDELT countries, place, company or commodity) under the tag
# a tagger gives it: a strike is labour, a protest is protest. All of them were dropped by 1.3.6.
CONSTRUCTED_1_3_7 = [
    # H: who strikes or protests, not the places named
    ("protest", "KEN", "Kenyan protesters storm parliament; schools closed"),
    ("protest", "BGD", "Schools shut as protests spread across Bangladesh"),
    ("labour_action", "NGA", "Nationwide strike shuts schools and offices across Nigeria"),
    ("labour_action", "ARG", "Nationwide strike closes schools and hospitals in Argentina"),
    # I: a war counts in its own country first
    ("conflict", "ISR", "Israel-Hamas war: ceasefire talks stall"),
    ("conflict", "SDN", "War in Sudan: aid convoys can't reach El Fasher"),
    ("conflict", "RUS", "Russia-Ukraine war: peace talks stall in Istanbul"),
    ("conflict", "UKR", "Russia-Ukraine war: peace talks stall in Istanbul"),
    # J: a shortage is a disruption
    ("port_shipping_disruption", "IND", "Container shortage hits Indian exporters"),
    # D: an old law or dispute invoked now is current news
    ("trade_policy", "USA", "US revives 18th-century law to impose tariffs on Chinese imports"),
    ("trade_policy", "CHN", "US revives 18th-century law to impose tariffs on Chinese imports"),
    ("conflict", "THA", "Centuries-old border dispute flares as Thai and Cambodian troops clash"),
    ("conflict", "KHM", "Centuries-old border dispute flares as Thai and Cambodian troops clash"),
]  # fmt: skip


@pytest.mark.parametrize("tag_type, code, title", CONSTRUCTED_1_3_7, ids=lambda x: x if len(x) == 3 else x[:40])
def test_1_3_7_must_count(tag_type, code, title):
    sup = ent(f"c137-{code}", "supplier", name=f"Constructed supplier {code}", countries=[code])
    out = assess([sup], snap([news("c1", tag(tag_type, 0.8), title=title)]), base_currency=None,
                 config=NOV29_CONFIG)  # matching is tested, not the minimum score  # fmt: skip
    assert {(e.match_type, e.match_value) for a in by_entity(out, sup) for e in a.evidence} == {("country", code)}


def test_1_3_7_names_kenya_and_cambodia():
    # "Kenyan" and "Cambodian" were missing from country_terms.json, so the KEN and KHM headlines named no country
    assert R.title_facts("Kenyan protesters storm parliament; schools closed").countries == {"KEN"}
    assert R.title_facts("Thai and Cambodian troops clash").countries == {"THA", "KHM"}
    assert R.title_facts("Nairobi rejects talks").countries == {"KEN"}
    assert R.title_facts("Phnom Penh protests ruling").countries == {"KHM"}


@pytest.mark.parametrize("title, tag_type, outside", [
    # the brief's must-count headlines: a place word is no protester, a broad strike always counts
    ("Kenyan protesters storm parliament; schools closed", "protest", False),
    ("Schools shut as protests spread across Bangladesh", "protest", False),
    ("Nationwide strike shuts schools and offices across Nigeria", "labour_action", False),
    ("Nationwide strike closes schools and hospitals in Argentina", "labour_action", False),
    ("Countrywide strike shuts hospitals and schools", "labour_action", False),
    ("Unions call national strike; schools shut", "labour_action", False),
    ("Teachers join general strikes across the country", "labour_action", False),
    ("Opposition calls shutdown; schools and hospitals closed", "protest", False),
    # protesters who are workers outside supply chains still drop, as the 1.3.6 rows
    ("Teachers protest pay cuts in Lagos", "protest", True),
    ("You cannot blackmail govt: DK Shivakumar tells protesting ASHA workers", "protest", True),
    ("Doctors' strike enters day 5: patients protest outside hospital", "protest", True),  # doctors strike
    # near misses: workers in another clause are no protesters; the place still counts for labour
    ("Kenyan protesters storm parliament; doctors treat dozens of injured", "protest", False),
    ("Bread and milk: Strike disrupts regular meals at nearly 1 in 3 schools", "labour_action", True),
    ("Teachers strike forces school shutdown in Ontario", "labour_action", True),  # the school's shutdown
    ("National Union of Teachers calls strike", "labour_action", True),  # a union's name, no national strike
])  # fmt: skip
def test_1_3_7_who_strikes_or_protests(title, tag_type, outside):
    assert R.outside_supply_chain(title, tag_type) is outside


@pytest.mark.parametrize("title, code, fighting", [
    # the brief's must-count headlines: a war counts in its own country, whatever else the headline says
    ("Israel-Hamas war: ceasefire talks stall", "ISR", True),
    ("War in Sudan: aid convoys can't reach El Fasher", "SDN", True),
    ("Russia-Ukraine war: peace talks stall in Istanbul", "RUS", True),
    ("Russia-Ukraine war: peace talks stall in Istanbul", "UKR", True),
    # ... and only there: the statement rules still judge the other countries
    ("Israel-Hamas war: Egypt hosts ceasefire talks", "EGY", False),
    ("Russia-Ukraine war: peace talks stall in Istanbul", "TUR", False),
    ("Ukraine war: India pushes for peace talks", "IND", False),
    # the war's places: both places of "<country>'s war in <country>"; a participle names no second party
    ("Russia's war in Ukraine: peace talks stall", "UKR", True),
    ("Russia's war in Ukraine: peace talks stall", "RUS", True),
    ("Saudi-led war in Yemen: peace talks resume", "YEM", True),
    ("Saudi-led war in Yemen: peace talks resume", "SAU", False),
    ("Russia's war in Europe: India pushes for peace", "IND", False),  # a continent after a place restricts
    ("Hamas-Israel war: hostage talks resume", "ISR", True),
    # a hyphenated war is a placed war, so it restricts like "Ukraine war India steps in" (1.3.6: unplaced, so True)
    ("Israel-Hamas war hits Indian exporters", "IND", False),
    ("Israel-Hamas war hits Indian exporters", "ISR", True),
])  # fmt: skip
def test_1_3_7_a_war_counts_in_its_own_country(title, code, fighting):
    assert R.fighting_in(title, code) is fighting


def test_1_3_7_hyphens():
    assert R.title_facts("Israel-Hamas war").hyphens == {0}
    assert R.title_facts("U.S.-China talks").hyphens == {0}
    assert R.title_facts("Israel - Hamas war").hyphens == frozenset()  # a spaced dash joins nothing


@pytest.mark.parametrize("title, old", [
    ("US revives 18th-century law to impose tariffs on Chinese imports", False),
    ("Centuries-old border dispute flares as Thai and Cambodian troops clash", False),
    ("Trump invokes 18th-century wartime act to deport migrants", False),
    ("Tariffs imposed under 1790s statute face court test", False),
    # near misses: an old law or dispute that is no current use, or no law at all, is still history
    ("Buried in Sand Since the 1630s, a 6-Meter Piece of a Dutch Merchant Ship Has Just Reappeared After a Storm",
     True),
    ("Historians revisit 17th-century trade dispute", True),
    ("18th-century law books found in attic", True),
    ("Storm uncovers centuries-old shipwreck", True),
    ("17th-century shipwreck revives interest in Dutch trade", True),  # revived, but no law, treaty or dispute
])  # fmt: skip
def test_1_3_7_an_old_law_invoked_now_is_current(title, old):
    assert R.not_current(title) is old


@pytest.mark.parametrize("title, disruption", [
    ("Container shortage hits Indian exporters", True),
    ("Shipping lines warn of container shortages", True),
    ("Shortage of truck drivers hits retailers", False),  # no shipping word
])  # fmt: skip
def test_1_3_7_a_shortage_is_a_shipping_disruption(title, disruption):
    assert R.shipping_disruption(title) is disruption


# --- engine 1.3.8: the 1 Dec table (tests/engine_dec01_headlines.py) -----------------------------------------------

DEC01_DROP = [r for r in DEC01 if r.expect == "drop"]
DEC01_KEEP = [r for r in DEC01 if r.expect == "keep"]
DEC01_EITHER = [r for r in DEC01 if r.expect == "either"]


def _id01(r) -> str:
    return f"{r.category}-{r.country}-{r.title[:40]}"


def test_dec01_table_sizes():
    # the 123 country-matched news rows of the 48 open risks on 1 Dec: 10 must drop, 17 either way, 96 must keep
    assert (len(DEC01_DROP), len(DEC01_EITHER), len(DEC01_KEEP)) == (10, 17, 96)


@pytest.mark.parametrize("row", DEC01_DROP + list(DEC01_C_AS_CONFLICT), ids=_id01)
def test_dec01_must_no_longer_count(row):
    assert not dec01_reaches(row)


@pytest.mark.parametrize("row", DEC01_KEEP, ids=_id01)
def test_dec01_must_still_count(row):
    assert dec01_reaches(row)


# Either verdict is acceptable; these are the 1.3.8 results, recorded so a change shows. All 17 counted on 1.3.7 too.
DEC01_EITHER_RESULT = {
    # Germany speaking about a war elsewhere: no rule here (it would have to tell "Israel says it struck …" and
    # "Taiwan says Chinese warships entered its waters" from a speaker country, which needs the pronoun's reference)
    "Germany, Italy caution": True,  # "strikes" is armed force, so I does not restrict the countries
    "German Chancellor": True,  # an unplaced war word with no court, budget, statement or speaker word (I)
    "Germany told Ukraine": True,  # "Merz" after the colon is a name, not a speaker's title (I)
    "Massive Russian strikes": True,  # "strikes", "clashes": armed force; the Bundeswehr names Germany
    # features, hypotheticals and local or off-sector items: weak, but no rule tells them apart without false drops
    "Air Weapons": True,  # "drone": armed force (a feature)
    "China enlists builders": True,  # "wartime" (as on 1.3.6 and 1.3.7)
    "Chinese military patrols": True,  # a 29 Nov must-keep row
    "Fuel and Munitions": True,  # "Taiwan Conflict" places the conflict in Taiwan (a hypothetical)
    "In Manipur": True,  # "ambushes" (a 27 Nov must-keep row)
    "Two protests held": True,  # a local protest over civic issues: no rule for "local"
    "Niger's military govt": True,  # a Chinese oil firm is the target (F)
    "Niger military government": True,  # a 29 Nov must-keep row
    "Pro Consumidor": True,  # as on 1.3.6 and 1.3.7
    "Taiwan's Gigabyte": True,  # "Taiwan's Gigabyte … banned": read as the target (F)
    "China's New Cross-Border": True,  # "ban" is a trade-policy cue
    "China drives Australia's": True,  # "export" is a trade-policy cue
    "KMT Taitung": True,  # "exports to China"
}


@pytest.mark.parametrize("row", DEC01_EITHER, ids=_id01)
def test_dec01_either_way_results(row):
    [want] = [v for k, v in DEC01_EITHER_RESULT.items() if row.title.startswith(k)]
    assert dec01_reaches(row) is want


def _named_rule(row) -> dict:
    """The 1.3.8 rules, as checks that reject the row."""
    head = R.headline(row.title, row.url)
    tag_type = DEC01_TAGS[row.category]
    return {
        # GDELT's first place was the row's country, and the headline loses it
        "A": lambda: (row.countries[:1] == (row.country,) and R.no_first_place(head)
                      and row.country not in R.central_countries(head, [], row.countries)),
        "E": lambda: R.cyber_non_incident(head) or row.country in R.cyber_attackers(head),
        "C": lambda: row.country in R.other_story_countries(head, tag_type),
        "D": lambda: R.not_current(head),
        # the country was named only in the outlet's tagline
        "B": lambda: (row.country in R.title_facts(row.title).countries
                      and row.country not in R.title_facts(head).countries),
    }  # fmt: skip


@pytest.mark.parametrize("row", DEC01_DROP + [r for r in CONSTRUCTED_1_3_8 if r.expect == "drop"], ids=_id01)
def test_dec01_each_drop_is_the_named_rule(row):
    """The 1.3.8 rule the table names for the row rejects it, and the 1.3.4–1.3.7 checks before it pass (so it is
    the new rule that drops the row: every row counted on 1.3.7)."""
    head = R.headline(row.title, row.url)
    assert _named_rule(row)[row.fixes](), row.fixes
    # the 1.3.4 checks before it pass: a cue word of the category (none for cyber) and, unless D drops it, current
    assert R.category_cue(head, DEC01_TAGS[row.category])
    assert row.fixes == "D" or not R.not_current(head)


def test_dec01_e_rows_are_each_half_of_e():
    # the brief's E rows: two attacker phrases and one item with no incident word
    greek, foreign, nvidia = (R.headline(r.title, r.url) for r in DEC01_DROP if r.fixes == "E")
    assert greek.startswith("Greek agency") and R.cyber_attackers(greek) == {"CHN"}
    assert foreign.startswith("Cyberattack on Foreign Ministry") and R.cyber_attackers(foreign) == {"CHN"}
    assert nvidia.startswith("Nvidia AI Chips")
    assert R.cyber_non_incident(nvidia) and R.cyber_attackers(nvidia) == frozenset()


def test_dec01_rows_are_country_matches():
    for r in DEC01:
        it = dec01_item(r)
        assert it.tag.entities["companies"] == [] and it.tag.entities["places"] == []
        assert dec01_links(r) <= {"country"}  # the evidence (if any) is a country match


@pytest.mark.parametrize("row", CONSTRUCTED_1_3_8, ids=_id01)
def test_1_3_8_constructed_near_misses(row):
    assert dec01_reaches(row) is (row.expect == "keep")


@pytest.mark.parametrize("row", [r for r in CONSTRUCTED_1_3_8 if r.category == "cyber"], ids=_id01)
def test_1_3_8_constructed_cyber_rows_pass_national_scale_or_the_sector(row):
    # so E (or A) alone decides them: every constructed drop counted on 1.3.7
    head = R.headline(row.title, row.url)
    sup = dec01_supplier(row)
    keywords = [k for _, kws in hs_keywords(sup.hs_codes) for k in kws]
    assert R.national_scale(head) or R.sector_hit(head, R.sector_cues(sup.commodities, keywords, None))


# --- A (1.3.8): an advice piece or a global company's story has no first place -------------------------------------


@pytest.mark.parametrize("title, blocked", [
    ("AI Agents Are Accelerating Cyberattacks. Is Your Defense Ready?", True),
    ("Microsoft declares \"Code Red\" after historic 24-hour cloud outage", True),
    ("Microsoft outage", True),
    ("How to protect your supply chain from port strikes", True),
    ("What you need to know about the port strike", True),
    ("Should you worry about the rail strike?", True),
    ("Google Cloud outage disrupts services", True),
    ("CrowdStrike update crashes airline systems", True),
    ("AWS outage hits Japanese retailers", True),  # no first place, but Japan is named (below)
    # near misses: a quote, a fruit, a river, a city, a study, a headline with no such word
    ("You cannot blackmail govt: DK Shivakumar tells protesting ASHA workers", False),
    ("Ransomware attack halts production at chip plant", False),
    ("Apple growers hit by hailstorm", False),
    ("apple prices jump after frost", False),  # a company's name is written in capitals
    ("Fires rage in the Amazon", False),
    ("Amazon rainforest fires spread", False),
    ("Big Apple transit workers strike", False),
    ("Meta-analysis finds flood risk rising", False),
    ("Union Pacific rail workers strike", False),
])  # fmt: skip
def test_no_first_place(title, blocked):
    assert R.no_first_place(title) is blocked


@pytest.mark.parametrize("title, countries, central", [
    ("Ransomware attack halts production at chip plant", ("TWN",), {"TWN": "first_place"}),
    ("AWS outage hits Japanese retailers", ("USA",), {"JPN": "title"}),  # a named country still counts
    ("Microsoft outage", ("JPN",), {}),
    ("AI Agents Are Accelerating Cyberattacks. Is Your Defense Ready?", ("NLD",), {}),
])  # fmt: skip
def test_1_3_8_first_place(title, countries, central):
    assert R.central_countries(title, [], countries) == central


# --- E (1.3.8): an incident, in the country that was hit ---------------------------------------------------------


@pytest.mark.parametrize("title, attackers", [
    ("Greek agency says Chinese group may be behind cyberattack on government ministries", {"CHN"}),
    ("Cyberattack on Foreign Ministry was Chinese in origin and used AI", {"CHN"}),
    ("Chinese hackers breach Taiwanese chip designer", {"CHN"}),
    ("Russian ransomware gang hits German hospital", {"RUS"}),
    ("China says US hackers attacked its time centre", {"USA"}),  # China is named outside the phrase
    ("Chinese and Russian hackers target Taiwan's power grid", {"CHN", "RUS"}),
    ("Chinese state-sponsored hacking group breaches Philippine ministry", {"CHN"}),
    ("China-linked threat actors hit Czech ministry", {"CHN"}),
    ("North Korean APT steals crypto from Japanese exchange", {"PRK"}),
    ("Russian spies hacked German parliament", {"RUS"}),
    ("Cyberattack on ports blamed on North Korea", {"PRK"}),
    ("Hospital outage attributed to the Iranian state", {"IRN"}),
    ("Malware of Chinese origin found in Indian grid", {"CHN"}),
    ("Iranian hackers attack Israeli water systems; Israel vows response", {"IRN"}),
    # near misses: the country hit, or a group the headline says was hit
    ("Ransomware attack cripples Chinese port operator", set()),
    ("Japanese group hit by ransomware attack", set()),
    ("German group Continental confirms cyberattack", set()),
    ("Taiwan weathers wave of cyberattacks ahead of Saturday's elections", set()),
    ("Rajya Sabha data breach: Hacking group allegedly leaks sensitive MP records, military records also compromised",
     set()),
])  # fmt: skip
def test_cyber_attackers(title, attackers):
    assert R.cyber_attackers(title) == attackers


@pytest.mark.parametrize("title, not_incident", [
    ("Nvidia AI Chips Found in Chinese Data Center Tied to Alleged Spy Alice Huang Were Smuggled from Malaysia", True),
    ("Taiwanese chipmaker staff caught smuggling GPUs", True),
    ("Germany's data watchdog fines retailer", True),
    # near misses: an incident word
    ("Germany's data watchdog fines online retailer over customer data leak", False),
    ("Carmaker hit by cyber incident halts production", False),  # 1.3.8: "cyber incident"
    ("North Korean hackers steal $1bn from crypto exchange", False),
    ("Cyber security summit hit by DDoS attack", False),
])  # fmt: skip
def test_1_3_8_a_cyber_item_needs_an_incident_word(title, not_incident):
    assert R.cyber_non_incident(title) is not_incident


def test_the_attackers_country_is_not_the_country_hit():
    # a German hospital hit by a Russian gang reaches the German supplier, not the Russian one; both pass national
    # scale ("hospital"), so only E tells them apart
    deu, rus = ent("e-deu", "supplier", countries=["DEU"]), ent("e-rus", "supplier", countries=["RUS"])
    it = news("e138", tag("cyber_incident", 0.9), title="Russian ransomware gang hits German hospital")
    out = assess([deu, rus], snap([it]), base_currency=None, config=NOV29_CONFIG)
    assert by_entity(out, deu) and not by_entity(out, rus)


# --- C (1.3.8): two stories in one headline -------------------------------------------------------------------


@pytest.mark.parametrize("title, tag_type, off", [
    ("Unrest grips B'desh ahead of Hasina's return; Malaysian PM visit put off", "protest", {"MYS"}),
    ("Unrest grips B’desh ahead of Hasina's return; Malaysian PM visit put off", "protest", {"MYS"}),
    ("Bangladesh deploys troops amid Hasina return unrest; Malaysian PM delays visit", "protest", {"MYS"}),
    ("Bangladesh deploys troops amid Hasina return unrest; Malaysian PM delays visit", "conflict", {"MYS"}),
    ("Thai port workers strike; Malaysian exporters face delays", "labour_action", {"MYS"}),
    # near misses: a cue clause that names no country, a cue in both clauses, one clause, no cue list
    ("Floods hit Kelantan; Malaysia evacuates 10,000", "natural_hazard", set()),
    ("Kenyan protesters storm parliament; schools closed", "protest", set()),
    ("Floods hit Malaysia; Thailand braces for storm", "natural_hazard", set()),
    ("Two Italians Killed in Kuwait; Iran Claims Hormuz Mine Strikes", "conflict", set()),  # mine strikes: armed force
    ("Bangladesh deploys troops as Malaysian PM delays visit", "conflict", set()),  # no ";"
    ("Chinese hackers hit Taiwan; Malaysian firms on alert", "cyber_incident", set()),  # no cue list (cyber)
])  # fmt: skip
def test_other_story_countries(title, tag_type, off):
    assert R.other_story_countries(title, tag_type) == off


def test_c_leaves_countries_the_headline_does_not_name():
    # a tag country the headline does not name still counts; one it names only in the other story's clause does not
    mys = ent("c-mys", "supplier", countries=["MYS"])
    bgd = ent("c-bgd", "supplier", countries=["BGD"])
    ind = ent("c-ind", "supplier", countries=["IND"])
    title = "Unrest grips Dhaka ahead of Hasina's return; Malaysian PM visit put off"
    it = news("c138", tag("protest", 0.8, countries=["BGD", "MYS", "IND"]), title=title)
    out = assess([mys, bgd, ind], snap([it]), base_currency=None, config=NOV29_CONFIG)
    assert by_entity(out, bgd) and by_entity(out, ind) and not by_entity(out, mys)
    # and a cue clause that names no country leaves the rule off
    vague = "Unrest grips the capital ahead of Hasina's return; Malaysian PM visit put off"
    it = news("c139", tag("protest", 0.8, countries=["BGD", "MYS"]), title=vague)
    out = assess([mys, bgd], snap([it]), base_currency=None, config=NOV29_CONFIG)
    assert by_entity(out, bgd) and by_entity(out, mys)


def test_1_3_8_bdesh():
    # "B'desh" is common shorthand for Bangladesh in Indian outlets
    assert R.title_facts("Unrest grips B'desh ahead of Hasina's return").countries == {"BGD"}
    assert R.title_facts("Unrest grips B’desh ahead of Hasina's return").countries == {"BGD"}
    assert R.title_facts("Bdesh unrest spreads").countries == {"BGD"}


# --- D (1.3.8): a war named by a past year ----------------------------------------------------------------------


@pytest.mark.parametrize("title, old", [
    ("Sheikh Hasina Recalls 1971 War: Hails India's role in liberation", True),
    ("Veterans recall 1965 war with Pakistan", True),
    ("1999 Kargil war hero honoured", True),
    ("Bangladesh marks 1971 Liberation War victory", True),
    ("1965 India-Pakistan war revisited", True),
    ("War of 1812 shipwreck found in Lake Erie", True),  # "war of": any year before 2000
    # near misses: a comparison, no year, a year after 1999, a number before a preposition
    ("Worst clashes since the 1971 war erupt on India-Bangladesh border", False),
    ("Flooding is worst since the 1971 war", False),
    ("World War II-era bomb found in port; operations halted", False),
    ("Troops on alert since 2020 war with China", False),
    ("1950 killed in war in Sudan", False),
    ("Ukraine war enters 1,000th day", False),
])  # fmt: skip
def test_1_3_8_a_war_named_by_a_past_year_is_history(title, old):
    assert R.not_current(title) is old


# --- B (1.3.8): the outlet's tagline after its name ------------------------------------------------------------------

TRAK = ("Global Oil Prices Expected To Reduce By 20% Due To Free Flow Of Oil Despite Iran Unrest - Trak.in - Indian "
        "Business of Tech, Mobile & Startups")  # fmt: skip
TRAK_HEAD = "Global Oil Prices Expected To Reduce By 20% Due To Free Flow Of Oil Despite Iran Unrest"


@pytest.mark.parametrize("title, url, head", [
    (TRAK, "https://trak.in/", TRAK_HEAD),
    (TRAK, None, TRAK_HEAD),  # "Trak.in" is a domain on its own
    ("Typhoon forces Taiwan to shut its ports and suspend all ferry services - Focus Taiwan - Your Window on Taiwan "
     "Affairs", "https://focustaiwan.tw/society/1",
     "Typhoon forces Taiwan to shut its ports and suspend all ferry services"),  # the URL's host name
    # near misses: no outlet before the last segment, a stub that would stay, a tail as long as the headline
    ("Strike hits ports - unions vow to continue", None, "Strike hits ports - unions vow to continue"),
    ("Port strike - Trak.in - Indian Business of Tech, Mobile & Startups", None,
     "Port strike - Trak.in - Indian Business of Tech, Mobile & Startups"),
    ("Typhoon shuts ports across Taiwan - Focus Taiwan - Your Window on Taiwan Affairs", "https://focustaiwan.tw/x",
     "Typhoon shuts ports across Taiwan - Focus Taiwan - Your Window on Taiwan Affairs"),
    ("Strike hits ports - Unions Vow To Continue - Workers Rally", None,
     "Strike hits ports - Unions Vow To Continue - Workers Rally"),  # capitals alone make no outlet before the last
])  # fmt: skip
def test_1_3_8_outlet_tagline(title, url, head):
    assert R.headline(title, url) == head
