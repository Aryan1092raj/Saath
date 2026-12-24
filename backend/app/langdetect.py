"""Pick a turn's real source language when someone switches language mid-call.

Order: the language Saaras reports (if supported and not the profile language),
then the script the transcript is written in, then Language Identification for
Devanagari (Hindi and Marathi share it). Detection never fails a turn: any error
falls back to the speaker's profile language.
"""

from __future__ import annotations

import logging
import os

from .config import LANGUAGES

log = logging.getLogger("saath.langdetect")

# Unicode blocks of the Indic scripts our languages use.
_SCRIPTS = (
    (0x0900, 0x097F, "deva"),
    (0x0980, 0x09FF, "bn-IN"),
    (0x0A00, 0x0A7F, "pa-IN"),
    (0x0A80, 0x0AFF, "gu-IN"),
    (0x0B00, 0x0B7F, "od-IN"),
    (0x0B80, 0x0BFF, "ta-IN"),
    (0x0C00, 0x0C7F, "te-IN"),
    (0x0C80, 0x0CFF, "kn-IN"),
    (0x0D00, 0x0D7F, "ml-IN"),
)
_DEVANAGARI_LANGS = ("hi-IN", "mr-IN")


def stt_autodetect() -> bool:
    """SAATH_STT_AUTODETECT=1 lets Saaras detect the language itself (language_code "unknown")."""
    return os.environ.get("SAATH_STT_AUTODETECT", "").strip().lower() in ("1", "true", "yes")


def dominant_script(text: str, share: float = 0.6) -> str | None:
    """'latin', 'deva', a language code for a one-language script, or None if mixed/empty."""
    counts: dict[str, int] = {}
    total = 0
    for ch in text:
        if not ch.isalpha():
            continue
        total += 1
        cp = ord(ch)
        key = None
        if ch.isascii() or 0x00C0 <= cp <= 0x024F:
            key = "latin"
        else:
            for lo, hi, name in _SCRIPTS:
                if lo <= cp <= hi:
                    key = name
                    break
        if key:
            counts[key] = counts.get(key, 0) + 1
    if not total or not counts:
        return None
    best, n = max(counts.items(), key=lambda kv: kv[1])
    return best if n / total >= share else None


def in_script_of(text: str, language: str) -> bool:
    """Whether text is not mainly in some other language's script."""
    expected = "latin" if language == "en-IN" else "deva" if language in _DEVANAGARI_LANGS else language
    return dominant_script(text) in (None, expected)


def resolve_source_language(provider, transcript: str, stt_code: str | None, profile: str) -> str:
    """Blocking (may call Language Identification); run it in a thread from async code."""
    if stt_code in LANGUAGES and stt_code != profile:
        return stt_code
    fallback = stt_code if stt_code in LANGUAGES else profile
    script = dominant_script(transcript)
    if script is None or script == "latin":
        # Romanised Hindi or Tamil is common in code-mixed speech, so Latin alone proves nothing.
        return fallback
    if script == "deva":
        if profile in _DEVANAGARI_LANGS:
            return profile
        try:
            found = provider.detect_language(transcript)
        except Exception as exc:  # never fail a turn over detection
            log.info("language id failed, keeping profile language: %s", getattr(exc, "code", type(exc).__name__))
            return fallback
        return found if found in _DEVANAGARI_LANGS else "hi-IN"
    return script if script in LANGUAGES else fallback
