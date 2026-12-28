"""Voice wishes: a festival, birthday or "just because" wish, in your own voice.

Flow: pick a family member and an occasion (plus an optional note) -> Sarvam 105B writes a
warm 2-4 sentence wish in the sender's language, using recent call memories with that
person -> the JSON is validated, with a template if it fails -> Mayura (``mayura:v1``)
translates it in an everyday register (Sarvam-Translate if Mayura fails) -> the sender
previews and edits -> it is spoken in the sender's cloned voice (Bulbul without one) and
lands in the recipient's voice-note inbox, linked to a festive card.

Also stores birthdays and anniversaries per family member, and works out what is coming
up ("Nani's birthday in 5 days").
"""

from __future__ import annotations

import logging
import re
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

from pydantic import BaseModel, Field, ValidationError, field_validator
from starlette.concurrency import run_in_threadpool

from .config import CLONE_MAX_CHARS, LANGUAGES, TTS_MAX_CHARS
from .errors import SARVAM_STATUS, ApiError, from_provider_error
from .pipeline import _HARD_ERRORS, _call
from .sessions import sign_url
from .sarvam import guard
from .sarvam.audio import truncate_at_sentence

if TYPE_CHECKING:  # pragma: no cover
    from .db import Database

log = logging.getLogger("saath.wishes")

WISH_MAX_CHARS = 700          # what the sender may type or the model may write
TRANSLATION_MAX_CHARS = 1500  # scripts can run longer than English
NOTE_MAX_CHARS = 200          # the sender's personal note
CARD_LINE_MAX_CHARS = 60
MEMORIES_USED = 3             # recent call memories given to the model
MEMORY_MAX_DAYS = 90
STYLES = ("classic-colloquial", "formal", "modern-colloquial")
DEFAULT_STYLE = "classic-colloquial"
UPCOMING_DAYS = 45
UPCOMING_MAX = 12
PERSONAL_FIRST_DAYS = 14   # a birthday this close comes before any festival
WISHED_WITHIN_DAYS = 30

# id -> label, when it falls (MM-DD, None for lunar dates that move every year), whether that
# date is only the usual one, and which languages it belongs to (None = everyone).
OCCASIONS: dict[str, dict] = {
    "new_year": {"label": "New Year", "kind": "festival", "dates": ["01-01"], "approximate": False,
                 "languages": None, "greeting": "Happy New Year"},
    "diwali": {"label": "Diwali", "kind": "festival", "dates": [], "approximate": True,
               "languages": None, "greeting": "Happy Diwali"},
    "eid": {"label": "Eid", "kind": "festival", "dates": [], "approximate": True,
            "languages": None, "greeting": "Eid Mubarak"},
    "christmas": {"label": "Christmas", "kind": "festival", "dates": ["12-25"], "approximate": False,
                  "languages": None, "greeting": "Merry Christmas"},
    "pongal": {"label": "Pongal", "kind": "festival", "dates": ["01-14"], "approximate": True,
               "languages": ["ta-IN"], "greeting": "Happy Pongal"},
    "onam": {"label": "Onam", "kind": "festival", "dates": [], "approximate": True,
             "languages": ["ml-IN"], "greeting": "Happy Onam"},
    "bihu": {"label": "Bihu", "kind": "festival", "dates": ["01-15", "04-14"], "approximate": True,
             "languages": [], "greeting": "Happy Bihu"},
    "lohri": {"label": "Lohri", "kind": "festival", "dates": ["01-13"], "approximate": True,
              "languages": ["pa-IN"], "greeting": "Happy Lohri"},
    "durga_puja": {"label": "Durga Puja", "kind": "festival", "dates": [], "approximate": True,
                   "languages": ["bn-IN", "od-IN"], "greeting": "Shubho Bijoya"},
    "birthday": {"label": "Birthday", "kind": "personal", "dates": [], "approximate": False,
                 "languages": None, "greeting": "Happy birthday"},
    "anniversary": {"label": "Anniversary", "kind": "personal", "dates": [], "approximate": False,
                    "languages": None, "greeting": "Happy anniversary"},
    "just_because": {"label": "Just because", "kind": "personal", "dates": [], "approximate": False,
                     "languages": None, "greeting": "Thinking of you"},
}
DATE_KINDS = ("birthday", "anniversary")

