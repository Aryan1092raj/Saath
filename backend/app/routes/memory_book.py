"""Family memory book: a timeline of everything shared, by month, with a spoken recap."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from starlette.concurrency import run_in_threadpool

from .. import memory_book as mb
from ..config import Settings
from ..db import Database
from ..deps import current_user, get_db, get_settings, provider, rate_limited, require_self, signed_media
from ..errors import ApiError, not_found
from ..family_db import FamilyStore
from ..share_pipeline import speak_long, translate_long
from .family import TzQuery

log = logging.getLogger("saath.memory_book")
router = APIRouter(prefix="/api")


class RecapIn(BaseModel):
    month: str
    with_id: int | None = Field(default=None, gt=0, alias="with")
    tz: int = Field(default=0, ge=-720, le=840)
    refresh: bool = False

    model_config = {"populate_by_name": True}

    @field_validator("month")
    @classmethod
    def _month(cls, v: str) -> str:
        if not mb.MONTH_RE.match(v):
            raise ValueError("month must look like 2026-12")
        return v


def _user(db: Database, user_id: int) -> dict:
    u = db.get_user(user_id)
    if not u:
        raise not_found("User")
    return u


def _names(db: Database, user_id: int) -> dict[int, str]:
    return FamilyStore(db).nicknames(user_id)


def _kinds(raw: str | None) -> set[str] | None:
    if not raw:
        return None
    kinds = {k.strip() for k in raw.split(",") if k.strip()}
    bad = kinds - set(mb.KINDS)
    if bad:
        raise ApiError(400, "bad_input", f"kinds must be from {', '.join(mb.KINDS)}")
    return kinds


def _month_param(month: str | None) -> str | None:
    if month is not None and not mb.MONTH_RE.match(month):
        raise ApiError(400, "bad_input", "month must look like 2026-12")
    return month


def _people(items: list[dict]) -> list[dict]:
    """Everyone who appears in the book, with how many items each, most first."""
    out: dict[int, dict] = {}
    for it in items:
        if not it["with"]:
            continue
        p = out.setdefault(it["with_id"], {"user": it["with"], "display_name": it["display_name"], "count": 0})
        p["count"] += 1
    return sorted(out.values(), key=lambda p: (-p["count"], p["display_name"]))


@router.get("/users/{user_id}/memory-book")
def memory_book(
    user_id: int,
    with_id: int | None = Query(None, alias="with", gt=0),
    month: str | None = Query(None),
    kinds: str | None = Query(None, description="Comma-separated: call,note,letter,photo,wish,care"),
    q: str | None = Query(None, max_length=100, description="Words to find, in either language"),
    tz: int = TzQuery,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    me: dict = Depends(current_user),
):
    require_self(me, user_id)
    viewer = _user(db, user_id)
    month = _month_param(month)
    wanted = _kinds(kinds)
    every = mb.filter_items(mb.gather(db, user_id, _names(db, user_id)), tz=tz)
    items = mb.filter_items(every, with_id=with_id, month=month, kinds=wanted, q=q, tz=tz)
    for it in items:
        del it["search"]  # only for matching, not part of the answer
    months = mb.group_by_month(items)
    for g in months:
        row = mb.get_recap(db, user_id, with_id, g["month"], viewer["language"])
        if row:
            # A cached recap is shown only while it still matches the month's items.
            month_items = mb.filter_items(every, with_id=with_id, month=g["month"], tz=tz)
            fresh = row["signature"] == mb.signature(month_items)
            g["recap"] = mb.recap_out(row, user_id, with_id, settings.audio_dir, cached=True, stale=not fresh)
        else:
            g["recap"] = None
    return {
        "user_id": user_id,
        "with_id": with_id,
        "month": month,
        "total": len(items),
        "people": _people(every),
        "available_months": sorted({it["month"] for it in every}, reverse=True),
        "months": months,
    }


@router.post("/users/{user_id}/memory-book/recap")
async def month_recap(
    user_id: int,
    body: RecapIn,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("recaps")),
):
    """"This month with Nani": Sarvam 105B writes it, Sarvam-Translate puts it in your language. Cached."""
    require_self(me, user_id)
    viewer = _user(db, user_id)
    who = None
    if body.with_id:
        other = _user(db, body.with_id)
        who = _names(db, user_id).get(body.with_id) or other["name"]
    # gather runs many queries; keep them off the event loop in this async route.
    every = await run_in_threadpool(mb.gather, db, user_id, _names(db, user_id))
    items = mb.filter_items(every, with_id=body.with_id, month=body.month, tz=body.tz)
    if not items:
        raise ApiError(400, "nothing_to_recap", "Nothing was shared that month")
    sig = mb.signature(items)
    language = viewer["language"]
    row = mb.get_recap(db, user_id, body.with_id, body.month, language)
    if row and row["signature"] == sig and not body.refresh:
        return mb.recap_out(row, user_id, body.with_id, settings.audio_dir, cached=True)

    english, fallback = await mb.write_recap(provider=sarvam, viewer=viewer, items=items, month=body.month, who=who)
    text = english if language == "en-IN" else await translate_long(sarvam, english, "en-IN", language)
    mb.save_recap(db, user_id, body.with_id, body.month, language, text_en=english, text=text, fallback=fallback,
                  sig=sig)
    row = mb.get_recap(db, user_id, body.with_id, body.month, language)
    log.info("memory recap for user %s month %s fallback=%s", user_id, body.month, fallback)
    return mb.recap_out(row, user_id, body.with_id, settings.audio_dir, cached=False)


@router.post("/users/{user_id}/memory-book/recap/speak")
async def speak_recap(
    user_id: int,
    body: RecapIn,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("speak")),
):
    """"Listen": Bulbul reads the recap in the reader's language, once, then it is cached."""
    require_self(me, user_id)
    viewer = _user(db, user_id)
    row = mb.get_recap(db, user_id, body.with_id, body.month, viewer["language"])
    if not row:
        raise not_found("Recap")
    if not mb.recap_audio_file(settings.audio_dir, row):
        audio = await speak_long(sarvam, row["text"], viewer["language"])
        folder = settings.audio_dir / "memory"
        folder.mkdir(parents=True, exist_ok=True)
        name = mb.recap_audio_name(user_id, body.with_id, body.month, viewer["language"])
        (folder / name).write_bytes(audio)
        mb.set_recap_audio(db, user_id, body.with_id, body.month, viewer["language"], name)
        row = mb.get_recap(db, user_id, body.with_id, body.month, viewer["language"])
        return mb.recap_out(row, user_id, body.with_id, settings.audio_dir, cached=False)
    return mb.recap_out(row, user_id, body.with_id, settings.audio_dir, cached=True)


@router.get("/users/{user_id}/memory-book/recap/audio.wav", dependencies=[Depends(signed_media)])
def recap_audio(
    user_id: int,
    month: str = Query(...),
    with_id: int | None = Query(None, alias="with", gt=0),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    viewer = _user(db, user_id)
    row = mb.get_recap(db, user_id, with_id, _month_param(month) or "", viewer["language"])
    path = mb.recap_audio_file(settings.audio_dir, row)
    if not path:
        raise not_found("Recap audio")
    return FileResponse(path, media_type="audio/wav", headers={"X-Content-Type-Options": "nosniff"})
