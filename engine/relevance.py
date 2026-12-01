"""Is a country what a news item is about? (risk-engine.md §5.10, engine 1.3.0–1.3.8). Pure functions.

The engine sees a news item's title, its tag (the model's reading of that same title) and,
for GDELT file articles, ``countries``: every country GDELT located anywhere in the article
text, first mention first. A country found only deep inside a long article is a passing
mention, so a news *country* match counts only when the country is **central**:

* it is named in the headline (a name, alias, adjective such as "Chinese", or the capital used
  for the government, such as "Beijing"), or it is in the tag's countries; or
* (1.3.4) neither names any country and GDELT located only a few countries
  (``first_place_max_countries``): then the first place GDELT located (``countries[0]``); since
  1.3.6 not when the headline names a region ("Europe", "the Middle East") instead.

GDELT does not give mention counts in what the feed stores, so "most-mentioned" cannot be
told apart from "first-mentioned"; the first is used. Since 1.3.4 every title rule reads the
**headline** (:func:`headline`: the title without a trailing outlet or section name and without a
leading wire tag), and a country match also needs a cue word of the item's category
(:func:`category_cue`) and a current event (:func:`not_current`). Sanctions and cyber have their
own checks instead of a cue (:func:`sanction_targets`, :func:`national_scale`, :func:`sector_hit`).
Since 1.3.6 the event must also be a supply-chain event of its kind: no history piece
(:func:`not_current`), no strike or protest of workers outside supply chains
(:func:`outside_supply_chain`), fighting or an armed threat in or against the country for a conflict
(:func:`fighting_in`), an incident rather than a conference or a warning for cyber
(:func:`cyber_non_incident`), and a disruption for shipping (:func:`shipping_disruption`). 1.3.7
narrows three of those rules where they also dropped real supply-chain news: H looks at who strikes
or protests, not at the places named; I lets a war count in its own country first; D keeps an old
law or dispute invoked now, and J counts a shortage. 1.3.8 drops seven kinds of off-topic story: no
first place for an advice piece or a global tech company's story (:func:`no_first_place`, A); a cyber
item needs an incident word, and the attackers' country is not the one hit (:func:`cyber_attackers`, E);
two stories joined by ";" count only for their own country (:func:`other_story_countries`, C); a war
named by a past year is history (D); and an outlet's tagline after its name is no headline (B).

Everything here is vocabulary plus token windows, deterministic and cached per title.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache
from typing import Iterable, Mapping, Sequence
from urllib.parse import urlsplit

from engine.reference import DATA

# Exact ISO names that usually mean something else in a headline (as jobs/analyse/places.py).
AMBIGUOUS = frozenset({"georgia", "congo", "jordan", "chad"})
# Clause breaks: a window never crosses them.
BREAKS = frozenset({";", ":", "|", "?", "!", "—", "–"})
JOINS = frozenset({"and", "or", "&", ","})

# --- sanctions (§5.10) ------------------------------------------------------------------
# A sanctions word or phrase (normalised tokens).
SANCTION_TERMS: tuple[tuple[str, ...], ...] = tuple(tuple(t.split()) for t in (
    "sanction", "sanctions", "sanctioned", "sanctioning", "embargo", "embargoes", "embargoed",
    "blacklist", "blacklists", "blacklisted", "blacklisting", "ban", "bans", "banned", "banning",
    "curb", "curbs", "designation", "designations", "designates", "designated",
    "entity list", "export control", "export controls", "export curb", "export curbs", "export ban",
    "export bans", "export restriction", "export restrictions", "export rule", "export rules",
    "chip curbs", "asset freeze", "asset freezes", "assets frozen", "freezes assets", "trade restrictions",
))  # fmt: skip
# Sanction words that are also a verb taking the target as object ("US sanctions Chinese firms").
SANCTION_VERBS = frozenset({
    "sanctions", "sanctioned", "sanctioning", "blacklists", "blacklisted", "blacklisting", "bans", "banned",
    "banning", "embargoes", "designates", "designated", "curbs",
})  # fmt: skip
# "<term> on|against <country>".
TARGET_PREPOSITIONS = frozenset({"on", "against", "targeting", "targets", "at", "upon", "onto", "hitting"})
# "<country> hit with / faces / protests ... sanctions": the country is on the receiving end.
RECEIVING = frozenset({
    "hit", "hits", "slapped", "faces", "face", "facing", "faced", "protests", "protest", "condemns", "condemn",
    "slams", "retaliates", "retaliate", "vows", "responds", "rejects", "denounces", "decries", "criticises",
    "criticizes", "blasts", "under",
})  # fmt: skip
# "<country> sanctioned / blacklisted": passive, the country (or its firms) is the target.
PASSIVE = frozenset({
    "sanctioned", "blacklisted", "embargoed", "designated", "banned", "targeted", "penalised", "penalized",
})  # fmt: skip
# "<country> imposes / widens / adds ...": the country imposes the measure. (A sanctions verb
# right after a country makes it the actor only when another country follows as the object:
# "US sanctions Chinese firms", but "Iran sanctions squeeze ..." is about sanctions on Iran.)
# The plain forms are for two or more countries ("The Netherlands and China plan ..."); every
# country joined by "and", "or" or a comma shares the verb that follows the last one (1.3.1).
ACTOR_VERBS = frozenset({
    "imposes", "impose", "imposed", "widens", "widen", "expands", "expand", "adds", "add", "added",
    "announces", "announce", "unveils", "unveil", "slaps", "slap", "levies", "levy", "tightens", "tighten",
    "extends", "extend", "approves", "approve", "agrees", "agree", "adopts", "adopt", "introduces",
    "introduce", "considers", "consider", "mulls", "mull", "weighs", "weigh", "plans", "plan", "readies",
    "ready", "threatens", "threaten", "warns", "warn", "places", "place", "puts", "put", "issues", "issue",
    "prepares", "prepare", "eyes", "eye", "drafts", "draft", "proposes", "propose", "says", "say", "urges",
    "urge", "calls", "call", "lifts", "lift", "eases", "ease", "coordinate", "coordinates", "align", "aligns",
    "join", "joins", "placed", "moves", "move", "moved",
})  # fmt: skip
# "... under / by <country> sanctions": the imposer.
ACTOR_BEFORE = frozenset({"under", "by", "from"})
# "<country> ... to <term>" puts the country on a list only with a placing verb before the
# country ("adds Chinese firms to entity list"), a placed-verb right before "to" ("China added
# to US entity list": then the country is no actor), or the term straight after "to" ("Chinese
# firms to the entity list"). Never an infinitive: in "The Netherlands and China plan to
# coordinate export controls" both impose the measure, and "China to blacklist US firms" is China
# acting. A country between "to" and the term owns the list ("to US entity list").
PLACING_VERBS = frozenset({
    "add", "adds", "added", "adding", "put", "puts", "putting", "place", "places", "placed", "placing",
    "move", "moves", "moved", "moving",
})  # fmt: skip
PLACED = frozenset({"added", "placed", "put", "moved"})
# Words that may stand between "to" and the term: "to the entity list", "to its blacklist".
DETERMINERS = frozenset({"the", "a", "an", "its", "their", "new"})
# Terms that right after "to" are a verb ("to sanction", "to ban"), not the list.
INFINITIVE_TERMS = frozenset({"sanction", "blacklist", "ban", "embargo", "curb", "designate"})
# A country (or list of countries) right after one of these is no subject, so a verb after it is
# not its own: in "Sanctions on China and Russia widen" the sanctions widen.
NOT_SUBJECT = TARGET_PREPOSITIONS | {"of", "to", "with", "for", "over", "into"}
# F (1.3.4): after "to" or a modal a base-form term is a verb whose object is the target: "China
# to blacklist US defence firms" (the US), "EU will sanction Russian banks".
TO_OR_MODAL = frozenset({"to", "will", "would", "could", "may", "might", "must", "should", "can", "cannot"})

# --- cyber (§5.10) ----------------------------------------------------------------------
# A country-level cyber match needs a national-scale incident ...
NATIONAL_SCALE: tuple[tuple[str, ...], ...] = tuple(tuple(t.split()) for t in (
    "nationwide", "national", "nation", "countrywide", "government", "governments", "ministry", "ministries",
    "federal", "parliament", "election", "elections", "military", "army", "defence", "defense", "infrastructure",
    "critical infrastructure", "grid", "power grid", "electricity", "energy", "utility", "utilities", "water supply",
    "rail", "railway", "railways", "rail network", "airport", "airports", "port", "ports", "hospital", "hospitals",
    "health service", "telecom", "telecoms", "telecommunications", "mobile network", "internet", "outage",
    "outages", "blackout", "state sponsored", "state backed", "nation state", "customs", "central bank",
    "banking system", "payment system", "payments system", "emergency services",
))  # fmt: skip
# E (1.3.4): "police" left NATIONAL_SCALE, and a crime bust is never national scale ("Cyber Crime
# Police Arrest Two for Impersonation", "Noida cybercrime raid: Police rescue 164 foreigners").
CRIME_BUST = frozenset({
    "arrest", "arrests", "arrested", "arresting", "bust", "busts", "busted", "raid", "raids", "raided", "rescue",
    "rescues", "rescued", "nabbed", "apprehended",
})  # fmt: skip
# A sector cue right after one of these names the crime, not the product: "fraud module" is no power module.
CRIME_WORDS = frozenset({
    "fraud", "frauds", "scam", "scams", "crime", "cybercrime", "gang", "racket", "syndicate", "extortion",
    "phishing", "sextortion", "trafficking", "laundering", "ponzi",
})  # fmt: skip
# ... or a word naming the supplier's own sector (its products, HS keywords, notes), minus these.
GENERIC_WORDS = frozenset("""
about after also among and are based board but can component components control controller customer
equipment for from general good goods have high industrial into item items line lines low main make
made maker makers material materials more most other our over part parts plant plants position power
pressure product products range rig rigs service services sole source spare standard supplier
suppliers supply system systems test that the their them they this unit units used user using very
when where which with works
""".split())  # fmt: skip


def normalise(word: str) -> str:
    s = unicodedata.normalize("NFKD", word)
    s = "".join(ch for ch in s if not unicodedata.combining(ch)).casefold()
    s = s.replace("’", "'")
    for suffix in ("'s", "'"):
        if s.endswith(suffix):
            s = s[: -len(suffix)]
    return s.replace(".", "")


_TOKEN_RE = re.compile(r"[^\W_]+(?:[.'’][^\W_]+)*\.?|[;:|?!—–,&]")


def _token_matches(text: str) -> list[tuple[str, str, int]]:
    """``(original, normalised, end offset)`` of each word and clause mark; hyphens split words."""
    out = []
    for m in _TOKEN_RE.finditer(text.replace("-", " ")):
        raw = m.group(0)
        n = normalise(raw)
        if n:
            out.append((raw, n, m.end()))
    return out


def tokens(text: str) -> list[tuple[str, str]]:
    """``(original, normalised)`` words and clause marks; hyphens split words."""
    return [(raw, n) for raw, n, _ in _token_matches(text)]


def stem(word: str) -> str:
    """Crude singular: ``sensors`` → ``sensor``, ``batteries`` → ``battery``."""
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


# --- the headline (B, engine 1.3.4) ----------------------------------------------------------------
# GDELT and RSS titles are the page's <title>: often the headline, then the outlet or section
# ("… – Modern Tokyo Times", "… - National", "… | Countercurrents", "… | News, Sports, Jobs"), and
# Reuters copies start with a wire tag ("Analysis-", "EXCLUSIVE-", "UPDATE 2-"). Every title rule
# reads the headline alone, so "Tokyo" in an outlet's name does not make Japan central.

# "<tag>-Headline": these tags in any case; "Live-fire drills" or "Focus-group" are headlines.
_WIRE_HYPHEN = re.compile(
    r"^(?:(?i:analysis|exclusive|factbox|explainer|breakingviews|refile|corrected|(?:update|wrapup)\s+\d+)"
    r"|EXCLUSIVE|INSIGHT|FOCUS|COLUMN|INTERVIEW|TIMELINE|GRAPHIC|UPDATE|WRAPUP|ANALYSIS|BREAKING)\s*-\s*(?=\w|['‘\"“])"
)
# "<Tag>: Headline".
_WIRE_COLON = re.compile(
    r"^(?i:analysis|exclusive|factbox|explainer|insight|breaking(?:\s+news)?|just\s+in|opinion|editorial|"
    r"watch|video|live|explained|in\s+pictures|photos|(?:update|wrapup)(?:\s+\d+)?)\s*:\s+"
)
# A trailing segment starts after the last of these: " - ", " – ", " — " (spaced, so "China-linked"
# and "2025–26" are no breaks), "|" or " :: ".
_TAIL = re.compile(r"\s+[-–—]\s+|\s*\|\s*|\s+::\s+")
# An outlet's or section's name ends with one of these ("Modern Tokyo Times", "The Arkansas
# Democrat-Gazette") ...
OUTLET_LAST = frozenset("""
times post news herald tribune gazette journal daily telegraph chronicle observer guardian inquirer
examiner courier dispatch monitor insider magazine media network tv radio online press wire agency
reporter digest bulletin weekly express mirror review today standard star sun mail report bureau
newspaper broadcasting channel information info hindu mint reuters bloomberg afp xinhua ani pti ians
yonhap kyodo bernama anadolu tass interfax cnn bbc cnbc nikkei politico axios forbes ndtv firstpost
""".split())  # fmt: skip
# ... or has one of these anywhere ("News, Sports, Jobs", "Times of India", "Gulf News Online").
OUTLET_ANY = frozenset({"news", "times", "tv", "radio", "media", "press", "online", "newspaper"})
# A whole segment that is a section of the site.
SECTIONS = frozenset("""
national world business local politics opinion opinions sport sports economy markets finance tech
technology science health entertainment lifestyle academia asia europe africa americas international
region regional home latest top stories nation analysis features editorial editorials columns
""".split()) | {"world news", "latest news", "breaking news", "top stories", "middle east", "local news",
                "national news", "business news", "india news", "asia pacific"}  # fmt: skip
CONNECTORS = frozenset({"of", "the", "and", "for", "de", "la", "le", "el", "al", "du", "des", "del", "on", "in", "at"})
_DOMAIN = re.compile(r"\w\.(?:com|org|net|co|in|uk|au|ca|ng|pk|info|io|news)\b", re.I)
_WORDS = re.compile(r"[^\W_]+")
# Host labels that say nothing about the outlet.
_HOST_NOISE = frozenset({"www", "m", "amp", "mobile", "news", "com", "org", "net", "co", "gov", "ac", "edu", "info"})


def _host_labels(url: str | None) -> tuple[str, ...]:
    if not isinstance(url, str) or not url.strip():
        return ()
    try:
        host = (urlsplit(url.strip()).hostname or "").lower()
    except ValueError:
        return ()
    labels = host.split(".")[:-1]  # the last label is the top-level domain
    return tuple(x for x in labels if len(x) >= 3 and x not in _HOST_NOISE)


def _is_host(words: Sequence[str], host: tuple[str, ...]) -> bool:
    """Do ``words`` spell the URL's host name or its initials?"""
    folded = [w.casefold() for w in words]
    squash = "".join(folded)
    bare = "".join(folded[1:]) if folded[0] == "the" and len(folded) > 1 else squash
    acronym = "".join(w[0] for w, f in zip(words, folded) if f not in CONNECTORS)
    for label in host:  # moderntokyotimes.com ↔ "Modern Tokyo Times", wrp.org.uk ↔ "Workers Revolutionary Party"
        if label in (squash, bare) or (len(acronym) >= 2 and label == acronym.casefold()):
            return True
        if len(bare) >= 5 and len(label) >= 5 and (bare in label or label in bare):
            return True
    return False