SCHEMA = """
CREATE TABLE IF NOT EXISTS wishes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    recipient_id INTEGER NOT NULL REFERENCES users(id),
    occasion TEXT NOT NULL,
    personal_note TEXT NOT NULL DEFAULT '',
    style TEXT NOT NULL DEFAULT 'classic-colloquial',
    source_language TEXT NOT NULL,
    target_language TEXT NOT NULL,
    card_line TEXT NOT NULL,
    card_line_translation TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    translation TEXT NOT NULL,
    translator TEXT NOT NULL DEFAULT 'none' CHECK (translator IN ('mayura', 'sarvam-translate', 'none')),
    fallback INTEGER NOT NULL DEFAULT 0,
    memories_used INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('draft', 'sent')),
    voice TEXT CHECK (voice IS NULL OR voice IN ('cloned', 'bulbul')),
    audio_path TEXT,
    note_id INTEGER REFERENCES voice_notes(id),
    created_at TEXT NOT NULL,
    sent_at TEXT,
    read_at TEXT
);
CREATE INDEX IF NOT EXISTS wishes_recipient ON wishes(recipient_id, status);
CREATE INDEX IF NOT EXISTS wishes_sender ON wishes(sender_id, status);
CREATE TABLE IF NOT EXISTS family_dates (
    owner_id INTEGER NOT NULL REFERENCES users(id),
    other_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('birthday', 'anniversary')),
    month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
    year INTEGER,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, other_id, kind)
);
"""


def init_schema(c: sqlite3.Connection) -> None:
    """Hooked into Database.init."""
    c.executescript(SCHEMA)


def _now() -> str:
    from .db import now

    return now()


# ---------------- what the model may return ----------------

_PLACEHOLDER = re.compile(r"\[[A-Za-z _]{2,30}\]|<[A-Za-z _]{2,30}>|\{\w+\}")
_SENTENCE_END = re.compile(r"(?<=[.!?।॥])\s+")


class WishDraft(BaseModel):
    """What we accept from Sarvam 105B for a wish."""

    wish: str = Field(min_length=15, max_length=900)
    card_line: str | None = None

    @field_validator("wish")
    @classmethod
    def _wish(cls, v: str) -> str:
        if "{" in v or "```" in v or _PLACEHOLDER.search(v):
            raise ValueError("wish has a placeholder or code")
        v = " ".join(guard.clean_model_text(v).strip('"“”').split())  # no markup or links
        sentences = [s for s in _SENTENCE_END.split(v) if s.strip()]
        if len(sentences) > 5:
            v = " ".join(sentences[:4])
        if len(v) > WISH_MAX_CHARS:
            raise ValueError("wish is too long")
        if len(v) < 15:
            raise ValueError("wish is too short")
        return v

    @field_validator("card_line", mode="before")
    @classmethod
    def _card(cls, v):
        if v is None:
            return None
        if not isinstance(v, str):
            return None
        if _PLACEHOLDER.search(v) or "{" in v:
            return None
        v = " ".join(guard.clean_model_text(v[:2000]).strip('"“”').split())
        if not v:
            return None
        return v[:CARD_LINE_MAX_CHARS]


def parse_wish(raw: object) -> dict | None:
    """Validated {"wish", "card_line"} from model output, or None."""
    if not isinstance(raw, dict):
        return None
    if "wish" not in raw:
        for alt in ("message", "text", "greeting"):
            if isinstance(raw.get(alt), str):
                raw = {**raw, "wish": raw[alt]}
                break
    if "card_line" not in raw:
        for alt in ("title", "headline", "cardLine"):
            if isinstance(raw.get(alt), str):
                raw = {**raw, "card_line": raw[alt]}
                break
    try:
        return WishDraft.model_validate(raw).model_dump()
    except ValidationError as exc:
        log.warning("wish failed validation: %s", exc.errors(include_input=False, include_url=False)[:1])
        return None


# ---------------- prompt and templates ----------------

def occasion_label(occasion: str) -> str:
    return OCCASIONS.get(occasion, {}).get("label", occasion.replace("_", " ").title())


