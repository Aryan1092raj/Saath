"""A hands-free call with Dost, on Sarvam Voice Agents.

The browser talks to Sarvam over a signed address that this server asks for, so the key
stays here. The Sarvam SDK in the browser builds the path; only its last part, /url, matters.
"""

from __future__ import annotations

import logging
import os
from collections import Counter
from datetime import datetime, timezone
from typing import Literal

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from .. import companion, spend
from ..deps import current_user, provider, rate_limited
from ..errors import ApiError
from ..langdetect import in_script_of
from ..pipeline import _call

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
