"""Runtime settings, read once from the environment when the app is created."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent

# Languages a user can pick. Sarvam-Translate and Saaras v4 both cover these.
LANGUAGES: dict[str, str] = {
    "hi-IN": "Hindi",
    "bn-IN": "Bengali",
    "ta-IN": "Tamil",
    "te-IN": "Telugu",
    "kn-IN": "Kannada",
    "ml-IN": "Malayalam",
    "mr-IN": "Marathi",
    "gu-IN": "Gujarati",
    "pa-IN": "Punjabi",
    "od-IN": "Odia",
    "en-IN": "English",
}

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
TURN_MAX_SECONDS = 30.0  # Saaras REST limit per clip
TURN_MIN_SECONDS = 0.3
VOICE_MIN_SECONDS = 10.0
VOICE_MAX_SECONDS = 15.0
VOICE_CHECK_MAX_BYTES = 10_000_000  # Sarvam accepts no bigger clip
VOICE_CHECK_MAX_SECONDS = 120.0  # Sarvam looks at no more than this
CLONE_MAX_CHARS = 1000  # voice cloning REST text limit
TTS_MAX_CHARS = 2500  # Bulbul REST text limit
MEMORY_MAX_TRANSCRIPT_CHARS = 12000  # bound the prompt sent to Sarvam 105B


@dataclass(frozen=True)
class Settings:
    db_path: Path
    audio_dir: Path
    client_dist: Path
    # OAuth client id for "Continue with Google". None turns Google sign-in off.
    google_client_id: str | None = None
    # Signs media links. None: read or make one in the data folder (see app/sessions.py).
    secret: str | None = None
    session_days: int = 90
    media_ttl_s: int = 6 * 3600
    # Expensive calls per user per minute, per kind. 0 turns the limit off (the test default).
    rate_limit_per_min: int = 0

    @property
    def data_dir(self) -> Path:
        return self.db_path.parent

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            db_path=Path(os.environ.get("SAATH_DB_PATH") or BACKEND_DIR / "saath.db"),
            audio_dir=Path(os.environ.get("SAATH_AUDIO_DIR") or BACKEND_DIR / "audio"),
            client_dist=BACKEND_DIR.parent / "client" / "dist",
            google_client_id=(os.environ.get("GOOGLE_CLIENT_ID") or "").strip() or None,
            secret=(os.environ.get("SAATH_SECRET") or "").strip() or None,
            session_days=_int_env("SAATH_SESSION_DAYS", 90, low=1),
            media_ttl_s=_int_env("SAATH_MEDIA_TTL", 6 * 3600, low=60),
            rate_limit_per_min=_int_env("SAATH_RATE_LIMIT", 30, low=0),
        )


def _int_env(name: str, default: int, low: int = 0) -> int:
    try:
        return max(low, int(os.environ.get(name) or default))
    except ValueError:
        return default


# ---------------- group calls ----------------
# Read on each use so a deploy (or a test) can change them without a restart.


def room_max() -> int:
    """Most people in one call (SAATH_ROOM_MAX, default 8, kept between 2 and 8)."""
    return min(8, max(2, _int_env("SAATH_ROOM_MAX", 8, low=2)))


def turn_max_chars() -> int:
    """A turn's transcript is cut at a sentence end past this many characters before it is
    translated and voiced once per language (SAATH_TURN_MAX_CHARS, default 1,000)."""
    return max(100, _int_env("SAATH_TURN_MAX_CHARS", CLONE_MAX_CHARS, low=100))


def rendition_concurrency() -> int:
    """How many listener languages are translated and voiced at the same time (default 3)."""
    return min(6, max(1, _int_env("SAATH_RENDITION_CONCURRENCY", 3, low=1)))