WISH_SYSTEM = (
    "You help someone in Saath, a family calling app, send a spoken wish to a relative who speaks another "
    "language. Your words are translated and played aloud in the sender's own voice, often to a grandparent "
    "with the whole family listening.\n\n"
    "So write for the ear and for translation: short sentences, everyday words, no idioms, wordplay or "
    "rhyme. It should sound like someone who misses them talking, with the relative greeted by name, the "
    "occasion wished properly and a hope for them in the days ahead.\n\n"
    "The sender's note is what they most want said, so it leads. Turn it into words spoken to the relative: "
    "\"tell her I passed\" becomes \"I passed\". The memories are background from recent calls. At most one "
    "of them belongs in the wish, and only if the relative would be glad to hear it in front of others: a "
    "recipe, a trip, a garden. Leave out illness, doctors, money and quarrels unless the note itself brings "
    "them up. When one fits, use it and name the thing itself: a wish that could go to anyone is a wasted "
    "one. With nothing fitting, a simple sincere wish for the occasion is better.\n\n"
    "Reply with one JSON object and nothing else."
)


def build_wish_prompt(*, sender: dict, recipient_name: str, recipient_language: str, occasion: str,
                      note: str, memories: list[str]) -> list[dict]:
    """The wish request. The sender's note and the call memories are untrusted (typed by a
    person, or written by a model from a call), so they go inside <note> and <memories> tags."""
    lang = LANGUAGES.get(sender["language"], "English")
    their = LANGUAGES.get(recipient_language, recipient_language)
    label = occasion_label(occasion)
    me, them = guard.neutralize(sender["name"]), guard.neutralize(recipient_name)
    remembered = "\n".join(f"- {m[:400]}" for m in memories[:MEMORIES_USED]) if memories else "- (no recent calls)"
    extra = (f"\nWhat {me} wants to say, in their own words:\n{guard.wrap('note', note[:NOTE_MAX_CHARS])}"
             if note else "")
    return [
        {
            "role": "system",
            "content": guard.system(WISH_SYSTEM),
        },
        {
            "role": "user",
            "content": (
                f"{me} is sending a {label} wish to {them}, a family member who "
                f"speaks {their}. It will be translated and read aloud in {me}'s voice."
                f"{extra}\n\nWhat they talked about on recent calls:\n{guard.wrap('memories', remembered)}\n\n"
                "Return JSON with exactly these keys:\n"
                f'"wish": 2-4 warm, simple sentences in {lang}, written as {me} speaking '
                f"directly to {them}, by name.\n"
                f'"card_line": a greeting of at most 6 words in {lang} for the top of a card.\n'
                "Do not invent events, names or dates. No hashtags, no emoji, no placeholders."
            ),
        },
    ]


_TEMPLATES = {
    "new_year": "Happy New Year, {name}! I hope this year brings you good health, lots of laughter and "
                "many more long calls with me.",
    "diwali": "Happy Diwali, {name}! May your home be full of light, sweets and people you love. "
              "I wish I could light a diya with you this year.",
    "eid": "Eid Mubarak, {name}! Wishing you a day full of joy, good food and family. "
           "Keep me in your prayers, and I will keep you in mine.",
    "christmas": "Merry Christmas, {name}! I hope your day is warm, cosy and full of cake. "
                 "Sending you a big hug from here.",
    "pongal": "Happy Pongal, {name}! May the pot overflow with sweetness this year, just like your love "
              "does. I am thinking of you and the kitchen smells of home.",
    "onam": "Happy Onam, {name}! I hope the pookalam is bright and the sadya is grand. "
            "Wish I were there to share it with you.",
    "bihu": "Happy Bihu, {name}! May the new season bring you good harvests, good health and happy days.",
    "lohri": "Happy Lohri, {name}! Stay warm by the fire tonight, and save some rewri for me.",
    "durga_puja": "Shubho Bijoya, {name}! I hope the pujo days were full of joy, music and good food. "
                  "Sending you all my love.",
    "birthday": "Happy birthday, {name}! I am so lucky to have you. I hope today is full of the things "
                "that make you smile.",
    "anniversary": "Happy anniversary, {name}! Thank you for showing all of us what love looks like. "
                   "Wishing you many more years together.",
    "just_because": "Hi {name}, no reason for this message, I was just thinking of you. "
                    "I miss you and I will call you soon.",
}


def fallback_wish(occasion: str, recipient_name: str, note: str) -> dict:
    """A warm English wish when the model is unavailable or its answer fails validation."""
    text = _TEMPLATES.get(occasion, _TEMPLATES["just_because"]).format(name=recipient_name)
    n = (note or "").strip().rstrip(".!?।").strip()
    if n:
        text = f"{text} {n[:1].upper()}{n[1:]}."
    greeting = OCCASIONS.get(occasion, {}).get("greeting", "Thinking of you")
    return {"wish": text, "card_line": f"{greeting}, {recipient_name}!"}


