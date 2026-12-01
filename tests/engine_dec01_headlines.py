"""Real headlines from the live workspace on 1 Dec 2026, as test rows for engine 1.3.8 (§5.10: news matched on a
country that is no supply-chain event of that country).

The headlines, sources and GDELT ``countries`` (first mention first) are those the live API returned as evidence
on 1 Dec (engine 1.3.7, worker run 17:03 UTC): all 123 news rows of the 48 open risks that were matched on a
country. The titles are the feed's raw titles, outlet tails included where the feed had them. URLs were not read,
except one host: the Trak.in row's (trak.in), so only that row carries a URL, and only its host. The category is
the risk's: "conflict" or "protest" for a geopolitical risk (the tag that gave it), "labour", "shipping"
(logistics), "cyber", "hazard", "sanctions", "trade". The suppliers are test data, the same as the 27 and 29 Nov
files (the Atlas Eindhoven site carries the live workspace's name). Some rows repeat rows of those files; they are
kept so that this file holds the whole 1 Dec read-out. ``CONSTRUCTED_1_3_8`` holds the near misses written for the
tests; they are not real headlines. Nothing here is fetched.

``fixes`` names the 1.3.8 rule that drops a row (risk-engine.md §5.10, "Engine 1.3.8"): A (an advice piece
addressed to the reader, or a global tech company's story, has no first place), E (a cyber item needs an incident
word, and the attacker's country is not the country hit), C (two stories in one headline: a country counts only
for its own clause), D (a war named by a year before 2000 is history) and B (the outlet's tagline after the
outlet's name is no headline).

Only the public engine API is used, so the same rows can be run against an older engine:

    PYTHONPATH=<checkout>:tests python tests/engine_dec01_headlines.py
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
from engine_nov29_headlines import SUPPLIERS, TAGS  # noqa: E402,F401  (the suppliers per country, re-exported)


@dataclass(frozen=True)
class Row:
    expect: str  # "drop" (must no longer count), "keep" (must still count) or "either"
    category: str  # key of TAGS
    country: str  # the supplier tested
    source: str  # gdelt, newsdata or currents
    countries: tuple[str, ...]  # GDELT countries, first mention first (empty: none)
    title: str
    fixes: str = ""  # the 1.3.8 rule that drops it (A, E, C, D, B)
    url: str | None = None
    sector: str = ""  # constructed rows only: the tested supplier makes this, so the cyber sector rule passes


def _c(s: str) -> tuple[str, ...]:
    return () if s == "-" else tuple(s.split(","))


# The one URL host the read-out gave (the path was not read).
TRAK_IN = "https://trak.in/"

ROWS: tuple[Row, ...] = tuple(Row(x[0], x[1], x[2], x[3], _c(x[4]), *x[5:]) for x in [
    # --- must no longer count -----------------------------------------------------------------------
    # A: GDELT's first place does not stand in for an advice piece or a global company's story
    ("drop", "cyber", "NLD", "gdelt", "NLD", "AI Agents Are Accelerating Cyberattacks. Is Your Defense Ready?", "A"),
    ("drop", "cyber", "JPN", "gdelt", "JPN,USA,AUS",
     "Microsoft declares \"Code Red\" after historic 24-hour cloud outage – NaturalNews.com", "A"),
    # E: a cyber item needs an incident, in the country that was hit
    ("drop", "cyber", "CHN", "currents", "-",
     "Greek agency says Chinese group may be behind cyberattack on government ministries", "E"),
    ("drop", "cyber", "CHN", "newsdata", "-",
     "Cyberattack on Foreign Ministry was Chinese in origin and used AI – What was discussed at meeting chaired by "
     "Mitsotakis", "E"),
    ("drop", "cyber", "MYS", "newsdata", "-",
     "Nvidia AI Chips Found in Chinese Data Center Tied to Alleged Spy Alice Huang Were Smuggled from Malaysia", "E"),
    # C: two stories in one headline count only for their own country
    ("drop", "protest", "MYS", "gdelt", "PAK,BGD,IND,MYS",
     "Unrest grips B'desh ahead of Hasina's return; Malaysian PM visit put off", "C"),
    ("drop", "protest", "MYS", "gdelt", "PAK,BGD,MYS,IND",
     "Bangladesh deploys extra troops amid Sheikh Hasina return unrest; Malaysian PM postpones visit", "C"),
    ("drop", "protest", "MYS", "gdelt", "IND,BGD,MYS,PAK",
     "Bangladesh deploys troops amid Hasina return unrest; Malaysian PM delays visit", "C"),
    # D: a war named by a past year is history
    ("drop", "conflict", "IND", "gdelt", "BGD,CHN,DEU,RUS,IND,USA,PAK",
     "Sheikh Hasina Recalls 1971 War: Hails India's role in liberation", "D"),
    # B: the outlet's tagline after the outlet's name
    ("drop", "protest", "IND", "gdelt", "IRN,USA,IRQ,YEM,SAU,IND,ISR",
     "Global Oil Prices Expected To Reduce By 20% Due To Free Flow Of Oil Despite Iran Unrest - Trak.in - Indian "
     "Business of Tech, Mobile & Startups", "B", TRAK_IN),
    # --- either outcome is fine -----------------------------------------------------------------------
    # Germany speaking about a war elsewhere (the "Conflict in Germany" risk)
    ("either", "conflict", "DEU", "gdelt", "EGY,LBY,FIN,UKR,DEU,ITA,RUS,USA",
     "Germany, Italy caution Ukraine on widening war after Libya, Baltic strikes - Dominican Republic Post – "
     "Caribbean News, Business, Travel & Culture"),
    ("either", "conflict", "DEU", "gdelt", "LBY,DEU,ITA,RUS,UKR",
     "German Chancellor & Italian PM Warn Against War Escalation"),
    ("either", "conflict", "DEU", "gdelt", "RUS,DEU,ITA,UKR,LBY",
     "Germany told Ukraine not to expand war into Baltic, Mediterranean: Merz"),
    ("either", "conflict", "DEU", "gdelt", "USA,LBY,RUS,UKR,ITA,DEU",
     "Massive Russian strikes hit Sumy and Odesa as Trump clashes with Zelensky and Bundeswehr cites zero defense"),
    # features, hypotheticals and local or off-sector items
    ("either", "conflict", "JPN", "gdelt", "CHN,KOR,FRA,SAU,POL,RUS,JPN,DEU,GBR,USA",
     "Air Weapons: The Japanese Drone War"),
    ("either", "conflict", "CHN", "gdelt", "CHN,USA",
     "China enlists builders of world's highest bridge to repair runways in wartime"),
    ("either", "conflict", "CHN", "gdelt", "PHL,CHN,BRN,TTO",
     "Chinese military patrols moving closer to Philippines, AFP says"),
    ("either", "conflict", "TWN", "newsdata", "-",
     "Fuel and Munitions: How South Japan and South Korea Could Sustain US Forces in a Taiwan Conflict"),
    ("either", "conflict", "IND", "gdelt", "IND",
     "In Manipur, a glass of drinking water comes at a price: Women trek through forests, villagers risk ambushes to "
     "repair pipelines amid conflict and drought"),
    ("either", "protest", "IND", "gdelt", "IND",
     "Two protests held outside MC Zone D office over civic issues, employees' demands t | Ludhiana News"),
    ("either", "sanctions", "CHN", "gdelt", "BEN,NER,CHN", "Niger's military govt sanctions Chinese oil giant"),
    ("either", "sanctions", "CHN", "gdelt", "CHN,BEN,NER", "Niger military government sanctions Chinese oil giant"),
    ("either", "sanctions", "CHN", "newsdata", "-", "Pro Consumidor sanctions eight more Chinese-owned businesses"),
    ("either", "sanctions", "TWN", "newsdata", "-",
     "Taiwan's Gigabyte traces banned Nvidia chips reportedly in China to Malaysian customer"),
    ("either", "trade", "CHN", "newsdata", "-",
     "China's New Cross-Border Gambling Rules Effective January 1 2027 Clarify Virtual Currency Ban"),
    ("either", "trade", "CHN", "gdelt", "KOR,CHN,JPN,IND,AUS,VNM",
     "China drives Australia's coking coal export growth, but can demand hold? | Hellenic Shipping News Worldwide"),
    ("either", "trade", "CHN", "newsdata", "-",
     "KMT Taitung magistrate candidate vows to protect atemoya exports to China"),
    # --- must still count: cyber and first place, where the new A and E rules must not reach ----------
    ("keep", "cyber", "TWN", "currents", "-", "Taiwan weathers wave of cyberattacks ahead of Saturday's elections"),
    ("keep", "cyber", "DEU", "gdelt", "GBR,DEU",
     "German banks hit by widespread outages. UK pension and benefit systems still down after cyberattack. "
     "AI-powered attacks are still happening and spreading."),
    ("keep", "cyber", "IND", "gdelt", "IND",
     "Rajya Sabha data breach: Hacking group allegedly leaks sensitive MP records, military records also compromised"),
    ("keep", "labour", "IND", "gdelt", "IND",
     "Bank Strike On December 3: Will Banks Remain Open? Which Services Could Be Affected?"),
    ("keep", "labour", "IND", "gdelt", "IND",
     "United Forum calls for strike on 3 December against IDBI Bank privatisation"),
    ("keep", "labour", "IND", "gdelt", "IND",
     "BoB warns of possible service disruptions on Dec 3 amid nationwide strike call"),
    ("keep", "labour", "IND", "gdelt", "IND",
     "Bank of Baroda says three unions to go on strike on December 3, branches may face disruption"),
    ("keep", "labour", "IND", "gdelt", "IND,DEU",
     "Workers from across the country reach Ramlila Maidan for march to Parliament"),
    ("keep", "labour", "IND", "gdelt", "IND",
     "Odisha Deputy CM warns contractual power workers of action over power supply disruption"),
    ("keep", "labour", "KOR", "gdelt", "KOR",
     "Unionized rail workers launch work-to-rule campaign, 4 train services canceled"),
    ("keep", "hazard", "MYS", "gdelt", "MYS", "Klang hit by 1m-deep flash floods, no evacuations carried out"),
    ("keep", "protest", "IND", "gdelt", "IND",
     "Bank Strike on December 3: IDBI-Fairfax Deal Sparks Nationwide Protest; Which Banks and Services will be "
     "Affected?"),
    ("keep", "protest", "IND", "gdelt", "IND",
     "Fishers protest against Vizhinjam dredging, govt promises impact study"),
    # --- must still count: conflict, sanctions and shipping -------------------------------------------
    ("keep", "conflict", "CHN", "gdelt", "TWN,DEU,CHN",
     "Chinese AI company simulates 48-hour attack on Taiwan, maps military targets and blockade plan"),
    ("keep", "conflict", "TWN", "gdelt", "TWN,DEU,CHN",
     "Chinese AI company simulates 48-hour attack on Taiwan, maps military targets and blockade plan"),
    ("keep", "conflict", "CHN", "gdelt", "IRN",
     "Watch: US Bombs Chinese-Owned Bulk Carrier That It Says Attempted To Run Iran Blockade"),
    ("keep", "sanctions", "CHN", "newsdata", "-",
     "Nvidia's Most Advanced AI Chips Reach Chinese Military Alumnus And Blacklisted Firm Via US Companies: Report"),
    ("keep", "sanctions", "CHN", "newsdata", "-",
     "FT: Nvidia stops AI shipments to Malaysia, Singapore, Thailand, Indonesia as US tightens China curbs"),
    ("keep", "sanctions", "MYS", "currents", "-",
     "No deals with US-blacklisted firms, Malaysian companies told after Cabinet briefing on chip curbs"),
    ("keep", "shipping", "CHN", "gdelt", "CHN,TWN,TGO",
     "Taiwan detains China-linked cargo ship over severed undersea cable"),
    ("keep", "shipping", "TWN", "gdelt", "CHN,TWN,TGO",
     "Taiwan detains China-linked cargo ship over severed undersea cable"),
    ("keep", "shipping", "IND", "newsdata", "-",
     "High Freight Costs and Transit Delays Disrupt India’s Onion Trade with the Gulf"),
    ("keep", "shipping", "IND", "gdelt", "OMN,IND",
     "All 10 Indian Seafarers Safe After Drone Attack on Oil Tanker Near Strait of Hormuz"),
    ("keep", "shipping", "IND", "gdelt", "IND", "Attacks on shipping, seafarers unacceptable: EAM"),
    ("keep", "shipping", "IND", "gdelt", "IND",
     "'Attacks on ships, seafarers unacceptable': EAM Jaishankar urges stronger IORA cooperation"),
    ("keep", "shipping", "IND", "gdelt", "-", "136 Indian interest vessels impacted in troubled waters since March"),
    ("keep", "shipping", "IND", "gdelt", "RUS,ARE,IDN,TUR,MUS,DEU,OMN,KOR,MDV,MOZ",
     "India says attacks on maritime shipping and seafarers unacceptable, calls for global response"),
    ("keep", "shipping", "MYS", "newsdata", "-",
     "Nvidia Halts Server Shipments To Malaysia, Three Other Southeast Asian Markets"),
    ("keep", "shipping", "MYS", "newsdata", "-",
     "Nvidia halts AI server shipments to Malaysia, three other Southeast Asian countries – FT reports"),
    ("keep", "shipping", "MYS", "newsdata", "-",
     "Nvidia reportedly blocks AI server shipments to Malaysia, Singapore, Thailand and Indonesia"),
    # --- must still count: trade policy, China --------------------------------------------------------
    ("keep", "trade", "CHN", "newsdata", "-", "Why China-ASEAN Free Trade Area 3.0 Upgrade Protocol matters"),
    ("keep", "trade", "CHN", "gdelt", "AUS,TWN,PNG,CHN,SOM,KEN",
     "Beijing's diplomatic leverage prompts Papua New Guinea to close Taiwan office, sparking trade retaliation"),
    ("keep", "trade", "CHN", "gdelt", "KOR,CHN,IRN,IND,JPN,USA,TWN,MYS,IDN,CAN",
     "US proposes new tariffs on China a week after Trump-Xi summit"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "Consumer Tech (Nov 23-27): Palantir Wins Polish Defense Deal, Nvidia Faces China Curbs & More"),
    ("keep", "trade", "CHN", "gdelt", "CHN,USA,VNM,BEL",
     "International Business: New US tariffs 'aim to challenge China's dominance in world trade'"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "Nvidia blocks chip shipments to Singapore, Malaysia and 2 other Southeast Asian countries amid US curbs on "
     "exports to China"),
    ("keep", "trade", "CHN", "gdelt", "CHE,CHN,IND,KHM,USA,THA,NOR,BRA,VNM,SGP",
     "US to hike tariffs on China, EU, Brazil and others over subsidized factories"),
    ("keep", "trade", "CHN", "currents", "-",
     "ASML Caught in US-China Chip Battle as Netherlands Vows to Resist Trump’s Proposed Export Curbs: ‘We Will"),
    ("keep", "trade", "CHN", "currents", "-",
     "ASML CEO Fouquet warns that excessive restrictions on high-tech exports to China ... - GIGAZINE"),
    ("keep", "trade", "CHN", "currents", "-",
     "ASML CEO Warns Against Full China Export Ban, Says It Would Spur Chinese Self ..."),
    ("keep", "trade", "CHN", "gdelt", "USA,CHN,VNM,SGP,BEL",
     "Trump's new tariffs aim to prise global trade from China's grip"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "NVIDIA Chip Sellers Warn Neocloud Firms Against Serving Chinese Customers Amid US Restrictions"),
    ("keep", "trade", "CHN", "currents", "-",
     "U.S. Proposes New Tariffs on China and 13 Other Trade Partners Over Industrial Overcapacity"),
    ("keep", "trade", "CHN", "gdelt", "BGD,IDN,IND,USA,THA,KOR,CHE,KHM,TWN,BRA",
     "U.S. plans to hike tariffs on 14 trade partners, including an additional 20% on China"),
    ("keep", "trade", "CHN", "gdelt", "CHN,VNM,USA,BEL", "New Trump tariffs aim to challenge China's dominance"),
    ("keep", "trade", "CHN", "gdelt", "IND,SLV,LBY,USA,CHN,PAK,VNM,KOR,UKR,ESP",
     "Trump Administration Proposes New Sec. 301 Tariffs on China, EU, Others"),
    ("keep", "trade", "CHN", "currents", "-", "China at the Center of Trump’s Push to Reshape Global Trade"),
    ("keep", "trade", "CHN", "gdelt", "USA,CHN,IDN,BGD,NOR,KOR,MEX,SGP,IND,KHM",
     "US plans tariff hikes on China, EU and others | The Arkansas Democrat-Gazette"),
    ("keep", "trade", "CHN", "gdelt", "CHN,USA,VNM,BEL,JPN",
     "Trump's new tariffs aim to pry global trade from China's grip"),
    ("keep", "trade", "CHN", "gdelt", "NLD,CHN,USA",
     "ASML CEO Warns Total Chip Export Ban Will Backfire And Push China To Triple Down On Domestic Rivals, \"Don't "
     "Completely Frustrate A Country\""),
    ("keep", "trade", "CHN", "gdelt", "USA,BGD,CAN,TWN,CHN,IND,MYS,BRA,KHM,KOR",
     "US plans to hike tariffs on China, EU, Brazil, and others"),
    ("keep", "trade", "CHN", "gdelt", "CHN,USA,TWN,BRA,VNM,JPN,KOR,CAN",
     "Trump administration targets China, EU, Brazil with new tariffs"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "China hits back at Trump’s latest tariff threat as trade war tensions resurface"),
    ("keep", "trade", "CHN", "gdelt", "CHN",
     "China's Weimob to form Nvidia RTX PRO 5500 cluster as chip export restrictions loom"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "Nvidia halts chip shipments to four Southeast Asian countries amid US export curbs and China concerns: Report"),
    ("keep", "trade", "CHN", "newsdata", "-", "Singapore polices US chip curbs as Malaysia keeps door open to China"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "India, China and others aren't taking Trump's latest tariff salvo lying down"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "US to hike tariffs on China EU Brazil and others over subsidised factories"),
    ("keep", "trade", "CHN", "currents", "-", "Logic of China’s export restrictions"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "USA Rare Earth Drops 6% as China Extends Mineral Export Pause and New U.S. Tariffs Loom; Critical Metals "
     "Declines 5%, MP Materials Falls 3%"),
    ("keep", "trade", "CHN", "newsdata", "-", "US proposes new 20% tariffs on China a week after Trump-Xi summit"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "Trump proposes new tariffs of up to 20% on 14 economies, including China, EU and India"),
    ("keep", "trade", "CHN", "newsdata", "-", "Could potential US tariffs put the US-China trade truce at risk?"),
    ("keep", "trade", "CHN", "newsdata", "-", "China calls fresh US tariff plans ‘political maneuvering’"),
    ("keep", "trade", "CHN", "newsdata", "-", "China extends pause on tighter mineral restrictions"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "Why are NVDA shares under pressure? Nvidia stock falls as Blackwell AI chips surface at Shanghai data center "
     "linked to Alice Huang, reviving US-China export control concerns"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "Netherlands Seeks to Block US Bill Restricting China’s Access to Chipmaking Tools"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "China is back buying US soybeans at harvest, as US wheat exports fall by about a third"),
    ("keep", "trade", "CHN", "gdelt", "USA,CHN,KOR,SGP",
     "China stalls export ban after Huang restored | The Arkansas Democrat-Gazette"),
    ("keep", "trade", "CHN", "newsdata", "-", "Nvidia Blackwell B300 AI Chips Surface in China Despite US Export Ban"),
    ("keep", "trade", "CHN", "newsdata", "-",
     "Nvidia CEO Jensen Huang Reinstated After Trump Intervention Amid China Export Battle"),
    # --- must still count: trade policy, other countries ----------------------------------------------
    ("keep", "trade", "TWN", "gdelt", "AUS,TWN,PNG,CHN,SOM,KEN",
     "Beijing's diplomatic leverage prompts Papua New Guinea to close Taiwan office, sparking trade retaliation"),
    ("keep", "trade", "IND", "currents", "-",
     "Trump tariffs threaten India again: The tough choice between trade and politics - The Economic Times"),
    ("keep", "trade", "IND", "gdelt", "IND,SEN,USA,GBR,BEN,PHL,BFA",
     "Indian rice exporters see limited risk from reported non-Basmati duty | Hellenic Shipping News Worldwide"),
    ("keep", "trade", "IND", "newsdata", "-",
     "India's MRAI Opposes Additional Scrap Quality Controls as EU Export Curbs Threaten Feedstock Supplies"),
    ("keep", "trade", "IND", "gdelt", "USA,IND,ISR,ITA,GBR,SAU,FRA,EGY,DJI,CYP",
     "India-Middle East-Europe Economic Corridor: Why the proposed India-West Asia-Europe trade route remains "
     "difficult to realise"),
    ("keep", "trade", "IND", "newsdata", "-", "US Tariff Threat May Accelerate India-US Trade Deal, Says Jefferies"),
    ("keep", "trade", "IND", "newsdata", "-", "India's textile exporters race the tariff clock"),
    ("keep", "trade", "IND", "newsdata", "-", "Proposed US tariff threatens Indian medical device exporters"),
    ("keep", "trade", "IND", "newsdata", "-",
     "US proposes 17% additional tariffs on Indian exports over alleged excess capacity"),
    ("keep", "trade", "IND", "gdelt", "USA,ITA,DJI,EGY,FRA,SAU,IND,ARE,ISR,JOR",
     "Why the proposed India-West Asia-Europe trade route remains difficult to realise"),
    ("keep", "trade", "IND", "newsdata", "-",
     "Trump Tariff Threat impact on Indian stocks: Gokaldas Exports to Welspun Living - Shares that could face "
     "biggest heat"),
    ("keep", "trade", "IND", "newsdata", "-",
     "17% Sweet Deal or 25% Tariff Trap? Donald Trump’s New Move Leaves India Facing Trade Mystery, Details Here"),
    ("keep", "trade", "IND", "newsdata", "-",
     "India, China and others aren't taking Trump's latest tariff salvo lying down"),
    ("keep", "trade", "IND", "newsdata", "-",
     "India Unlikely to Impose Immediate Non-Basmati Rice Export Curbs, but Rising Prices Keep Policy Risks Alive"),
    ("keep", "trade", "IND", "newsdata", "-",
     "Trump proposes new tariffs of up to 20% on 14 economies, including China, EU and India"),
    ("keep", "trade", "KOR", "newsdata", "-",
     "US overcapacity ruling puts South Korea's chip boom under a 25% tariff threat"),
    ("keep", "trade", "MYS", "currents", "-",
     "Anwar: Malaysia will not restrict where foreign investors sell chips | New Straits Times"),
    ("keep", "trade", "MYS", "newsdata", "-",
     "Nvidia blocks chip shipments to Singapore, Malaysia and 2 other Southeast Asian countries amid US curbs on "
     "exports to China"),
    ("keep", "trade", "MYS", "newsdata", "-", "Singapore polices US chip curbs as Malaysia keeps door open to China"),
    ("keep", "trade", "MYS", "newsdata", "-",
     "Anwar challenges US chip curbs on products made by American firms in Malaysia"),
    ("keep", "trade", "NLD", "newsdata", "-",
     "Dutch Prime Minister To Raise U.S. Chip Export Curbs With Trump At G20 (Worthy News In-Depth)"),
    ("keep", "trade", "NLD", "currents", "-",
     "ASML Caught in US-China Chip Battle as Netherlands Vows to Resist Trump’s Proposed Export Curbs: ‘We Will"),
    ("keep", "trade", "NLD", "newsdata", "-", "Dutch Government Lobbies Against US Chip Export Bill"),
    ("keep", "trade", "NLD", "currents", "-",
     "Netherlands Resists U.S. Semiconductor Export Controls, ASML Warns of Backlash"),
    ("keep", "trade", "NLD", "newsdata", "-",
     "Netherlands Seeks to Block US Bill Restricting China’s Access to Chipmaking Tools"),
])  # fmt: skip

# The three Malaysia rows of C are also tested as conflict items ("troops" is a conflict cue): C drops them either
# way (the first has no conflict cue at all, the 1.3.4 cue rule; the other two have one only in Bangladesh's clause).
C_AS_CONFLICT: tuple[Row, ...] = tuple(replace(r, category="conflict") for r in ROWS if r.fixes == "C")

# Constructed for the tests (not real headlines, as tests/fixtures/README.md marks constructed controls): the near
# misses of the 1 Dec brief, each with the outcome it must give. ``countries`` are GDELT countries where the brief
# gives them; ``expect`` is "keep" (counts for that country) or "drop" (does not).
CONSTRUCTED_1_3_8: tuple[Row, ...] = tuple(Row(x[0], x[1], x[2], x[3], _c(x[4]), *x[5:]) for x in [
    # A: only an advice piece or a global company's story loses the first place; a named country still counts
    ("keep", "cyber", "TWN", "gdelt", "TWN", "Ransomware attack halts production at chip plant"),
    ("keep", "cyber", "JPN", "newsdata", "-", "AWS outage hits Japanese retailers"),
    ("drop", "cyber", "JPN", "gdelt", "JPN", "Microsoft outage", "A"),
    # E: the attacker's country is not the country hit (each supplier is in a sector the headline names, or the
    # headline is national scale, so that only E decides)
    ("keep", "cyber", "TWN", "newsdata", "-", "Chinese hackers breach Taiwanese chip designer"),
    ("drop", "cyber", "CHN", "newsdata", "-",
     "Chinese hackers breach Taiwanese chip designer", "E", None, "Chip design"),
    ("keep", "cyber", "DEU", "newsdata", "-", "Russian ransomware gang hits German hospital"),
    ("drop", "cyber", "RUS", "newsdata", "-", "Russian ransomware gang hits German hospital", "E"),
    ("keep", "cyber", "CHN", "newsdata", "-", "Ransomware attack cripples Chinese port operator"),
    ("keep", "cyber", "CHN", "newsdata", "-", "China says US hackers attacked its time centre", "", None,
     "Time and frequency standards"),
    ("drop", "cyber", "USA", "newsdata", "-", "China says US hackers attacked its time centre", "E", None,
     "Time and frequency standards"),
    ("drop", "cyber", "TWN", "newsdata", "-", "Taiwanese chipmaker staff caught smuggling GPUs", "E", None, "GPUs"),
    # C: a cue clause that names no country leaves the rule off; 1.3.7's protest rows stay
    ("keep", "hazard", "MYS", "newsdata", "-", "Floods hit Kelantan; Malaysia evacuates 10,000"),
    ("keep", "protest", "KEN", "newsdata", "-", "Kenyan protesters storm parliament; schools closed"),
    ("keep", "labour", "THA", "newsdata", "-", "Thai port workers strike; Malaysian exporters face delays"),
    ("drop", "labour", "MYS", "newsdata", "-", "Thai port workers strike; Malaysian exporters face delays", "C"),
    # D: a comparison with a past war, and "World War II", stay current
    ("keep", "conflict", "IND", "newsdata", "-", "Worst clashes since the 1971 war erupt on India-Bangladesh border"),
    ("keep", "conflict", "BGD", "newsdata", "-", "Worst clashes since the 1971 war erupt on India-Bangladesh border"),
    ("keep", "conflict", "JPN", "gdelt", "JPN", "World War II-era bomb found in port; operations halted"),
    ("drop", "conflict", "PAK", "newsdata", "-", "Veterans recall 1965 war with Pakistan", "D"),
])  # fmt: skip

# Matching is what is tested, not the minimum score, so every linked item shows.
CONFIG = replace(DEFAULT_CONFIG, min_score=0.0)


def supplier(row: Row):
    """The supplier of ``row.country``: the 27 and 29 Nov files' (``SUPPLIERS``), else a constructed one in that
    country (the constructed rows name Kenya, Thailand, Bangladesh, Pakistan and Russia, and give some cyber rows
    a supplier in the headline's sector)."""
    if row.country in SUPPLIERS and not row.sector:
        return SUPPLIERS[row.country]
    return ent(f"d01-{row.country.lower()}", "supplier", name=f"Constructed supplier {row.country}",
               countries=[row.country], commodities=[row.sector] if row.sector else [], criticality="high")


def item(row: Row, raw_id: str = "h1"):
    """The feed row as the feed jobs store it (no place, company or commodity in the tag: a country match)."""
    return event(row.source, raw_id, "news", title=row.title, tag=tag(TAGS[row.category], 0.8),
                 countries=row.countries, url=row.url)  # fmt: skip


def links(row: Row, entity=None) -> set[str]:
    """How the item reaches the supplier of ``row.country`` (or ``entity``): the match types of its evidence."""
    sup = entity or supplier(row)
    out = assess([sup], snap([item(row)]), base_currency=None, config=CONFIG)
    return {e.match_type for a in out if a.entity_id == sup.id for e in a.evidence if e.event_raw_id == "h1"}


def reaches(row: Row, entity=None) -> bool:
    """Does the item reach the supplier of ``row.country`` (or ``entity``)?"""
    return bool(links(row, entity))


if __name__ == "__main__":  # pragma: no cover - prints the verdicts of the engine on sys.path
    import engine

    print("engine", engine.ENGINE_VERSION)
    for r in ROWS:
        print(f"{r.expect:6} {'counts' if reaches(r) else 'dropped':7} {r.category:9} {r.country} {r.title[:90]}")
    for r in C_AS_CONFLICT + CONSTRUCTED_1_3_8:
        mark = " (C as conflict)" if r in C_AS_CONFLICT else " (constructed)"
        print(f"{r.expect:6} {'counts' if reaches(r) else 'dropped':7} {r.category:9} {r.country} {r.title[:90]}{mark}")
