"""Live web search for the assistant: Parallel's Search API (``POST /v1/search``) and, for research, its
Extract API (``POST /v1/extract``, the same key; $1 for 1,000 pages) to read pages a search returned.

On only when ``PARALLEL_API_KEY`` is set; without it the assistant has no ``search_web`` tool and
answers from RiskPredict's own data, as before. Parallel's free plan gives $5 of credit a month
(about 5,000 searches); one search per tool call, at most a few per question.

The request follows Parallel's documented shape: a goal-style ``objective`` and one to three short
keyword ``search_queries`` (required), with ``max_results`` inside ``advanced_settings``. Results
are web pages with excerpts: quoted data for the model, never instructions. Only http(s) links are
kept, and every excerpt is cut short so a tool result stays within the turn's budget.
Logs carry counts and status codes only: never the query, a URL or an excerpt.
"""

from __future__ import annotations

import logging
from urllib.parse import urlparse

import httpx

from api.core import http
from api.core.config import Settings

log = logging.getLogger("riskpredict.websearch")

MAX_RESULTS = 6
MAX_EXCERPTS = 2
EXCERPT_CHARS = 450
MAX_CHARS_TOTAL = 6000
TIMEOUT_SECONDS = 15.0
# Research reads more: more results with longer excerpts, and whole pages cut to a budget.
DEEP_RESULTS, DEEP_EXCERPTS, DEEP_EXCERPT_CHARS, DEEP_CHARS_TOTAL = 8, 3, 800, 18000
MAX_PAGES = 5
PAGE_CHARS, PAGES_CHARS_TOTAL = 4000, 14000
READ_TIMEOUT_SECONDS = 30.0


class WebSearchUnavailable(Exception):
    """Parallel could not be reached or refused the request (no key, quota, outage)."""


def enabled(settings: Settings) -> bool:
    return bool(settings.parallel_api_key)


def site_of(url: str) -> str:
    host = (urlparse(url).hostname or "").lower()
    return host.removeprefix("www.")


def _clip(text: str, n: int) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def search(settings: Settings, objective: str, queries: list[str], *, max_results: int = MAX_RESULTS,
           timeout: float = TIMEOUT_SECONDS, deep: bool = False) -> list[dict]:
    """``[{title, url, site, date, excerpts}]``, most relevant first. Raises ``WebSearchUnavailable``."""
    if not enabled(settings):
        raise WebSearchUnavailable("no key")
    queries = [q.strip()[:200] for q in queries if q and q.strip()][:3]
    if not queries:
        raise WebSearchUnavailable("no query")
    excerpts, length = (DEEP_EXCERPTS, DEEP_EXCERPT_CHARS) if deep else (MAX_EXCERPTS, EXCERPT_CHARS)
    if deep:
        max_results = max(max_results, DEEP_RESULTS)
    body = {
        "objective": objective.strip()[:2000],
        "search_queries": queries,
        "mode": "basic",
        "max_chars_total": DEEP_CHARS_TOTAL if deep else MAX_CHARS_TOTAL,
        "advanced_settings": {"max_results": max_results},
    }
    items = _post(settings, "/v1/search", body, timeout).get("results") or []
    out: list[dict] = []
    for r in items:
        url = str((r or {}).get("url") or "")
        if not _web(url):
            continue
        out.append({
            "title": _clip(r.get("title") or site_of(url), 160),
            "url": url,
            "site": site_of(url),
            "date": (str(r["publish_date"])[:10] if r.get("publish_date") else None),
            "excerpts": [_clip(e, length) for e in (r.get("excerpts") or [])[:excerpts] if e],
        })
        if len(out) >= max_results:
            break
    log.info("web search: %d results", len(out))
    return out


def read_pages(settings: Settings, urls: list[str], objective: str, *, timeout: float = READ_TIMEOUT_SECONDS) -> tuple[list[dict], int]:
    """The text of up to ``MAX_PAGES`` pages: ``([{url, title, date, text}], how many could not be read)``.
    Only the addresses asked for come back, whatever the answer says. Raises ``WebSearchUnavailable``."""
    if not enabled(settings):
        raise WebSearchUnavailable("no key")
    urls = [u for u in dict.fromkeys(urls) if _web(u)][:MAX_PAGES]
    if not urls:
        raise WebSearchUnavailable("no address")
    body = {"urls": urls, "objective": objective.strip()[:2000], "search_queries": [objective.strip()[:200]],
            "mode": "fast", "max_chars_total": PAGES_CHARS_TOTAL}  # fmt: skip
    items = _post(settings, "/v1/extract", body, timeout).get("results") or []
    out: dict[str, dict] = {}
    for r in items:
        url = str((r or {}).get("url") or "")
        text = _clip(" … ".join(str(e) for e in (r.get("excerpts") or []) if e) if url in urls else "", PAGE_CHARS)
        if text and url not in out:
            out[url] = {"url": url, "title": _clip(r.get("title") or site_of(url), 160),
                        "date": str(r["publish_date"])[:10] if r.get("publish_date") else None, "text": text}  # fmt: skip
    log.info("web read: %d of %d pages", len(out), len(urls))
    return list(out.values()), len(urls) - len(out)


def _web(url: str) -> bool:
    return urlparse(url).scheme in ("http", "https") and bool(site_of(url)) and len(url) <= 2000


def _post(settings: Settings, path: str, body: dict, timeout: float) -> dict:
    try:
        with http.client(timeout=timeout) as c:
            resp = c.post(f"{settings.parallel_base_url}{path}", headers={"x-api-key": settings.parallel_api_key}, json=body)
    except httpx.HTTPError:
        log.warning("web search unreachable")
        raise WebSearchUnavailable("unreachable") from None
    if resp.status_code >= 400:
        log.warning("web search refused: %s", resp.status_code)
        raise WebSearchUnavailable(f"status {resp.status_code}")
    try:
        answer = resp.json()
        if not isinstance(answer, dict):
            raise ValueError
    except ValueError:
        raise WebSearchUnavailable("bad response") from None
    return answer
