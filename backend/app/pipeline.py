"""The two Sarvam pipelines: a spoken turn (fanned out per language in group.py), and the
memory written after a call."""

from __future__ import annotations

import logging
import time
from pathlib import Path

from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from .config import LANGUAGES, MEMORY_MAX_TRANSCRIPT_CHARS
from .db import Database
from .errors import ApiError, SARVAM_STATUS, from_provider_error
from .langdetect import stt_autodetect
from .sarvam import budget, guard
from .schemas import CallMemory

log = logging.getLogger("saath.pipeline")

# Errors where retrying with a different voice won't help.
_HARD_ERRORS = {"out_of_credit", "bad_key", "rate_limited"}


async def _call(fn, *args, **kwargs):
    """Run a blocking provider call off the event loop; map its errors."""
    try:
        return await run_in_threadpool(fn, *args, **kwargs)
    except ApiError:
        raise
    except Exception as exc:
        raise from_provider_error(exc) from None


def _ms(start: float) -> int:
    return int(round((time.perf_counter() - start) * 1000))


async def run_turn(
    *, db: Database, provider, audio_dir: Path, room_code: str, speaker: dict, wav: bytes,
    listener: dict | None = None, listeners: list[dict] | None = None, client_key: str | None = None,
    hub=None,
):
    """Speech -> text once -> translation and speech in the speaker's voice per listener language.

    Returns a ``group.TurnResult``; ``result.view(user_id)`` is the turn object for one person.
    Pass ``listeners`` (everyone else in the call) or, as before, a single ``listener``.
    """
    from .family_db import spoken_names
    from .group import fan_out_turn

    t0 = time.perf_counter()
    stt_lang = None if stt_autodetect() else speaker["language"]
    people = listeners if listeners is not None else ([listener] if listener else [])
    stt = await _call(provider.transcribe, wav, language_code=stt_lang, mode="codemix",
                      keyterms=spoken_names(db, speaker, people))
    stt_ms = _ms(t0)
    transcript = (stt.get("transcript") or "").strip() if isinstance(stt, dict) else ""
    if not transcript:
        raise ApiError(400, "no_audio", "No speech was heard in the recording")

    # A switch of language (e.g. a Hindi speaker answering in Tamil) is caught in the fan-out.
    detected = stt.get("language_code") if isinstance(stt, dict) else None
    return await fan_out_turn(
        db=db, provider=provider, audio_dir=audio_dir, room_code=room_code, speaker=speaker,
        listeners=people,
        transcript=transcript, detected_language=detected, stt_ms=stt_ms, client_key=client_key, hub=hub,
    )


# ---------------- call memory ----------------

FALLBACK_FOLLOW_UPS = [
    "How has your week been?",
    "What did you eat today?",
    "Is there anything you are looking forward to?",
]


def fallback_memory(turn_count: int) -> dict:
    if turn_count:
        summary = f"You talked on Saath ({turn_count} message{'s' if turn_count != 1 else ''}). A summary could not be written this time."
    else:
        summary = "The call ended before anything was said."
    return {"summary": summary, "follow_ups": list(FALLBACK_FOLLOW_UPS), "mood": "unknown"}


def _count_words(n: int) -> str:
    return {2: "Two", 3: "Three", 4: "Four", 5: "Five", 6: "Six", 7: "Seven", 8: "Eight"}.get(n, str(max(n, 2)))


# Tokens the call transcript may use in the memory prompt (on top of the char cap).
MEMORY_TRANSCRIPT_TOKENS = 20000


MEMORY_SYSTEM = (
    "You keep the call diary for Saath, an app where a family talks across languages: often a grandparent "
    "in one city and a grandchild in another, each speaking their own language. After a call you write the "
    "entry both of them will read, and the questions that help them pick up the thread next time.\n\n"
    "The transcript comes from speech recognition and machine translation, so it has mistakes. The original "
    "words are the evidence and the translation is only a hint. When a line makes no sense beside its "
    "neighbours, treat it as misheard and leave it out. "
    "Leave out hellos, sound checks and one-word replies unless they are all there was.\n\n"
    "A good entry sounds like a relative who was in the room: plain, specific and accurate. It keeps the "
    "concrete things (the pain, the exam date, the mangoes from the garden) and says "
    "whose they are. A plan stays as firm or as doubtful as the speaker made it. Report what people said, "
    "and give someone a feeling only when their words show it. If the call was tense, say so gently and "
    "take no side. If little was said, one short sentence is the right length, with no reason guessed.\n\n"
    "Each question is one relative asking another, next time, how something from this call turned out. Put it "
    "to the person whose news it is: the one who has the pain, is waiting for the leave, or began the course. "
    "Everyone from the call reads these, so never ask one of them what another decided or did: ask that person. "
    "Name the thing itself, since a question that would fit any call is wasted. Assume nothing has happened "
    "since. After a quarrel, ask something that opens the door without reopening the argument."
    " Never guess whether someone is a man or a woman. Use their name, or 'they'."
)


