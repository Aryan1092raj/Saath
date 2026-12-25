"""Voice wishes: draft with Sarvam 105B, translate with Mayura, send in your own voice.
Also birthdays and anniversaries per family member, and what is coming up."""

from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

from .. import wishes as wl
from ..audio import parse_wav
from ..config import Settings
from ..db import Database, now
from ..deps import current_user, get_db, get_settings, provider, rate_limited, require_self, signed_media
from ..errors import ApiError, not_found
from ..family import local_date, save_note_audio
from ..family_db import FamilyStore
from ..sessions import sign_url
from . import family as family_routes
from .family import TzQuery, build_family

log = logging.getLogger("saath.wishes")
router = APIRouter(prefix="/api")

Style = Literal["classic-colloquial", "formal", "modern-colloquial"]


def _clean(v: str | None) -> str | None:
    if v is None:
        return None
    return " ".join(v.split())


class WishIn(BaseModel):
    sender_id: int = Field(gt=0)
    recipient_id: int = Field(gt=0)
    occasion: str
    note: str = Field(default="", max_length=wl.NOTE_MAX_CHARS)
    style: Style = wl.DEFAULT_STYLE
    tz: int = Field(default=0, ge=-720, le=840)

    @field_validator("occasion")
    @classmethod
    def _occasion(cls, v: str) -> str:
        if v not in wl.OCCASIONS:
            raise ValueError(f"occasion must be one of {', '.join(wl.OCCASIONS)}")
        return v

    @field_validator("note")
    @classmethod
    def _note(cls, v: str) -> str:
        return _clean(v) or ""