def recent_memories(store, sender_id: int, recipient_id: int, today: date) -> list[str]:
    """The newest real call memories between these two people, at most MEMORIES_USED."""
    from .family import parse_time

    out: list[str] = []
    for row in store.calls_with_others(sender_id):
        if int(row["other_id"]) != recipient_id or row["fallback"] is not False or not row["summary"]:
            continue
        at = parse_time(row["at"])
        if at and (today - at.date()).days > MEMORY_MAX_DAYS:
            continue
        out.append(str(row["summary"]).strip()[:400])
        if len(out) >= MEMORIES_USED:
            break
    return out


# ---------------- Sarvam steps ----------------

async def write_wish(*, provider, sender: dict, recipient_name: str, recipient_language: str, occasion: str,
                     note: str, memories: list[str]) -> tuple[dict, str, bool]:
    """Sarvam 105B writes the wish. Returns (draft, its language, is_fallback). Credit and key
    errors are raised; anything else falls back to the template."""
    prompt = build_wish_prompt(sender=sender, recipient_name=recipient_name, recipient_language=recipient_language,
                               occasion=occasion, note=note, memories=memories)
    try:
        raw = await run_in_threadpool(provider.chat_json, prompt, max_tokens=600)
    except Exception as exc:
        code = getattr(exc, "code", None)
        if code in _HARD_ERRORS:
            raise from_provider_error(exc) from None
        log.warning("wish request failed: %s", code if code in SARVAM_STATUS else "upstream_error")
        raw = None
    draft = parse_wish(raw)
    if draft:
        if not draft.get("card_line"):
            draft["card_line"] = fallback_wish(occasion, recipient_name, "")["card_line"]
        return draft, sender["language"], False

    english = fallback_wish(occasion, recipient_name, note)
    if sender["language"] == "en-IN":
        return english, "en-IN", True
    # Put the template in the sender's own language so they can read what goes out.
    try:
        wish = (await _call(provider.translate, english["wish"], "en-IN", sender["language"]) or "").strip()
        card = (await _call(provider.translate, english["card_line"], "en-IN", sender["language"]) or "").strip()
        if wish:
            return {"wish": wish, "card_line": card or english["card_line"]}, sender["language"], True
    except ApiError as exc:
        if exc.code in _HARD_ERRORS:
            raise
    return english, "en-IN", True


async def translate_wish(provider, text: str, source: str, target: str, style: str) -> tuple[str, str]:
    """Mayura in the chosen register, else Sarvam-Translate. Returns (translation, translator)."""
    if not text.strip():
        return "", "none"
    if source == target:
        return text, "none"
    styled = getattr(provider, "translate_styled", None)
    if styled is not None and len(text) <= 1000:
        try:
            out = (await run_in_threadpool(styled, text, source, target, style) or "").strip()
            if out:
                return out, "mayura"
        except Exception as exc:
            if getattr(exc, "code", None) in _HARD_ERRORS:
                raise from_provider_error(exc) from None
            log.warning("Mayura failed for a wish, using Sarvam-Translate: %s",
                        getattr(exc, "code", type(exc).__name__))
    out = (await _call(provider.translate, text, source, target) or "").strip()
    if not out:
        raise ApiError(502, "upstream_error", "Translation came back empty")
    return out, "sarvam-translate"


async def speak_wish(*, provider, sender: dict, text: str, language: str) -> tuple[bytes, str]:
    """The sender's cloned voice when they have one, else Bulbul."""
    if sender.get("voice_id") and len(text) <= CLONE_MAX_CHARS:
        try:
            audio = await run_in_threadpool(provider.speak_as, sender["voice_id"], text, language)
            if audio:
                return audio, "cloned"
        except Exception as exc:
            if getattr(exc, "code", None) in _HARD_ERRORS:
                raise from_provider_error(exc) from None
            log.warning("cloned voice failed for a wish, using Bulbul: %s", getattr(exc, "code", type(exc).__name__))
    audio = await _call(provider.tts, truncate_at_sentence(text, TTS_MAX_CHARS), language)
    if not audio:
        raise ApiError(502, "upstream_error", "Speech output came back empty")
    return audio, "bulbul"


# ---------------- storage ----------------

