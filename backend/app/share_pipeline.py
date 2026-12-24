"""Text helpers and Sarvam steps for shared photos, spoken recaps and Roman captions."""

from __future__ import annotations

import html
import re

from starlette.concurrency import run_in_threadpool

from .config import LANGUAGES, TTS_MAX_CHARS
from .errors import ApiError
from .langdetect import dominant_script
from .pipeline import _call
from .sarvam.audio import join_wavs, safe_cut, truncate_at_sentence
from .sarvam.guard import bound_output

TRANSLATE_CHUNK = 1800   # under sarvam-translate:v1's 2,000 chars per request
TRANSLIT_CHUNK = 900     # under Transliteration's 1,000 chars per request
LID_CHARS = 1000         # Language Identification reads at most 1,000 chars
SHARE_MAX_CHARS = 4000   # longest shared text we translate; keeps credit use bounded
RECAP_MAX_CHARS = 2400   # one Bulbul request after translation, usually

# ---------- text ----------

_TAG = re.compile(r"<[^>]+>")
_IMG = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s*", re.MULTILINE)
_EMPH = re.compile(r"(\*\*|__|\*|`+|~~)")
_RULE = re.compile(r"^\s*([-*_]\s*){3,}$", re.MULTILINE)
_TABLE_SEP = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$", re.MULTILINE)
_BULLET = re.compile(r"^\s*[-*+]\s+", re.MULTILINE)


def plain_text(md: str) -> str:
    """Markdown or HTML from Sarvam Vision -> plain readable text (for translation and speech)."""
    s = md.replace("\r\n", "\n")
    s = re.sub(r"</(td|th)>", " · ", s, flags=re.IGNORECASE)
    s = re.sub(r"</(tr|p|div|li|h\d)>|<br\s*/?>", "\n", s, flags=re.IGNORECASE)
    s = _TAG.sub("", s)
    s = _IMG.sub("", s)
    s = _LINK.sub(r"\1", s)
    s = _TABLE_SEP.sub("", s)
    s = _RULE.sub("", s)
    s = _HEADING.sub("", s)
    s = _BULLET.sub("• ", s)
    s = _EMPH.sub("", s)
    s = html.unescape(s)
    lines = []
    for line in s.split("\n"):
        line = line.strip().strip("|").replace(" | ", " · ").replace("|", " · ")
        line = re.sub(r"\s+", " ", line).strip(" ·")
        lines.append(line)
    out = "\n".join(lines)
    return re.sub(r"\n{3,}", "\n\n", out).strip()


def chunk_text(text: str, limit: int) -> list[str]:
    """Split text into pieces of at most ``limit`` chars, on paragraph, sentence or word ends."""
    text = text.strip()
    if not text:
        return []
    chunks: list[str] = []
    current = ""
    for para in re.split(r"\n{2,}", text):
        para = para.strip()
        if not para:
            continue
        while len(para) > limit:
            head = truncate_at_sentence(para, limit)
            if current:
                chunks.append(current)
                current = ""
            chunks.append(head)
            para = para[len(head):].strip()
        if not para:
            continue
        candidate = f"{current}\n\n{para}" if current else para
        if len(candidate) <= limit:
            current = candidate
        else:
            chunks.append(current)
            current = para
    if current:
        chunks.append(current)
    return chunks


def clip_words(text: str, limit: int, suffix: str = "…") -> str:
    """At most ``limit`` chars (plus ``suffix``), cut at a space when one is near the end and
    never inside a letter cluster, so a Tamil or Hindi preview doesn't end in a broken letter."""
    text = (text or "").strip()
    if len(text) <= limit:
        return text
    head = text[:safe_cut(text, limit)]
    space = head.rfind(" ")
    if space >= limit // 2:
        head = head[:space]
    return head.rstrip() + suffix


def clip(text: str, limit: int) -> tuple[str, bool]:
    if len(text) <= limit:
        return text, False
    return truncate_at_sentence(text, limit), True


# ---------- Sarvam steps (async, errors mapped to ApiError) ----------

async def detect_source(provider, text: str, hint: str) -> str:
    """Language of a block of text: Language Identification, else the hint."""
    script = dominant_script(text)
    if script and script not in ("latin", "deva") and script in LANGUAGES:
        return script  # the script names the language; no call needed
    try:
        found = await run_in_threadpool(provider.detect_language, text[:LID_CHARS])
    except Exception:
        return hint
    return found if found in LANGUAGES else hint


async def translate_long(provider, text: str, source: str, target: str) -> str:
    if not text.strip() or source == target:
        return text
    parts = []
    for piece in chunk_text(text, TRANSLATE_CHUNK):
        out = await _call(provider.translate, piece, source, target)
        parts.append(bound_output((out or "").strip(), piece))
    result = "\n\n".join(p for p in parts if p)
    if not result:
        raise ApiError(502, "upstream_error", "Translation came back empty")
    return result


async def speak_long(provider, text: str, language: str) -> bytes:
    """Bulbul speech for any length of text: chunks of at most 2,500 chars, joined into one WAV."""
    pieces = chunk_text(text, TTS_MAX_CHARS)
    if not pieces:
        raise ApiError(400, "bad_input", "Nothing to read out")
    audio = []
    for piece in pieces:
        wav = await _call(provider.tts, piece, language)
        if not wav:
            raise ApiError(502, "upstream_error", "Speech output came back empty")
        audio.append(wav)
    return join_wavs(audio)


async def romanise(provider, text: str, language: str) -> str | None:
    """Roman-script version of text in ``language``; None when it is already Roman/English."""
    if not text.strip() or language == "en-IN" or language not in LANGUAGES:
        return None
    if dominant_script(text) == "latin":
        return None
    parts = []
    for piece in chunk_text(text, TRANSLIT_CHUNK):
        out = await _call(provider.transliterate, piece, language, "en-IN")
        parts.append((out or "").strip())
    return "\n\n".join(p for p in parts if p) or None


_END = (".", "!", "?", "…", "।")


def sentence(text: str, end: str = ".") -> str:
    """Text that ends like a sentence, without doubling what is already there ("out.?")."""
    text = text.strip()
    return text if not text or text.endswith(_END) else text + end


def recap_text(summary: str, follow_ups: list[str]) -> str:
    """The English recap that gets translated and read out."""
    text = sentence(summary)
    asks = " ".join(sentence(f, "?") for f in follow_ups if f.strip())
    if asks:
        text = f"{text}\n\nNext time, you could ask: {asks}"
    return text
