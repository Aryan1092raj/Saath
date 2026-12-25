"""Share a photo in a call, hear the call recap, and Roman-script captions.

Sarvam products: Sarvam Vision (Document AI parse), Language Identification,
Sarvam-Translate, Bulbul v4 Flash and Transliteration.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ..config import LANGUAGES, MAX_UPLOAD_BYTES, Settings, rendition_concurrency
from ..db import Database
from ..deps import current_user, get_db, get_hub, get_settings, provider, rate_limited, require_self, signed_media
from ..errors import ApiError, error_body, from_provider_error, not_found
from ..group import listener_groups, listeners_for
from ..pipeline import _call
from ..share_pipeline import (
    SHARE_MAX_CHARS,
    clip,
    detect_source,
    plain_text,
    recap_text,
    romanise,
    speak_long,
    translate_long,
)
from .. import share_store as store
from ..sessions import sign_url
from ..ws import RoomHub
from .rooms import _code, _room_or_404

log = logging.getLogger("saath.share")
router = APIRouter()

SHARE_MAX_BYTES = MAX_UPLOAD_BYTES  # 5 MB
ROMAN_MAX_TURNS = 50


# ---------- shapes ----------

class UserBody(BaseModel):
    user_id: int = Field(gt=0)


class RomanBatchIn(BaseModel):
    user_id: int = Field(gt=0)
    turn_ids: list[int] = Field(min_length=1, max_length=ROMAN_MAX_TURNS)


def share_out(s: dict) -> dict:
    audio = f"/api/shares/{s['id']}/audio.wav"
    if s.get("extra_language"):
        audio += f"?language={s['target_language']}"
    return {
        "id": s["id"],
        "room_code": s["room_code"],
        "sharer_id": s["sharer_id"],
        "listener_id": s["listener_id"],
        "kind": s["kind"],
        "source_language": s["source_language"],
        "target_language": s["target_language"],
        "original_text": s["original_text"],
        "translation": s["translation"],
        "truncated": bool(s["truncated"]),
        "image_url": sign_url(f"/api/shares/{s['id']}/image") if s["kind"] == "image" and s["file_path"] else None,
        "audio_url": sign_url(audio) if s["audio_path"] else None,
        "created_at": s["created_at"],
    }


# ---------- helpers ----------

def _member(room: dict, user_id: int) -> None:
    if user_id not in room.get("member_ids", (room["host_user_id"], room["guest_user_id"])):
        raise ApiError(403, "not_in_room", "You are not part of this call")


def _dir(settings: Settings, name: str) -> Path:
    path = settings.audio_dir / name
    path.mkdir(parents=True, exist_ok=True)
    return path


def sniff_file(data: bytes) -> tuple[str, str, str]:
    """(kind, mime, extension) from the file's first bytes; never trust the client's type."""
    if data[:3] == b"\xff\xd8\xff":
        return "image", "image/jpeg", "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image", "image/png", "png"
    if data[:5] == b"%PDF-":
        return "pdf", "application/pdf", "pdf"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        # Sarvam Vision reads PDF, PNG and JPG; the web app converts WEBP to JPG before upload.
        raise ApiError(415, "bad_file", "WEBP photos aren't supported. Send a JPG, PNG or PDF.")
    raise ApiError(415, "bad_file", "Send a photo (JPG or PNG) or a PDF.")


_PDF_PAGE = re.compile(rb"/Type\s*/Page(?!s)")


def pdf_page_count(data: bytes) -> int:
    """Rough page count from page objects. 0 when pages sit in compressed object streams."""
    return len(_PDF_PAGE.findall(data))


async def _read_file(upload: UploadFile | None) -> bytes:
    if upload is None:
        raise ApiError(400, "bad_file", "Choose a photo or PDF to share")
    data = await upload.read(SHARE_MAX_BYTES + 1)
    if len(data) > SHARE_MAX_BYTES:
        raise ApiError(413, "file_too_large", f"The file is larger than {SHARE_MAX_BYTES // (1024 * 1024)} MB")
    if not data:
        raise ApiError(400, "bad_file", "The file is empty")
    return data


def _serve(path: Path, media_type: str) -> FileResponse:
    if not path.is_file():
        raise not_found("File")
    return FileResponse(
        path,
        media_type=media_type,
        headers={"X-Content-Type-Options": "nosniff", "Content-Disposition": "inline"},
    )


# ---------- share a photo ----------

@router.post("/api/rooms/{code}/shares")
async def create_share(
    code: str,
    user_id: int = Form(..., gt=0),
    file: UploadFile | None = File(None),
    language: str | None = Form(None),
    db: Database = Depends(get_db),
    hub: RoomHub = Depends(get_hub),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("shares")),
):
    require_self(me, user_id)
    room = _room_or_404(db, code)
    _member(room, user_id)
    if room["status"] == "ended":
        raise ApiError(409, "conflict", "This call has already ended")
    if room["status"] != "active" or not room["guest_user_id"]:
        raise ApiError(409, "conflict", "The other person has not joined yet")
    if language is not None and language not in LANGUAGES:
        raise ApiError(400, "bad_input", "Unknown document language")

    data = await _read_file(file)
    kind, mime, ext = sniff_file(data)
    if kind == "pdf" and pdf_page_count(data) > 1:
        raise ApiError(400, "bad_file", "Share one page at a time. This PDF has more than one page.")

    sharer = db.get_user(user_id)
    listener_id = room["guest_user_id"] if user_id == room["host_user_id"] else room["host_user_id"]
    listeners = listeners_for(db, room, user_id) or [db.get_user(listener_id)]
    listener = listeners[0]
    code = room["code"]

    share_id = store.create_share(
        db, room_code=code, sharer_id=user_id, listener_id=listener["id"], kind=kind, mime=mime,
        target_language=listener["language"],
    )
    # The stored name comes from our own id and the sniffed type, never from the upload.
    path = _dir(settings, "shares") / f"{share_id}.{ext}"
    path.write_bytes(data)
    store.set_share_file(db, share_id, path.name)

    await hub.broadcast(code, {"type": "share_processing", "user_id": user_id, "share_id": share_id})
    try:
        doc_lang = language or sharer["language"]
        parsed = await _call(sarvam.parse_document, data, f"share.{ext}", mime, doc_lang)
        raw = (parsed.get("text") if isinstance(parsed, dict) else "") or ""
        original, truncated = clip(plain_text(raw), SHARE_MAX_CHARS)
        if not original:
            raise ApiError(422, "no_text", "No writing was found in that photo. Try a closer, brighter shot.")
        source = await detect_source(sarvam, original, doc_lang)
        limit = asyncio.Semaphore(rendition_concurrency())

        async def translated(lang: str) -> str:
            async with limit:
                return await translate_long(sarvam, original, source, lang)

        languages = list(listener_groups(listeners))
        results = await asyncio.gather(*map(translated, languages), return_exceptions=True)
        done = {}
        for lang, text in zip(languages, results):
            if isinstance(text, BaseException):
                log.warning("share %d: no %s translation (%s)", share_id, lang, type(text).__name__)
            else:
                done[lang] = text
        if not done:
            raise results[0]
    except Exception as exc:
        if not isinstance(exc, ApiError):
            exc = from_provider_error(exc)
        store.fail_share(db, share_id)
        path.unlink(missing_ok=True)
        await hub.broadcast(
            code, {"type": "error", "kind": "share", "user_id": user_id, "share_id": share_id,
                   **error_body(exc.code, exc.message)},
        )
        raise exc from None
    store.finish_share(
        db, share_id, source_language=source, original_text=original, translations=done, truncated=truncated,
    )
    share = store.get_share(db, share_id)
    await hub.send_each(code, lambda uid: {"type": "share", "share": _for_viewer(db, share, uid)})
    return _for_viewer(db, share, user_id)


@router.get("/api/rooms/{code}/shares")
def list_shares(code: str, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    room = _room_or_404(db, code)
    _member(room, me["id"])
    return {"shares": [_for_viewer(db, s, me["id"]) for s in store.list_shares(db, room["code"])]}


def _for_viewer(db: Database, share: dict, user_id: int) -> dict:
    """Listeners get their own language; the sharer gets the first listener's, like a turn."""
    if user_id == share["sharer_id"]:
        return share_out(share)
    return share_out(store.in_language(db, share, db.get_user(user_id)["language"]))


