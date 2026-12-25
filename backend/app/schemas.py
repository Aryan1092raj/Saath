"""Request bodies and the shapes we send back."""

from __future__ import annotations

import json
import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from .config import LANGUAGES
from .sessions import sign_url
from .sarvam.audio import truncate_at_sentence
from .sarvam.guard import clean_model_text


def clean_name(v: str) -> str:
    v = " ".join(v.split())
    if not v:
        raise ValueError("name is empty")
    return v


def check_language(v: str) -> str:
    if v not in LANGUAGES:
        raise ValueError(f"language must be one of {', '.join(LANGUAGES)}")
    return v


class UserIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    language: str

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return clean_name(v)

    @field_validator("language")
    @classmethod
    def _language(cls, v: str) -> str:
        return check_language(v)


class UserPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    language: str | None = None
    easy_mode: bool | None = None

    @field_validator("name")
    @classmethod
    def _name(cls, v: str | None) -> str | None:
        return None if v is None else clean_name(v)

    @field_validator("language")
    @classmethod
    def _language(cls, v: str | None) -> str | None:
        return None if v is None else check_language(v)


class GoogleAuthIn(BaseModel):
    # A Google ID token is a JWT of a couple of KB; the cap only stops junk.
    credential: str = Field(min_length=20, max_length=8192)
    language: str | None = None


class RoomIn(BaseModel):
    host_user_id: int = Field(gt=0)
    # Seats in the call, counting the host. Left out: the server default (up to eight).
    max_members: int | None = Field(default=None, ge=2, le=8)


class JoinIn(BaseModel):
    user_id: int = Field(gt=0)


class CompanionIn(BaseModel):
    language: str | None = None

    @field_validator("language")
    @classmethod
    def _language(cls, v: str | None) -> str | None:
        return None if v is None else check_language(v)


class ReactionIn(BaseModel):
    reaction: Literal["heart", "laugh", "clap", "namaste"]


class CallMemory(BaseModel):
    """What we accept from Sarvam 105B after a call."""

    summary: str = Field(min_length=1, max_length=1200)
    follow_ups: list[str] = Field(min_length=1)
    mood: str = Field(min_length=1)

    @field_validator("summary", mode="before")
    @classmethod
    def _summary(cls, v):
        if not isinstance(v, str):
            raise ValueError("summary must be a string")
        v = clean_model_text(v[:20000])  # no markup, links or control characters
        if not any(ch.isalpha() for ch in v):  # "..." is the model copying a template
            raise ValueError("summary is empty")
        # A long answer is cut at a sentence end instead of throwing the whole memory away.
        return truncate_at_sentence(v, 1200)

    @field_validator("follow_ups", mode="before")
    @classmethod
    def _follow_ups(cls, v):
        if isinstance(v, str):
            v = v.splitlines()
        if not isinstance(v, list):
            raise ValueError("follow_ups must be a list")
        cleaned = []
        for item in v[:20]:  # a runaway list is not walked to the end
            if isinstance(item, dict):  # [{"question": "..."}] is a common model answer
                item = next((item[k] for k in ("question", "text", "q", "follow_up") if isinstance(item.get(k), str)), None)
            if not isinstance(item, str):
                raise ValueError("follow_ups must be strings")
            item = re.sub(r"^\s*(?:[-*\u2022]|\d+[.)])\s*", "", clean_model_text(item[:2000])).strip()
            if item:
                cleaned.append(item[:200])
        if not cleaned:
            raise ValueError("follow_ups is empty")
        return cleaned[:3]

    @field_validator("mood", mode="before")
    @classmethod
    def _mood(cls, v):
        if not isinstance(v, str):
            raise ValueError("mood must be a string")
        words = re.findall(r"[^\W\d_]+", clean_model_text(v[:200]))
        if not words:
            raise ValueError("mood is empty")
        return words[0].lower()[:30]


def user_out(u: dict) -> dict:
    return {"id": u["id"], "name": u["name"], "language": u["language"], "voice_id": u["voice_id"]}


def self_user_out(u: dict) -> dict:
    """The signed-in person's own shape: adds settings only they need."""
    return {**user_out(u), "easy_mode": bool(u.get("easy_mode"))}


def google_user_out(u: dict, needs_language: bool) -> dict:
    """Only the signed-in person sees their own email and picture."""
    return {**self_user_out(u), "email": u.get("email"), "picture": u.get("picture"), "needs_language": needs_language}


def turn_out(t: dict) -> dict:
    return {
        "id": t["id"],
        "speaker_id": t["speaker_id"],
        "listener_id": t["listener_id"],
        "source_language": t["source_language"],
        "target_language": t["target_language"],
        "transcript": t["transcript"],
        "translation": t["translation"],
        "audio_url": sign_url(f"/api/audio/{t['id']}.wav") if t["audio_path"] else None,
        "voice": t["voice"],
        "timings_ms": {"stt": t["stt_ms"], "translate": t["translate_ms"], "tts": t["tts_ms"]},
        "created_at": t["created_at"],
        # Added for language detection: the speaker's profile language, and whether
        # the turn was spoken in a different one.
        "speaker_language": t.get("speaker_language"),
        "language_switched": bool(t.get("speaker_language")) and t.get("speaker_language") != t["source_language"],
    }


def call_out(c: dict) -> dict:
    return {
        "summary": c["summary"],
        "follow_ups": json.loads(c["follow_ups_json"]),
        "mood": c["mood"],
        "fallback": bool(c["fallback"]),
    }
