"""Voice letters: record a long letter, Sarvam Dictate writes it, it arrives translated."""

from __future__ import annotations

import logging
import re
import secrets

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .. import letters as lt
from ..audio import read_upload
from ..config import Settings
from ..db import Database
from ..deps import current_user, get_db, get_hub, get_settings, provider, rate_limited, require_self, signed_media
from ..errors import ApiError, not_found
from ..family_db import FamilyStore, content_key, spoken_names
from ..sessions import sign_url
from ..ws import RoomHub

log = logging.getLogger("saath.letters")
router = APIRouter(prefix="/api")


class LetterUserIn(BaseModel):
    user_id: int = Field(gt=0)


def _user(db: Database, user_id: int) -> dict:
    u = db.get_user(user_id)
    if not u:
        raise not_found("User")
    return u


def _people(db: Database, *rows: dict) -> dict[int, dict]:
    ids = {r["sender_id"] for r in rows} | {r["recipient_id"] for r in rows}
    return FamilyStore(db).users_by_id(ids)


def _letter_for(db: Database, letter_id: int, user_id: int) -> dict:
    letter = lt.get_letter(db, letter_id)
    if not letter or user_id not in (letter["sender_id"], letter["recipient_id"]):
        # Same answer whether it doesn't exist or isn't theirs, so ids can't be probed.
        raise not_found("Letter")
    return letter


def _store_letter(db: Database, settings: Settings, fields: dict) -> dict:
    letter = lt.get_letter(db, lt.insert_letter(db, fields))
    return lt.letter_out(letter, _people(db, letter), settings.audio_dir, fields["sender_id"])


def _refuse_sealed(letter: dict, user_id: int) -> None:
    if lt.is_sealed(letter, user_id):
        raise ApiError(409, "conflict", "This letter is sealed until its day")


@router.post("/letters")
async def create_letter(
    sender_id: int = Form(..., gt=0),
    recipient_id: int = Form(..., gt=0),
    audio: list[UploadFile] = File([]),
    text: str | None = Form(None),
    client_key: str | None = Form(None, min_length=8, max_length=64),
    open_on: str | None = Form(None, max_length=10),
    tz: int = Form(0, ge=-720, le=840),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    hub: RoomHub = Depends(get_hub),
    me: dict = Depends(rate_limited("letters")),
):
    require_self(me, sender_id)
    sender = _user(db, sender_id)
    recipient = _user(db, recipient_id)
    if sender_id == recipient_id:
        raise ApiError(400, "bad_input", "A letter needs someone else to go to")
    if not FamilyStore(db).is_family(sender_id, recipient_id):
        raise ApiError(403, "not_family", "You can only write to people you have called")
    if len(audio) > lt.LETTER_MAX_CHUNKS:
        raise ApiError(400, "audio_too_long", f"A letter can have at most {lt.LETTER_MAX_CHUNKS} parts")

    opens_at = lt.opens_at_from(open_on, tz)  # before any Sarvam call, so a bad day costs nothing

    if text is not None:
        text = re.sub(r"\n{3,}", "\n\n", text.replace("\r\n", "\n")).strip()
        if audio:
            raise ApiError(400, "bad_input", "Send a recording or text, not both")
        if not text:
            raise ApiError(400, "bad_input", "The letter is empty")
        if len(text) > lt.LETTER_TYPED_MAX_CHARS:
            raise ApiError(400, "bad_input", f"A typed letter can have at most {lt.LETTER_TYPED_MAX_CHARS} characters")
        client_key = content_key(client_key, recipient_id, open_on, text)
        # The same key again is a retry after a lost answer: wait for the first try, then return its letter.
        async with hub.send_lock("letter", sender_id, client_key or secrets.token_hex(8)):
            sent_id = lt.find_sent_letter(db, sender_id, client_key) if client_key else None
            if sent_id:
                letter = lt.get_letter(db, sent_id)
                return lt.letter_out(letter, _people(db, letter), settings.audio_dir, sender_id)
            fields = await lt.run_typed_letter(provider=sarvam, text=text, sender=sender, recipient=recipient)
            return _store_letter(db, settings, {**fields, "sender_id": sender_id, "recipient_id": recipient_id,
                                                "duration_ms": 0, "chunk_count": 0, "opens_at": opens_at,
                                                "client_key": client_key})

    # Keep a running total so a huge letter is refused before every part is read.
    chunks: list[bytes] = []
    total = 0
    for part in audio:
        data = await read_upload(part, label="Letter part")
        total += len(data)
        if total > lt.LETTER_MAX_BYTES:
            raise ApiError(413, "audio_too_long", "The letter is too large to upload")
        chunks.append(data)
    keep, seconds = lt.check_chunks(chunks)
    fields = await lt.run_letter(provider=sarvam, chunks=keep, sender=sender, recipient=recipient,
                                 names=spoken_names(db, sender, [recipient]))
    return _store_letter(db, settings, {
        **fields,
        "sender_id": sender_id,
        "recipient_id": recipient_id,
        "duration_ms": int(round(seconds * 1000)),
        "chunk_count": len(keep),
        "opens_at": opens_at,
    })