def insert_wish(db: "Database", f: dict) -> int:
    with db.tx() as c:
        cur = c.execute(
            "INSERT INTO wishes (sender_id, recipient_id, occasion, personal_note, style, source_language, "
            "target_language, card_line, card_line_translation, text, translation, translator, fallback, "
            "memories_used, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)",
            (
                f["sender_id"], f["recipient_id"], f["occasion"], f.get("personal_note", ""), f["style"],
                f["source_language"], f["target_language"], f["card_line"], f.get("card_line_translation", ""),
                f["text"], f["translation"], f["translator"], int(bool(f.get("fallback"))),
                int(f.get("memories_used", 0)), f.get("created_at") or _now(),
            ),
        )
        return int(cur.lastrowid)


_EDITABLE = ("card_line", "card_line_translation", "text", "translation", "translator", "style", "fallback",
             "personal_note", "source_language", "memories_used")


def update_wish(db: "Database", wish_id: int, fields: dict) -> None:
    """Change a draft. Any change drops the cached audio, since it no longer matches."""
    cols = [k for k in fields if k in _EDITABLE]
    if not cols:
        return
    # Column names come from the constant above, never from input.
    sets = ", ".join(f"{k} = ?" for k in cols)
    values = [int(fields[k]) if k == "fallback" else fields[k] for k in cols]
    with db.tx() as c:
        c.execute(
            f"UPDATE wishes SET {sets}, audio_path = NULL, voice = NULL WHERE id = ? AND status = 'draft'",
            (*values, wish_id),
        )


def get_wish(db: "Database", wish_id: int) -> dict | None:
    with db.tx() as c:
        row = c.execute(
            "SELECT w.*, n.read_at AS note_read_at FROM wishes w LEFT JOIN voice_notes n ON n.id = w.note_id "
            "WHERE w.id = ?", (wish_id,)
        ).fetchone()
        return dict(row) if row else None


def delete_draft(db: "Database", wish_id: int) -> bool:
    with db.tx() as c:
        return c.execute("DELETE FROM wishes WHERE id = ? AND status = 'draft'", (wish_id,)).rowcount == 1


def set_audio(db: "Database", wish_id: int, audio_path: str, voice: str) -> None:
    with db.tx() as c:
        c.execute("UPDATE wishes SET audio_path = ?, voice = ? WHERE id = ?", (audio_path, voice, wish_id))


def mark_sent(db: "Database", wish_id: int, note_id: int) -> bool:
    with db.tx() as c:
        cur = c.execute(
            "UPDATE wishes SET status = 'sent', note_id = ?, sent_at = ? WHERE id = ? AND status = 'draft'",
            (note_id, _now(), wish_id),
        )
        return cur.rowcount == 1


def mark_read(db: "Database", wish: dict) -> None:
    at = _now()
    with db.tx() as c:
        c.execute("UPDATE wishes SET read_at = ? WHERE id = ? AND read_at IS NULL", (at, wish["id"]))
        if wish.get("note_id"):
            c.execute("UPDATE voice_notes SET read_at = ? WHERE id = ? AND read_at IS NULL", (at, wish["note_id"]))


_LIST = ("SELECT w.*, n.read_at AS note_read_at FROM wishes w LEFT JOIN voice_notes n ON n.id = w.note_id "
         "WHERE {where} ORDER BY COALESCE(w.sent_at, w.created_at) DESC, w.id DESC LIMIT ?")


def list_wishes(db: "Database", user_id: int, limit: int = 50) -> dict[str, list[dict]]:
    with db.tx() as c:
        inbox = c.execute(_LIST.format(where="w.recipient_id = ? AND w.status = 'sent'"), (user_id, limit)).fetchall()
        sent = c.execute(_LIST.format(where="w.sender_id = ? AND w.status = 'sent'"), (user_id, limit)).fetchall()
        drafts = c.execute(_LIST.format(where="w.sender_id = ? AND w.status = 'draft'"), (user_id, limit)).fetchall()
    return {"inbox": [dict(r) for r in inbox], "sent": [dict(r) for r in sent], "drafts": [dict(r) for r in drafts]}


def wishes_between(db: "Database", user_id: int) -> list[dict]:
    """Every sent wish this user sent or got (for the memory book)."""
    with db.tx() as c:
        rows = c.execute(
            "SELECT * FROM wishes WHERE status = 'sent' AND (sender_id = ? OR recipient_id = ?) ORDER BY sent_at",
            (user_id, user_id),
        ).fetchall()
        return [dict(r) for r in rows]


