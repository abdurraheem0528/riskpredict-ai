"""Engine 1.3.0: a news country must be central to the article (risk-engine.md §5.10), sanctions and
cyber need more than that, weak items add up less (§5.6), and commodity support is matched on the
entity's own HS heading (§5.3). Fixtures are constructed test data (tests/fixtures/README.md).

Engine 1.3.6 (§5.10 D, A, H, I, E, J): news that is no supply-chain event of its kind. Every row of the
29 Nov brief is a case (tests/engine_nov29_headlines.py, real headlines); the near misses that must
still pass are constructed probes, written for these tests.

Engine 1.3.7 (§5.10 "Engine 1.3.7"): H, I, D and J narrowed where 1.3.6 also dropped real supply-chain news.
The must-count headlines (``CONSTRUCTED_1_3_7``) and their near misses are constructed, not live rows."""

from __future__ import annotations

import pytest

pytest.importorskip("rapidfuzz")  # the repository-wide job does not install the engine's dependencies

from engine import assess, relevance as R  # noqa: E402
from engine_fixtures import ent, news, snap, tag  # noqa: E402
from engine_nov29_headlines import CONFIG as NOV29_CONFIG  # noqa: E402
from engine_nov29_headlines import CONSTRUCTED as NOV29_CONSTRUCTED  # noqa: E402
from engine_nov29_headlines import ROWS as NOV29, SUPPLIERS as NOV29_SUPPLIERS, TAGS as NOV29_TAGS  # noqa: E402
from engine_nov29_headlines import item as nov29_item, links as nov29_links, reaches as nov29_reaches  # noqa: E402
from engine_sample import LIVE_NOV27, run, summary  # noqa: E402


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