@router.get("/users/{user_id}/letters")
def list_letters(user_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings),
                 me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user(db, user_id)
    inbox = lt.inbox(db, user_id)
    sent = lt.sent(db, user_id)
    people = _people(db, *inbox, *sent)
    return {
        "inbox": [lt.letter_out(x, people, settings.audio_dir, user_id) for x in inbox],
        "sent": [lt.letter_out(x, people, settings.audio_dir, user_id) for x in sent],
        "unread": sum(1 for x in inbox if x["read_at"] is None and not lt.is_sealed(x, user_id)),
    }


@router.get("/letters/{letter_id}")
def get_letter(
    letter_id: int,
    user_id: int = Query(..., gt=0),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    me: dict = Depends(current_user),
):
    require_self(me, user_id)
    letter = _letter_for(db, letter_id, user_id)
    return lt.letter_out(letter, _people(db, letter), settings.audio_dir, user_id)


@router.post("/letters/{letter_id}/read")
def read_letter(
    letter_id: int, body: LetterUserIn, db: Database = Depends(get_db), settings: Settings = Depends(get_settings),
    me: dict = Depends(current_user),
):
    require_self(me, body.user_id)
    letter = _letter_for(db, letter_id, body.user_id)
    if body.user_id != letter["recipient_id"]:
        raise ApiError(403, "not_recipient", "Only the person it was sent to can mark it read")
    _refuse_sealed(letter, body.user_id)
    lt.mark_read(db, letter_id)
    letter = lt.get_letter(db, letter_id)
    return lt.letter_out(letter, _people(db, letter), settings.audio_dir, body.user_id)


@router.post("/letters/{letter_id}/speak")
async def speak_letter(
    letter_id: int,
    body: LetterUserIn,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("speak")),
):
    """"Read it to me": the translation, spoken once and cached."""
    require_self(me, body.user_id)
    letter = _letter_for(db, letter_id, body.user_id)
    _refuse_sealed(letter, body.user_id)
    if lt.audio_file(settings.audio_dir, letter):
        return {"audio_url": sign_url(f"/api/letters/{letter_id}/audio.wav"), "voice": letter["voice"], "cached": True}
    audio, voice = await lt.speak_letter(provider=sarvam, letter=letter, sender=db.get_user(letter["sender_id"]))
    name = lt.save_audio(settings.audio_dir, letter_id, audio)
    lt.set_audio(db, letter_id, name, voice)
    return {"audio_url": sign_url(f"/api/letters/{letter_id}/audio.wav"), "voice": voice, "cached": False}


@router.get("/letters/{letter_id}/audio.wav", dependencies=[Depends(signed_media)])
def letter_audio(letter_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
    letter = lt.get_letter(db, letter_id)
    path = lt.audio_file(settings.audio_dir, letter) if letter else None
    if not path:
        raise not_found("Letter audio")
    return FileResponse(path, media_type="audio/wav", headers={"X-Content-Type-Options": "nosniff"})
