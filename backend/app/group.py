"""Group calls: one spoken turn, heard by up to seven other people in their own languages.

A turn is transcribed once. The listeners are grouped by language; each distinct
language gets one translation and one voice clip in the speaker's voice (cloned, else
Bulbul v4 Flash), made concurrently with a small limit. The stored ``turns`` row keeps
the first language that worked (so every older reader of that table still works), and
``turn_renditions`` keeps one row per language. Each listener is sent only their own
language's text and audio.

Cost of one turn: speech to text once, then translate + voice once per extra language
(a listener who shares the speaker's language costs a voice clip but no translation).
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from pathlib import Path

from starlette.concurrency import run_in_threadpool

from .config import CLONE_MAX_CHARS, TTS_MAX_CHARS, rendition_concurrency, turn_max_chars
from .db import Database
from .errors import ApiError, from_provider_error
from .langdetect import resolve_source_language
from .sarvam.audio import truncate_at_sentence
from .sarvam.guard import bound_output
from .schemas import turn_out
from .sessions import sign_url
from .share_store import set_turn_speaker_language

log = logging.getLogger("saath.group")

CONTEXT_TURNS = 3  # earlier turns the translator sees

# Errors where retrying with a different voice won't help. A rate limit is not one: the cloned
# voice and Bulbul have their own limits, and the text still goes out when both are used up.
HARD_ERRORS = {"out_of_credit", "bad_key"}


def _ms(start: float) -> int:
    return int(round((time.perf_counter() - start) * 1000))


async def _call(fn, *args, **kwargs):
    try:
        return await run_in_threadpool(fn, *args, **kwargs)
    except ApiError:
        raise
    except Exception as exc:
        raise from_provider_error(exc) from None


@dataclass
class TurnResult:
    """A stored turn and what each language got."""

    turn: dict  # the stored turns row
    renditions: list[dict]  # one per language that worked, the stored one first
    failures: list[dict] = field(default_factory=list)  # {language, listener_ids, error: ApiError}

    def view(self, viewer_id: int, viewer_language: str | None = None, **extra) -> dict:
        return {**turn_view(self.turn, self.renditions, viewer_id, viewer_language), **extra}


def listener_groups(listeners: list[dict]) -> dict[str, list[int]]:
    """Listener ids by language, in the order the listeners were given."""
    groups: dict[str, list[int]] = {}
    for u in listeners:
        groups.setdefault(u["language"], []).append(int(u["id"]))
    return groups


def recent_pairs(db: Database, room_code: str, source: str, target: str,
                 before_id: int | None = None) -> list[tuple[str, str]]:
    """The last few turns as (source text, target text), whoever spoke, oldest first. A turn
    nobody heard in one of the two languages is left out."""
    turns = db.last_turns(room_code, CONTEXT_TURNS, before_id)
    renditions = db.renditions([t["id"] for t in turns])
    pairs = []
    for t in turns:
        texts = {r["language"]: r["translation"] for r in renditions.get(t["id"], [])}
        texts[t["source_language"]] = t["transcript"]
        if texts.get(source) and texts.get(target):
            pairs.append((texts[source], texts[target]))
    return pairs


async def _translate(provider, text: str, source: str, target: str, earlier: list[tuple[str, str]]) -> str:
    try:
        return await run_in_threadpool(provider.translate_in_context, text, source, target, earlier)
    except Exception as exc:
        log.warning("context translation failed, using Sarvam-Translate: %s", getattr(exc, "code", type(exc).__name__))
    return await _call(provider.translate, text, source, target)


async def _render(provider, speaker: dict, transcript: str, source: str, target: str,
                  earlier: list[tuple[str, str]], aloud: bool = True, on_text=None) -> dict:
    """Translate (unless the language is the same) and voice one language. ``aloud`` is False
    when only the AI companion listens: she reads the text. ``on_text`` gets the words before the voice is made."""
    t0 = time.perf_counter()
    if source == target:
        translation, translate_ms = transcript, 0
    else:
        translation = bound_output((await _translate(provider, transcript, source, target, earlier) or "").strip(),
                                   transcript)
        translate_ms = _ms(t0)
        if not translation:
            raise ApiError(502, "upstream_error", "Translation came back empty")

    if not aloud:
        return {"language": target, "translation": translation, "voice": "bulbul", "audio": None,
                "translate_ms": translate_ms, "tts_ms": 0}

    if on_text:
        await on_text(translation)

    t0 = time.perf_counter()
    voice = "bulbul"
    audio = None
    if speaker.get("voice_id") and len(translation) <= CLONE_MAX_CHARS:
        try:
            audio = await run_in_threadpool(provider.speak_as, speaker["voice_id"], translation, target)
            voice = "cloned"
        except Exception as exc:
            if getattr(exc, "code", None) in HARD_ERRORS:
                raise from_provider_error(exc) from None
            # The cloned voice failed (e.g. language not supported); fall back to Bulbul.
            log.warning("cloned voice failed, using Bulbul: %s", getattr(exc, "code", type(exc).__name__))
    if audio is None:
        for _ in range(2):  # a second try, since a line nobody hears is worse than a late one
            try:
                audio = await _call(provider.tts, truncate_at_sentence(translation, TTS_MAX_CHARS), target)
            except ApiError as exc:
                if exc.code in HARD_ERRORS:
                    raise
                # Bulbul is down, or it refused this text. The turn still goes out as text with
                # no audio link, and the listener's own device reads it aloud.
                log.warning("speech failed for a turn: %s", exc.code)
            if audio:
                break
    if not audio:
        log.warning("no speech for a turn in %s, sending text only", target)
        audio = None
    return {"language": target, "translation": translation, "voice": voice, "audio": audio,
            "translate_ms": translate_ms, "tts_ms": _ms(t0)}


async def fan_out_turn(
    *,
    db: Database,
    provider,
    audio_dir: Path,
    room_code: str,
    speaker: dict,
    listeners: list[dict],
    transcript: str,
    detected_language: str | None,
    stt_ms: int,
    client_key: str | None = None,
    hub=None,
) -> TurnResult:
    """Translate and voice a transcript for every listener language, store it, return it.

    Raises the first error when no language worked (nothing is stored then). When some
    languages worked, the turn is stored with those and the rest come back as failures.
    With a ``hub``, each listener reads the translation while its voice is still being made.
    """
    transcript = truncate_at_sentence((transcript or "").strip(), turn_max_chars())
    if not transcript:
        raise ApiError(400, "no_audio", "No speech was heard in the recording")
    if not listeners:
        raise ApiError(409, "conflict", "Nobody else is in the call yet")

    # Trust the detected language when it is one we support; else the speaker's profile language.
    source = await run_in_threadpool(
        resolve_source_language, provider, transcript, detected_language, speaker["language"]
    )
    from .companion import companion_ids  # companion.py imports this module

    groups = listener_groups(listeners)
    readers = companion_ids(db)
    limit = asyncio.Semaphore(rendition_concurrency())

    async def one(language: str) -> dict:
        async def show(text: str) -> None:
            try:
                await hub.send_to(room_code, groups[language], {
                    "type": "live_partial", "user_id": speaker["id"], "text": text, "final": True, "language": language})
            except Exception:  # an early caption must never stop the turn itself
                log.exception("could not send an early caption")

        async with limit:
            return await _render(provider, speaker, transcript, source, language,
                                 recent_pairs(db, room_code, source, language),
                                 aloud=not readers.issuperset(groups[language]),
                                 on_text=show if hub else None)

    results = await asyncio.gather(*(one(lang) for lang in groups), return_exceptions=True)
    made: list[dict] = []
    failures: list[dict] = []
    for language, result in zip(groups, results):
        if isinstance(result, asyncio.CancelledError):
            raise result
        if isinstance(result, BaseException):
            err = result if isinstance(result, ApiError) else from_provider_error(result)
            failures.append({"language": language, "listener_ids": groups[language], "error": err})
            continue
        made.append({**result, "listener_ids": groups[language]})
    if not made:
        raise failures[0]["error"]
    if failures:
        log.warning("turn delivered to %d of %d languages", len(made), len(groups))

    # Sarvam took a while: the call may have ended, or the speaker may have deleted their account.
    room, person = db.get_room(room_code), db.get_user(speaker["id"])
    if not room or room["status"] == "ended":
        raise ApiError(409, "conflict", "This call has already ended")
    if not person or person.get("deleted_at"):
        raise ApiError(409, "conflict", "This account was deleted")

    primary = made[0]
    turn_id = db.insert_turn(
        {
            "room_code": room_code,
            "speaker_id": speaker["id"],
            "listener_id": primary["listener_ids"][0],
            "source_language": source,
            "target_language": primary["language"],
            "transcript": transcript,
            "translation": primary["translation"],
            "voice": primary["voice"],
            "stt_ms": max(0, int(stt_ms)),
            "translate_ms": primary["translate_ms"],
            "tts_ms": primary["tts_ms"],
            "client_key": client_key,
        }
    )
    set_turn_speaker_language(db, turn_id, speaker["language"])
    audio_dir.mkdir(parents=True, exist_ok=True)
    stored: list[dict] = []
    for i, r in enumerate(made):
        # The first language keeps the old file name, so /api/audio/{id}.wav still plays it.
        name = f"{turn_id}.wav" if i == 0 else f"{turn_id}-{r['language']}.wav"
        audio = r.pop("audio")
        if audio:
            (audio_dir / name).write_bytes(audio)
        stored.append({**r, "audio_path": name if audio else None})  # None: text only
    db.set_turn_audio(turn_id, stored[0]["audio_path"])
    db.insert_renditions(turn_id, stored)
    return TurnResult(turn=db.get_turn(turn_id), renditions=db.renditions([turn_id]).get(turn_id, []),
                      failures=failures)


async def render_for(*, db: Database, provider, audio_dir: Path, turn: dict, viewer: dict) -> dict:
    """Make a turn heard in the viewer's language when it wasn't (they joined later, or it
    failed at the time), and return the turn as they now see it."""
    viewer_id, language = int(viewer["id"]), viewer["language"]
    renditions = db.renditions([turn["id"]]).get(turn["id"], [])
    if viewer_id != int(turn["speaker_id"]) and pick_rendition(turn, renditions, viewer_id, language) is None:
        speaker = db.get_user(turn["speaker_id"]) or {}
        made = await _render(provider, speaker, turn["transcript"], turn["source_language"], language,
                             recent_pairs(db, turn["room_code"], turn["source_language"], language, turn["id"]))
        audio, name = made.pop("audio"), f"{turn['id']}-{language}.wav"
        if audio:
            (audio_dir / name).write_bytes(audio)
        db.insert_renditions(turn["id"], [{**made, "listener_ids": [viewer_id], "audio_path": name if audio else None}])
        renditions = db.renditions([turn["id"]])[turn["id"]]
    return turn_view(turn, renditions, viewer_id, language)


# ---------------- what each person sees ----------------


def rendition_audio_url(turn: dict, r: dict) -> str | None:
    if r["language"] == turn["target_language"]:
        # The stored language plays from the turn's own file (gone if the speaker deleted their account).
        return sign_url(f"/api/audio/{turn['id']}.wav") if turn.get("audio_path") else None
    if not r.get("audio_path"):
        return None
    return sign_url(f"/api/audio/{turn['id']}/{r['language']}.wav")


def pick_rendition(turn: dict, renditions: list[dict], viewer_id: int, viewer_language: str | None) -> dict | None:
    for r in renditions:
        if viewer_id in r["listener_ids"]:
            return r
    if viewer_language:
        for r in renditions:
            if r["language"] == viewer_language:
                return r
    return None


def turn_view(turn: dict, renditions: list[dict], viewer_id: int, viewer_language: str | None = None) -> dict:
    """The turn object for one person.

    The speaker sees the stored (first) language, like a two-person call. A listener
    sees their own language: ``listener_id`` is them, and ``translation``, ``audio_url``,
    ``target_language``, ``voice`` and the translate/voice timings are theirs. Someone
    whose language was not made (it failed, or they joined later) gets the original only:
    ``rendition_missing`` is true and there is no audio.
    """
    out = turn_out(turn)
    listener_ids: list[int] = []
    for r in renditions:
        listener_ids.extend(x for x in r["listener_ids"] if x not in listener_ids)
    if not listener_ids:
        listener_ids = [int(turn["listener_id"])]
    out["listener_ids"] = listener_ids
    out["renditions"] = [{"language": r["language"], "listener_ids": r["listener_ids"], "voice": r["voice"]}
                         for r in renditions]
    out["rendition_missing"] = False
    if int(viewer_id) == int(turn["speaker_id"]) or not renditions:
        return out
    r = pick_rendition(turn, renditions, int(viewer_id), viewer_language)
    if r is None:
        if int(viewer_id) == int(turn["listener_id"]):
            return out
        out.update({"listener_id": int(viewer_id), "audio_url": None, "rendition_missing": True})
        return out
    out.update({
        "listener_id": int(viewer_id),
        "target_language": r["language"],
        "translation": r["translation"],
        "voice": r["voice"],
        "audio_url": rendition_audio_url(turn, r),
        "timings_ms": {"stt": turn["stt_ms"], "translate": r["translate_ms"], "tts": r["tts_ms"]},
    })
    return out


def turns_for_viewer(db: Database, code: str, viewer: dict) -> list[dict]:
    turns = db.list_turns(code)
    by_turn = db.renditions([t["id"] for t in turns])
    return [turn_view(t, by_turn.get(t["id"], []), int(viewer["id"]), viewer.get("language")) for t in turns]


def personal_rows(db: Database, turns: list[dict], viewer_id: int, viewer_language: str | None = None) -> dict[int, dict]:
    """Stored turn rows with ``translation`` and ``target_language`` swapped for the viewer's
    rendition, for readers that quote "the side the viewer understands" (care notes)."""
    by_turn = db.renditions([t["id"] for t in turns])
    out: dict[int, dict] = {}
    for t in turns:
        row = dict(t)
        if int(viewer_id) != int(t["speaker_id"]):
            r = pick_rendition(t, by_turn.get(t["id"], []), int(viewer_id), viewer_language)
            if r is not None:
                row["translation"] = r["translation"]
                row["target_language"] = r["language"]
        out[int(t["id"])] = row
    return out


# ---------------- who hears a turn, and sending it ----------------


def room_people(db: Database, room: dict) -> dict[int, dict]:
    """Everyone who has been in the call, by id (users that still exist)."""
    out: dict[int, dict] = {}
    for uid in room.get("member_ids") or [room["host_user_id"], room.get("guest_user_id")]:
        u = db.get_user(uid) if uid else None
        if u:
            out[int(u["id"])] = u
    return out


def listeners_for(db: Database, room: dict, speaker_id: int) -> list[dict]:
    """The people in the call now (not left), except the speaker, in join order."""
    ids = room.get("active_ids")
    if ids is None:
        ids = [room["host_user_id"], room.get("guest_user_id")]
    out = []
    for uid in ids:
        if uid and int(uid) != int(speaker_id):
            u = db.get_user(uid)
            if u:
                out.append(u)
    return out


async def deliver(hub, code: str, result: TurnResult, speaker_id: int, languages: dict[int, str],
                  **extra) -> None:
    """Push the turn to everyone, each in their own language, then tell the people whose
    language failed (and the speaker) what went wrong."""
    from .errors import error_body

    await hub.send_each(code, lambda uid: {"type": "turn", "turn": result.view(uid, languages.get(uid), **extra)})
    for f in result.failures:
        err = f["error"]
        await hub.send_to(code, set(f["listener_ids"]) | {int(speaker_id)}, {
            "type": "error", "kind": "rendition", "speaker_id": speaker_id, "user_id": speaker_id,
            "language": f["language"], "listener_ids": f["listener_ids"], **extra,
            **error_body(err.code, err.message),
        })


def failed_summary(result: TurnResult) -> list[dict]:
    """What the speaker is told about languages that could not be made."""
    return [{"language": f["language"], "listener_ids": f["listener_ids"],
             "error": {"code": f["error"].code, "message": f["error"].message}} for f in result.failures]


def missed_summary(turn: dict, renditions: list[dict], listeners: list[dict]) -> list[dict]:
    """``failed_summary`` for a turn already stored: who in the call has no version of it."""
    return [{"language": u["language"], "listener_ids": [int(u["id"])],
             "error": {"code": "upstream_error", "message": "This message could not be translated."}}
            for u in listeners if turn_view(turn, renditions, int(u["id"]), u["language"])["rendition_missing"]]
