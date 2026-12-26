"""Voice letters: a long spoken letter to a family member, written up by Sarvam Dictate.

Flow: the browser records up to 5 minutes as WAV clips of at most 30 s (Dictate's clip
limit) -> Sarvam Dictate turns each clip into clean text (punctuation, no fillers) ->
the pieces are joined -> Sarvam-Translate puts the letter into the recipient's language
(in chunks) -> stored. "Read it to me" speaks the translation in the sender's cloned
voice when they have one, else Bulbul, and caches the WAV.
"""

from __future__ import annotations

import logging
import re
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING

from starlette.concurrency import run_in_threadpool

from .audio import parse_wav
from .config import CLONE_MAX_CHARS, LANGUAGES
from .errors import ApiError, from_provider_error
from .family import typed_language
from .pipeline import _HARD_ERRORS, _call
from .schemas import user_out
from .sessions import sign_url
from .share_pipeline import chunk_text, clip_words, speak_long, translate_long
from .sarvam.audio import join_wavs

if TYPE_CHECKING:  # pragma: no cover
    from .db import Database

log = logging.getLogger("saath.letters")

LETTER_MAX_SECONDS = 300.0       # five minutes in all
LETTER_MAX_CHUNKS = 12           # 12 x 30 s covers five minutes with room for short tail clips
CHUNK_MAX_SECONDS = 30.0         # Sarvam Dictate clip limit
CHUNK_MIN_SECONDS = 0.5          # shorter clips (a tap at the end) are skipped, not sent
LETTER_MAX_BYTES = 12 * 1024 * 1024
LETTER_TEXT_MAX_CHARS = 12000    # bounds translation and speech cost
LETTER_TYPED_MAX_CHARS = 4000
PREVIEW_CHARS = 140
OPEN_ON_MAX_DAYS = 5 * 366       # how far ahead a letter can be sealed

SCHEMA = """
CREATE TABLE IF NOT EXISTS letters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    recipient_id INTEGER NOT NULL REFERENCES users(id),
    source_language TEXT NOT NULL,
    target_language TEXT NOT NULL,
    text TEXT NOT NULL,
    raw_transcript TEXT NOT NULL DEFAULT '',
    translation TEXT NOT NULL,
    degraded INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    voice TEXT CHECK (voice IS NULL OR voice IN ('cloned', 'bulbul')),
    audio_path TEXT,
    created_at TEXT NOT NULL,
    read_at TEXT,
    opens_at TEXT,
    client_key TEXT
);
CREATE INDEX IF NOT EXISTS letters_recipient ON letters(recipient_id, read_at);
CREATE INDEX IF NOT EXISTS letters_sender ON letters(sender_id);
"""


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)
    have = {r["name"] for r in c.execute("PRAGMA table_info(letters)")}
    for column in ("opens_at", "client_key"):  # databases from before sealed letters and safe resends
        if column not in have:
            c.execute(f"ALTER TABLE letters ADD COLUMN {column} TEXT")


def _now() -> str:
    from .db import now

    return now()


# ---------------- letters that open on a chosen day ----------------

def opens_at_from(open_on: str | None, tz: int) -> str | None:
    """The start of the chosen day where the sender lives, as a UTC time in the form of ``now()``."""
    if not open_on:
        return None
    try:
        day = date.fromisoformat(open_on)
        at = datetime(day.year, day.month, day.day, tzinfo=timezone.utc) - timedelta(minutes=tz)
    except (ValueError, OverflowError):
        raise ApiError(400, "bad_input", "The opening day must look like 2026-12-31") from None
    current = datetime.fromisoformat(_now())
    if at <= current:
        raise ApiError(400, "bad_input", "Pick a day after today for the letter to open")
    if at > current + timedelta(days=OPEN_ON_MAX_DAYS):
        raise ApiError(400, "bad_input", "A letter can wait five years at most")
    return at.isoformat(timespec="seconds")


def is_sealed(letter: dict, viewer_id: int | None = None) -> bool:
    """True while the letter waits for its day. Its sender can always read it."""
    opens_at = letter.get("opens_at")
    return bool(opens_at) and opens_at > _now() and viewer_id != letter["sender_id"]


# ---------------- checks ----------------