def _is_outlet(seg: str, pipe: bool, host: tuple[str, ...]) -> bool:
    """Is ``seg`` (the text after the last separator) the outlet or a section, not headline?"""
    words = _WORDS.findall(seg)
    if not words or len(words) > 6:
        return False
    folded = [w.casefold() for w in words]
    if _is_host(words, host) or _DOMAIN.search(seg):
        return True
    if not all(w[0].isupper() or w[0].isdigit() or f in CONNECTORS for w, f in zip(words, folded)):
        return False  # "… - last chance to see", "… - minister says": headline words, kept
    if folded[-1] in OUTLET_LAST or OUTLET_ANY.intersection(folded) or " ".join(folded) in SECTIONS:
        return True
    return pipe and len(words) <= 4  # "| Countercurrents": a pipe sets off the site's name


# 1.3.8 (B): an outlet's name may be followed by its tagline ("… Despite Iran Unrest - Trak.in - Indian Business of
# Tech, Mobile & Startups"). An earlier segment is the outlet only when it is a domain on its own ("Trak.in") or the
# URL's host name: the capitals-and-outlet-word test of the last segment is not used there, because a segment in the
# middle of a title is more often headline ("… - Unions Vow To Continue - …").
_DOMAIN_SEG = re.compile(r"(?:www\.)?[^\W_][\w-]*(?:\.[\w-]+)*\.(?:com|org|net|co|in|uk|au|ca|ng|pk|info|io|news)",
                         re.I)  # fmt: skip


def _is_outlet_name(seg: str, host: tuple[str, ...]) -> bool:
    """Is ``seg`` (a segment before the last) the outlet's own name: a domain, or the URL's host name (1.3.8)?"""
    words = _WORDS.findall(seg)
    if not words or len(words) > 6:
        return False
    return _DOMAIN_SEG.fullmatch(seg.strip()) is not None or _is_host(words, host)


def _headline(title: str, host: tuple[str, ...]) -> str:
    t = " ".join(title.split())
    for _ in range(3):
        m = _WIRE_HYPHEN.match(t) or _WIRE_COLON.match(t)
        if not m:
            break
        t = t[m.end():]
    for _ in range(3):
        seps = list(_TAIL.finditer(t))
        if not seps:
            break
        last = seps[-1]
        head, seg = t[: last.start()], t[last.end():]
        n_head = len(_WORDS.findall(head))
        if n_head < 3 or len(_WORDS.findall(seg)) >= n_head or not _is_outlet(seg, "|" in last.group(0), host):
            break
        t = head.rstrip()
    # 1.3.8 (B): an earlier segment that is the outlet's own name goes, with everything after it (its tagline), on
    # the same terms: what stays keeps at least three words and is longer than what goes
    seps = list(_TAIL.finditer(t))
    for k, sep in enumerate(seps[:-1]):  # the last segment was judged above
        head, seg, rest = t[: sep.start()], t[sep.end() : seps[k + 1].start()], t[sep.end():]
        n_head = len(_WORDS.findall(head))
        if n_head >= 3 and len(_WORDS.findall(rest)) < n_head and _is_outlet_name(seg, host):
            return head.rstrip()
    return t


@lru_cache(maxsize=32768)
def _headline_cached(title: str, host: tuple[str, ...]) -> str:
    return _headline(title, host)


def headline(title: str | None, url: str | None = None) -> str:
    """The headline of a feed title (B, 1.3.4): a trailing outlet or section segment ("… – Modern
    Tokyo Times", "… - National", "… | News, Sports, Jobs") and a leading wire tag ("Analysis-",
    "EXCLUSIVE-", "UPDATE 2-") dropped. ``url`` helps: a segment that is the URL's host name
    (moderntokyotimes.com) or its initials (wrp.org.uk) is the outlet. A segment is dropped only
    when it is shorter than what stays and that keeps at least three words, so a headline is
    never cut to a stub. Since 1.3.8 an earlier segment that is the outlet's own name (a domain
    such as "Trak.in", or the URL's host name) goes with everything after it, on the same terms:
    "… Despite Iran Unrest - Trak.in - Indian Business of Tech, Mobile & Startups"."""
    if not isinstance(title, str):
        return ""
    return _headline_cached(title, _host_labels(url))


# --- the country vocabulary -------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Term:
    code: str | None  # a country, a region id (kind "region"), or None: an excluded phrase ("South China Sea")
    kind: str  # name | adjective | capital | body | region | exclude
    exact_case: bool  # "US" only in capitals


@lru_cache(maxsize=1)
def _terms_file() -> dict:
    return json.loads((DATA / "country_terms.json").read_text(encoding="utf-8"))


def _exact_case(v: str) -> bool:
    letters = v.replace(".", "")
    return letters.isupper() and len(letters) <= 5


