"""Sanitizing text that the language server produced (hover, completion docs, messages).

The output is plain text / inert markdown meant to be rendered **as text** by the client:

* HTML tags and comments are removed (no active content); entities are left verbatim.
* Markdown images become their alt text (TexLab embeds ``data:`` PNGs for symbols).
* Markdown links ``[text](url)`` become ``text``; autolinks ``<scheme:...>`` lose the
  brackets so nothing renders as a clickable link.
* Control characters (except ``\\n`` and ``\\t``) are dropped and the result is truncated.
"""

from __future__ import annotations

import re

MAX_DOC_CHARS = 8 * 1024
MAX_MESSAGE_CHARS = 2 * 1024
MAX_LABEL_CHARS = 512

_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f​-‏‪-‮⁦-⁩]")
_HTML_COMMENT = re.compile(r"<!--.*?(?:-->|$)", re.DOTALL)
_HTML_TAG = re.compile(r"</?[A-Za-z][A-Za-z0-9:-]*(?:\s[^<>]*)?/?>")
_IMAGE = re.compile(r"!\[([^\]\n]*)\]\([^)\n]*\)")
_LINK = re.compile(r"(?<!!)\[([^\]\n]*)\]\([^)\n]*\)")
_REF_DEF = re.compile(r"^\s{0,3}\[[^\]\n]+\]:\s*\S+.*$", re.MULTILINE)
_AUTOLINK = re.compile(r"<((?:[A-Za-z][A-Za-z0-9+.-]{1,31}):[^<>\s]*)>")


def strip_control(text: str) -> str:
    return _CONTROL.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))


def _truncate(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def sanitize_markdown(text: object, *, limit: int = MAX_DOC_CHARS) -> str:
    if not isinstance(text, str):
        return ""
    out = strip_control(text[: limit * 4])
    out = _HTML_COMMENT.sub("", out)
    out = _IMAGE.sub(lambda m: m.group(1), out)
    out = _LINK.sub(lambda m: m.group(1), out)
    out = _REF_DEF.sub("", out)
    out = _AUTOLINK.sub(lambda m: m.group(1), out)
    # Tags may be nested/split by the substitutions above; repeat until stable.
    for _ in range(3):
        stripped = _HTML_TAG.sub("", out)
        if stripped == out:
            break
        out = stripped
    out = out.replace("<", "&lt;") if _HTML_TAG.search(out) else out
    return _truncate(out.strip(), limit)


def sanitize_plain(text: object, *, limit: int = MAX_MESSAGE_CHARS) -> str:
    if not isinstance(text, str):
        return ""
    return _truncate(strip_control(text[: limit * 4]).strip(), limit)
