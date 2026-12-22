"""Plain text from the model: the chat panel shows text as written, so Markdown would show as
asterisks. ``plain(text)`` runs on Groq's text before the grounding check and before anything is
saved (the chat turn and the briefing):

* bold and italic markers go: ``**x**``, ``__x__``, ``*x*``, ``_x_``, but only as emphasis:
  never inside a word or an id (``bab_el_mandeb``, ``2*3``);
* heading marks (``#`` at the start of a line) and inline code backticks go;
* list starts ``* `` and ``• `` become ``- `` (the one list form the dashboard draws);
* everything else stays exactly as written.

``plain(text, rich=True)`` (a chat reply) keeps two marks the conversation draws: a short ``**label**``, and a line of
``---`` between two messages (``web/src/assistant/say.tsx``). ``bare`` removes both, for the checks and for places that
show plain words.

The dashboard strips the same markers when it shows a reply (``web/src/assistant/text.ts``), for
replies saved before this ran.
"""

from __future__ import annotations

import re

HEADING = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]+", re.M)
BULLET = re.compile(r"^([ \t]*)[*•][ \t]+", re.M)
BOLD = re.compile(r"\*\*(?=\S)([^\n]+?)(?<=\S)\*\*")
BOLD_U = re.compile(r"(?<!\w)__(?=\S)([^\n]+?)(?<=\S)__(?!\w)")
ITALIC = re.compile(r"(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*(?![\w*])")
ITALIC_U = re.compile(r"(?<!\w)_(?=[^\s_])([^_\n]+?)(?<=[^\s_])_(?!\w)")
CODE = re.compile(r"(`+)([^`\n]+?)\1")
STRAY_BOLD = re.compile(r"\*\*")
BREAK = re.compile(r"\s*^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$\s*", re.M)
BETWEEN = "\n---\n"  # two messages in one reply
LABEL_CHARS = 90
_ON, _OFF = "\x02", "\x03"


def plain(text: str, *, rich: bool = False) -> str:
    text = BREAK.sub("\n\x04\n", text)
    text = HEADING.sub("", text)
    text = BULLET.sub(r"\1- ", text)
    text = CODE.sub(r"\2", text)
    keep = (lambda m: f"{_ON}{m[1]}{_OFF}" if len(m[1]) <= LABEL_CHARS else m[1]) if rich else r"\1"
    text = BOLD.sub(keep, text)
    text = BOLD_U.sub(keep, text)
    text = ITALIC.sub(r"\1", text)
    text = ITALIC_U.sub(r"\1", text)
    text = STRAY_BOLD.sub("", text)  # an unpaired "**" (a reply cut short) is a marker too
    text = text.replace(_ON, "**").replace(_OFF, "**")
    return BETWEEN.join(part.strip() for part in text.split("\x04") if part.strip()) if rich else text.replace("\n\x04\n", "\n\n")


def bare(text: str) -> str:
    """The words alone: what a check reads, and what is read aloud."""
    return text.replace(BETWEEN, "\n").replace("**", "")
