"""Sarvam provider layer for Saath.

    from app.sarvam import get_provider, SarvamError

    sv = get_provider()           # FakeSarvam when SARVAM_FAKE=1, else RealSarvam
    sv.transcribe(wav_bytes)      # {"transcript", "language_code"}

Products: Saaras v4, Language Identification, Sarvam-Translate, Transliteration,
Bulbul v4 Flash, Instant Voice Cloning, Sarvam 105B, Sarvam Vision (Document AI).
"""

from __future__ import annotations

import threading

from dotenv import load_dotenv

from . import config
from .base import SarvamProvider, parse_json_object
from .errors import ERROR_CODES, SarvamError, from_exception
from .fake import FakeSarvam
from .real import RealSarvam

load_dotenv()  # finds the repo-root .env; never overrides real env vars

__all__ = [
    "ERROR_CODES",
    "FakeSarvam",
    "RealSarvam",
    "SarvamError",
    "SarvamProvider",
    "from_exception",
    "get_provider",
    "parse_json_object",
    "reset_provider",
]

_lock = threading.Lock()
_real: RealSarvam | None = None
_fake: FakeSarvam | None = None


def get_provider() -> SarvamProvider:
    """FakeSarvam if SARVAM_FAKE=1, else a cached RealSarvam.

    Raises SarvamError("bad_key") when the real provider is needed and
    SARVAM_API_KEY is not set.
    """
    global _real, _fake
    if config.fake_enabled():
        if _fake is None:
            _fake = FakeSarvam()
        return _fake
    with _lock:
        if _real is None:
            _real = RealSarvam()
        return _real


def reset_provider() -> None:
    """Drop cached providers (for tests or after the key changes)."""
    global _real, _fake
    with _lock:
        _real = None
        _fake = None
