"""Real headlines from the live workspace on 29 Nov 2026, as test rows for engine 1.3.6 (§5.10: news that
is not a supply-chain event, matched on a country alone).

The headlines, sources and GDELT ``countries`` (first mention first) are those the live API returned as
evidence on 29 Nov (engine 1.3.5); every DROP row reached a risk only through a country (no port,
chokepoint or radius match) and passed every 1.3.5 check. The category is the risk's: "conflict" or
"protest" for a geopolitical risk (the tag that gave it), "labour", "shipping" (logistics), "cyber",
"hazard", "sanctions", "trade". The trade-policy rows' source was not in the read-out, so they are tested
as items without GDELT countries (the headline names the country). The two chokepoint rows are tested
with the tagger's place taken from the headline's own words ("Red Sea", "Strait of Hormuz"), as the
live tag found it. The suppliers are test data modelled on the live workspace's (the Atlas site carries
the live name). ``CONSTRUCTED`` holds the rows that are not real headlines. Nothing here is fetched.

``fixes`` names the 1.3.6 rule that drops a row (risk-engine.md §5.10, "Engine 1.3.6"): D (a history
piece; the brief's group 1), A (a region or a body tied to one country stops the first-place
fallback; group 2), H (workers outside supply chains; group 3), I (no fighting or armed threat in or
against the country; group 4), E (a cyber conference or warning, not an incident; group 5), J (a
shipping word without a disruption; group 6).

Only the public engine API is used, so the same rows can be run against an older engine:

    PYTHONPATH=<checkout>:tests python tests/engine_nov29_headlines.py
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, replace
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:  # pragma: no cover - when run as a script
    sys.path.append(str(ROOT))
TESTS = str(Path(__file__).resolve().parent)
if TESTS not in sys.path:  # pragma: no cover - when run as a script
    sys.path.append(TESTS)

from engine import DEFAULT_CONFIG, assess  # noqa: E402
from engine_fixtures import ent, event, snap, tag  # noqa: E402
from engine_nov27_headlines import SUPPLIERS as NOV27_SUPPLIERS  # noqa: E402
from engine_nov27_headlines import TAGS as NOV27_TAGS  # noqa: E402

# Supplier per country (test data). The Netherlands one is the live site the 1630s shipwreck reached;
# the UAE one stands for the live workspace's Gulf supplier (its chokepoints are inferred from its
# country: Hormuz, Bab el-Mandeb, Suez, §5.9).
SUPPLIERS = {
    **NOV27_SUPPLIERS,
    "NLD": ent("h29-nld", "site", name="Atlas Eindhoven Assembly Plant", countries=["NLD"], criticality="critical"),
    "ARE": ent("h29-are", "supplier", name="Emirates Gateway Electronics", countries=["ARE"], hs_codes=["8542"],
               commodities=["Electronic components distribution"], criticality="high"),
}  # fmt: skip

TAGS = {**NOV27_TAGS, "protest": "protest"}


@dataclass(frozen=True)
class Row:
    expect: str  # "drop" (must no longer count), "keep" (must still count) or "either"
    category: str  # key of TAGS
    country: str  # the supplier tested
    source: str | None  # gdelt, newsdata or currents; None: not in the read-out
    countries: tuple[str, ...]  # GDELT countries, first mention first (empty for other sources)
    title: str
    fixes: str = ""  # the 1.3.6 rule that drops it (D, A, H, I, E, J)
    place: str | None = None  # the tag's place, for a chokepoint row
    url: str | None = None

    @property
    def chokepoint(self) -> bool:
        return self.place is not None


def _c(s: str) -> tuple[str, ...]:
    return tuple(x for x in s.split(",") if x)


ROWS: tuple[Row, ...] = tuple(Row(x[0], x[1], x[2], x[3], _c(x[4]), *x[5:]) for x in [
    # --- 1. history pieces are not current (D) ----------------------------------------------------
    ("drop", "hazard", "NLD", "gdelt", "NLD",
     "Buried in Sand Since the 1630s, a 6-Meter Piece of a Dutch Merchant Ship Has Just Reappeared After a Storm", "D"),
    # --- 2. GDELT's first place is the wrong country (A) ------------------------------------------
    ("drop", "labour", "CHN", "gdelt", "CHN,DEU", "VW's Showdown With Labor Unions In Europe Is Getting Messy", "A"),
    ("drop", "conflict", "IND", "gdelt", "IND,IRN,ISR",
     "IRGC, Army naval forces ready to powerfully respond to any aggression: IRGC chief", "A"),
    ("drop", "cyber", "IND", "gdelt", "IND,USA",
     "FBI's former deputy cyber chief warns cyberattack and outages could become the 'new norm'", "A, E"),
    # the same item for a US supplier: since 1.3.6 "FBI" names the US, and a warning is no incident
    ("drop", "cyber", "USA", "gdelt", "IND,USA",
     "FBI's former deputy cyber chief warns cyberattack and outages could become the 'new norm'", "E"),
    # --- 3. strikes and protests outside supply chains (H) ----------------------------------------
    ("drop", "labour", "KOR", "gdelt", "KOR", "Bread and milk: Strike disrupts regular meals at nearly 1 in 3 schools",
     "H"),
    ("drop", "labour", "IND", "gdelt", "IND",
     "Karnataka ASHA workers reject Rs 2000 honorarium hike, continue indefinite strike", "H"),
    ("drop", "labour", "IND", "gdelt", "IND",
     "Karnataka: ASHA workers call off 12-day strike after CM Shivakumar announces Rs 2,000 honorarium hike", "H"),
    ("drop", "labour", "IND", "gdelt", "IND,JPN",
     "Karnataka CM D.K. Shivakumar tells striking ASHA workers not to 'blackmail' government", "H"),
    ("drop", "protest", "IND", "gdelt", "IND",
     "Karnataka: Embarrassment for Cong govt as ASHA workers continue protest despite CM's assurances", "H"),
    ("drop", "protest", "IND", "gdelt", "IND,JPN",
     "You cannot blackmail govt: DK Shivakumar tells protesting ASHA workers", "H"),
    # --- 4. conflict words that are not fighting in that country (I) ------------------------------
    ("drop", "conflict", "CHN", "gdelt", "TWN,JPN,CHN,USA",
     "Retired Navy petty officer sentenced to 6 years in China spying case", "I"),
    ("drop", "conflict", "IND", "gdelt", "IND",
     "Naval officers must uphold public trust and contribute to Viksit Bharat: President Droupadi Murmu", "I"),
    ("drop", "conflict", "IND", "gdelt", "IND",
     "TMC rebels filed 'fake' affidavits before Election Commission, says Abhishek Banerjee", "I"),
    ("drop", "conflict", "DEU", "gdelt", "DEU,UKR,RUS",
     "Germany Increases Military Spending to Historic Levels Amid Internal Criticism", "I"),
    ("drop", "conflict", "DEU", "gdelt", "UKR,LTU,RUS,DEU,POL,EST,ROU,BGR",
     "ForMin Neculaescu: I have requested a consistent German presence in Romania, including military capabilities",
     "I"),
    ("drop", "conflict", "IND", "gdelt", "IND,BEL,UKR",
     "India, EU push for Ukraine peace; condemn cross-border terrorism, stress free Indo-Pacific during 12th FPSC",
     "I"),
    ("drop", "conflict", "IND", "gdelt", "USA,IND,RUS,ISR,UKR,BEL,IRN,PAK",
     "Ukraine war India steps in - Daily Excelsior", "I"),
    ("drop", "conflict", "IND", "gdelt", "DZA,SYR,IDN,UKR,RUS,PHL,SDN,YEM,ETH,IND",
     "\"From Algeria to India, Sudan to Indonesia\": Zelenskyy warns of threats to food exports through Black Sea "
     "amid Russia war", "I"),
    ("drop", "conflict", "CHN", "newsdata", "",
     "How The Iran War Turned Russia Into India's And China's Biggest Oil Bet", "I"),
    ("drop", "conflict", "IND", "newsdata", "",
     "How The Iran War Turned Russia Into India's And China's Biggest Oil Bet", "I"),
    ("drop", "conflict", "CHN", "gdelt", "JPN,PHL,CHN,BRN",
     "Philippines' Department of National Defence hits China over criticism of Japan's military aid to nation", "I"),
    ("drop", "conflict", "JPN", "gdelt", "JPN,PHL,CHN,BRN",
     "Philippines' Department of National Defence hits China over criticism of Japan's military aid to nation", "I"),
    # --- 5. cyber: an incident, not a conference or a warning (E) ---------------------------------
    ("drop", "cyber", "IND", "gdelt", "IND",
     "CBI Holds National Conference On Human Trafficking, Focuses On Cyber Slavery, Organised Networks And Victim "
     "Rehabilitation", "E"),
    ("drop", "cyber", "IND", "gdelt", "IND",
     "CBI holds National Conference on Human Trafficking, calls for stronger inter-state coordination against cyber "
     "slavery", "E"),
    # --- 6. shipping words in business news (J) ---------------------------------------------------
    ("drop", "shipping", "CHN", "gdelt", "CHN,GBR,KOR,FRA",
     "K-Shipbuilding Shaken by China Even in High Value-Added Vessels | Hellenic Shipping News Worldwide", "J"),
    ("drop", "shipping", "IND", "gdelt", "IND,VNM",
     "KCP Receives Approval for Gati Shakti Cargo Terminal at Muktyala Cement Plant; Closes Arakkonam Packaging Plant",
     "J"),
    # --- either outcome is fine ---------------------------------------------------------------------
    ("either", "conflict", "IND", "gdelt", "IND",
     "In Manipur, a glass of drinking water comes at a price: Women trek through forests, villagers risk ambushes to "
     "repair pipelines amid conflict and drought"),
    ("either", "protest", "IND", "gdelt", "IND",
     "Fishers protest against Vizhinjam dredging, govt promises impact study"),
    ("either", "conflict", "CHN", "gdelt", "CHN,USA",
     "China enlists builders of world's highest bridge to repair runways in wartime"),
    ("either", "sanctions", "CHN", "newsdata", "", "Pro Consumidor sanctions eight more Chinese-owned businesses"),
    # --- must still count ---------------------------------------------------------------------------
    ("keep", "cyber", "TWN", "currents", "", "Taiwan weathers wave of cyberattacks ahead of Saturday's elections"),
    ("keep", "conflict", "ARE", "gdelt", "YEM,ARE,SOM,GBR",
     "Armed men hijack UAE-owned cargo ship off Somali coast heightening tensions"),
    ("keep", "conflict", "ARE", "gdelt", "GBR,SOM,YEM",
     "UAE-based cargo ship briefly seized by armed men in Gulf of Aden"),
    ("keep", "conflict", "ARE", "gdelt", "DJI,YEM",
     "Middle East Conflict Escalates: Key Updates for UAE Residents (Nov 28, 2026)"),
    ("keep", "conflict", "ARE", "gdelt", "TUR,SAU,USA,ISR,YEM,IRN,PAK,OMN,JOR,ITA",
     "Middle East war: 9 UAE residents' updates for November 26"),
    ("keep", "conflict", "ARE", "gdelt", "IRN,SAU,YEM,IRQ,TUR,LBN,PAK,BHR,USA,IND",
     "UAE Residents: Latest Updates on US-Iran Tensions, Saudi Missile Interception, and Flight Disruptions"),
    ("keep", "conflict", "CHN", "gdelt", "PHL,CHN,BRN,TTO",
     "Chinese military patrols moving closer to Philippines, AFP says"),
    ("keep", "labour", "KOR", "gdelt", "KOR",
     "Unionized rail workers launch work-to-rule campaign, 4 train services canceled"),
    ("keep", "labour", "IND", "gdelt", "IND",
     "Odisha Deputy CM warns contractual power workers of action over power supply disruption"),
    ("keep", "shipping", "CHN", "gdelt", "CHN,TWN,TGO",
     "Taiwan detains China-linked cargo ship over severed undersea cable"),
    ("keep", "shipping", "TWN", "gdelt", "CHN,TWN,TGO",
     "Taiwan detains China-linked cargo ship over severed undersea cable"),
    ("keep", "shipping", "IND", "gdelt", "IND", "Attacks on shipping, seafarers unacceptable: EAM"),
    ("keep", "shipping", "IND", "gdelt", "IND",
     "'Attacks on ships, seafarers unacceptable': EAM Jaishankar urges stronger IORA cooperation"),
    ("keep", "shipping", "IND", "gdelt", "ARE,USA,KEN,THA,IDN,TUR,IND,SAU,EGY,SYC",
     "India says attacks on maritime shipping and seafarers unacceptable, calls for global response"),
    ("keep", "shipping", "IND", "gdelt", "", "136 Indian interest vessels impacted in troubled waters since March"),
    ("keep", "shipping", "MYS", "newsdata", "",
     "Nvidia Halts Server Shipments To Malaysia, Three Other Southeast Asian Markets"),
    ("keep", "shipping", "MYS", "newsdata", "",
     "Nvidia reportedly blocks AI server shipments to Malaysia, Singapore, Thailand and Indonesia"),
    ("keep", "sanctions", "MYS", "currents", "",
     "No deals with US-blacklisted firms, Malaysian companies told after Cabinet briefing on chip curbs"),
    ("keep", "sanctions", "CHN", "newsdata", "",
     "FT: Nvidia stops AI shipments to Malaysia, Singapore, Thailand, Indonesia as US tightens China curbs"),
    ("keep", "sanctions", "CHN", "gdelt", "CHN,BEN,NER", "Niger military government sanctions Chinese oil giant"),
    ("keep", "trade", "NLD", None, "",
     "Dutch Prime Minister To Raise U.S. Chip Export Curbs With Trump At G20 (Worthy News In-Depth)"),
    ("keep", "trade", "NLD", None, "",
     "Netherlands Seeks to Block US Bill Restricting China's Access to Chipmaking Tools"),
    ("keep", "trade", "CHN", None, "",
     "Netherlands Seeks to Block US Bill Restricting China's Access to Chipmaking Tools"),
    ("keep", "trade", "CHN", None, "", "US proposes new tariffs on China a week after Trump-Xi summit"),
    ("keep", "trade", "IND", None, "",
     "US proposes 17% additional tariffs on Indian exports over alleged excess capacity"),
    ("keep", "trade", "KOR", None, "", "US overcapacity ruling puts South Korea's chip boom under a 25% tariff threat"),
    ("keep", "trade", "MYS", None, "", "Anwar challenges US chip curbs on products made by American firms in Malaysia"),
    # chokepoint matches stay as they are (the tag's place is the headline's own words)
    ("keep", "conflict", "ARE", None, "",
     "Saudi Arabia Under Pressure: The Houthis, Iran, and the New Battle for the Red Sea", "", "Red Sea"),
    ("keep", "shipping", "ARE", None, "", "Iran reports explosions on tankers in the Strait of Hormuz", "",
     "Strait of Hormuz"),
])  # fmt: skip

# Constructed for the tests (not real headlines, as tests/fixtures/README.md marks constructed controls):
# a strike of school workers that also stops the trains is a supply-chain event (H keeps it).
CONSTRUCTED: tuple[Row, ...] = (
    Row("keep", "labour", "KOR", "gdelt", ("KOR",), "School and rail workers strike, halting trains"),
)

# Matching is what is tested, not the minimum score, so every linked item shows.
CONFIG = replace(DEFAULT_CONFIG, min_score=0.0)


def item(row: Row, raw_id: str = "h1"):
    """The feed row as the feed jobs store it; an item whose source is not in the read-out is a NewsData item."""
    places = [(row.place, 0.9)] if row.place else []
    t = tag(TAGS[row.category], 0.8, places=places)
    return event(row.source or "newsdata", raw_id, "news", title=row.title, tag=t, countries=row.countries, url=row.url)


def links(row: Row) -> set[str]:
    """How the item reaches the supplier of ``row.country``: the match types of its evidence (any category)."""
    sup = SUPPLIERS[row.country]
    out = assess([sup], snap([item(row)]), base_currency=None, config=CONFIG)
    return {e.match_type for a in out if a.entity_id == sup.id for e in a.evidence if e.event_raw_id == "h1"}


def reaches(row: Row) -> bool:
    """Does the item reach the supplier of ``row.country``? A chokepoint row must reach it by its chokepoint."""
    got = links(row)
    return "chokepoint" in got if row.chokepoint else bool(got)


if __name__ == "__main__":  # pragma: no cover - prints the verdicts of the engine on sys.path
    import engine

    print("engine", engine.ENGINE_VERSION)
    for r in ROWS + CONSTRUCTED:
        mark = " (constructed)" if r in CONSTRUCTED else ""
        print(f"{r.expect:6} {'counts' if reaches(r) else 'dropped':7} {r.category:9} {r.country} {r.title[:90]}{mark}")
