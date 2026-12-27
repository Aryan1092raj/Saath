"""A hands-free call with Dost, on Sarvam Voice Agents.

The browser talks to Sarvam over a signed address that this server asks for, so the key
stays here. The Sarvam SDK in the browser builds the path; only its last part, /url, matters.
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections import Counter
from datetime import datetime, timezone
from typing import Literal

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from .. import companion, spend
from ..db import Database
from ..deps import current_user, get_db, provider, rate_limited
from ..errors import ApiError
from ..langdetect import in_script_of
from ..pipeline import _call
from ..sarvam import guard
from . import shared_memory

log = logging.getLogger("saath.dost_live")

router = APIRouter(prefix="/api/dost-live")

# The Dost agent. People get its newest committed version, unless SAATH_DOST_VERSION pins one.
AGENT_URL = (
    "https://apps.sarvam.ai/api/app-runtime/orgs/019e90ba-1809-788f-8ab3-fa5c49666f00"
    "/workspaces/019e90ba-1841-7142-a8df-eeedaf27ed2e/apps/Dost-ac5fb7c6-f3fc/url"
)
PER_PERSON, EVERYONE = 10, 150  # hands-free calls a UTC day, counted in memory
TIMEOUT_S = 10.0

transport: httpx.BaseTransport | None = None  # tests replace the network here
_calls: Counter = Counter()  # (day, user id), and (day, 0) for everyone


def _take_call(user_id: int) -> None:
    today = datetime.now(timezone.utc).date()
    if _calls[(today, user_id)] >= PER_PERSON or _calls[(today, 0)] >= EVERYONE:
        raise ApiError(429, "rate_limited", "Dost has had a lot of calls today. Please try again tomorrow.")
    _calls[(today, user_id)] += 1
    _calls[(today, 0)] += 1


def _key() -> str:
    if os.getenv("SARVAM_FAKE", "").strip() in ("1", "true"):
        return ""
    return os.getenv("SARVAM_AGENTS_API_KEY", "").strip()


def _signed_url(user_id: int) -> dict:
    params = {"interaction_type": "call", "user_identifier_type": "custom", "user_identifier": f"saath-{user_id}"}
    version = os.getenv("SAATH_DOST_VERSION", "").strip()
    if version.isdigit():
        params["version"] = version
    with httpx.Client(timeout=TIMEOUT_S, transport=transport) as http:
        res = http.get(AGENT_URL, headers={"X-API-Key": _key()}, params=params)
    res.raise_for_status()
    data = res.json()
    return {k: data[k] for k in ("url", "expires_at", "reference_id")}


@router.get("")
def live_status(me: dict = Depends(current_user)):
    return {"enabled": bool(_key())}


@router.get("/card")
def live_card(tz: int = 330, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """What Dost may know when she picks up."""
    return {"card": shared_memory.brief(db, me, max(-840, min(840, tz)))}


@router.get("/{sdk_path:path}/url")
async def live_url(sdk_path: str, me: dict = Depends(rate_limited("dost-live"))):
    if not _key():
        raise ApiError(503, "dost_live_off", "Live calls with Dost aren't set up on this server")
    _take_call(int(me["id"]))
    try:
        return await _call(spend.guarded("voice_agent", _signed_url), int(me["id"]))
    except ApiError as exc:
        log.warning("no address for a live Dost call: %s", exc.code)
        raise


class Line(BaseModel):
    role: Literal["user", "dost"]
    text: str = Field(min_length=1, max_length=2000)


@router.post("/line")
async def live_line(line: Line, sarvam=Depends(provider), me: dict = Depends(rate_limited("dost-live-line"))):
    """One caption: a translation if it is not in the person's own language, and the crisis
    line if they may be in danger."""
    language, translation, crisis = me["language"], None, None
    if not in_script_of(line.text, language):
        try:
            translation = await _call(sarvam.translate, line.text, "auto", language)
        except ApiError as exc:
            log.warning("live caption not translated: %s", exc.code)
    if line.role == "user" and await companion._in_crisis(
            sarvam, [{"transcript": line.text, "translation": translation or ""}]):
        crisis = await companion.crisis_line(sarvam, language)
    return {"translation": translation, "crisis": crisis}


NOTES_PROMPT = (
    "You keep notes for Dost, an AI friend, after a phone call. Read what the person said and keep at most three facts "
    "that would help next time: a plan or date, news about someone in the family, or something they like. Each fact is one "
    "short English sentence that makes sense on its own, with names, and dates as YYYY-MM-DD.\n"
    "Keep only what the person said themselves, never a guess or anything Dost said. Leave out health, moods, worries, "
    "quarrels, money, passwords and numbers of any account or ID. Small talk is not a fact.\n"
    "Answer with one fact on each line and nothing else. If there is nothing to keep, answer NONE."
)


class Ended(BaseModel):
    lines: list[Line] = Field(min_length=1, max_length=200)


@router.post("/notes")
async def live_notes(call: Ended, db: Database = Depends(get_db), sarvam=Depends(provider),
                     me: dict = Depends(rate_limited("dost-live-notes"))):
    """After a hands-free call: keep up to three facts, so Dost and Ask Saath know them next time."""
    said = "\n".join(line.text for line in call.lines if line.role == "user")
    if not said or len(said) > 12_000:  # a three-minute call is far shorter
        return {"kept": []}
    # The check reads 4,000 characters at most, so the whole call goes through it in overlapping parts.
    parts = [said[i:i + 3900] for i in range(0, len(said), 3500)]
    if any(await asyncio.gather(*(companion._in_crisis(sarvam, [{"transcript": p, "translation": ""}]) for p in parts))):
        return {"kept": []}  # nothing said in danger is written down
    raw, _ = await run_in_threadpool(sarvam.companion_reply, [
        {"role": "system", "content": guard.system(NOTES_PROMPT)},
        {"role": "user", "content": f"Today is {datetime.now(timezone.utc):%A %Y-%m-%d}.\n{guard.wrap('transcript', said)}"},
    ], None)
    facts = [f for line in (raw or "").splitlines() if (f := line.strip(" -•*\t")) and f.upper().strip(".") != "NONE"][:3]
    return {"kept": [k for f in reversed(facts) if (k := shared_memory.remember(db, me["id"], "dost", f))]}
