"""Family circle, weekly streak + nudges, and translated voice notes."""

from __future__ import annotations

import logging
import os
import secrets
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

from ..audio import check_wav, parse_wav, read_upload
from ..config import TURN_MAX_SECONDS, TURN_MIN_SECONDS, Settings
from ..db import Database, now
from ..deps import current_user, get_db, get_hub, get_settings, provider, rate_limited, require_self, signed_media
from ..errors import ApiError, not_found
from ..family import (
    MAX_NUDGES,
    NUDGE_AFTER_DAYS,
    STARTERS_PER_NUDGE,
    compute_streak,
    days_between,
    local_date,
    parse_time,
    run_note,
    save_note_audio,
)
from ..family_db import FamilyStore, content_key, spoken_names
from ..schemas import user_out
from ..sessions import sign_url
from ..ws import RoomHub

log = logging.getLogger("saath.family")
router = APIRouter(prefix="/api")

NOTE_MAX_SECONDS = TURN_MAX_SECONDS  # same Saaras REST limit as a call turn
NOTE_TEXT_MAX_CHARS = 500  # a typed note; its translation normally still fits one cloned-voice request

# Minutes east of UTC, as the browser reports it (IST is +330). Bounds cover every real zone.
TzQuery = Query(0, ge=-720, le=840, description="Minutes east of UTC for week and day boundaries")


def utc_now() -> datetime:
    """Current time. Tests patch this to move the clock."""
    return datetime.now(timezone.utc)