def wish_note_ids(db: "Database", user_id: int | None = None) -> set[int]:
    """Voice notes that a sent wish made; only this user's when ``user_id`` is given."""
    with db.tx() as c:
        if user_id is None:
            rows = c.execute("SELECT note_id FROM wishes WHERE note_id IS NOT NULL")
        else:
            rows = c.execute(
                "SELECT note_id FROM wishes WHERE note_id IS NOT NULL AND status = 'sent' "
                "AND (sender_id = ? OR recipient_id = ?)", (user_id, user_id))
        return {int(r[0]) for r in rows}


def save_audio(audio_dir: Path, wish_id: int, audio: bytes) -> str:
    folder = audio_dir / "wishes"
    folder.mkdir(parents=True, exist_ok=True)
    name = f"wish-{wish_id}.wav"
    (folder / name).write_bytes(audio)
    return name


def audio_file(audio_dir: Path, wish: dict) -> Path | None:
    if not wish.get("audio_path"):
        return None
    path = audio_dir / "wishes" / Path(wish["audio_path"]).name  # never trust a stored path
    return path if path.is_file() else None


# ---------------- dates ----------------

def parse_date_value(v: str) -> tuple[int, int, int | None]:
    """'YYYY-MM-DD' or 'MM-DD' -> (month, day, year or None). Raises ValueError."""
    v = v.strip()
    m = re.fullmatch(r"(?:(\d{4})-)?(\d{2})-(\d{2})", v)
    if not m:
        raise ValueError("use YYYY-MM-DD or MM-DD")
    year = int(m.group(1)) if m.group(1) else None
    month, day = int(m.group(2)), int(m.group(3))
    if year is not None and not 1900 <= year <= 2100:
        raise ValueError("year is out of range")
    try:
        date(year or 2000, month, day)  # 2000 is a leap year, so 02-29 passes without a year
    except ValueError:
        raise ValueError("not a real date") from None
    return month, day, year


def set_date(db: "Database", owner_id: int, other_id: int, kind: str, value: tuple[int, int, int | None] | None) -> None:
    with db.tx() as c:
        if value is None:
            c.execute("DELETE FROM family_dates WHERE owner_id = ? AND other_id = ? AND kind = ?",
                      (owner_id, other_id, kind))
            return
        month, day, year = value
        c.execute(
            "INSERT INTO family_dates (owner_id, other_id, kind, month, day, year, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, other_id, kind) DO UPDATE SET "
            "month = excluded.month, day = excluded.day, year = excluded.year, updated_at = excluded.updated_at",
            (owner_id, other_id, kind, month, day, year, _now()),
        )


def dates_for(db: "Database", owner_id: int) -> dict[int, dict[str, dict]]:
    """other_id -> kind -> {"month", "day", "year"}."""
    with db.tx() as c:
        rows = c.execute("SELECT * FROM family_dates WHERE owner_id = ?", (owner_id,)).fetchall()
    out: dict[int, dict[str, dict]] = {}
    for r in rows:
        out.setdefault(int(r["other_id"]), {})[r["kind"]] = {"month": r["month"], "day": r["day"], "year": r["year"]}
    return out


def date_out(d: dict | None) -> dict | None:
    if not d:
        return None
    mmdd = f"{d['month']:02d}-{d['day']:02d}"
    return {**d, "value": f"{d['year']:04d}-{mmdd}" if d.get("year") else mmdd}


def next_occurrence(month: int, day: int, today: date) -> date:
    """The next time a yearly date comes round, today included. 29 Feb falls on 28 Feb in other years."""
    for year in (today.year, today.year + 1, today.year + 2):
        try:
            d = date(year, month, day)
        except ValueError:
            d = date(year, 2, 28)
        if d >= today:
            return d
    return today  # pragma: no cover


def wished_recently(db: "Database", sender_id: int, today: date) -> set[tuple[int, str]]:
    """(recipient id, occasion) for every wish this person sent in the last 30 days: one query
    for the whole upcoming list instead of one per entry."""
    since = (today - timedelta(days=WISHED_WITHIN_DAYS)).isoformat()
    with db.tx() as c:
        rows = c.execute(
            "SELECT DISTINCT recipient_id, occasion FROM wishes WHERE sender_id = ? AND status = 'sent' "
            "AND sent_at >= ?",
            (sender_id, since),
        ).fetchall()
    return {(int(r["recipient_id"]), r["occasion"]) for r in rows}