@lru_cache(maxsize=1)
def _vocabulary() -> tuple[dict[tuple[str, ...], tuple[_Term, ...]], int]:
    raw = _terms_file()
    vocab: dict[tuple[str, ...], list[_Term]] = {}

    def add(phrase: str, term: _Term) -> None:
        key = tuple(n for _, n in tokens(phrase))
        if not key or (len(key) == 1 and key[0] in AMBIGUOUS):
            return
        vocab.setdefault(key, [])
        if term not in vocab[key]:
            vocab[key].append(term)

    try:
        import pycountry

        for c in pycountry.countries:
            for attr in ("name", "common_name", "official_name"):
                v = getattr(c, attr, None)
                if v and "," not in v and "(" not in v:
                    add(v, _Term(c.alpha_3, "name", False))
    except Exception:  # pragma: no cover - pycountry is a dependency of jobs.codes
        pass
    # 1.3.6 (A): a body that stands for one country ("IRGC", "FBI", "Pentagon") names it like an alias
    for code, spec in raw["countries"].items():
        kinds = (("name", "aliases"), ("adjective", "adjectives"), ("capital", "capitals"), ("body", "bodies"))
        for kind, key in kinds:
            for v in spec.get(key, ()):
                add(v, _Term(code, kind, _exact_case(v)))
    for v in raw["exclude"]:
        add(v, _Term(None, "exclude", False))
    # 1.3.6 (A): regions ("Europe", "the Middle East", "the Gulf") are matched in the same pass
    for region in raw.get("regions", ()):
        for v in region["names"]:
            add(v, _Term(region["id"], "region", _exact_case(v)))
    longest = max((len(k) for k in vocab), default=1)
    return {k: tuple(v) for k, v in vocab.items()}, longest


@lru_cache(maxsize=1)
def region_members() -> dict[str, frozenset[str]]:
    """Region id → its member countries (empty for a continent: no restriction), ``country_terms.json``."""
    return {r["id"]: frozenset(r["countries"]) for r in _terms_file().get("regions", ())}


@dataclass(frozen=True, slots=True)
class Mention:
    code: str
    start: int  # token index
    end: int  # one past the last token
    kind: str
    possessive: bool = False  # "India's", "Philippines'" (1.3.4)


@dataclass(frozen=True, slots=True)
class TitleFacts:
    words: tuple[str, ...]  # normalised tokens
    mentions: tuple[Mention, ...]
    regions: tuple[Mention, ...] = ()  # 1.3.6: regions named, ``code`` is the region id
    hyphens: frozenset[int] = frozenset()  # 1.3.7: token i was joined to token i + 1 by a hyphen ("Israel-Hamas")

    @property
    def countries(self) -> frozenset[str]:
        return frozenset(m.code for m in self.mentions)


@lru_cache(maxsize=32768)
def title_facts(title: str) -> TitleFacts:
    text = title or ""
    toks = _token_matches(text)
    words = tuple(n for _, n, _ in toks)
    vocab, longest = _vocabulary()
    mentions: list[Mention] = []
    regions: list[Mention] = []
    i = 0
    while i < len(toks):
        hit = None
        for n in range(min(longest, len(toks) - i), 0, -1):
            terms = vocab.get(words[i : i + n])
            if not terms:
                continue
            raw = " ".join(r for r, _, _ in toks[i : i + n]).replace(".", "")
            # 1.3.6: a possessive keeps an all-capital alias: "FBI's", "UAE's"
            raw = raw[:-2] if raw.endswith(("'s", "’s")) else raw
            ok = [t for t in terms if not t.exact_case or raw.isupper()]
            if ok:
                hit = (n, ok[0])
                break
        if hit is None:
            i += 1
            continue
        n, term = hit
        if term.kind == "region":
            regions.append(Mention(term.code, i, i + n, term.kind))
        elif term.code is not None:
            last_raw, _, end = toks[i + n - 1]
            possessive = last_raw.casefold().endswith(("'s", "’s")) or text[end : end + 1] in ("'", "’")
            mentions.append(Mention(term.code, i, i + n, term.kind, possessive))
        i += n
    # 1.3.7: tokens split at a hyphen (the text keeps its length when hyphens become spaces)
    hyphens = frozenset(
        k for k, (_, _, end) in enumerate(toks[:-1])
        if text[end : end + 1] == "-" and text[end + 1 : end + 2].isalnum()
    )
    return TitleFacts(words, tuple(mentions), tuple(regions), hyphens)


# A: the first place GDELT located stands for the article only when the article is about few places.
FIRST_PLACE_MAX_COUNTRIES = 3

# 1.3.8 (A): two more kinds of headline have no first place. An advice or opinion piece addressed to the reader ("AI
# Agents Are Accelerating Cyberattacks. Is Your Defense Ready?", GDELT: NLD) is about no place. A global tech or
# cloud company works everywhere, so the first place GDELT finds in its story is not what the story is about
# ("Microsoft declares "Code Red" after historic 24-hour cloud outage", GDELT: JPN, USA, AUS). "You" counts only in a
# question ("are you", "do you" …): a quote is no address to the reader, and "You cannot blackmail govt: …" has none
# of these phrases. A headline that names a country is unchanged ("AWS outage hits Japanese retailers").
READER_ADDRESS: tuple[tuple[str, ...], ...] = tuple(tuple(t.split()) for t in (
    "your", "yours", "yourself", "yourselves", "how to", "what you need to know", "are you", "do you", "should you",
    "can you",
))  # fmt: skip
# The company's name in capitals ("Apple", not "apple growers" in a sentence-case headline).
GLOBAL_COMPANIES = frozenset({
    "microsoft", "google", "alphabet", "amazon", "aws", "apple", "meta", "facebook", "cloudflare", "crowdstrike",
    "oracle", "ibm", "openai", "salesforce",
})  # fmt: skip
# The same word right before one of these is no company: "Amazon rainforest", "Apple growers", "Meta-analysis";
# and "the Amazon" is the river or the forest, "the Big Apple" New York.
NOT_COMPANY_AFTER: Mapping[str, frozenset[str]] = {
    "amazon": frozenset({
        "rainforest", "rainforests", "river", "basin", "forest", "forests", "jungle", "region", "delta", "tribe",
        "tribes", "deforestation", "fire", "fires", "wildfire", "wildfires", "drought", "biome",
    }),
    "apple": frozenset({
        "orchard", "orchards", "grower", "growers", "farmer", "farmers", "farm", "farms", "crop", "crops", "harvest",
        "harvests", "cider", "juice", "tree", "trees", "orchardists",
    }),
    "meta": frozenset({"analysis", "analyses"}),
}  # fmt: skip
NOT_COMPANY_BEFORE = frozenset({"the", "big"})


@lru_cache(maxsize=16384)
def no_first_place(title: str) -> bool:
    """1.3.8 (A): the headline addresses the reader, or is about a global tech or cloud company (Microsoft, Google,
    Amazon / AWS, Apple, Meta, Cloudflare, CrowdStrike, Oracle, IBM, OpenAI, Salesforce …), so GDELT's first
    place does not stand in for what it is about."""
    toks = _token_matches(title or "")
    w = [n for _, n, _ in toks]
    if _has_phrase(w, READER_ADDRESS):
        return True
    for i, (raw, n, _) in enumerate(toks):
        if n not in GLOBAL_COMPANIES or not raw[:1].isupper():
            continue
        if (i + 1 < len(w) and w[i + 1] in NOT_COMPANY_AFTER.get(n, ())) or (i > 0 and w[i - 1] in NOT_COMPANY_BEFORE):
            continue
        return True
    return False


def central_countries(title: str, tag_countries: Iterable[str], countries: Sequence[str],
                      first_place_max: int = FIRST_PLACE_MAX_COUNTRIES) -> dict[str, str]:  # fmt: skip
    """Country → why it is central: ``title`` (named in the headline or its tag) or ``first_place``.

    ``title`` is the headline (:func:`headline`). Since 1.3.4 (A) the first place GDELT located
    (``countries[0]``) counts only when neither the headline nor the tag names any country and
    GDELT located at most ``first_place_max`` countries: in "Two Italians Killed in Kuwait; Iran
    Claims …" Germany, located first among ten countries, is a passing mention. Since 1.3.6 (A) a
    headline that names a region has no first place either: "VW's Showdown With Labor Unions In Europe"
    is about Europe, not China, which GDELT located first; a body that stands for a country ("IRGC",
    "FBI") names that country, so the first place does not apply there either. Since 1.3.8 (A) nor
    does an advice piece addressed to the reader ("Is Your Defense Ready?") or a global tech or cloud
    company's story ("Microsoft declares "Code Red" …"): :func:`no_first_place`."""
    facts = title_facts(title)
    out: dict[str, str] = {}
    for c in [*sorted(facts.countries), *tag_countries]:
        out.setdefault(c, "title")
    if (not out and countries and len(set(countries)) <= first_place_max and not facts.regions
            and not no_first_place(title)):
        out[countries[0]] = "first_place"
    return out


# --- sanctions: is the country the target? ----------------------------------------------------


@lru_cache(maxsize=32)
def _by_first(phrases: tuple[tuple[str, ...], ...]) -> dict[str, tuple[tuple[str, ...], ...]]:
    """Phrases by their first word, longest first (so a scan looks up one word per token)."""
    out: dict[str, list[tuple[str, ...]]] = {}
    for p in phrases:
        out.setdefault(p[0], []).append(p)
    return {k: tuple(sorted(v, key=len, reverse=True)) for k, v in out.items()}


def _term_spans(words: Sequence[str]) -> list[tuple[int, int]]:
    spans, i, index = [], 0, _by_first(SANCTION_TERMS)
    while i < len(words):
        best = next((len(t) for t in index.get(words[i], ()) if tuple(words[i : i + len(t)]) == t), 0)
        if best:
            spans.append((i, i + best))
            i += best
        else:
            i += 1
    return spans