def _share_or_404(db: Database, share_id: int) -> dict:
    share = store.get_share(db, share_id)
    if not share:
        raise not_found("Share")
    return share


@router.get("/api/shares/{share_id}/image", dependencies=[Depends(signed_media)])
def share_image(share_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
    share = _share_or_404(db, share_id)
    if share["kind"] != "image" or not share["file_path"]:
        raise not_found("Image")
    return _serve(settings.audio_dir / "shares" / os.path.basename(share["file_path"]), share["mime"])


@router.post("/api/shares/{share_id}/speak")
async def speak_share(
    share_id: int,
    body: UserBody,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("speak")),
):
    require_self(me, body.user_id)
    share = _share_or_404(db, share_id)
    room = _room_or_404(db, share["room_code"])
    _member(room, body.user_id)
    if share["status"] != "ready":
        raise ApiError(409, "conflict", "This photo is still being read")
    if body.user_id != share["sharer_id"]:
        share = store.in_language(db, share, me["language"])
    if not share["audio_path"]:
        lang = share["target_language"]
        audio = await speak_long(sarvam, share["translation"], lang)
        path = _dir(settings, "shares") / f"{share_id}-read-{lang}.wav"
        path.write_bytes(audio)
        store.set_share_audio(db, share_id, lang, path.name)
        share = {**share, "audio_path": path.name}
    return {"audio_url": share_out(share)["audio_url"]}


