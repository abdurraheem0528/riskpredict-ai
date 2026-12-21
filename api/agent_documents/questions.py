"""Quoted evidence retrieval, not a model prompt, interpreter or tool dispatcher."""

import re
import unicodedata

STOP = {
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "by",
    "can",
    "could",
    "do",
    "does",
    "did",
    "file",
    "document",
    "for",
    "from",
    "how",
    "i",
    "in",
    "is",
    "it",
    "list",
    "me",
    "of",
    "on",
    "or",
    "our",
    "page",
    "please",
    "show",
    "that",
    "the",
    "this",
    "to",
    "us",
    "we",
    "what",
    "which",
    "who",
    "will",
    "with",
    "you",
    "would",
    "tell",
    "says",
    "say",
}


def words(value):
    return {
        w
        for w in re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold())
        if len(w) > 1 and w not in STOP
    }


def find_evidence(evidence, question):
    terms = words(question)
    ranked = []
    for i, c in enumerate(evidence.get("citations", [])[:40]):
        match = terms & words(c["text"])
        if match:
            ranked.append((-len(match), i, {"locator": c["locator"], "text": c["text"]}))
    ranked.sort(key=lambda item: item[:2])
    hits = [item[2] for item in ranked[:5]]
    return {
        "status": "evidence_found" if hits else "needs_clarification",
        "citations": hits,
        "truncated": bool(evidence.get("truncated")),
        "notice": "These are matching excerpts, not a legal or financial interpretation."
        if hits
        else "No matching passage was found in the extracted text. Try a specific phrase or upload the relevant page.",
    }