@lru_cache(maxsize=8192)
def sanction_targets(title: str, window: int = 5) -> frozenset[str]:
    """Countries a sanctions headline is directed **at** (not merely mentioned in it).

    * ``<term> [on|against …] <country>``: "sanctions on Chinese chipmakers", "export curbs
      on China"; a verb-form term may take the country directly ("US sanctions Chinese firms").
    * ``<country> … to <term>`` with a placing verb (add, put, place, move) before the country
      or between it and "to", or with the term straight after "to" (articles and the
      imposer's name aside): "adds Chinese circuit board makers to export blacklist", "China
      added to US entity list"; never an infinitive ("China plans to tighten export controls").
    * ``<country> hit with / faces / protests … <term>``: "China hit with EU sanctions",
      "Beijing protests new US sanctions"; a country between such a word and the term is the
      imposer, not the target.
    * ``<country> [x] <term>``: "Iran oil sanctions", "North Korea sanctions evasion".
    * ``<country> sanctioned / blacklisted``.
    * (1.3.4) ``to|will|… <base-form term> <country>``: "China to blacklist US defence firms".

    A country followed by an imposing verb ("US imposes", "Washington adds") or preceded by
    "under" / "by" is the actor, and so is every country joined to it by "and", "or" or a
    comma ("The Netherlands and China plan …"), and (1.3.4) a country in the possessive up to
    three words before an export measure ("India's Export Restriction on Drugs"). Windows are
    ``window`` tokens and never cross ``; : | ?``. ``title`` is the headline (:func:`headline`).
    """
    facts = title_facts(title)
    w, ms = facts.words, facts.mentions
    if not ms:
        return frozenset()
    terms = _term_spans(w)
    if not terms:
        return frozenset()
    in_term = {i for s, e in terms for i in range(s, e)}

    def clean(a: int, b: int) -> bool:
        return not any(x in BREAKS for x in w[a:b])

    # Lists of countries ("The Netherlands and China", "US, UK and Canada"): first[k] is the
    # first country of k's list. A verb after the last one is the whole list's.
    first = list(range(len(ms)))
    for k in range(1, len(ms)):
        between = w[ms[k - 1].end : ms[k].start]
        if between and all(x in JOINS for x in between):
            first[k] = first[k - 1]
    actors: set[int] = set()
    for k, m in enumerate(ms):
        if m.start > 0 and w[m.start - 1] in ACTOR_BEFORE:
            actors.add(k)
        # F (1.3.4): "India's export restriction", "China's new export controls": the possessor
        # imposes the export measure (a target after it still counts: "… on Japan").
        if m.possessive:
            nxt = next(((s, e) for s, e in terms if s >= m.end), None)
            if nxt is not None and nxt[0] - m.end <= 3 and w[nxt[0]] == "export" and clean(m.end, nxt[0]) and not any(
                    x in TARGET_PREPOSITIONS for x in w[m.end : nxt[0]]):
                actors.add(k)
        head = ms[first[k]]
        if head.start > 0 and w[head.start - 1] in NOT_SUBJECT:
            continue
        after = w[m.end : m.end + 2]
        verb = next((i for i, x in enumerate(after) if x in ACTOR_VERBS), None)
        # "China added to …", "Chinese firms added to …": put on the list, not putting
        nxt_word = w[m.end + verb + 1] if verb is not None and m.end + verb + 1 < len(w) else ""
        placed = verb is not None and after[verb] in PLACED and nxt_word in ("to", "onto")
        acts = verb is not None and not placed and not any(x in PASSIVE or x in RECEIVING for x in after[:1])
        if m.end < len(w) and w[m.end] in SANCTION_VERBS and any(m.end < o.start <= m.end + 3 for o in ms):
            acts = True
        if acts:
            actors.update(j for j in range(first[k], k + 1))
    targets: set[int] = set()
    for k, m in enumerate(ms):
        # <country> hit with / faces / protests ... <term>
        for r in range(m.end, min(len(w), m.end + 4)):
            if w[r] in BREAKS:
                break
            if w[r] in RECEIVING or w[r] in PASSIVE:
                if w[r] in PASSIVE and r - m.end <= 3:
                    targets.add(k)
                    break
                t_end = next((s for s, _ in terms if r < s <= r + window), None)
                if t_end is not None and clean(r, t_end):
                    targets.add(k)
                    actors.update(j for j, o in enumerate(ms) if r < o.start < t_end and j != k)
                    break
        # <country> [x [y]] <term> (not "China to blacklist …", an infinitive: China acts)
        nxt = next(((s, e) for s, e in terms if s >= m.end), None)
        if nxt is not None and nxt[0] - m.end <= 2 and clean(m.end, nxt[0]):
            filler = w[m.end : nxt[0]]
            if not any((x in ACTOR_VERBS and x not in in_term) or x in ("to", "onto") for x in filler):
                targets.add(k)
        # <country> ... to <term>, with a placing verb ("adds Chinese firms to entity list")
        for r in range(m.end, min(len(w), m.end + window + 1)):
            if w[r] in BREAKS:
                break
            if w[r] not in ("to", "onto"):
                continue
            s = next((s for s, _ in terms if r < s <= r + 3), None)
            if s is None:
                continue
            lead = range(max(0, m.start - (window - 1)), m.start)
            placed = any(w[j] in PLACING_VERBS and clean(j, m.start) for j in lead) or (
                r > m.end and w[r - 1] in PLACED)
            owners = [j for j, o in enumerate(ms) if r < o.start < s]
            in_owner = {i for j in owners for i in range(ms[j].start, ms[j].end)}
            straight = all(w[i] in DETERMINERS or i in in_owner for i in range(r + 1, s)) and not (
                s == r + 1 and w[s] in INFINITIVE_TERMS)
            if placed or straight:
                targets.add(k)
                actors.update(owners)
            break
    # <term> [on|against ...] <country> [and <country>]
    for s, e in terms:
        verb = w[e - 1] in SANCTION_VERBS
        bare = e - s == 1 and w[s] in INFINITIVE_TERMS and s > 0 and w[s - 1] in TO_OR_MODAL
        prep = False
        for r in range(e, min(len(w), e + window + 1)):
            if w[r] in BREAKS:
                break
            if w[r] in TARGET_PREPOSITIONS:
                prep = True
            hit = next((k for k, m in enumerate(ms) if m.start == r), None)
            if hit is None:
                continue
            if prep or (verb and r - e <= 2) or (bare and r == e):
                targets.add(hit)
                # "on China and Russia"
                j = ms[hit].end
                while j < len(w) and w[j] in JOINS:
                    nxt_m = next((k for k, m in enumerate(ms) if m.start == j + 1), None)
                    if nxt_m is None:
                        break
                    targets.add(nxt_m)
                    j = ms[nxt_m].end
            break
    return frozenset(ms[k].code for k in targets - actors)


# --- cyber: national scale, or the supplier's own sector -----------------------------------


def _has_phrase(words: Sequence[str], phrases: tuple[tuple[str, ...], ...]) -> bool:
    index = _by_first(phrases)
    return any(tuple(words[i : i + len(p)]) == p for i, w in enumerate(words) for p in index.get(w, ()))


@lru_cache(maxsize=8192)
def national_scale(title: str) -> bool:
    """A cyber headline about government, critical infrastructure or a nationwide outage, and
    not a crime bust (1.3.4: arrested, busted, raid, rescue …)."""
    words = title_facts(title).words
    return _has_phrase(words, NATIONAL_SCALE) and CRIME_BUST.isdisjoint(words)


def sector_cues(products: Iterable[str], keywords: Iterable[str], notes: str | None) -> frozenset[str]:
    """Stemmed content words naming what an entity makes: its products / commodities, the HS
    keywords of its codes and its notes, minus generic words (``GENERIC_WORDS``)."""
    out: set[str] = set()
    for text in [*products, *keywords, notes or ""]:
        for _, n in tokens(text):
            if len(n) >= 4 and n.isalpha() and n not in GENERIC_WORDS:
                out.add(stem(n))
    return frozenset(out)


def sector_hit(title: str, cues: frozenset[str]) -> bool:
    """A word of the entity's sector in the headline, except right after a crime word (1.3.4:
    "Delhi Police bust … delivery fraud module" names no power module)."""
    if not cues:
        return False
    w = title_facts(title).words
    return any(stem(x) in cues and not (i > 0 and w[i - 1] in CRIME_WORDS) for i, x in enumerate(w))


def tag_countries(entities: Mapping | None) -> list[str]:
    if not isinstance(entities, Mapping):
        return []
    v = entities.get("countries")
    return [c for c in v if isinstance(c, str)] if isinstance(v, list) else []


def _contains(words: Sequence[str], part: Sequence[str]) -> bool:
    n = len(part)
    return n > 0 and any(tuple(words[i : i + n]) == tuple(part) for i in range(len(words) - n + 1))


def headline_tag_countries(title: str, head: str, entities: Mapping | None) -> list[str]:
    """The tag's countries without those it found only in the outlet's name (B, 1.3.4): the tagger
    reads the whole title, so "… - The Japan Times" may give it the place "Japan". A country stays
    when one of its places is in the headline, or when its place text is not found in the title."""
    countries = tag_countries(entities)
    if not countries or head == title:
        return countries
    places = entities.get("places") if isinstance(entities, Mapping) else None
    head_words, title_words = title_facts(head).words, title_facts(title).words
    kept: set[str] = set()
    outlet_only: set[str] = set()
    for p in places if isinstance(places, list) else ():
        if not isinstance(p, Mapping) or not isinstance(p.get("country"), str) or not isinstance(p.get("text"), str):
            continue
        part = [n for _, n in tokens(p["text"])]
        if not _contains(head_words, part) and _contains(title_words, part):
            outlet_only.add(p["country"])
        else:
            kept.add(p["country"])
    return [c for c in countries if c in kept or c not in outlet_only]


# --- C: a cue word of the item's category (engine 1.3.4) ---------------------------------------
# The tag of a bare title is often wrong (an election poll, a court judgment or a politician's
# remarks tagged conflict; "Japan services producer prices jump" tagged trade policy), so a news
# item matched on a country alone counts only when its headline has a word of its tag's category.
# The lists follow the tagger's own label descriptions (jobs/analyse/tagging.py EVENT_TYPES);
# sanctions and cyber have their own checks (sanction_targets, national_scale / sector_hit).


def _phrases(text: str) -> tuple[tuple[str, ...], ...]:
    return tuple(tuple(p.split()) for p in text.strip().split(","))


