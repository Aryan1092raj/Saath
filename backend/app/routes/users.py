from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from starlette.concurrency import run_in_threadpool

from ..audio import check_wav, read_upload
from ..config import VOICE_CHECK_MAX_BYTES, VOICE_CHECK_MAX_SECONDS, VOICE_MAX_SECONDS, VOICE_MIN_SECONDS
from ..db import Database
from .. import sessions
from ..deps import current_user, get_db, get_settings, provider, rate_limited, require_self
from ..errors import ApiError, forbidden, from_provider_error, not_found
from ..family_db import FamilyStore
from ..limits import client_ip
from ..config import Settings
from ..schemas import UserIn, UserPatch, self_user_out, user_out

log = logging.getLogger("saath.users")

router = APIRouter(prefix="/api")


def _user_or_404(db: Database, user_id: int) -> dict:
    user = db.get_user(user_id)
    if not user:
        raise not_found("User")
    return user


def signed_in(db: Database, settings: Settings, request: Request, user: dict, out: dict) -> dict:
    """A user shape plus a fresh session token for this browser."""
    token = sessions.create_session(db, user["id"], request.headers.get("user-agent"), days=settings.session_days)
    return {**out, "token": token}


@router.post("/users")
def create_user(
    body: UserIn, request: Request, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)
):
    if not request.app.state.limiter.allow(f"ip:{client_ip(request.scope)}", "sign-ups"):
        raise ApiError(429, "rate_limited", "Too many new accounts from here. Wait a minute and try again.")
    user = db.create_user(body.name, body.language)
    return signed_in(db, settings, request, user, user_out(user))


@router.get("/users/{user_id}")
def get_user(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Yourself, or someone you have shared a call with."""
    if user_id != me["id"] and not FamilyStore(db).is_family(me["id"], user_id):
        raise forbidden("You can only see people you have called")
    return user_out(_user_or_404(db, user_id))


@router.patch("/users/{user_id}")
def update_user(user_id: int, body: UserPatch, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user_or_404(db, user_id)
    if body.name is None and body.language is None and body.easy_mode is None:
        raise ApiError(400, "bad_input", "Send a name, a language or easy_mode to change")
    if body.easy_mode is not None:
        with db.tx() as c:
            c.execute("UPDATE users SET easy_mode = ? WHERE id = ?", (int(body.easy_mode), user_id))
    return self_user_out(db.update_user(user_id, name=body.name, language=body.language))


@router.post("/users/{user_id}/voice")
async def clone_voice(
    user_id: int,
    reference: UploadFile | None = File(None),
    consent: str = Form("false"),
    db: Database = Depends(get_db),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("voice")),
):
    require_self(me, user_id)
    user = _user_or_404(db, user_id)
    if consent.strip().lower() not in {"true", "1", "yes", "on"}:
        raise ApiError(400, "no_consent", "Voice cloning needs your consent (consent=true)")
    data = await read_upload(reference, "Voice sample")
    check_wav(data, min_s=VOICE_MIN_SECONDS, max_s=VOICE_MAX_SECONDS, label="Voice sample")
    try:
        voice_id = await run_in_threadpool(
            sarvam.create_voice, data, name=f"saath-user-{user['id']}", language=user["language"]
        )
    except Exception as exc:
        raise from_provider_error(exc) from None
    if not voice_id or not isinstance(voice_id, str):
        raise ApiError(502, "upstream_error", "Voice cloning did not return a voice id")
    old = user["voice_id"]
    saved = db.set_voice(user["id"], voice_id, replaces=old)
    unused = old if saved else voice_id  # don't leave a voice nobody uses at Sarvam
    if unused and not (saved and unused == voice_id):
        try:
            await run_in_threadpool(sarvam.delete_voice, unused)
        except Exception as exc:
            log.warning("unused voice not deleted user=%s: %s", user["id"], getattr(exc, "code", type(exc).__name__))
    if not saved:
        raise ApiError(409, "conflict", "Your voice was changed or deleted while this one was being made")
    return {"voice_id": voice_id}


@router.post("/voice-check")
async def check_voice_clip(
    clip: UploadFile | None = File(None),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("voice-check")),
):
    """Was this clip made with Sarvam voice cloning? The clip is not stored."""
    data = await read_upload(clip, "Clip", VOICE_CHECK_MAX_BYTES)
    check_wav(data, min_s=0.3, max_s=VOICE_CHECK_MAX_SECONDS, label="Clip")
    try:
        return await run_in_threadpool(sarvam.detect_watermark, data)
    except Exception as exc:
        raise from_provider_error(exc) from None


def _others(db: Database, row: dict, user_id: int) -> list[dict]:
    """Everyone else in the call, in join order (one person, or up to seven in a group call)."""
    out = []
    for m in db.room_members(row["room_code"]):
        if m["user_id"] != user_id and (u := db.get_user(m["user_id"])):
            out.append(user_out(u))
    return out


def _other_user(db: Database, row: dict, user_id: int) -> dict | None:
    others = _others(db, row, user_id)
    return others[0] if others else None


@router.get("/users/{user_id}/calls")
def list_calls(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user_or_404(db, user_id)
    calls = []
    for row in db.calls_for_user(user_id):
        calls.append(
            {
                "room_code": row["room_code"],
                "with_user": _other_user(db, row, user_id),
                "with": _other_user(db, row, user_id),
                "participants": _others(db, row, user_id),
                "summary": row["summary"],
                "follow_ups": json.loads(row["follow_ups_json"]),
                "mood": row["mood"],
                "fallback": bool(row["fallback"]),
                "turn_count": row["turn_count"],
                "started_at": row["started_at"],
                "ended_at": row["ended_at"],
            }
        )
    return {"calls": calls}


@router.get("/users/{user_id}/next-call")
def next_call(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Conversation starters from the latest real call memories. No model call."""
    require_self(me, user_id)
    _user_or_404(db, user_id)
    rows = [r for r in db.calls_for_user(user_id, limit=10) if not r["fallback"]]
    follow_ups: list[str] = []
    for row in rows:
        for q in json.loads(row["follow_ups_json"]):
            if q not in follow_ups:
                follow_ups.append(q)
    last = rows[0] if rows else None
    return {
        "user_id": user_id,
        "follow_ups": follow_ups[:5],
        "starters": follow_ups[:5],
        "last_call": (
            {
                "room_code": last["room_code"],
                "with_user": _other_user(db, last, user_id),
                "summary": last["summary"],
                "mood": last["mood"],
                "ended_at": last["ended_at"],
            }
            if last
            else None
        ),
    }