def check_chunks(chunks: list[bytes]) -> tuple[list[bytes], float]:
    """Validate the uploaded clips. Returns the clips worth sending and the total seconds."""
    if not chunks:
        raise ApiError(400, "no_audio", "The letter has no recording")
    if len(chunks) > LETTER_MAX_CHUNKS:
        raise ApiError(400, "audio_too_long", f"A letter can have at most {LETTER_MAX_CHUNKS} parts")
    if sum(len(c) for c in chunks) > LETTER_MAX_BYTES:
        raise ApiError(413, "audio_too_long", "The letter is too large to upload")
    keep: list[bytes] = []
    total = 0.0
    for i, data in enumerate(chunks, start=1):
        if not data:
            continue
        try:
            info = parse_wav(data)
        except ValueError as exc:
            raise ApiError(400, "bad_input", f"Part {i} must be a WAV file ({exc})") from None
        if info.duration_s > CHUNK_MAX_SECONDS + 0.05:
            raise ApiError(400, "audio_too_long", f"Part {i} is {info.duration_s:.1f} s; each part can be 30 s at most")
        total += info.duration_s
        if info.duration_s >= CHUNK_MIN_SECONDS:
            keep.append(data)
    if total > LETTER_MAX_SECONDS + 1:
        raise ApiError(400, "audio_too_long", f"The letter is {total:.0f} s; the limit is five minutes")
    if not keep:
        raise ApiError(400, "no_audio", "The letter is too short")
    return keep, total


def join_pieces(pieces: list[str]) -> str:
    """Join Dictate's text for each clip. A clip can end mid-sentence, so join with a space,
    and start a new paragraph only where a piece ends a sentence."""
    out = ""
    for p in (p.strip() for p in pieces):
        if not p:
            continue
        if not out:
            out = p
        elif re.search(r"[.!?।॥]\s*$", out):
            out = f"{out}\n\n{p}" if len(out.rsplit("\n\n", 1)[-1]) > 600 else f"{out} {p}"
        else:
            out = f"{out} {p}"
    return out


# ---------------- Sarvam steps ----------------

async def _translated(provider, text: str, source: str, recipient: dict) -> dict:
    target = recipient["language"]
    return {
        "source_language": source,
        "target_language": target,
        "text": text,
        "translation": text if source == target else await translate_long(provider, text, source, target),
    }


async def run_typed_letter(*, provider, text: str, sender: dict, recipient: dict) -> dict:
    """Same fields as ``run_letter``, for a letter that was typed instead of spoken."""
    source = await run_in_threadpool(typed_language, provider, text, sender["language"])
    return {**await _translated(provider, text, source, recipient), "raw_transcript": "", "degraded": False}


async def run_letter(*, provider, chunks: list[bytes], sender: dict, recipient: dict,
                     names: list[str] | None = None) -> dict:
    """Dictate every clip, join, translate. Returns the fields to store. Raises ApiError."""
    texts: list[str] = []
    raws: list[str] = []
    degraded = False
    detected: str | None = None
    for wav in chunks:
        res = await _call(provider.dictate, wav, language_code=sender["language"], vocabulary=names)
        if not isinstance(res, dict):
            raise ApiError(502, "upstream_error", "Dictate returned nothing")
        text, raw = res.get("text"), res.get("transcript")
        texts.append(text if isinstance(text, str) else "")
        raws.append(raw if isinstance(raw, str) else "")
        degraded = degraded or bool(res.get("degraded"))
        lang = res.get("language_code")
        if not detected and isinstance(lang, str) and lang in LANGUAGES:
            detected = lang
    text = join_pieces(texts)
    if not text:
        raise ApiError(400, "no_audio", "No speech was heard in the letter")
    if len(text) > LETTER_TEXT_MAX_CHARS:
        text = clip_words(text, LETTER_TEXT_MAX_CHARS, " …")

    # Romanised speech can come back in Latin script; the profile language is the safer source.
    source = sender["language"] if not detected or (detected == "en-IN" and sender["language"] != "en-IN") else detected
    return {**await _translated(provider, text, source, recipient),
            "raw_transcript": join_pieces(raws), "degraded": degraded}


async def speak_letter(*, provider, letter: dict, sender: dict | None) -> tuple[bytes, str]:
    """The translation read aloud: the sender's cloned voice in pieces of at most 1,000 chars,
    else Bulbul. One voice for the whole letter, so it never switches halfway."""
    text = letter["translation"]
    language = letter["target_language"]
    voice_id = (sender or {}).get("voice_id")
    if voice_id:
        try:
            parts = []
            for piece in chunk_text(text, CLONE_MAX_CHARS):
                parts.append(await run_in_threadpool(provider.speak_as, voice_id, piece, language))
            if parts and all(parts):
                return join_wavs(parts), "cloned"
        except Exception as exc:
            if getattr(exc, "code", None) in _HARD_ERRORS:
                raise from_provider_error(exc) from None
            log.warning("cloned voice failed for a letter, using Bulbul: %s", getattr(exc, "code", type(exc).__name__))
    return await speak_long(provider, text, language), "bulbul"