CATEGORY_CUES: Mapping[str, tuple[tuple[str, ...], ...]] = {
    # "war, military strikes, armed attacks, terrorism or fighting"
    "conflict": _phrases("""
        war, wars, warfare, wartime, warship, warships, warplane, warplanes, military, militaries, militant,
        militants, militia, militias, army, armies, armed, troops, troop, soldier, soldiers, navy, naval, marines,
        airstrike, airstrikes, air strike, air strikes, air raid, air raids, attack, attacks, attacked, attacking,
        attacker, attackers, assault, assaults, terror, terrorism, terrorist, terrorists, fighting, fighters,
        killed, kill, kills, killing, killings, missile, missiles, drone, drones, rocket, rockets, shelling,
        shelled, artillery, bomb, bombs, bombing, bombings, bombed, ambush, ambushes, ambushed, gunfire, gunmen,
        gunman, insurgent, insurgents, insurgency, rebel, rebels, clash, clashes, clashed, ceasefire, truce,
        invasion, invade, invades, invaded, hostilities, hostage, hostages, coup, junta, combat, frontline,
        front line, conflict, conflicts, jets, fighter jets, live fire, drills, coast guard, security forces,
        spy, spies, spying, espionage, border dispute, territorial dispute, maritime dispute, disputed islands,
        disputed waters, contested waters"""),
    # "demonstrations, riots or civil unrest"
    "protest": _phrases("""
        protest, protests, protester, protesters, protestor, protestors, protesting, protested, demonstration,
        demonstrations, demonstrators, rally, rallies, riot, riots, rioting, rioters, unrest, uprising, curfew,
        crackdown, tear gas, sit in"""),
    # "tariffs, trade deals, import or export bans and quotas". 1.3.5: bans, restrictions and curbs
    # ("… US Bill Restricting China's Access to Chipmaking Tools"). "Deal(s)" and "duties" alone stay out.
    "trade_policy": _phrases("""
        tariff, tariffs, export, exports, exported, exporting, exporter, exporters, import, imports, imported,
        importing, importer, importers, quota, quotas, trade, controls, dumping, customs, levy, levies, subsidy,
        subsidies, subsidised, subsidized, protectionism, protectionist, wto, import duty, import duties,
        export duty, export duties, customs duty, customs duties, embargo, embargoes, ban, bans, banned, banning,
        restrict, restricts, restricted, restricting, restriction, restrictions, curb, curbs, curbed, curbing"""),
    # "port closures, congestion, canal or strait blockages, attacks on vessels, freight delays"
    # (1.3.5: blockades and blockages)
    "port_shipping_disruption": _phrases("""
        port, ports, shipping, ship, ships, shipment, shipments, shipper, shippers, vessel, vessels, cargo,
        freight, container, containers, canal, canals, strait, straits, maritime, tanker, tankers, terminal,
        terminals, harbour, harbor, harbours, harbors, dock, docks, dockworkers, dockers, seafarers, sea lane,
        sea lanes, shipping lane, shipping lanes, congestion, ferry, ferries, boxship, blockade, blockades,
        blockaded, blockage, blockages"""),
    # "earthquakes, storms, floods, wildfires, volcanoes, droughts"
    "natural_hazard": _phrases("""
        earthquake, earthquakes, quake, quakes, tremor, tremors, aftershock, aftershocks, storm, storms,
        cyclone, cyclones, typhoon, typhoons, hurricane, hurricanes, tornado, tornadoes, flood, floods, flooding,
        flooded, floodwaters, flash flood, wildfire, wildfires, bushfire, bushfires, forest fire, forest fires,
        volcano, volcanoes, volcanic, eruption, eruptions, erupts, erupted, drought, droughts, landslide,
        landslides, mudslide, mudslides, tsunami, tsunamis, heatwave, heatwaves, heat wave, monsoon, blizzard,
        snowstorm, heavy rain, heavy rains, downpour, downpours, rainstorm, hailstorm, sandstorm, deluge"""),
    # "strikes, walkouts or industrial action by workers or unions"
    "labour_action": _phrases("""
        strike, strikes, striking, strikers, walkout, walkouts, walk out, walks out, union, unions, unionised,
        unionized, unionise, unionize, trade union, workers, industrial action, work to rule, stoppage,
        stoppages, lockout, lockouts, picket, pickets, picketing, go slow, pay dispute, wage dispute,
        labour dispute, labor dispute, industrial dispute, pay talks, wage talks, collective bargaining,
        collective agreement"""),
    # "currency crises, defaults, bank failures, market crashes or capital controls"
    "financial_stress": _phrases("""
        crisis, crises, default, defaults, defaulted, defaulting, collapse, collapses, collapsed, collapsing,
        crash, crashes, crashed, bank failure, bank failures, bank run, bankrupt, bankruptcy, bankruptcies,
        insolvency, insolvent, capital controls, devaluation, devalue, devalues, devalued, bailout, bailouts,
        hyperinflation, meltdown, contagion, debt restructuring"""),
}
# Phrases that hold a cue word but are not the category ("price war", "conflict of interest").
NOT_CUES: Mapping[str, tuple[tuple[str, ...], ...]] = {
    "conflict": _phrases("""
        price war, price wars, trade war, trade wars, tariff war, tariff wars, bidding war, culture war,
        culture wars, war of words, war chest, star wars, heart attack, heart attacks, panic attack,
        conflict of interest, conflicts of interest"""),
}
# Labour: a "strike" next to one of these is a military strike ("missile strike", "drone strikes"),
# and right after "mass" or "massive" it is labour only with another labour word in the headline
# ("Russia 'preparing new mass strike soon': Zelenskiy" is no walkout; "mass strike by rail workers" is).
STRIKE_WORDS = frozenset({"strike", "strikes", "striking"})
AMBIGUOUS_STRIKE = frozenset({"mass", "massive"})
MILITARY_WORDS = frozenset({
    "missile", "missiles", "drone", "drones", "air", "airstrike", "military", "rocket", "rockets", "artillery",
    "nuclear", "retaliatory", "preemptive", "emptive", "precision", "cruise", "ballistic", "army", "navy",
    "naval", "troops", "bomb", "bombs", "bomber", "bombers",
})  # fmt: skip


def _spans(words: Sequence[str], phrases: tuple[tuple[str, ...], ...]) -> list[tuple[int, int]]:
    index = _by_first(phrases)
    out = []
    for i, w in enumerate(words):
        for p in index.get(w, ()):
            if tuple(words[i : i + len(p)]) == p:
                out.append((i, i + len(p)))
    return out


def _cue_spans(words: Sequence[str], tag_type: str) -> list[tuple[int, int]]:
    """The cue words of ``tag_type`` in ``words``, without those inside a NOT_CUES phrase."""
    blocked = {i for s, e in _spans(words, NOT_CUES.get(tag_type, ())) for i in range(s, e)}
    return [(s, e) for s, e in _spans(words, CATEGORY_CUES[tag_type]) if not blocked.intersection(range(s, e))]


@lru_cache(maxsize=16384)
def category_cue(title: str, tag_type: str) -> bool:
    """Does the headline carry a cue word of the tag's category? True for a tag type with no cue
    list (sanctions, cyber and other have their own checks)."""
    if tag_type not in CATEGORY_CUES:
        return True
    return _has_cue(title_facts(title).words, tag_type)


def _has_cue(w: Sequence[str], tag_type: str) -> bool:
    """A cue word of ``tag_type`` (a category with a cue list) in the words ``w``."""
    hits = _cue_spans(w, tag_type)
    if tag_type != "labour_action":
        return bool(hits)
    others = [s for s, e in hits if not (e - s == 1 and w[s] in STRIKE_WORDS)]
    for s, e in hits:
        if e - s == 1 and w[s] in STRIKE_WORDS:
            if MILITARY_WORDS.intersection(w[max(0, s - 2) : s + 3]):
                continue  # "missile strike", "drone strikes on Kyiv": not labour
            if s > 0 and w[s - 1] in AMBIGUOUS_STRIKE and not others:
                continue  # "new mass strike soon": labour only with a second labour word
        return True
    return False


# --- C (1.3.8): two stories in one headline ------------------------------------------------------
# Indian outlets often join two stories with ";": "Bangladesh deploys troops amid Hasina return unrest; Malaysian PM
# delays visit" is unrest in Bangladesh and a postponed visit in Malaysia. For a category with cue words, a country
# the headline names does not count when no ";" clause that names it has a cue word of the category, and another
# clause has one and names a different country. Countries the headline does not name (the tag's, the first place)
# are unaffected, and a cue clause that names no country leaves the rule off: in "Floods hit Kelantan; Malaysia
# evacuates 10,000" the flood may be Malaysia's. For conflict a word of armed force in action (ARMED, rule I) marks
# the conflict's clause too, as I reads it: in "Two Italians Killed in Kuwait; Iran Claims Hormuz Mine Strikes" the
# mine strikes are Iran's ("strikes" is a labour cue, not a conflict one).


@lru_cache(maxsize=16384)
def other_story_countries(title: str, tag_type: str) -> frozenset[str]:
    """Countries the headline names only in a ";" clause without a cue word of ``tag_type`` (for conflict, nor a
    word of armed force), while another clause has one and names a different country (C, 1.3.8). Empty for a
    category without cue words (sanctions, cyber)."""
    if tag_type not in CATEGORY_CUES:
        return frozenset()
    facts = title_facts(title)
    w = facts.words
    if ";" not in w or not facts.mentions:
        return frozenset()
    bounds, start = [], 0
    for i, x in enumerate([*w, ";"]):
        if x == ";":
            bounds.append((start, i))
            start = i + 1

    def cued(c: Sequence[str]) -> bool:
        return _has_cue(c, tag_type) or (tag_type == "conflict" and _has_phrase(c, ARMED))

    clauses = [({m.code for m in facts.mentions if a <= m.start < b}, cued(w[a:b])) for a, b in bounds]
    if any(cue and not named for named, cue in clauses):
        return frozenset()  # a cue clause that names no country: the event may be anywhere the headline names
    in_cue_clause = {c for named, cue in clauses if cue for c in named}
    if not in_cue_clause:
        return frozenset()
    return frozenset(c for named, cue in clauses if not cue for c in named if c not in in_cue_clause)


# --- D: not a current event (engine 1.3.4) ------------------------------------------------------
# Anniversary and remembrance pieces ("26/11 Attacks: 18 Years Later, Remembering the Night …") and
# court-record listings ("M/S Reliance Chemotax Industries Ltd vs Union Of India on 26 November,
# 2026") are about past events, so they never count through a country match.
REMEMBRANCE = _phrases("""
    anniversary, anniversaries, remembers, remembering, remembered, remembrance, commemorates, commemorate,
    commemorated, commemorating, commemoration, commemorations, memorial, memorials, recalls horror,
    recalls horrors, recalls the horror, recalls the horrors, recalled the horror""")
