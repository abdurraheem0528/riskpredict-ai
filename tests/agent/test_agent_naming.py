"""Names and figures as the app writes them (the server's copy of web/src/lib/format.ts)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from api.agent import naming
from api.assistant.names import CATEGORY_NAMES
from api.core import engine

ROOT = Path(__file__).resolve().parents[2]


def risk(category: str, match_type: str | None = None, value: str = "", label: str = "", *, city=None, lead=None, title="A title") -> dict:
    where = {"match_type": match_type, "match_value": value, "label": label} if match_type else None
    return {"category": category, "where": where, "entity": {"city": city}, "lead": {"type": lead} if lead else None, "title": title}


# The first lines the dashboard's own tests expect (web/tests/unit/story.test.ts), and a few more.
NAMES = [
    (risk("logistics", "chokepoint", "taiwan_strait", "Taiwan Strait"), "Shipping through the Taiwan Strait"),
    (risk("logistics", "chokepoint", "bab_el_mandeb", "Bab el-Mandeb"), "Shipping through Bab el-Mandeb"),
    (risk("logistics", "port", "NLRTM", "Rotterdam"), "Shipping at Rotterdam"),
    (risk("logistics", "country", "MYS", "Malaysia"), "Shipping in Malaysia"),
    (risk("logistics", "geo_radius", "21", "Shenzhen"), "Shipping near Shenzhen"),
    (risk("geopolitical", "chokepoint", "hormuz", "Strait of Hormuz"), "Conflict near the Strait of Hormuz"),
    (risk("geopolitical", "country", "USA", "the United States"), "Conflict in the United States"),
    (risk("sanctions", "country", "CHN", "China"), "Sanctions in China"),
    (risk("sanctions", "sanctions_name", "NORTHWIND", "NORTHWIND"), "NORTHWIND on a sanctions list"),
    (risk("trade_policy", "country", "NLD", "the Netherlands"), "Trade policy in the Netherlands"),
    (risk("labour", "country", "KOR", "South Korea"), "Labour unrest in South Korea"),
    (risk("cyber", "software", "PyPI:requests", "requests"), "A flaw in requests"),
    (risk("cyber", "country", "DEU", "Germany"), "Cyber threats in Germany"),
    (risk("natural_hazard", "geo_radius", "108", "Taiwan", city="Hsinchu", lead="hazard.earthquake"), "Earthquake near Hsinchu"),
    (risk("natural_hazard", "country", "JPN", "Japan", lead="hazard.tropical_cyclone"), "Tropical cyclone in Japan"),
    (risk("natural_hazard", "country", "TWN", "Taiwan", lead="news"), "Natural hazard in Taiwan"),
    (risk("natural_hazard", "country", "TWN", "Taiwan", lead="hazard.dust_storm"), "Dust storm in Taiwan"),
    (risk("financial", "currency", "EUR/TWD", "EUR/TWD"), "TWD swings"),
    (risk("trade_policy", "company_name", "Formosa", "Formosa"), "Trade policy news about Formosa"),
    (risk("logistics", "commodity", "cobalt", "cobalt"), "Shipping news on cobalt"),
    (risk("other", "country", "TWN", "Taiwan"), "Other in Taiwan"),
    (risk("cyber", title="Exploited vulnerability in edge os"), "Exploited vulnerability in edge os"),
]


@pytest.mark.parametrize(("given", "name"), NAMES, ids=[n for _, n in NAMES])
def test_story_name(given, name):
    assert naming.story_name(given) == name


def test_the_web_and_the_server_agree():
    """Runs the web's own function on every kind of match, when a Node that reads TypeScript is there."""
    node = shutil.which("node")
    if node is None or int(subprocess.run([node, "--version"], capture_output=True, text=True, check=True).stdout[1:].split(".")[0]) < 22:
        pytest.skip("needs Node 22 or later")
    wheres = [None, ("port", "NLRTM", "Rotterdam"), ("geo_radius", "9", "Hsinchu"), ("currency", "EUR/TWD", "EUR/TWD"), ("software", "x:y", "y"),
              ("commodity", "cobalt", "cobalt"), ("sanctions_name", "Acme", "Acme"), ("company_name", "Acme", "Acme"),
              *(("chokepoint", c.id, c.name) for c in engine.chokepoints()),
              *(("country", c, engine.where_label("country", c)) for c in ("NLD", "TWN", "USA", "RUS", "SSD", "COD", "TUR", "MHL"))]  # fmt: skip
    cases = [risk(category, *(where or ()), city=city, lead=lead) for category in CATEGORY_NAMES for where in wheres
             for lead in (None, "news", "hazard.flood", "hazard.dust_storm") for city in (None, "Hsinchu")]  # fmt: skip
    script = f"""
import {{ placePhrase }} from {json.dumps((ROOT / 'web/src/lib/format.ts').as_uri())};
let text = ''; for await (const part of process.stdin) text += part;
console.log(JSON.stringify(JSON.parse(text).map((r) =>
  placePhrase(r.category, r.where, {{ city: r.entity.city, leadType: r.lead?.type, fallback: r.title }}))));
"""
    done = subprocess.run([node, "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script], input=json.dumps(cases),
                          capture_output=True, text=True, timeout=60, check=False)  # fmt: skip
    if done.returncode and "strip" in done.stderr:
        pytest.skip("this Node cannot read TypeScript")
    assert done.returncode == 0, done.stderr[-1500:]
    assert json.loads(done.stdout) == [naming.story_name(c) for c in cases]


def test_feeds_have_names_never_ids():
    assert naming.feed_name("gdelt") == "GDELT" and naming.feed_name("ofac_sdn") == "OFAC" and naming.feed_name("usgs.significant") == "USGS"
    assert naming.feed_name("acme_wire") == "Acme wire" and naming.feed_name(None) == ""
    assert naming.feed_about("usgs") == "earthquakes" and naming.feed_about("acme_wire") == ""
    assert set(naming.FEED_ABOUT) | {"ofac_sdn"} == set(naming.FEED_NAMES)
    web = (ROOT / "web/src/lib/format.ts").read_text()
    names = re.search(r"FEED_NAMES: Record<string, string> = \{(.+?)\};", web, re.S)[1]
    assert dict(re.findall(r"(\w+): '([^']+)'", names)) == naming.FEED_NAMES


@pytest.mark.parametrize(("amount", "currency", "text"), [
    (20_550_000, "USD", "$20.6M"), (20_000_000, "USD", "$20.0M"), (380_000, "USD", "$380K"), (999_960, "USD", "$1M"), (999_940, "USD", "$999.9K"),
    (1_050, "USD", "$1.1K"), (840, "EUR", "€840"), (0, "USD", "$0"), (1_250_000_000, "PKR", "PKR 1.3B"), ("4200000.00", "GBP", "£4.2M"),
])  # fmt: skip
def test_money_as_the_web_writes_it(amount, currency, text):
    assert naming.money(amount, currency) == text


def test_small_words():
    assert [naming.plural(n, "supplier") for n in (0, 1, 1204)] == ["0 suppliers", "1 supplier", "1,204 suppliers"]
    assert [naming.score_text(s) for s in (36.5, 24.4, 5, None)] == ["37", "24", "5", "–"]
    assert naming.humanise("not_started") == "Not started"