# ---------------- storage ----------------

def insert_letter(db: "Database", fields: dict) -> int:
    with db.tx() as c:
        cur = c.execute(
            "INSERT INTO letters (sender_id, recipient_id, source_language, target_language, text, raw_transcript, "
            "translation, degraded, duration_ms, chunk_count, created_at, opens_at, client_key) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                fields["sender_id"], fields["recipient_id"], fields["source_language"], fields["target_language"],
                fields["text"], fields.get("raw_transcript", ""), fields["translation"], int(bool(fields.get("degraded"))),
                int(fields.get("duration_ms", 0)), int(fields.get("chunk_count", 0)), fields.get("created_at") or _now(),
                fields.get("opens_at"), fields.get("client_key"),
            ),
        )
        return int(cur.lastrowid)


def find_sent_letter(db: "Database", sender_id: int, client_key: str) -> int | None:
    with db.tx() as c:
        row = c.execute("SELECT id FROM letters WHERE sender_id = ? AND client_key = ?", (sender_id, client_key)).fetchone()
        return row["id"] if row else None


def get_letter(db: "Database", letter_id: int) -> dict | None:
    with db.tx() as c:
        row = c.execute("SELECT * FROM letters WHERE id = ?", (letter_id,)).fetchone()
        return dict(row) if row else None


def inbox(db: "Database", user_id: int, limit: int = 50) -> list[dict]:
    with db.tx() as c:
        rows = c.execute(
            "SELECT * FROM letters WHERE recipient_id = ? "
            "ORDER BY COALESCE(opens_at, created_at) DESC, id DESC LIMIT ?", (user_id, limit)
        ).fetchall()
        return [dict(r) for r in rows]


def sent(db: "Database", user_id: int, limit: int = 50) -> list[dict]:
    with db.tx() as c:
        rows = c.execute(
            "SELECT * FROM letters WHERE sender_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", (user_id, limit)
        ).fetchall()
        return [dict(r) for r in rows]


def mark_read(db: "Database", letter_id: int) -> None:
    with db.tx() as c:
        c.execute("UPDATE letters SET read_at = ? WHERE id = ? AND read_at IS NULL", (_now(), letter_id))


def set_audio(db: "Database", letter_id: int, audio_path: str, voice: str) -> None:
    with db.tx() as c:
        c.execute("UPDATE letters SET audio_path = ?, voice = ? WHERE id = ?", (audio_path, voice, letter_id))


def save_audio(audio_dir: Path, letter_id: int, audio: bytes) -> str:
    folder = audio_dir / "letters"
    folder.mkdir(parents=True, exist_ok=True)
    name = f"letter-{letter_id}.wav"
    (folder / name).write_bytes(audio)
    return name


def audio_file(audio_dir: Path, letter: dict) -> Path | None:
    if not letter.get("audio_path"):
        return None
    path = audio_dir / "letters" / Path(letter["audio_path"]).name  # never trust a stored path
    return path if path.is_file() else None


# ---------------- shape ----------------

def letter_out(letter: dict, users: dict[int, dict], audio_dir: Path | None = None,
               viewer_id: int | None = None) -> dict:
    """One letter as ``viewer_id`` may see it: a sealed one hides its words and voice from the recipient."""
    sender = users.get(letter["sender_id"])
    recipient = users.get(letter["recipient_id"])
    hidden = is_sealed(letter, viewer_id)
    has_audio = audio_file(audio_dir, letter) is not None if audio_dir else bool(letter.get("audio_path"))
    has_audio = has_audio and not hidden
    translation = "" if hidden else letter["translation"]
    preview = clip_words(translation, PREVIEW_CHARS)
    return {
        "id": letter["id"],
        "sender_id": letter["sender_id"],
        "recipient_id": letter["recipient_id"],
        "sender": user_out(sender) if sender else None,
        "recipient": user_out(recipient) if recipient else None,
        "source_language": letter["source_language"],
        "target_language": letter["target_language"],
        "text": "" if hidden else letter["text"],
        "translation": translation,
        "preview": preview,
        "degraded": bool(letter["degraded"]),
        "duration_s": round(letter["duration_ms"] / 1000, 1),
        "chunk_count": letter["chunk_count"],
        "voice": letter["voice"] if has_audio else None,
        "audio_url": sign_url(f"/api/letters/{letter['id']}/audio.wav") if has_audio else None,
        "created_at": letter["created_at"],
        "read_at": letter["read_at"],
        "unread": letter["read_at"] is None and not hidden,
        "opens_at": letter.get("opens_at"),
        "sealed": is_sealed(letter),
    }
