"""Ask the assistant, by voice or by typing. It answers with a suggested action; the app carries it out."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, UploadFile
from pydantic import BaseModel, Field, TypeAdapter, ValidationError
from starlette.concurrency import run_in_threadpool

from .. import assistant
from ..audio import check_wav, read_upload
from ..config import TURN_MAX_SECONDS, TURN_MIN_SECONDS
from ..db import Database
from ..deps import current_user, get_db, provider, rate_limited
from ..errors import ApiError
from ..family_db import FamilyStore, spoken_names
from ..pipeline import _call
from . import shared_memory
from .family import build_family

router = APIRouter(prefix="/api")


class Said(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=assistant.LETTER_MAX_CHARS + 200)


_History = TypeAdapter(list[Said])
HISTORY_MAX = 6


@router.get("/assistant")
def assistant_status(me: dict = Depends(current_user)):
    return {"enabled": assistant.enabled()}


@router.post("/assistant")
async def ask_assistant(
    text: str | None = Form(None),
    audio: UploadFile | None = File(None),
    history: str = Form("[]", max_length=40_000),
    tz: int = Form(330, ge=-840, le=840),
    db: Database = Depends(get_db),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("assistant")),
):
    if not assistant.enabled():
        raise ApiError(503, "assistant_off", "The assistant isn't set up on this server")
    try:
        said = [s.model_dump() for s in _History.validate_json(history)][-HISTORY_MAX:]
    except ValidationError:
        raise ApiError(400, "bad_input", "history must be a list of {role, content}") from None
    if audio is not None:
        wav = await read_upload(audio)
        check_wav(wav, min_s=TURN_MIN_SECONDS, max_s=TURN_MAX_SECONDS, label="Request")
        stt = await _call(sarvam.transcribe, wav, language_code=me["language"], mode="codemix",
                          keyterms=spoken_names(db, me, []))
        text = stt.get("transcript")
        if not (text or "").strip():
            raise ApiError(400, "no_audio", "No speech was heard in the recording")
    text = " ".join((text or "").split())[:assistant.TEXT_MAX_CHARS]
    if not text:
        raise ApiError(400, "bad_input", "Say or type what you need")
    family = [{"id": f["user"]["id"], "name": f["display_name"], "language": f["user"]["language"]}
              for f in build_family(db, FamilyStore(db), me["id"], 0)]
    card = await run_in_threadpool(shared_memory.brief, db, me, tz)
    answer = await assistant.ask(user=me, family=family, text=text, history=said, card=card)
    if answer["action"] and answer["action"]["type"] == "remember":  # done here; the app has nothing to do
        kept = shared_memory.remember(db, me["id"], "ask", answer["action"]["fact"])
        answer |= {"action": None, "reply": f"I'll remember: {kept}" if kept else "I couldn't keep that. Try other words."}
    return {"heard": text, **answer}