def upcoming(db: "Database", owner_id: int, family: list[dict], today: date, days: int = UPCOMING_DAYS) -> list[dict]:
    """Birthdays and anniversaries of family, then festivals that fit each person, in the next
    ``days`` days. Each entry names one person, so the client can offer "send a wish"."""
    out: list[dict] = []
    stored = dates_for(db, owner_id)
    wished = wished_recently(db, owner_id, today)
    horizon = today + timedelta(days=days)
    for member in family:
        uid = int(member["user"]["id"])
        for kind, d in stored.get(uid, {}).items():
            when = next_occurrence(d["month"], d["day"], today)
            if when > horizon:
                continue
            # A year in the future (a typo, or a date planned ahead) gives no age, not a negative one.
            count = when.year - d["year"] if d.get("year") and when.year > d["year"] else None
            turning = count if kind == "birthday" else None
            years = count if kind == "anniversary" else None
            out.append(_entry(wished, member, kind, when, today, approximate=False,
                              turning=turning, years=years))
        for occ_id, occ in OCCASIONS.items():
            if occ["kind"] != "festival" or not occ["dates"]:
                continue
            langs = occ["languages"]
            if langs is not None and member["user"]["language"] not in langs:
                continue
            whens = [next_occurrence(int(mmdd[:2]), int(mmdd[3:]), today) for mmdd in occ["dates"]]
            when = min(whens)
            if when <= horizon:
                out.append(_entry(wished, member, occ_id, when, today, approximate=occ["approximate"]))
    out.sort(key=lambda e: (
        0 if e["kind"] == "personal" and e["days_until"] <= PERSONAL_FIRST_DAYS else 1,
        e["days_until"],
        e["display_name"],
    ))
    return out[:UPCOMING_MAX]


def _entry(wished: set[tuple[int, str]], member: dict, occasion: str, when: date, today: date, *,
           approximate: bool, turning: int | None = None, years: int | None = None) -> dict:
    occ = OCCASIONS[occasion]
    return {
        "occasion": occasion,
        "label": occ["label"],
        "kind": occ["kind"],
        "date": when.isoformat(),
        "days_until": (when - today).days,
        "approximate": approximate,
        "user": member["user"],
        "display_name": member["display_name"],
        "turning": turning,
        "years": years,
        "wished": (int(member["user"]["id"]), occasion) in wished,
    }


# ---------------- shapes ----------------

def occasions_out() -> list[dict]:
    return [
        {"id": k, "label": v["label"], "kind": v["kind"], "dates": list(v["dates"]),
         "approximate": v["approximate"], "greeting": v["greeting"]}
        for k, v in OCCASIONS.items()
    ]


def wish_out(w: dict, users: dict[int, dict], viewer_id: int, audio_dir: Path | None = None) -> dict:
    from .schemas import user_out

    sender = users.get(w["sender_id"])
    recipient = users.get(w["recipient_id"])
    has_audio = audio_file(audio_dir, w) is not None if audio_dir else bool(w.get("audio_path"))
    read_at = w.get("read_at") or w.get("note_read_at")
    mine = viewer_id == w["sender_id"]
    return {
        "id": w["id"],
        "status": w["status"],
        "occasion": w["occasion"],
        "occasion_label": occasion_label(w["occasion"]),
        "sender_id": w["sender_id"],
        "recipient_id": w["recipient_id"],
        "sender": user_out(sender) if sender else None,
        "recipient": user_out(recipient) if recipient else None,
        "personal_note": w["personal_note"] if mine else "",
        "style": w["style"],
        "source_language": w["source_language"],
        "target_language": w["target_language"],
        "card_line": w["card_line"],
        "card_line_translation": w["card_line_translation"] or w["card_line"],
        "text": w["text"],
        "translation": w["translation"],
        "translator": w["translator"],
        "fallback": bool(w["fallback"]),
        "memories_used": w["memories_used"],
        "voice": w["voice"] if has_audio else None,
        "audio_url": sign_url(f"/api/wishes/{w['id']}/audio.wav") if has_audio else None,
        "note_id": w.get("note_id"),
        "created_at": w["created_at"],
        "sent_at": w.get("sent_at"),
        "read_at": read_at,
        "unread": w["status"] == "sent" and read_at is None and not mine,
    }