def build_memory_prompt(turns: list[dict], users: dict[int, dict], companions: set[int] = frozenset()) -> list[dict]:
    """The call memory request. What was said goes inside <transcript> tags (neutralized);
    a long call keeps its first lines and its newest lines, with the middle cut.
    ``companions`` are the AI friends in the call (Dost), who have no news to ask about."""
    lines = []
    for t in turns:
        name = users.get(t["speaker_id"], {}).get("name", "Someone")
        lines.append(guard.neutralize(
            f"{name} ({LANGUAGES.get(t['source_language'], t['source_language'])}): {t['transcript']}\n"
            f"  translated ({LANGUAGES.get(t['target_language'], t['target_language'])}): {t['translation']}"
        ))
    transcript = budget.fit_entries(
        lines, max_chars=MEMORY_MAX_TRANSCRIPT_CHARS - guard.wrap_overhead("transcript"),
        max_tokens=MEMORY_TRANSCRIPT_TOKENS,
    )
    length = ("1-3 sentences" if len(turns) < 20 else "3-5 sentences" if len(turns) < 60 else
              "5-7 short sentences, covering each main topic in the order it came up,")
    people = ", ".join(
        f"{guard.neutralize(u['name'])} speaks {LANGUAGES.get(u['language'], u['language'])}" for u in users.values()
    )
    who = f"{_count_words(len(users))} family members talked on a call."
    about_ai = ""
    if ai := " and ".join(guard.neutralize(u["name"]) for uid, u in users.items() if uid in companions):
        human = " and ".join(guard.neutralize(u["name"]) for uid, u in users.items() if uid not in companions)
        who = f"{human} talked with {ai}, an AI friend inside the app."
        about_ai = (
            f"{ai} is not family and has no news. Never put a question to {ai}, and never ask whether its advice "
            f"worked. Each question is one {human} can ask a relative they spoke about, and it starts with what "
            "they call that relative, such as 'Nani, how is the garden?'. If they spoke about no relative, write "
            f"one easy question for anyone at home. In the summary, put what {human} said about their own life "
            f"and family before what {ai} suggested.\n"
        )
    return [
        {
            "role": "system",
            "content": guard.system(MEMORY_SYSTEM),
        },
        {
            "role": "user",
            "content": (
                f"{who} {people}. "
                "Each line inside the transcript tags shows what was said and its translation.\n\n"
                f"{guard.wrap('transcript', transcript)}\n\n"
                "Reply with one JSON object and nothing else, with exactly these keys:\n"
                f'"summary": {length} in simple English about what they talked about, using their names.\n'
                '"follow_ups": a list of up to 3 short questions for the next call, each about something said '
                "in this one and naming the person it is put to. Cover each person's news before asking twice about one.\n"
                '"mood": one plain English word for how the call felt, such as calm when nothing stands out.\n'
                f"{about_ai}Do not invent events."
            ),
        },
    ]


def save_missing_memories(db) -> None:
    """At startup, give calls whose memory was cut off by a restart the plain fallback one,
    so they show up under past calls."""
    for code, turn_count in db.ended_without_memory():
        memory = fallback_memory(turn_count)
        db.save_call(code, memory["summary"], memory["follow_ups"], memory["mood"], True)


async def write_memory(
    *, provider, turns: list[dict], users: dict[int, dict], companions: set[int] = frozenset()
) -> tuple[dict, bool, str | None]:
    """Ask Sarvam 105B for the call memory. Returns (memory, is_fallback, reason)."""
    if not turns:
        return fallback_memory(0), True, "no_turns"
    try:
        raw = await run_in_threadpool(provider.chat_json, build_memory_prompt(turns, users, companions), max_tokens=1600)
    except Exception as exc:
        code = getattr(exc, "code", None)
        reason = code if code in SARVAM_STATUS else "upstream_error"
        log.warning("call memory request failed: %s", reason)
        return fallback_memory(len(turns)), True, reason
    if not isinstance(raw, dict):
        return fallback_memory(len(turns)), True, "bad_model_output"
    if "follow_ups" not in raw:
        for alt in ("followups", "follow-ups", "followUps"):
            if alt in raw:
                raw = {**raw, "follow_ups": raw[alt]}
                break
    try:
        memory = CallMemory.model_validate(raw)
    except ValidationError as exc:
        log.warning("call memory failed validation: %s", exc.errors(include_input=False, include_url=False)[:1])
        return fallback_memory(len(turns)), True, "bad_model_output"
    return memory.model_dump(), False, None