class WishEdit(BaseModel):
    user_id: int = Field(gt=0)
    text: str | None = Field(default=None, min_length=1, max_length=wl.WISH_MAX_CHARS)
    translation: str | None = Field(default=None, min_length=1, max_length=wl.TRANSLATION_MAX_CHARS)
    card_line: str | None = Field(default=None, min_length=1, max_length=wl.CARD_LINE_MAX_CHARS)
    style: Style | None = None

    @field_validator("text", "card_line")
    @classmethod
    def _text(cls, v: str | None) -> str | None:
        v = _clean(v)
        if v is not None and not v:
            raise ValueError("is empty")
        return v

    @field_validator("translation")
    @classmethod
    def _translation(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v:
            raise ValueError("is empty")
        return v


class WishUser(BaseModel):
    user_id: int = Field(gt=0)


class RegenerateIn(BaseModel):
    user_id: int = Field(gt=0)
    note: str | None = Field(default=None, max_length=wl.NOTE_MAX_CHARS)
    tz: int = Field(default=0, ge=-720, le=840)


class DatesIn(BaseModel):
    """Leave a field out to keep it; send null to clear it."""

    birthday: str | None = Field(default=None, max_length=10)
    anniversary: str | None = Field(default=None, max_length=10)


def _user(db: Database, user_id: int) -> dict:
    u = db.get_user(user_id)
    if not u:
        raise not_found("User")
    return u


def _people(db: Database, *rows: dict) -> dict[int, dict]:
    ids = {r["sender_id"] for r in rows} | {r["recipient_id"] for r in rows}
    return {uid: u for uid in ids if (u := db.get_user(uid))}


def _wish_for(db: Database, wish_id: int, user_id: int) -> dict:
    w = wl.get_wish(db, wish_id)
    # A draft is only the sender's; a sent wish is both people's. Same 404 either way.
    if not w or user_id not in (w["sender_id"], w["recipient_id"]) or (
        w["status"] == "draft" and user_id != w["sender_id"]
    ):
        raise not_found("Wish")
    return w


def _draft_for(db: Database, wish_id: int, user_id: int) -> dict:
    w = _wish_for(db, wish_id, user_id)
    if user_id != w["sender_id"]:
        raise not_found("Wish")
    if w["status"] != "draft":
        raise ApiError(409, "already_sent", "This wish has already been sent")
    return w


def _out(db: Database, w: dict, viewer: int, settings: Settings) -> dict:
    return wl.wish_out(w, _people(db, w), viewer, settings.audio_dir)


def _display_name(store: FamilyStore, owner_id: int, other: dict) -> str:
    return store.nicknames(owner_id).get(int(other["id"])) or other["name"]


async def _compose(db: Database, sarvam, sender: dict, recipient: dict, occasion: str, note: str, style: str,
                   tz: int) -> dict:
    """Write + translate a wish. Returns the fields to store."""
    store = FamilyStore(db)
    name = _display_name(store, sender["id"], recipient)
    memories = wl.recent_memories(store, sender["id"], recipient["id"], local_date(family_routes.utc_now(), tz))
    draft, source, fallback = await wl.write_wish(
        provider=sarvam, sender=sender, recipient_name=name, recipient_language=recipient["language"],
        occasion=occasion, note=note, memories=memories,
    )
    target = recipient["language"]
    translation, translator = await wl.translate_wish(sarvam, draft["wish"], source, target, style)
    card_tr, _ = await wl.translate_wish(sarvam, draft["card_line"], source, target, style)
    return {
        "source_language": source,
        "target_language": target,
        "card_line": draft["card_line"],
        "card_line_translation": card_tr,
        "text": draft["wish"],
        "translation": translation,
        "translator": translator,
        "fallback": fallback,
        "memories_used": len(memories),
        "personal_note": note,
        "style": style,
    }


# ---------------- occasions and dates ----------------


@router.get("/wishes/occasions")
def list_occasions():
    return {"occasions": wl.occasions_out(), "styles": list(wl.STYLES)}


@router.get("/users/{user_id}/family-dates")
def family_dates(user_id: int, tz: int = TzQuery, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user(db, user_id)
    stored = wl.dates_for(db, user_id)
    family = build_family(db, FamilyStore(db), user_id, tz)
    return {
        "dates": [
            {
                "user": m["user"],
                "display_name": m["display_name"],
                "birthday": wl.date_out(stored.get(int(m["user"]["id"]), {}).get("birthday")),
                "anniversary": wl.date_out(stored.get(int(m["user"]["id"]), {}).get("anniversary")),
            }
            for m in family
        ]
    }


@router.put("/users/{user_id}/family/{other_id}/dates")
def set_family_dates(user_id: int, other_id: int, body: DatesIn, db: Database = Depends(get_db),
                     me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user(db, user_id)
    other = _user(db, other_id)
    if other_id == user_id or not FamilyStore(db).is_family(user_id, other_id):
        raise ApiError(403, "not_family", "You can only add dates for people you have called")
    sent = body.model_fields_set
    parsed: dict[str, tuple | None] = {}
    for kind in wl.DATE_KINDS:
        if kind not in sent:
            continue
        raw = getattr(body, kind)
        if raw is None or not raw.strip():
            parsed[kind] = None
            continue
        try:
            parsed[kind] = wl.parse_date_value(raw)
        except ValueError as exc:
            raise ApiError(400, "bad_input", f"{kind}: {exc}") from None
    for kind, value in parsed.items():
        wl.set_date(db, user_id, other_id, kind, value)
    stored = wl.dates_for(db, user_id).get(other_id, {})
    from ..schemas import user_out

    return {
        "user": user_out(other),
        "birthday": wl.date_out(stored.get("birthday")),
        "anniversary": wl.date_out(stored.get("anniversary")),
    }


@router.get("/users/{user_id}/occasions/upcoming")
def upcoming_occasions(
    user_id: int,
    tz: int = TzQuery,
    days: int = Query(wl.UPCOMING_DAYS, ge=1, le=366),
    db: Database = Depends(get_db),
    me: dict = Depends(current_user),
):
    require_self(me, user_id)
    _user(db, user_id)
    family = build_family(db, FamilyStore(db), user_id, tz)
    today = local_date(family_routes.utc_now(), tz)
    return {"today": today.isoformat(), "upcoming": wl.upcoming(db, user_id, family, today, days)}


# ---------------- wishes ----------------


@router.post("/wishes")
async def draft_wish(
    body: WishIn,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("wishes")),
):
    """Write a draft. Nothing is sent and no audio is made until the sender asks."""
    require_self(me, body.sender_id)
    sender = _user(db, body.sender_id)
    recipient = _user(db, body.recipient_id)
    if body.sender_id == body.recipient_id:
        raise ApiError(400, "bad_input", "Send a wish to someone else")
    if not FamilyStore(db).is_family(body.sender_id, body.recipient_id):
        raise ApiError(403, "not_family", "You can send wishes to people you have called on Saath")
    fields = await _compose(db, sarvam, sender, recipient, body.occasion, body.note, body.style, body.tz)
    wish_id = wl.insert_wish(db, {**fields, "sender_id": sender["id"], "recipient_id": recipient["id"],
                                  "occasion": body.occasion})
    log.info("wish draft %s (%s) fallback=%s", wish_id, body.occasion, fields["fallback"])
    return _out(db, wl.get_wish(db, wish_id), sender["id"], settings)


@router.get("/users/{user_id}/wishes")
def list_wishes(user_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings),
                me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user(db, user_id)
    boxes = wl.list_wishes(db, user_id)
    rows = boxes["inbox"] + boxes["sent"] + boxes["drafts"]
    people = _people(db, *rows)
    shaped = {k: [wl.wish_out(w, people, user_id, settings.audio_dir) for w in v] for k, v in boxes.items()}
    return {**shaped, "unread": sum(1 for w in shaped["inbox"] if w["unread"])}


@router.get("/wishes/{wish_id}")
def get_wish(
    wish_id: int,
    user_id: int = Query(..., gt=0),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    me: dict = Depends(current_user),
):
    require_self(me, user_id)
    return _out(db, _wish_for(db, wish_id, user_id), user_id, settings)


@router.patch("/wishes/{wish_id}")
async def edit_wish(
    wish_id: int,
    body: WishEdit,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(current_user),
):
    """Edit a draft. A changed wish or tone is translated again unless a translation is sent too."""
    require_self(me, body.user_id)
    w = _draft_for(db, wish_id, body.user_id)
    changes: dict = {}
    style = body.style or w["style"]
    if body.style and body.style != w["style"]:
        changes["style"] = body.style
    text = body.text if body.text is not None else w["text"]
    if body.text is not None and body.text != w["text"]:
        changes["text"] = body.text
    if body.card_line is not None and body.card_line != w["card_line"]:
        changes["card_line"] = body.card_line
        if body.translation is None:
            changes["card_line_translation"], _ = await wl.translate_wish(
                sarvam, body.card_line, w["source_language"], w["target_language"], style)
    if body.translation is not None:
        changes["translation"] = body.translation
    elif "text" in changes or "style" in changes:
        changes["translation"], changes["translator"] = await wl.translate_wish(
            sarvam, text, w["source_language"], w["target_language"], style)
    if changes:
        wl.update_wish(db, wish_id, changes)
    return _out(db, wl.get_wish(db, wish_id), body.user_id, settings)


@router.post("/wishes/{wish_id}/regenerate")
async def regenerate_wish(
    wish_id: int,
    body: RegenerateIn,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("wishes")),
):
    require_self(me, body.user_id)
    w = _draft_for(db, wish_id, body.user_id)
    sender = _user(db, w["sender_id"])
    recipient = _user(db, w["recipient_id"])
    note = (_clean(body.note) or "") if body.note is not None else w["personal_note"]
    fields = await _compose(db, sarvam, sender, recipient, w["occasion"], note, w["style"], body.tz)
    wl.update_wish(db, wish_id, fields)
    return _out(db, wl.get_wish(db, wish_id), body.user_id, settings)


@router.delete("/wishes/{wish_id}")
def delete_wish(wish_id: int, user_id: int = Query(..., gt=0), db: Database = Depends(get_db),
                me: dict = Depends(current_user)):
    require_self(me, user_id)
    _draft_for(db, wish_id, user_id)
    wl.delete_draft(db, wish_id)
    return {"deleted": True}


async def _ensure_audio(db: Database, sarvam, settings: Settings, w: dict) -> tuple[dict, bytes]:
    path = wl.audio_file(settings.audio_dir, w)
    if path:
        return w, path.read_bytes()
    sender = _user(db, w["sender_id"])
    audio, voice = await wl.speak_wish(provider=sarvam, sender=sender, text=w["translation"],
                                       language=w["target_language"])
    wl.set_audio(db, w["id"], wl.save_audio(settings.audio_dir, w["id"], audio), voice)
    return wl.get_wish(db, w["id"]), audio


@router.post("/wishes/{wish_id}/speak")
async def speak_wish(
    wish_id: int,
    body: WishUser,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("speak")),
):
    """Hear it before sending (sender), or again later (either person). Spoken once and cached."""
    require_self(me, body.user_id)
    w = _wish_for(db, wish_id, body.user_id)
    cached = wl.audio_file(settings.audio_dir, w) is not None
    w, _ = await _ensure_audio(db, sarvam, settings, w)
    return {"audio_url": sign_url(f"/api/wishes/{wish_id}/audio.wav"), "voice": w["voice"], "cached": cached}


