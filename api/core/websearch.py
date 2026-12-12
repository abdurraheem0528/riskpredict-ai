"""Live web search for the assistant: Parallel's Search API (``POST /v1/search``).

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
           timeout: float = TIMEOUT_SECONDS) -> list[dict]:
    """``[{title, url, site, date, excerpts}]``, most relevant first. Raises ``WebSearchUnavailable``."""
    if not enabled(settings):
        raise WebSearchUnavailable("no key")
    queries = [q.strip()[:200] for q in queries if q and q.strip()][:3]
    if not queries:
        raise WebSearchUnavailable("no query")
    body = {
        "objective": objective.strip()[:2000],
        "search_queries": queries,
        "mode": "basic",
        "max_chars_total": MAX_CHARS_TOTAL,
        "advanced_settings": {"max_results": max_results},
    }
    try:
        with http.client(timeout=timeout) as c:
            resp = c.post(f"{settings.parallel_base_url}/v1/search", headers={"x-api-key": settings.parallel_api_key}, json=body)
    except httpx.HTTPError:
        log.warning("web search unreachable")
        raise WebSearchUnavailable("unreachable") from None
    if resp.status_code >= 400:
        log.warning("web search refused: %s", resp.status_code)
        raise WebSearchUnavailable(f"status {resp.status_code}")
    try:
        items = resp.json().get("results") or []
    except (ValueError, AttributeError):
        raise WebSearchUnavailable("bad response") from None
    out: list[dict] = []
    for r in items:
        url = str((r or {}).get("url") or "")
        if urlparse(url).scheme not in ("http", "https") or not site_of(url):
            continue
        out.append({
            "title": _clip(r.get("title") or site_of(url), 160),
            "url": url[:2000],
            "site": site_of(url),
            "date": (str(r["publish_date"])[:10] if r.get("publish_date") else None),
            "excerpts": [_clip(e, EXCERPT_CHARS) for e in (r.get("excerpts") or [])[:MAX_EXCERPTS] if e],
        })
        if len(out) >= max_results:
            break
    log.info("web search: %d results", len(out))
    return out
