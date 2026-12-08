"""Plain text from the model: the chat panel shows text as written, so Markdown would show as
asterisks. ``plain(text)`` runs on Groq's text before the grounding check and before anything is
saved (the chat turn and the briefing):

* bold and italic markers go: ``**x**``, ``__x__``, ``*x*``, ``_x_``, but only as emphasis:
  never inside a word or an id (``bab_el_mandeb``, ``2*3``);
* heading marks (``#`` at the start of a line) and inline code backticks go;
* list starts ``* `` and ``• `` become ``- `` (the one list form the dashboard draws);
* everything else stays exactly as written.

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


def plain(text: str) -> str:
    text = HEADING.sub("", text)
    text = BULLET.sub(r"\1- ", text)
    text = CODE.sub(r"\2", text)
    text = BOLD.sub(r"\1", text)
    text = BOLD_U.sub(r"\1", text)
    text = ITALIC.sub(r"\1", text)
    text = ITALIC_U.sub(r"\1", text)
    return STRAY_BOLD.sub("", text)  # an unpaired "**" (a reply cut short) is a marker too