@router.get("/api/shares/{share_id}/audio.wav", dependencies=[Depends(signed_media)])
def share_audio(share_id: int, language: str | None = None, db: Database = Depends(get_db),
                settings: Settings = Depends(get_settings)):
    share = store.in_language(db, _share_or_404(db, share_id), language)
    if not share["audio_path"]:
        raise not_found("Audio")
    return _serve(settings.audio_dir / "shares" / os.path.basename(share["audio_path"]), "audio/wav")


# ---------- spoken recap ----------

@router.post("/api/rooms/{code}/recap")
async def recap(
    code: str,
    body: UserBody,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("recaps")),
):
    require_self(me, body.user_id)
    room = _room_or_404(db, code)
    _member(room, body.user_id)
    call = db.get_call(room["code"])
    if not call:
        raise ApiError(409, "conflict", "The call memory isn't ready yet")
    user = db.get_user(body.user_id)
    language = user["language"]
    cached = store.get_recap(db, room["code"], body.user_id, language)
    if cached and (_dir(settings, "recaps") / os.path.basename(cached["audio_path"])).is_file():
        return _recap_out(room["code"], body.user_id, language, cached["text"], True)

    english = recap_text(call["summary"], json.loads(call["follow_ups_json"]))
    text = await translate_long(sarvam, english, "en-IN", language)
    audio = await speak_long(sarvam, text, language)
    # Our own values only: room codes use a fixed alphabet, ids are ints, language is checked.
    path = _dir(settings, "recaps") / f"{room['code']}-{body.user_id}-{language}.wav"
    path.write_bytes(audio)
    store.save_recap(db, room["code"], body.user_id, language, text, path.name)
    return _recap_out(room["code"], body.user_id, language, text, False)


def _recap_out(code: str, user_id: int, language: str, text: str, cached: bool) -> dict:
    return {
        "text": text,
        "language": language,
        "audio_url": sign_url(f"/api/rooms/{code}/recap/{user_id}.wav"),
        "cached": cached,
    }


@router.get("/api/rooms/{code}/recap/{user_id}.wav", dependencies=[Depends(signed_media)])
def recap_audio(code: str, user_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
    user = db.get_user(user_id)
    if not user:
        raise not_found("Recap")
    row = store.get_recap(db, _code(code), user_id, user["language"])
    if not row:
        raise not_found("Recap")
    return _serve(settings.audio_dir / "recaps" / os.path.basename(row["audio_path"]), "audio/wav")


# ---------- Roman-script captions ----------

async def _roman_for(db: Database, sarvam, turn: dict, side: str, cache: dict) -> str | None:
    key = (turn["id"], side)
    if key in cache:
        return cache[key] or None
    text = turn["transcript"] if side == "transcript" else turn["translation"]
    language = turn["source_language"] if side == "transcript" else turn["target_language"]
    roman = await romanise(sarvam, text, language)
    # Cache "" for text that needs no Roman version, so we never ask twice.
    store.save_roman(db, turn["id"], side, roman or "")
    return roman


@router.get("/api/turns/{turn_id}/roman")
async def turn_roman(
    turn_id: int,
    user_id: int = Query(..., gt=0),
    side: str = Query("translation", pattern="^(transcript|translation)$"),
    db: Database = Depends(get_db),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("romans")),
):
    require_self(me, user_id)
    turn = db.get_turn(turn_id)
    if not turn:
        raise not_found("Turn")
    _member(_room_or_404(db, turn["room_code"]), user_id)
    cache = store.get_romans(db, [turn_id])
    return {"turn_id": turn_id, "side": side, "text": await _roman_for(db, sarvam, turn, side, cache)}


@router.post("/api/rooms/{code}/roman")
async def room_roman(code: str, body: RomanBatchIn, db: Database = Depends(get_db), sarvam=Depends(provider),
                     me: dict = Depends(rate_limited("romans"))):
    require_self(me, body.user_id)
    room = _room_or_404(db, code)
    _member(room, body.user_id)
    wanted = set(body.turn_ids)
    turns = [t for t in db.list_turns(room["code"]) if t["id"] in wanted]
    cache = store.get_romans(db, [t["id"] for t in turns])
    captions: dict[str, dict] = {}
    for t in turns:
        try:
            captions[str(t["id"])] = {
                "transcript": await _roman_for(db, sarvam, t, "transcript", cache),
                "translation": await _roman_for(db, sarvam, t, "translation", cache),
            }
        except ApiError as exc:
            if exc.code in ("out_of_credit", "bad_key", "rate_limited"):
                raise
            log.info("roman caption failed for turn %s: %s", t["id"], exc.code)
    return {"captions": captions}
