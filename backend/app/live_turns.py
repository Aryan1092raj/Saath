"""Turn a live-mode utterance (already text) into a normal turn.

Same steps and stored shape as ``pipeline.run_turn`` after speech to text: the
fan-out in ``group.py`` (Language Identification when needed, then Sarvam-Translate
and the speaker's cloned voice, else Bulbul v4 Flash, once per listener language).
The result's views carry ``mode: "live"`` (not stored).
"""

from __future__ import annotations

from pathlib import Path

from .db import Database
from .errors import ApiError
from .group import TurnResult, fan_out_turn


async def run_text_turn(
    *,
    db: Database,
    provider,
    audio_dir: Path,
    room_code: str,
    speaker: dict,
    transcript: str,
    listener: dict | None = None,
    listeners: list[dict] | None = None,
    detected_language: str | None = None,
    stt_ms: int = 0,
    hub=None,
) -> TurnResult:
    transcript = (transcript or "").strip()
    if not transcript:
        raise ApiError(400, "no_audio", "No speech was heard")
    return await fan_out_turn(
        db=db, provider=provider, audio_dir=audio_dir, room_code=room_code, speaker=speaker,
        listeners=listeners if listeners is not None else ([listener] if listener else []),
        transcript=transcript, detected_language=detected_language, stt_ms=stt_ms, hub=hub,
    )