# "Memorial Hospital hit by ransomware" is news about an institution.
MEMORIAL_NAMES = frozenset({
    "hospital", "hospitals", "medical", "health", "healthcare", "university", "college", "school", "stadium",
    "airport", "clinic", "institute", "foundation", "bank",
})  # fmt: skip
NUMBER_WORDS = frozenset(
    "two three four five six seven eight nine ten eleven twelve fifteen twenty thirty forty fifty hundred".split()
)
_MONTHS = "january|february|march|april|may|june|july|august|september|october|november|december"
_COURT_LISTING = re.compile(
    rf"\S.*\s(?:vs?\.?|versus)\s+\S.*\son\s+\d{{1,2}}\s+(?:{_MONTHS}),?\s+\d{{4}}\s*$", re.IGNORECASE
)
# 1.3.6 (D): a history piece is about a past era: a decade or a century before 1900 ("Buried in Sand
# Since the 1630s, a … Dutch Merchant Ship Has Just Reappeared After a Storm", "17th-century"), or one
# of these words. A comparison with the past is current news: "worst flood since the 1890s", "the
# highest since the 19th century" (a superlative or "record" earlier in the clause).
HISTORY = _phrases("""
    centuries old, centuries ago, archaeology, archaeological, archaeologist, archaeologists, archeology,
    archeological, archeologist, archeologists, prehistoric, medieval, bronze age, iron age, stone age""")
_PAST_DECADE = re.compile(r"1[0-8]\d0s")  # normalised tokens "1630s" … "1890s"
_ORDINAL = re.compile(r"(\d{1,2})(?:st|nd|rd|th)")
ORDINAL_WORDS = frozenset("""
    first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth
    fifteenth sixteenth seventeenth eighteenth nineteenth""".split())  # fmt: skip
CENTURY = frozenset({"century", "centuries"})
# "Centuries-old church damaged in quake": an old thing hit now is current news.
DAMAGE = frozenset({"damaged", "destroyed", "collapses", "collapsed", "burned", "burnt", "gutted", "razed", "flooded"})
COMPARISON = frozenset({
    "worst", "first", "record", "biggest", "largest", "highest", "lowest", "strongest", "heaviest", "deadliest",
    "hottest", "coldest", "wettest", "driest", "longest", "most", "least", "best",
})  # fmt: skip
# 1.3.7 (D): an old law, treaty, act or dispute that is invoked or revived now is current news: "US revives
# 18th-century law to impose tariffs on Chinese imports", "Centuries-old border dispute flares as Thai and
# Cambodian troops clash". The era must qualify one of OLD_RULES (at most two words on: "18th-century law",
# "centuries-old border dispute") in a clause with a word of REVIVED; a history piece about an old law
# ("Historians revisit 17th-century trade dispute") still names no current use.
OLD_RULES = frozenset({
    "law", "laws", "treaty", "treaties", "act", "acts", "statute", "statutes", "dispute", "disputes",
})  # fmt: skip
REVIVED = _phrases("""
    invoke, invokes, invoked, invoking, revive, revives, revived, reviving, resurrect, resurrects, resurrected,
    resurrecting, cite, cites, cited, citing, use, uses, using, under, apply, applies, applying, enforce, enforces,
    enforcing, turns to, turn to, taps, dusts off, flare, flares, flared, flaring, flare up, flares up, reignite,
    reignites, reignited, erupts, erupted, escalates, escalated, resurfaces, resurfaced""")


def _revived(w: Sequence[str], end: int) -> bool:
    """The era that ends at token ``end`` qualifies an old law, treaty, act or dispute that its clause invokes or
    revives now (D, 1.3.7)."""
    start = max((j + 1 for j in range(end) if w[j] in BREAKS), default=0)
    stop = next((j for j in range(end, len(w)) if w[j] in BREAKS), len(w))
    return any(w[k] in OLD_RULES for k in range(end, min(end + 3, stop))) and _has_phrase(w[start:stop], REVIVED)


# 1.3.8 (D): a war named by a year of the 1900s is history, like a decade before 1900: "Sheikh Hasina Recalls 1971
# War: Hails India's role in liberation". The year stands right before a war noun, at most two words on ("1971 war",
# "1999 Kargil war", "1971 Liberation War", "1965 India-Pakistan war"; no preposition or article between, so "1950
# killed in war" is a number), or after "war of", where any year before 2000 names the war ("War of 1812"). A
# comparison is current news as for a decade ("Worst clashes since the 1971 war erupt on the border"), and "World War
# II" names no year.
_WAR_YEAR = re.compile(r"19\d\d")
_WAR_OF_YEAR = re.compile(r"1\d\d\d")
NOT_WAR_NAME = frozenset({
    "in", "on", "at", "by", "of", "for", "from", "to", "into", "with", "after", "before", "during", "since", "over",
    "amid", "against", "the", "a", "an", "and", "or",
})  # fmt: skip


def _war_year(w: Sequence[str], i: int) -> bool:
    """Token ``i`` is a year that names a war (D, 1.3.8)."""
    if i >= 2 and w[i - 1] == "of" and w[i - 2] in WAR_NOUNS and _WAR_OF_YEAR.fullmatch(w[i]):
        return True
    if not _WAR_YEAR.fullmatch(w[i]):
        return False
    for k in range(i + 1, min(i + 4, len(w))):
        if w[k] in WAR_NOUNS:
            return True
        if not w[k].isalpha() or w[k] in NOT_WAR_NAME:
            return False
    return False


def _past_era(w: Sequence[str]) -> bool:
    """A decade or century before 1900 that is not a comparison (D, 1.3.6), nor (1.3.7) an old law or dispute
    invoked now; or (1.3.8) a year that names a war, not in a comparison."""
    for i, x in enumerate(w):
        decade = _PAST_DECADE.fullmatch(x) is not None
        m = _ORDINAL.fullmatch(x)
        century = i + 1 < len(w) and w[i + 1] in CENTURY and (
            (m is not None and 1 <= int(m.group(1)) <= 19) or x in ORDINAL_WORDS)
        war = x.isdigit() and _war_year(w, i)
        if not (decade or century or war):
            continue
        start = max((j + 1 for j in range(i) if w[j] in BREAKS), default=0)
        if COMPARISON.intersection(w[start:i]):
            continue
        if war or not _revived(w, i + (2 if century else 1)):
            return True
    return False


@lru_cache(maxsize=16384)
def not_current(title: str) -> bool:
    """An anniversary or remembrance piece, or a court-record listing (D). "Recalls ambassador",
    "recalls envoy" and product recalls are current news. Since 1.3.6 also a history piece: a decade
    or century before 1900 (not in a comparison: "worst flood since the 1890s" is news),
    "centuries-old" (not when it is damaged now), "centuries ago", archaeology, "prehistoric", "medieval",
    "Bronze Age" … Since 1.3.7 not an old law, treaty, act or dispute invoked or revived now ("US revives
    18th-century law …", "Centuries-old border dispute flares …"). Since 1.3.8 also a war named by a year
    before 2000 ("Recalls 1971 War", "War of 1812"; not in a comparison: "Worst clashes since the 1971 war")."""
    if _COURT_LISTING.search(title or ""):
        return True
    w = title_facts(title).words
    for s, e in _spans(w, HISTORY):
        old_thing = w[s] == "centuries" and w[e - 1] == "old"
        if not (old_thing and (DAMAGE.intersection(w) or _revived(w, e))):
            return True
    if _past_era(w):
        return True
    for s, e in _spans(w, REMEMBRANCE):
        if w[s] in ("memorial", "memorials") and e < len(w) and w[e] in MEMORIAL_NAMES:
            continue
        return True
    # "18 Years Later", "15 years on", "Ten years on"
    for i in range(1, len(w) - 1):
        if w[i] == "years" and w[i + 1] in ("later", "on") and (w[i - 1].isdigit() or w[i - 1] in NUMBER_WORDS):
            return True
    return False


# --- engine 1.3.6: is it a supply-chain event of its kind? ---------------------------------------
# The live check of 29 Nov found country matches with a cue word that were no event in that country:
# ASHA (community health) workers on strike, a naval officers' ceremony, a court case, a budget, a
# country affected at a distance by a war elsewhere, a cyber conference, a shipyard's business news.
# Each rule below applies to news matched on a country alone; port, chokepoint, radius, company and
# commodity matches are unchanged.


def _clauses(words: Sequence[str]) -> list[Sequence[str]]:
    """The headline's words split at the clause breaks (; : | ? ! — –)."""
    out, start = [], 0
    for i, x in enumerate(words):
        if x in BREAKS:
            out.append(words[start:i])
            start = i + 1
    out.append(words[start:])
    return [c for c in out if c]


# --- H: workers outside supply chains (engine 1.3.6) ------------------------------------------------
# A strike or protest by workers of schools, hospitals, community health (ASHA, anganwadi), teaching,
# the arts or the law is no supplier risk through a country match ("Bread and milk: Strike disrupts
# regular meals at nearly 1 in 3 schools", "Karnataka ASHA workers … continue indefinite strike"),
# unless the headline also names supply-chain work (transport, power, ports, factories, mines …: "School
# and rail workers strike") or the strike turns into unrest or a general strike.
# 1.3.7: the workers (OUTSIDE_WORKERS) and the places and services they work in (OUTSIDE_PLACES) are two
# lists. A labour item still reads both, because the school-meals strike names no workers; a protest item
# reads only the workers, in a clause with the protest or strike, because a place word is no protester
# ("Kenyan protesters storm parliament; schools closed"). The labour list is the 1.3.6 list.
OUTSIDE_WORKERS = _phrases("""
    schoolteachers, teacher, teachers, teaching staff, lecturers, professors, university staff, academic staff,
    school staff, school workers, doctor, doctors, junior doctors, resident doctors, nurse, nurses, nursing staff,
    midwives, medics, paramedics, ambulance workers, ambulance staff, ambulance crews, ambulance drivers,
    hospital staff, hospital workers, clinic staff, health workers, healthcare workers, health staff, asha workers,
    asha worker, anganwadi workers, anganwadi worker, anganwadi staff, anganwadi helpers, care workers,
    social workers, actors, screenwriters, writers, musicians, footballers, referees, journalists, lawyers,
    advocates""")
OUTSIDE_PLACES = _phrases("""
    school, schools, teaching, hospital, hospitals, nursing, ambulance, clinic, clinics, anganwadi""")
