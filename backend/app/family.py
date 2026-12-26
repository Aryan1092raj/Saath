"""Family circle, weekly call streak, nudges and the voice-note pipeline.

No model calls here except the voice-note pipeline, which reuses the turn pipeline's
provider helpers (transcribe -> translate -> speak in the sender's voice).
"""

from __future__ import annotations

import logging
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from starlette.concurrency import run_in_threadpool

from .config import CLONE_MAX_CHARS, TTS_MAX_CHARS
from .errors import ApiError, from_provider_error
from .langdetect import dominant_script, resolve_source_language
from .pipeline import _HARD_ERRORS, _call, _ms
from .sarvam.audio import truncate_at_sentence
from .sarvam.guard import bound_output

log = logging.getLogger("saath.family")

NUDGE_AFTER_DAYS = 7
MAX_NUDGES = 3
STARTERS_PER_NUDGE = 2
HISTORY_WEEKS = 8


def parse_time(iso: str | None) -> datetime | None:
    if not iso:
        return None
    try:
        dt = datetime.fromisoformat(iso)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def local_date(dt: datetime, tz_minutes: int) -> date:
    """The calendar date at a fixed offset from UTC (minutes east, like +330 for IST)."""
    return (dt.astimezone(timezone.utc) + timedelta(minutes=tz_minutes)).date()


def week_start(d: date) -> date:
    """Monday of the week holding d."""
    return d - timedelta(days=d.weekday())


def compute_streak(call_days: list[date], today: date, history_weeks: int = HISTORY_WEEKS) -> dict:
    """Weekly family streak: consecutive weeks (Mon-Sun) with at least one call.

    The current week only breaks the streak once it is over, so a streak that ran up to
    last week is still alive (and `at_risk`) until Sunday night.
    """
    weeks = {week_start(d) for d in call_days if d <= today}
    this_week = week_start(today)
    called_this_week = this_week in weeks

    current = 0
    cursor = this_week if called_this_week else this_week - timedelta(weeks=1)
    while cursor in weeks:
        current += 1
        cursor -= timedelta(weeks=1)

    best, run, prev = 0, 0, None
    for w in sorted(weeks):
        run = run + 1 if prev is not None and w - prev == timedelta(weeks=1) else 1
        best = max(best, run)
        prev = w

    history = []
    for i in range(history_weeks - 1, -1, -1):
        start = this_week - timedelta(weeks=i)
        history.append({"week_start": start.isoformat(), "called": start in weeks})

    return {
        "current_weeks": current,
        "best_weeks": best,
        "called_this_week": called_this_week,
        "calls_this_week": sum(1 for d in call_days if this_week <= d <= today),
        "at_risk": current > 0 and not called_this_week,
        "history": history,
    }


def days_between(earlier: date, later: date) -> int:
    return max(0, (later - earlier).days)


# ---------------- voice notes ----------------


def typed_language(provider, text: str, profile: str) -> str:
    """Language of a typed note. Latin letters can be English or the person's own language in
    Roman script, so Language Identification picks between those two. Blocking."""
    if profile == "en-IN" or dominant_script(text) not in (None, "latin"):
        return resolve_source_language(provider, text, None, profile)
    try:
        return "en-IN" if provider.detect_language(text) == "en-IN" else profile
    except Exception as exc:  # never fail a note over detection
        log.info("language id failed, keeping profile language: %s", getattr(exc, "code", type(exc).__name__))
        return profile


async def run_note(*, provider, sender: dict, recipient: dict, wav: bytes | None = None,
                   text: str | None = None, names: list[str] | None = None) -> dict:
    """Speech -> text -> translation -> speech in the sender's voice, for an async note.
    A typed note (``text`` instead of ``wav``) skips the first step.

    Same steps and error mapping as the call turn. Returns the fields to store plus the
    audio bytes under "audio".
    """
    t0 = time.perf_counter()
    if text is not None:
        transcript = text
        source = await run_in_threadpool(typed_language, provider, text, sender["language"])
    else:
        stt = await _call(provider.transcribe, wav, language_code=sender["language"], mode="codemix",
                          keyterms=names)
        transcript = (stt.get("transcript") or "").strip() if isinstance(stt, dict) else ""
        if not transcript:
            raise ApiError(400, "no_audio", "No speech was heard in the recording")

        # Same language check as a call turn: Saaras's language, then the script, then Language ID.
        detected = stt.get("language_code") if isinstance(stt, dict) else None
        source = await run_in_threadpool(resolve_source_language, provider, transcript, detected, sender["language"])
    stt_ms = _ms(t0)
    target = recipient["language"]

    if source == target:
        translation = transcript
    else:
        translation = bound_output((await _call(provider.translate, transcript, source, target) or "").strip(),
                                   transcript)
        if not translation:
            raise ApiError(502, "upstream_error", "Translation came back empty")

    voice = "bulbul"
    audio = None
    if sender.get("voice_id") and len(translation) <= CLONE_MAX_CHARS:
        try:
            audio = await run_in_threadpool(provider.speak_as, sender["voice_id"], translation, target)
            voice = "cloned"
        except Exception as exc:
            if getattr(exc, "code", None) in _HARD_ERRORS:
                raise from_provider_error(exc) from None
            log.warning("cloned voice failed for note, using Bulbul: %s", getattr(exc, "code", type(exc).__name__))
    if audio is None:
        audio = await _call(provider.tts, truncate_at_sentence(translation, TTS_MAX_CHARS), target)
    if not audio:
        raise ApiError(502, "upstream_error", "Speech output came back empty")
    log.info("voice note ready stt=%sms total=%sms voice=%s", stt_ms, _ms(t0), voice)
    return {
        "source_language": source,
        "target_language": target,
        "transcript": transcript,
        "translation": translation,
        "voice": voice,
        "audio": audio,
    }


def save_note_audio(audio_dir: Path, note_id: int, audio: bytes) -> str:
    audio_dir.mkdir(parents=True, exist_ok=True)
    name = f"note-{note_id}.wav"
    (audio_dir / name).write_bytes(audio)
    return name