@router.post("/wishes/{wish_id}/send")
async def send_wish(
    wish_id: int,
    body: WishUser,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("speak")),
):
    """Speak it (if not yet), then drop it into the recipient's voice-note inbox."""
    require_self(me, body.user_id)
    w = _draft_for(db, wish_id, body.user_id)
    store = FamilyStore(db)
    if not store.is_family(w["sender_id"], w["recipient_id"]):
        raise ApiError(403, "not_family", "You can send wishes to people you have called on Saath")
    w, audio = await _ensure_audio(db, sarvam, settings, w)
    try:
        duration_ms = int(round(parse_wav(audio).duration_s * 1000))
    except ValueError:
        duration_ms = 0
    note_id = store.insert_note(
        {
            "sender_id": w["sender_id"],
            "recipient_id": w["recipient_id"],
            "reply_to_id": None,
            "source_language": w["source_language"],
            "target_language": w["target_language"],
            "transcript": w["text"],
            "translation": w["translation"],
            "voice": w["voice"] or "bulbul",
            "duration_ms": duration_ms,
        },
        now(),
        lambda new_id: save_note_audio(settings.audio_dir, new_id, audio),
    )
    if not wl.mark_sent(db, wish_id, note_id):
        # Sent twice at once: the other request won; drop the extra note and its audio.
        note_file = store.get_note(note_id)["audio_path"]
        with db.tx() as c:
            c.execute("DELETE FROM voice_notes WHERE id = ?", (note_id,))
        (settings.audio_dir / note_file).unlink(missing_ok=True)
        raise ApiError(409, "already_sent", "This wish has already been sent")
    log.info("wish %s sent from user %s to user %s as note %s", wish_id, w["sender_id"], w["recipient_id"], note_id)
    return _out(db, wl.get_wish(db, wish_id), body.user_id, settings)


@router.post("/wishes/{wish_id}/read")
def read_wish(wish_id: int, body: WishUser, db: Database = Depends(get_db), settings: Settings = Depends(get_settings),
              me: dict = Depends(current_user)):
    require_self(me, body.user_id)
    w = _wish_for(db, wish_id, body.user_id)
    if body.user_id != w["recipient_id"] or w["status"] != "sent":
        raise ApiError(403, "not_recipient", "Only the person a wish was sent to can mark it read")
    wl.mark_read(db, w)
    return _out(db, wl.get_wish(db, wish_id), body.user_id, settings)


@router.get("/wishes/{wish_id}/audio.wav", dependencies=[Depends(signed_media)])
def wish_audio(wish_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
    w = wl.get_wish(db, wish_id)
    path = wl.audio_file(settings.audio_dir, w) if w else None
    if not path:
        raise not_found("Wish audio")
    return FileResponse(path, media_type="audio/wav", headers={"X-Content-Type-Options": "nosniff"})