OUTSIDE_SUPPLY_CHAIN = OUTSIDE_WORKERS + OUTSIDE_PLACES
# What the protesters do: a word of protest or of a strike ("teachers protest", "doctors' strike").
PROTEST_ACTION = CATEGORY_CUES["protest"] + CATEGORY_CUES["labour_action"]
SUPPLY_CHAIN_WORK = _phrases("""
    rail, railway, railways, railroad, train, trains, metro, transport, transit, bus, buses, truck, trucks,
    truckers, trucking, lorry, lorries, haulage, port, ports, dock, docks, dockworkers, dockers, longshoremen,
    stevedores, seafarers, shipping, ship, ships, shipyard, airport, airports, airline, airlines, pilots, air traffic,
    cargo, freight, logistics, warehouse, warehouses, postal, courier, couriers, power, electricity, energy, grid,
    utility, utilities, oil, gas, refinery, refineries, pipeline, mine, mines, miners, mining, factory, factories,
    plant, plants, manufacturing, assembly, carmaker, carmakers, automaker, automakers, autoworkers, steel,
    steelworkers, chip, chips, semiconductor, textile, textiles, garment, garments, chemical, chemicals,
    metalworkers, engineering, industrial, customs, border""")
UNREST = _phrases("""
    general strike, bandh, riot, riots, rioting, curfew, unrest, tear gas, violence, violent, clashes""")
# 1.3.7: a broad strike or shutdown always counts, like unrest, whatever workers or places it names:
# "Nationwide strike shuts schools and offices across Nigeria". "National" only as "national strike" or
# "national shutdown" ("National Union of Teachers" is a union's name); a "school shutdown" or "hospital
# shutdowns" is that place closing (BROAD_NOT_AFTER), not a shutdown called as a protest.
BROAD_ACTION = _phrases("""
    nationwide, nation wide, countrywide, country wide, national strike, national strikes, national shutdown,
    general strikes, bandhs, shutdown, shutdowns""")
BROAD_NOT_AFTER = frozenset(p[0] for p in OUTSIDE_PLACES)


def _broad_action(w: Sequence[str]) -> bool:
    """A nationwide, countrywide, national or general strike, a bandh or a shutdown (H, 1.3.7)."""
    return any(
        not (w[s] in ("shutdown", "shutdowns") and s > 0 and w[s - 1] in BROAD_NOT_AFTER)
        for s, _ in _spans(w, BROAD_ACTION)
    )


@lru_cache(maxsize=16384)
def outside_supply_chain(title: str, tag_type: str = "labour_action") -> bool:
    """A strike or protest of workers outside supply chains (H, 1.3.6), for labour and protest news.

    Since 1.3.7 a ``protest`` item is judged by who protests: a clause that names such workers with a protest or
    strike word ("Teachers protest pay cuts", "… tells protesting ASHA workers"); a place alone ("schools
    closed") is no protester. A labour item still counts the places too ("Strike disrupts regular meals at nearly
    1 in 3 schools"). Either way supply-chain work, unrest or (1.3.7) a broad strike or shutdown
    ("nationwide", "countrywide", "national strike", "general strikes", bandh, "shutdown") makes it count."""
    w = title_facts(title).words
    if tag_type == "protest":
        named = any(_has_phrase(c, OUTSIDE_WORKERS) and _has_phrase(c, PROTEST_ACTION) for c in _clauses(w))
    else:
        named = _has_phrase(w, OUTSIDE_SUPPLY_CHAIN)
    return named and not _has_phrase(w, SUPPLY_CHAIN_WORK) and not _has_phrase(w, UNREST) and not _broad_action(w)


# --- I: fighting or an armed threat in or against the country (engine 1.3.6) -------------------------
# A conflict match needs fighting or armed force in action: a word of ARMED ("missile attack on …",
# "troops clash on the border", "armed men hijack …", "military patrols moving closer"). Without one,
# a conflict word is no armed event when the headline is a court case, a budget, a diplomatic or
# political statement, a ceremony (NOT_FIGHTING: "Retired Navy petty officer sentenced …", "Germany
# Increases Military Spending …", "India, EU push for Ukraine peace; condemn cross-border terrorism …")
# or a speech ("Naval officers must uphold public trust …: President Droupadi Murmu"); and when every
# conflict word is a war placed elsewhere ("Ukraine war India steps in", "How The Iran War Turned
# Russia Into India's And China's Biggest Oil Bet"), only the war's own countries count. A war placed
# in a region counts for its members ("Middle East war: 9 UAE residents' updates"); a continent
# restricts nothing.
ARMED = _phrases("""
    attack, attacks, attacked, attacking, attacker, attackers, assault, assaults, airstrike, airstrikes,
    air strike, air strikes, air raid, air raids, strike, strikes, struck, missile, missiles, drone, drones, rocket,
    rockets, shelling, shelled, artillery, bomb, bombs, bombing, bombings, bombed, blast, blasts, explosion,
    explosions, ambush, ambushes, ambushed, gunfire, gunmen, gunman, shooting, shootout, fired, firing, armed,
    militant, militants, militia, militias, insurgent, insurgents, insurgency, fighting, fighters, clash, clashes,
    clashed, killed, kill, kills, killing, killings, invasion, invade, invades, invaded, incursion, incursions,
    offensive, hostilities, hostage, hostages, hijack, hijacks, hijacked, hijacking, seize, seizes, seized,
    captured, coup, combat, frontline, front line, live fire, drills, exercises, war games, patrol, patrols,
    patrolling, deployed, deploys, deployment, mobilises, mobilizes, mobilised, mobilized, mobilisation,
    mobilization, intercepted, interception, shot down""")
NOT_FIGHTING = _phrases("""
    sentenced, sentencing, convicted, conviction, acquitted, acquittal, verdict, trial, court, courts, tribunal,
    jailed, jail, prison, imprisonment, indicted, indictment, chargesheet, pleads guilty, affidavit, affidavits,
    petition, lawsuit, bail,
    spending, spend, spends, budget, budgets, funding, funds, aid, allocation, procurement, contract, contracts,
    peace, talks, summit, diplomacy, diplomatic, diplomats, envoy, ambassador, foreign minister, formin,
    cooperation, partnership, dialogue, agreement, pact, treaty, condemn, condemns, condemned, criticism,
    criticise, criticises, criticize, criticizes, requested, request, requests, urges, push for, pushes for,
    calls for, statement,
    election, elections, election commission, polls, party, opposition,
    speech, addresses, uphold, upholds, tribute, felicitates, inaugurates, ceremony""")
# "<statement>: President Droupadi Murmu", "ForMin Neculaescu: <statement>": a short segment with one of
# these before or after a colon is who speaks.
SPEAKERS = frozenset({
    "president", "minister", "pm", "cm", "chief", "spokesperson", "spokesman", "spokeswoman", "official",
    "officials", "governor", "secretary", "formin", "eam", "envoy", "ambassador", "premier", "chancellor",
})  # fmt: skip
WAR_NOUNS = frozenset({"war", "wars", "conflict", "conflicts"})
# 1.3.7: "Israel-Hamas war" places the war in Israel: a country joined by a hyphen to a group that is no
# country. A participle or one of these after the hyphen says how the country takes part and names no
# second party ("Saudi-led war in Yemen", "US-backed war", "Soviet-era war").
HYPHEN_NOT_GROUP = frozenset({"era", "style", "type", "like", "wide", "free", "proof"})


def _hyphen_group(word: str) -> bool:
    return word.isalpha() and not word.endswith("ed") and word not in HYPHEN_NOT_GROUP


def _speaker(words: Sequence[str]) -> bool:
    """A short segment before the first or after the last colon names who speaks."""
    segs, start = [], 0
    for i, x in enumerate([*words, ":"]):
        if x == ":":
            seg = tuple(y for y in words[start:i] if y not in JOINS)
            if seg:
                segs.append(seg)
            start = i + 1
    return len(segs) >= 2 and any(len(seg) <= 4 and SPEAKERS.intersection(seg) for seg in (segs[0], segs[-1]))


def _war_places(facts: TitleFacts, s: int) -> frozenset[str] | None:
    """Where the war noun at ``s`` is placed: the countries or region right before it ("Ukraine war",
    "Russia's war", "US-Iran war", "Middle East war", 1.3.7: "Israel-Hamas war") and (1.3.7: also with a place
    before it, "Russia's war in Ukraine") after "in" ("war in Ukraine"); None when it is not placed, or
    placed in a continent (no restriction)."""
    places = [*facts.mentions, *facts.regions]
    found: list[Mention] = []
    j = s
    # 1.3.7: "<country>-<group> war": step over the group to the country
    if (j >= 2 and j - 2 in facts.hyphens and _hyphen_group(facts.words[j - 1])
            and not any(p.end == j for p in places) and any(p.end == j - 1 for p in places)):
        j -= 1
    while True:  # backwards over "<place> [and|,] <place> war"
        m = next((p for p in places if p.end == j), None)
        if m is None:
            break
        found.append(m)
        j = m.start
        while j > 0 and facts.words[j - 1] in JOINS:
            j -= 1
    if s + 1 < len(facts.words) and facts.words[s + 1] == "in":
        after = [p for p in places if p.start == s + 2]
        # 1.3.7: "Russia's war in Ukraine" is placed in both; a continent after a place ("Russia's war in
        # Europe") lifts no restriction
        found += [p for p in after if not found or p.kind != "region" or region_members().get(p.code)]
    if not found:
        return None
    out: set[str] = set()
    for m in found:
        if m.kind == "region":
            members = region_members().get(m.code, frozenset())
            if not members:
                return None
            out |= members
        else:
            out.add(m.code)
    return frozenset(out)


@lru_cache(maxsize=16384)
def conflict_scope(title: str) -> frozenset[str] | None:
    """Which countries a conflict headline reports fighting in or against (I, 1.3.6): ``None`` for any
    central country, an empty set for none (a court case, budget, statement, speech or ceremony
    without a word of armed force), else only the countries of the war it places elsewhere.

    Since 1.3.7 the places of every war noun come first: a country the headline places a war in counts
    whatever else the headline says ("Israel-Hamas war: ceasefire talks stall", "War in Sudan: aid convoys
    can't reach El Fasher"); the court, budget, statement and speaker rules judge only the other countries."""
    facts = title_facts(title)
    w = facts.words
    if _has_phrase(w, ARMED):
        return None
    home: set[str] = set()  # 1.3.7: where the headline places a war
    every_war_placed = True
    for s, e in _cue_spans(w, "conflict"):
        places = _war_places(facts, s) if e - s == 1 and w[s] in WAR_NOUNS else None
        if places is None:
            every_war_placed = False
        else:
            home |= places
    if _has_phrase(w, NOT_FIGHTING) or _speaker(w):
        return frozenset(home)
    return frozenset(home) if every_war_placed and home else None


