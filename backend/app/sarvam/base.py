"""The interface both providers implement."""

from __future__ import annotations

import json
import re
from typing import Protocol, runtime_checkable

from .errors import SarvamError


@runtime_checkable
class SarvamProvider(Protocol):
    def transcribe(self, wav: bytes, language_code: str | None = None, mode: str = "codemix",
                   keyterms: list[str] | None = None) -> dict: ...

    def detect_language(self, text: str) -> str: ...

    def translate(self, text: str, source: str, target: str) -> str: ...

    def translate_in_context(self, text: str, source: str, target: str, earlier: list[tuple[str, str]]) -> str: ...

    def companion_reply(self, messages: list[dict]) -> str: ...

    def transliterate(self, text: str, source: str, target: str) -> str: ...

    def tts(self, text: str, language_code: str, speaker: str | None = None) -> bytes: ...

    def create_voice(self, wav: bytes, name: str, language: str = "en-IN") -> str: ...

    def speak_as(self, voice_id: str, text: str, language_code: str) -> bytes: ...

    def detect_watermark(self, wav: bytes) -> dict:
        """Look for Sarvam's voice-cloning watermark. Returns ``{"verdict", "analysed_seconds"}``;
        the verdict is watermarked, not_detected or inconclusive (often a clip under 5 s)."""
        ...

    def delete_voice(self, voice_id: str) -> None:
        """Delete a cloned voice. Callers treat a missing method as "nothing to delete upstream"."""
        ...

    def chat_json(self, messages: list[dict], max_tokens: int = 800) -> dict: ...

    def parse_document(
        self, data: bytes, filename: str, mime: str, language: str | None = None
    ) -> dict: ...

    # Live mode: a Saaras v4 realtime session (see app/live_stream.py).
    def open_stream(self, language_code: str | None = None, keyterms: list[str] | None = None): ...

    # ---- Sarvam Prism and Sarvam Dictate (care check, voice letters) ----

    def decide(self, state: str, questions: dict[str, dict]) -> dict[str, dict]:
        """Sarvam Prism. ``questions`` maps an id to ``{"type": "noul"|"choice", "instructions",
        "criteria"?}``. Returns, per id, ``{"type": "noul", "yes": p}`` or
        ``{"type": "choice", "choice": key, "probabilities": {...}}``."""
        ...

    def dictate(self, wav: bytes, language_code: str | None = None, vocabulary: list[str] | None = None) -> dict:
        """Sarvam Dictate on one clip of at most 30 s. Returns ``{"text", "transcript",
        "language_code", "degraded"}``."""
        ...

    # ---- Mayura (styled translation for wishes) ----

    def translate_styled(self, text: str, source: str, target: str, mode: str = "classic-colloquial") -> str:
        """Mayura (``mayura:v1``) with a tone: formal, classic-colloquial, modern-colloquial
        or code-mixed. At most 1,000 chars. Callers fall back to ``translate`` on errors."""
        ...


_FENCE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.IGNORECASE)


def parse_json_object(text: str | None) -> dict:
    """Parse a JSON object from model output: strips code fences, then falls back
    to the first balanced {...} block. Raises SarvamError if nothing parses."""
    if not text or not text.strip():
        raise SarvamError("upstream_error", "Sarvam 105B returned an empty answer.")
    cleaned = _FENCE.sub("", text.strip())
    try:
        value = json.loads(cleaned)
        if isinstance(value, dict):
            return value
    except json.JSONDecodeError:
        pass

    start = cleaned.find("{")
    while start != -1:
        depth = 0
        in_str = False
        escape = False
        for i in range(start, len(cleaned)):
            ch = cleaned[i]
            if in_str:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        value = json.loads(cleaned[start : i + 1])
                        if isinstance(value, dict):
                            return value
                    except json.JSONDecodeError:
                        pass
                    break
        start = cleaned.find("{", start + 1)
    raise SarvamError("upstream_error", "Sarvam 105B did not return valid JSON.")