class NicknameIn(BaseModel):
    nickname: str | None = Field(default=None, max_length=30)

    @field_validator("nickname")
    @classmethod
    def _clean(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = " ".join(v.split())
        return v or None


class ReadIn(BaseModel):
    user_id: int = Field(gt=0)


def _user_or_404(db: Database, user_id: int) -> dict:
    user = db.get_user(user_id)
    if not user:
        raise not_found("User")
    return user


# ---------------- family circle ----------------


def build_family(db: Database, store: FamilyStore, user_id: int, tz: int) -> list[dict]:
    """Everyone this user has shared a room with, most recent call first, then those only linked."""
    today = local_date(utc_now(), tz)
    nicknames = store.nicknames(user_id)
    unread = store.unread_counts(user_id)
    people: dict[int, dict] = {}
    removed = store.removed(user_id)
    rows = [r for r in store.calls_with_others(user_id) if int(r["other_id"]) not in removed]
    users = store.users_by_id(int(r["other_id"]) for r in rows)
    for row in rows:
        other_id = int(row["other_id"])
        entry = people.get(other_id)
        if entry is None:
            other = users.get(other_id)
            if not other:
                continue
            at = parse_time(row["at"])
            entry = people[other_id] = {
                "user": user_out(other),
                "nickname": nicknames.get(other_id),
                "display_name": nicknames.get(other_id) or other["name"],
                "last_call_at": row["at"],
                "days_since_last_call": days_between(local_date(at, tz), today) if at else None,
                "call_count": 0,
                "last_room_code": row["code"],
                "last_summary": None,
                "starters": [],
                "unread_notes": unread.get(other_id, 0),
            }
        entry["call_count"] += 1
        # The newest real memory with this person gives the starters.
        if not entry["starters"] and row["fallback"] is False and row["follow_ups"]:
            entry["starters"] = list(row["follow_ups"])
            entry["last_summary"] = row["summary"]
    linked = [i for i in store.linked(user_id) if i not in people]
    users = store.users_by_id(linked)
    for other_id in linked:
        other = users.get(other_id)
        if other:
            people[other_id] = {
                "user": user_out(other),
                "nickname": nicknames.get(other_id),
                "display_name": nicknames.get(other_id) or other["name"],
                "last_call_at": None,
                "days_since_last_call": None,
                "call_count": 0,
                "last_room_code": None,
                "last_summary": None,
                "starters": [],
                "unread_notes": unread.get(other_id, 0),
            }
    return list(people.values())


@router.get("/users/{user_id}/family")
def get_family(user_id: int, tz: int = TzQuery, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user_or_404(db, user_id)
    return {"family": build_family(db, FamilyStore(db), user_id, tz)}


@router.put("/users/{user_id}/family/{other_id}")
def set_nickname(user_id: int, other_id: int, body: NicknameIn, db: Database = Depends(get_db),
                 me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user_or_404(db, user_id)
    other = _user_or_404(db, other_id)
    store = FamilyStore(db)
    if other_id == user_id or not store.is_family(user_id, other_id):
        raise ApiError(403, "not_family", "You can only name people in your family list")
    store.set_nickname(user_id, other_id, body.nickname, now())
    return {
        "user": user_out(other),
        "nickname": body.nickname,
        "display_name": body.nickname or other["name"],
    }


# ---------------- streak and nudges ----------------


@router.get("/users/{user_id}/streak")
def get_streak(user_id: int, tz: int = TzQuery, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Weekly family streak plus gentle nudges for anyone not called in a week. No model call."""
    require_self(me, user_id)
    _user_or_404(db, user_id)
    store = FamilyStore(db)
    today = local_date(utc_now(), tz)
    days = []
    seen: set[str] = set()
    for row in store.calls_with_others(user_id):
        if row["code"] in seen:
            continue  # a group call is one call, however many people were in it
        seen.add(row["code"])
        at = parse_time(row["at"])
        if at:
            days.append(local_date(at, tz))
    streak = compute_streak(days, today)

    family = build_family(db, store, user_id, tz)
    due = [
        f for f in family
        if f["days_since_last_call"] is not None and f["days_since_last_call"] >= NUDGE_AFTER_DAYS
    ]
    due.sort(key=lambda f: f["days_since_last_call"], reverse=True)
    nudges = [
        {
            "user": f["user"],
            "nickname": f["nickname"],
            "display_name": f["display_name"],
            "days_since_last_call": f["days_since_last_call"],
            "last_call_at": f["last_call_at"],
            "starters": f["starters"][:STARTERS_PER_NUDGE],
        }
        for f in due[:MAX_NUDGES]
    ]
    return {"user_id": user_id, **streak, "total_calls": len(days), "nudges": nudges}


# ---------------- voice notes ----------------


def note_out(n: dict, users: dict[int, dict]) -> dict:
    sender = users.get(n["sender_id"])
    recipient = users.get(n["recipient_id"])
    return {
        "id": n["id"],
        "sender_id": n["sender_id"],
        "recipient_id": n["recipient_id"],
        "sender": user_out(sender) if sender else None,
        "recipient": user_out(recipient) if recipient else None,
        "reply_to_id": n["reply_to_id"],
        "source_language": n["source_language"],
        "target_language": n["target_language"],
        "transcript": n["transcript"],
        "translation": n["translation"],
        "voice": n["voice"],
        "audio_url": sign_url(f"/api/note-audio/{n['id']}.wav") if n["audio_path"] else None,
        "duration_s": round(n["duration_ms"] / 1000, 1),
        "created_at": n["created_at"],
        "read_at": n["read_at"],
        "unread": n["read_at"] is None,
    }


def _users_for(db: Database, notes: list[dict]) -> dict[int, dict]:
    ids = {n["sender_id"] for n in notes} | {n["recipient_id"] for n in notes}
    return FamilyStore(db).users_by_id(ids)


@router.post("/notes")
async def send_note(
    sender_id: int = Form(..., gt=0),
    recipient_id: int = Form(..., gt=0),
    reply_to_id: int | None = Form(None, gt=0),
    audio: UploadFile | None = File(None),
    text: str | None = Form(None),
    client_key: str | None = Form(None, min_length=8, max_length=64),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    hub: RoomHub = Depends(get_hub),
    me: dict = Depends(rate_limited("notes")),
):
    require_self(me, sender_id)
    sender = _user_or_404(db, sender_id)
    recipient = _user_or_404(db, recipient_id)
    if sender_id == recipient_id:
        raise ApiError(400, "bad_input", "Send a note to someone else")
    store = FamilyStore(db)
    if not store.is_family(sender_id, recipient_id):
        raise ApiError(403, "not_family", "You can send notes to people you have called on Saath")
    if reply_to_id is not None:
        original = store.get_note(reply_to_id)
        if not original or {original["sender_id"], original["recipient_id"]} != {sender_id, recipient_id}:
            raise not_found("Note to reply to")

    wav = await read_upload(audio) if text is None else b""
    client_key = content_key(client_key, recipient_id, reply_to_id, text, wav)
    # The same key again is a retry after a lost answer: wait for the first try, then return its note.
    async with hub.send_lock("note", sender_id, client_key or secrets.token_hex(8)):
        sent = store.find_sent_note(sender_id, client_key) if client_key else None
        if sent:
            return note_out(sent, _users_for(db, [sent]))
        if text is not None:
            text = " ".join(text.split())
            if audio is not None:
                raise ApiError(400, "bad_input", "Send a recording or text, not both")
            if not text:
                raise ApiError(400, "bad_input", "The note is empty")
            if len(text) > NOTE_TEXT_MAX_CHARS:
                raise ApiError(400, "bad_input", f"A typed note can have at most {NOTE_TEXT_MAX_CHARS} characters")
            result = await run_note(provider=sarvam, sender=sender, recipient=recipient, text=text)
            try:
                duration_s = parse_wav(result["audio"]).duration_s
            except ValueError:
                duration_s = 0.0
        else:
            duration_s = check_wav(wav, min_s=TURN_MIN_SECONDS, max_s=NOTE_MAX_SECONDS, label="Voice note").duration_s
            result = await run_note(provider=sarvam, sender=sender, recipient=recipient, wav=wav,
                                    names=spoken_names(db, sender, [recipient]))
        note_id = store.insert_note(
            {
                "sender_id": sender_id,
                "recipient_id": recipient_id,
                "reply_to_id": reply_to_id,
                "client_key": client_key,
                "duration_ms": int(round(duration_s * 1000)),
                **{k: v for k, v in result.items() if k != "audio"},
            },
            now(),
            lambda new_id: save_note_audio(settings.audio_dir, new_id, result["audio"]),
        )
        log.info("voice note %s from user %s to user %s", note_id, sender_id, recipient_id)
        note = store.get_note(note_id)
        return note_out(note, {sender_id: sender, recipient_id: recipient})


@router.get("/users/{user_id}/notes")
def list_notes(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user_or_404(db, user_id)
    store = FamilyStore(db)
    inbox = store.inbox(user_id)
    sent = store.sent(user_id)
    users = _users_for(db, inbox + sent)
    return {
        "inbox": [note_out(n, users) for n in inbox],
        "sent": [note_out(n, users) for n in sent],
        "unread": sum(store.unread_counts(user_id).values()),
    }


@router.post("/notes/{note_id}/read")
def mark_read(note_id: int, body: ReadIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, body.user_id)
    store = FamilyStore(db)
    note = store.get_note(note_id)
    if not note:
        raise not_found("Note")
    if body.user_id != note["recipient_id"]:
        raise ApiError(403, "not_recipient", "Only the person a note was sent to can mark it read")
    store.mark_note_read(note_id, now())
    note = store.get_note(note_id)
    return note_out(note, _users_for(db, [note]))


@router.get("/note-audio/{note_id}.wav", dependencies=[Depends(signed_media)])
def note_audio(note_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
    note = FamilyStore(db).get_note(note_id)
    if not note or not note["audio_path"]:
        raise not_found("Audio")
    # The file name comes from our own database, never from the request.
    path = settings.audio_dir / os.path.basename(note["audio_path"])
    if not path.is_file():
        raise not_found("Audio")
    return FileResponse(path, media_type="audio/wav")