def fighting_in(title: str, code: str) -> bool:
    """Does a conflict headline report fighting or an armed threat in or against ``code`` (I, 1.3.6)?"""
    scope = conflict_scope(title)
    return scope is None or code in scope


# --- E (1.3.6): a cyber incident, not a conference or a warning ---------------------------------
# "CBI Holds National Conference On Human Trafficking, Focuses On Cyber Slavery …" passed national scale
# on "National"; "FBI's former deputy cyber chief warns cyberattack and outages could become the 'new
# norm'" is a forecast. A gathering without an incident word, or a warning word and a modal in one
# clause with no incident reported before the warning, is no incident. 1.3.8: every cyber item needs an
# incident word, not only a gathering: "Nvidia AI Chips Found in Chinese Data Center Tied to Alleged Spy Alice
# Huang Were Smuggled from Malaysia" is a smuggling story (so the 1.3.6 list of gatherings is no longer needed).
# Since the word is now required, the list also has "cyber incident" and "security incident" (as UK outlets name an
# attack: "… hit by cyber incident") and the verbs of "theft" and "stolen" ("North Korean hackers steal …").
CYBER_INCIDENT = _phrases("""
    attack, attacks, attacked, cyberattack, cyberattacks, cyber attack, cyber attacks, hack, hacks, hacked, hacking,
    hacker, hackers, breach, breaches, breached, ransomware, malware, spyware, wiper, ddos, outage, outages,
    disrupted, disruption, disruptions, leak, leaks, leaked, exposed, stolen, theft, intrusion, compromised,
    defaced, shutdown, paralysed, paralyzed, crippled, offline, espionage, cyber incident, cyber incidents,
    cybersecurity incident, cybersecurity incidents, security incident, security incidents, steal, steals, stole,
    stealing""")
WARNING_WORDS = frozenset({
    "warns", "warn", "warned", "warning", "warnings", "cautions", "predicts", "forecasts", "fears",
})  # fmt: skip
MODALS = frozenset({"could", "may", "might", "would", "will", "can"})


def _forecast(w: Sequence[str]) -> bool:
    """A warning word with a modal in its clause, and no incident word before the warning: "… warns
    cyberattack and outages could become the 'new norm'" (in "Ransomware attack hits national grid,
    officials warn more outages may follow" the attack has happened)."""
    first_incident = min((s for s, _ in _spans(w, CYBER_INCIDENT)), default=len(w))
    start = 0
    for i, x in enumerate([*w, ";"]):
        if x in BREAKS:
            clause = w[start:i]
            if MODALS.intersection(clause):
                if any(y in WARNING_WORDS and start + k < first_incident for k, y in enumerate(clause)):
                    return True
            start = i + 1
    return False


@lru_cache(maxsize=16384)
def cyber_non_incident(title: str) -> bool:
    """A cyber conference or training without an incident word, or a warning of what could happen (E, 1.3.6);
    since 1.3.8 any cyber headline without an incident word (attack, hack, breach, ransomware, outage, leak …)."""
    w = title_facts(title).words
    return _forecast(w) or not _has_phrase(w, CYBER_INCIDENT)


# 1.3.8 (E): the attacker's country is not the country hit. A country named only as where the attackers come from does
# not count: "<country> hackers / hacker / hacking group / group / gang / actors / threat actors / APT / spies", with
# "state-backed", "state-sponsored", "-linked", "ransomware" … between ("Chinese state-sponsored hackers",
# "China-linked group", "Russian ransomware gang"); "<country> in origin" ("… was Chinese in origin"), "blamed on
# <country>", "attributed to <country>". It still counts when the headline also names it outside such a phrase, the
# way F reads sanction targets: "China says US hackers attacked its time centre" counts for China, not the US. A
# group the headline then says was hit ("Japanese group hit by ransomware", "… group confirms breach") is the victim.
ATTACKER_NOUNS = frozenset({
    "hackers", "hacker", "group", "groups", "gang", "gangs", "actors", "actor", "apt", "spies", "spy",
})  # fmt: skip
# Words between the country and the noun: "<country> state-backed hacking group", "<country>-linked threat actors".
ATTACKER_QUALIFIERS = frozenset({
    "state", "backed", "sponsored", "linked", "affiliated", "aligned", "nexus", "hacking", "threat", "ransomware",
    "cyber", "cybercrime", "criminal", "espionage", "apt", "hacker",
})  # fmt: skip
ATTRIBUTION = (("blamed", "on"), ("attributed", "to"))
# After the noun: the group is the one hit, not the attacker.
VICTIM_AFTER = frozenset({
    "by", "suffers", "suffered", "victim", "victims", "reports", "reported", "confirms", "confirmed", "discloses",
    "disclosed", "admits", "restores", "restored",
})  # fmt: skip


@lru_cache(maxsize=16384)
def cyber_attackers(title: str) -> frozenset[str]:
    """Countries a cyber headline names only as the attackers' origin (E, 1.3.8): they are not the country hit."""
    facts = title_facts(title)
    w, ms = facts.words, facts.mentions
    if not ms:
        return frozenset()
    by_start = {m.start: k for k, m in enumerate(ms)}
    by_end = {m.end: k for k, m in enumerate(ms)}
    found: set[int] = set()

    def joined(k: int, back: bool) -> list[int]:
        """``k`` and the countries joined to it by "and", "or" or a comma, before it (``back``) or after it."""
        out = [k]
        while True:
            m = ms[out[-1]]
            if back:
                j = m.start
                while j > 0 and w[j - 1] in JOINS:
                    j -= 1
                nxt = by_end.get(j) if j < m.start else None
            else:
                j = m.end
                while j < len(w) and w[j] in JOINS:
                    j += 1
                nxt = by_start.get(j) if j > m.end else None
            if nxt is None:
                return out
            out.append(nxt)

    for i, x in enumerate(w):
        if x in ATTACKER_NOUNS:  # <country> [qualifiers] hackers / group / gang …
            j = i
            while j > 0 and i - j < 3 and j not in by_end and w[j - 1] in ATTACKER_QUALIFIERS:
                j -= 1
            k = by_end.get(j)
            after = w[i + 1 : i + 4]
            stop = next((n for n, y in enumerate(after) if y in BREAKS), len(after))
            if k is not None and VICTIM_AFTER.isdisjoint(after[:stop]):
                found.update(joined(k, back=True))
        elif tuple(w[i : i + 2]) in ATTRIBUTION:  # blamed on / attributed to [the] <country>
            j = i + 3 if i + 2 < len(w) and w[i + 2] == "the" else i + 2
            if j in by_start:
                found.update(joined(by_start[j], back=False))
    for k, m in enumerate(ms):  # <country> [in] origin
        if w[m.end : m.end + 1] == ("origin",) or w[m.end : m.end + 2] == ("in", "origin"):
            found.add(k)
    named_elsewhere = {m.code for k, m in enumerate(ms) if k not in found}
    return frozenset(ms[k].code for k in found if ms[k].code not in named_elsewhere)


# --- J: a shipping disruption, not a shipping noun (engine 1.3.6) --------------------------------
# A port and shipping match needs a disruption word in the same clause as its shipping cue: "Taiwan
# detains China-linked cargo ship", "Attacks on shipping, seafarers unacceptable", "Nvidia Halts Server
# Shipments To Malaysia". War-risk insurance is how shipping prices a disruption ("Insurers review
# cover for vessels crossing the Taiwan Strait"), so insurers count too. Business news with a shipping
# noun is none: "K-Shipbuilding Shaken by China
# Even in High Value-Added Vessels", "KCP Receives Approval for … Cargo Terminal …; Closes Arakkonam
# Packaging Plant" (the closure is a packaging plant's, in another clause). 1.3.7: a shortage is a
# disruption ("Container shortage hits Indian exporters").
DISRUPTION = _phrases("""
    attack, attacks, attacked, hijack, hijacked, hijacking, seize, seizes, seized, seizure, detain, detains, detained,
    detention, impound, impounded, closure, closures, close, closes, closed, closing, shut, shuts, shutdown, halt,
    halts, halted, halting, suspend, suspends, suspended, suspension, block, blocks, blocked, blocking, blockade,
    blockades, blockaded, blockage, blockages, delay, delays, delayed, divert, diverts, diverted, diversion,
    diversions, reroute, reroutes, rerouted, rerouting, disrupt, disrupts, disrupted, disruption, disruptions,
    congestion, congested, backlog, strike, strikes, striking, walkout, stranded, stuck, aground, grounded,
    collision, collided, capsized, sank, sinks, sinking, sunk, fire, blaze, explosion, explosions, blast, missile,
    drone, drones, piracy, pirates, cancel, cancels, cancelled, canceled, cancellation, cancellations, impacted,
    affected, severed, damaged, stoppage, bottleneck, stops, stopped, ban, bans, banned, walk out, walks out,
    walked out, reopen, reopens, reopened, resume, resumes, resumed, typhoon, cyclone, hurricane, storm, flood,
    flooding, fog, earthquake, quake, insurer, insurers, insurance, underwriters, war risk, shortage, shortages""")


@lru_cache(maxsize=16384)
def shipping_disruption(title: str) -> bool:
    """A shipping cue and a disruption word in one clause of the headline (J, 1.3.6)."""
    cues = CATEGORY_CUES["port_shipping_disruption"]
    return any(_has_phrase(c, cues) and _has_phrase(c, DISRUPTION) for c in _clauses(title_facts(title).words))


def supply_chain_event(title: str, tag_type: str) -> bool:
    """1.3.6: the per-headline checks of a news country match beyond the cue word: H for labour and
    protest news, E for cyber, J for port and shipping news. (I depends on the country:
    :func:`fighting_in`.) ``title`` is the headline. (1.3.7: H reads a protest item by who protests.)"""
    if tag_type in ("labour_action", "protest"):
        return not outside_supply_chain(title, tag_type)
    if tag_type == "cyber_incident":
        return not cyber_non_incident(title)
    if tag_type == "port_shipping_disruption":
        return shipping_disruption(title)
    return True
