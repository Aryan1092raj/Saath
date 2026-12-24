"""Family memory book: everything shared with family, as one timeline grouped by month.

Gathers call memories, voice notes, letters, shared photos, wishes and care notes that were
followed up. "This month with Nani" asks Sarvam 105B for a short warm paragraph from that
month's items (validated JSON, with a template if it fails), translates it into the reader's
language with Sarvam-Translate, and reads it out with Bulbul on request. Recaps are cached
per reader, person, month and language, and written again when that month gains new items.
"""

from __future__ import annotations

import logging
import re
import sqlite3
from datetime import date
from pathlib import Path
from typing import TYPE_CHECKING

from pydantic import BaseModel, Field, ValidationError, field_validator
from starlette.concurrency import run_in_threadpool

from .config import LANGUAGES
from .errors import SARVAM_STATUS, from_provider_error
from .family import local_date, parse_time
from .pipeline import _HARD_ERRORS
from .sarvam import budget, guard
from .schemas import user_out
from .sessions import sign_url
from .share_pipeline import clip_words, sentence

if TYPE_CHECKING:  # pragma: no cover
    from .db import Database

log = logging.getLogger("saath.memory_book")

KINDS = ("call", "note", "letter", "photo", "wish", "care")
TEXT_MAX = 320            # what a card shows of a long letter or photo text
PROMPT_ITEM_MAX = 400     # what the model reads of each item
PROMPT_ITEMS_MAX = 40
PROMPT_ITEMS_TOKENS = 9000  # the listed items, on top of the per-item cut
RECAP_MIN_CHARS = 30
RECAP_MAX_CHARS = 1200
MONTH_RE = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")

SCHEMA = """
CREATE TABLE IF NOT EXISTS memory_recaps (
    user_id INTEGER NOT NULL REFERENCES users(id),
    with_id INTEGER NOT NULL DEFAULT 0,
    month TEXT NOT NULL,
    language TEXT NOT NULL,
    text_en TEXT NOT NULL,
    text TEXT NOT NULL,
    fallback INTEGER NOT NULL DEFAULT 0,
    signature TEXT NOT NULL,
    audio_path TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, with_id, month, language)
);
"""


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)


def _now() -> str:
    from .db import now

    return now()


def month_label(month: str) -> str:
    m = MONTH_RE.match(month)
    if not m:
        return month
    return date(int(m.group(1)), int(m.group(2)), 1).strftime("%B %Y")


def _clip(text: str, limit: int = TEXT_MAX) -> str:
    return clip_words(text, limit)


# ---------------- gathering ----------------

def _rows(db: "Database", sql: str, params: tuple) -> list[dict]:
    with db.tx() as c:
        return [dict(r) for r in c.execute(sql, params).fetchall()]


def _side(row: dict, viewer_id: int, sender_key: str, original: str, translated: str) -> tuple[str, str]:
    """(text, language) the viewer understands: what they said, or what they received."""
    if row[sender_key] == viewer_id:
        return row[original], row["source_language"]
    return row[translated], row["target_language"]


def gather(db: "Database", viewer_id: int, names: dict[int, str]) -> list[dict]:
    """Every shared item for this viewer, newest first. ``names`` maps a user id to the
    name the viewer uses for them (nickname or name)."""
    from . import care
    from .family_db import FamilyStore
    from .letters import is_sealed
    from .wishes import occasion_label, wish_note_ids, wishes_between

    users: dict[int, dict | None] = {}

    def user(uid: int | None) -> dict | None:
        if not uid:
            return None
        if uid not in users:
            users[uid] = db.get_user(uid)
        return users[uid]

    def named(uid: int) -> str:
        u = user(uid)
        return names.get(uid) or (u["name"] if u else "Someone")

    items: list[dict] = []

    calls: dict[str, dict] = {}
    for row in FamilyStore(db).calls_with_others(viewer_id):
        if not row.get("summary"):
            continue
        other = int(row["other_id"])
        if row["code"] in calls:  # a group call: one item, everyone named
            item = calls[row["code"]]
            item["meta"]["with_ids"].append(other)
            who = [named(uid) for uid in item["meta"]["with_ids"]]
            item["title"] = f"Call with {', '.join(who[:-1])} and {who[-1]}"
            continue
        calls[row["code"]] = {
            "id": f"call:{row['code']}", "kind": "call", "at": row["at"], "with_id": other,
            "title": f"Call with {named(other)}", "text": row["summary"], "language": "en-IN",
            "meta": {"room_code": row["code"], "follow_ups": row["follow_ups"], "fallback": bool(row["fallback"]),
                     "with_ids": [other]},
        }
    items.extend(calls.values())

    hidden_notes = wish_note_ids(db, viewer_id)
    for n in _rows(db, "SELECT * FROM voice_notes WHERE sender_id = ? OR recipient_id = ?", (viewer_id, viewer_id)):
        if n["id"] in hidden_notes:
            continue  # shown as its wish instead
        mine = n["sender_id"] == viewer_id
        other = n["recipient_id"] if mine else n["sender_id"]
        text, lang = _side(n, viewer_id, "sender_id", "transcript", "translation")
        items.append({
            "id": f"note:{n['id']}", "kind": "note", "at": n["created_at"], "with_id": other,
            "search": f"{n['transcript']} {n['translation']}",
            "title": f"Voice note to {named(other)}" if mine else f"Voice note from {named(other)}",
            "text": text, "language": lang,
            "meta": {"note_id": n["id"], "direction": "sent" if mine else "received",
                     "audio_url": sign_url(f"/api/note-audio/{n['id']}.wav") if n["audio_path"] else None,
                     "duration_s": round(n["duration_ms"] / 1000, 1)},
        })

    for lt in _rows(db, "SELECT * FROM letters WHERE sender_id = ? OR recipient_id = ?", (viewer_id, viewer_id)):
        if is_sealed(lt, viewer_id):
            continue  # joins the recipient's book on the day it opens
        mine = lt["sender_id"] == viewer_id
        other = lt["recipient_id"] if mine else lt["sender_id"]
        text, lang = _side(lt, viewer_id, "sender_id", "text", "translation")
        items.append({
            "id": f"letter:{lt['id']}", "kind": "letter", "with_id": other,
            "at": lt["created_at"] if mine else lt["opens_at"] or lt["created_at"],
            "search": f"{lt['text']} {lt['translation']}",
            "title": f"Letter to {named(other)}" if mine else f"Letter from {named(other)}",
            "text": _clip(text), "language": lang,
            "meta": {"letter_id": lt["id"], "direction": "sent" if mine else "received",
                     "audio_url": sign_url(f"/api/letters/{lt['id']}/audio.wav") if lt["audio_path"] else None},
        })

    for s in _rows(db, "SELECT * FROM shares WHERE status = 'ready' AND (sharer_id = ? OR listener_id = ?)",
                   (viewer_id, viewer_id)):
        mine = s["sharer_id"] == viewer_id
        other = s["listener_id"] if mine else s["sharer_id"]
        text = s["original_text"] if mine else s["translation"]
        lang = (s["source_language"] or s["target_language"]) if mine else s["target_language"]
        items.append({
            "id": f"photo:{s['id']}", "kind": "photo", "at": s["created_at"], "with_id": other,
            "search": f"{s['original_text']} {s['translation']}",
            "title": f"Photo shared with {named(other)}" if mine else f"Photo from {named(other)}",
            "text": _clip(text, 200), "language": lang,
            "meta": {"share_id": s["id"], "room_code": s["room_code"], "direction": "sent" if mine else "received",
                     "image_url": sign_url(f"/api/shares/{s['id']}/image") if s["kind"] == "image" and s["file_path"] else None},
        })

    for w in wishes_between(db, viewer_id):
        mine = w["sender_id"] == viewer_id
        other = w["recipient_id"] if mine else w["sender_id"]
        label = occasion_label(w["occasion"])
        text, lang = _side(w, viewer_id, "sender_id", "text", "translation")
        card = w["card_line"] if mine else (w["card_line_translation"] or w["card_line"])
        items.append({
            "id": f"wish:{w['id']}", "kind": "wish", "at": w["sent_at"] or w["created_at"], "with_id": other,
            "search": f"{card} {w['text']} {w['translation']}",
            "title": f"{label} wish to {named(other)}" if mine else f"{label} wish from {named(other)}",
            "text": text, "language": lang,
            "meta": {"wish_id": w["id"], "occasion": w["occasion"], "occasion_label": label, "card_line": card,
                     "direction": "sent" if mine else "received",
                     "audio_url": sign_url(f"/api/wishes/{w['id']}/audio.wav") if w["audio_path"] else None},
        })

    done = _rows(
        db,
        "SELECT n.*, r.host_user_id, r.guest_user_id FROM care_notes n JOIN rooms r ON r.code = n.room_code "
        "WHERE n.flagged = 1 AND n.done_at IS NOT NULL "
        "AND n.room_code IN (SELECT room_code FROM room_people WHERE user_id = ?)",
        (viewer_id,),
    )
    for n in done:
        in_call = [p["user_id"] for p in db.room_members(n["room_code"])]
        people = {uid: u for uid in in_call if (u := user(uid))}
        # The person the note is about, else the first other person in the call.
        about = n["about_user_id"] if n["about_user_id"] in people and n["about_user_id"] != viewer_id else None
        other = about or next((uid for uid in in_call if uid != viewer_id), None)
        note = care.note_out(n, viewer_id, people, {})
        items.append({
            "id": f"care:{n['id']}", "kind": "care", "at": n["done_at"], "with_id": other,
            "title": f"Followed up with {named(other)}", "text": note["headline"], "language": "en-IN",
            "meta": {"care_id": n["id"], "label": note["label"], "care_kind": n["kind"], "room_code": n["room_code"]},
        })

    for it in items:
        other = user(it["with_id"])
        it["with"] = user_out(other) if other else None
        it["display_name"] = named(it["with_id"]) if other else None
        # Whole texts in both languages, so a search also finds what a card cuts short.
        parts = [it["title"], it["text"], *it["meta"].get("follow_ups", ()), it.get("search", "")]
        it["search"] = " ".join(parts).casefold()
    items.sort(key=lambda i: (parse_time(i["at"]) or parse_time("1970-01-01T00:00:00+00:00"), i["id"]), reverse=True)
    return items


def item_month(item: dict, tz: int) -> str | None:
    at = parse_time(item["at"])
    return local_date(at, tz).strftime("%Y-%m") if at else None


def filter_items(items: list[dict], *, with_id: int | None = None, month: str | None = None,
                 kinds: set[str] | None = None, q: str | None = None, tz: int = 0) -> list[dict]:
    out = []
    words = (q or "").casefold().split()
    for it in items:
        if with_id is not None and it["with_id"] != with_id and with_id not in it["meta"].get("with_ids", ()):
            continue  # a group call shows under each person who was in it
        if kinds and it["kind"] not in kinds:
            continue
        if not all(w in it["search"] for w in words):
            continue
        m = item_month(it, tz)
        if m is None or (month and m != month):
            continue
        out.append({**it, "month": m})
    return out


def group_by_month(items: list[dict]) -> list[dict]:
    groups: dict[str, dict] = {}
    for it in items:
        g = groups.setdefault(it["month"], {"month": it["month"], "label": month_label(it["month"]),
                                            "counts": {k: 0 for k in KINDS}, "items": []})
        g["items"].append(it)
        g["counts"][it["kind"]] += 1
    return sorted(groups.values(), key=lambda g: g["month"], reverse=True)


def signature(items: list[dict]) -> str:
    """Changes whenever the month gains, loses or changes an item, so a stale recap is rewritten."""
    latest = max((it["at"] for it in items), default="")
    return f"{len(items)}:{latest}:{'|'.join(sorted(it['id'] for it in items))}"[:500]


# ---------------- the recap ----------------

_PLACEHOLDER = re.compile(r"\[[A-Za-z _]{2,30}\]|<[A-Za-z _]{2,30}>|\{\w+\}")


class Recap(BaseModel):
    recap: str = Field(min_length=RECAP_MIN_CHARS, max_length=RECAP_MAX_CHARS * 2)

    @field_validator("recap")
    @classmethod
    def _recap(cls, v: str) -> str:
        if "{" in v or "```" in v or _PLACEHOLDER.search(v):
            raise ValueError("recap has a placeholder or code")
        v = guard.clean_model_text(v).strip('"“”').strip()  # no markup, links or control characters
        v = re.sub(r"[ \t]+", " ", v)
        if len(v) < RECAP_MIN_CHARS:
            raise ValueError("recap is too short")
        if len(v) > RECAP_MAX_CHARS:
            v = v[:RECAP_MAX_CHARS].rsplit(". ", 1)[0].rstrip(".") + "."
        return v


def parse_recap(raw: object) -> str | None:
    if not isinstance(raw, dict):
        return None
    if "recap" not in raw:
        for alt in ("paragraph", "text"):
            if isinstance(raw.get(alt), str):
                raw = {"recap": raw[alt]}
                break
    try:
        return Recap.model_validate(raw).recap
    except ValidationError as exc:
        log.warning("memory recap failed validation: %s", exc.errors(include_input=False, include_url=False)[:1])
        return None


RECAP_SYSTEM = (
    "You write the monthly page of a family memory book in Saath, an app where relatives talk across "
    "languages. The reader was there. They open this page months later to remember what the month held, so "
    "one true detail is worth more than any amount of warmth.\n\n"
    "The items are short notes kept by the app: call summaries, letters, photos, voice notes. They are all "
    "you know. You did not hear the calls, so you cannot say how someone sounded, that they enjoyed a call, "
    "or what a silence meant. Link two items only when they are plainly about the same thing. Something "
    "that was only possible (\"may visit if he gets leave\") stays possible.\n\n"
    "Let the length follow the material: one small item deserves one or two sentences, a full month up to "
    "five. Start with the moment that mattered most and stop when the facts run out.\n\n"
    "Reply with one JSON object and nothing else."
)


def build_recap_prompt(viewer: dict, items: list[dict], month: str, who: str | None) -> list[dict]:
    """The month recap request. The items (what people said, wrote and shared) go inside
    <items> tags, neutralized and kept within a token budget."""
    lines = []
    for it in sorted(items, key=lambda i: i["at"])[:PROMPT_ITEMS_MAX]:
        lang = LANGUAGES.get(it["language"], it["language"])
        lines.append(guard.neutralize(f"- {it['title']} ({lang}): {_clip(it['text'], PROMPT_ITEM_MAX)}"))
    listed = budget.fit_entries(lines, max_tokens=PROMPT_ITEMS_TOKENS, head=3,
                                marker="- [...more items cut...]")
    name = guard.neutralize(viewer["name"])
    scope = f"with {guard.neutralize(who)}" if who else "with the family"
    return [
        {
            "role": "system",
            "content": guard.system(RECAP_SYSTEM),
        },
        {
            "role": "user",
            "content": (
                f"This is {name}'s memory book for {month_label(month)}, {scope}. "
                f"Everything they shared that month:\n{guard.wrap('items', listed)}\n\n"
                "Return JSON with exactly this key:\n"
                f'"recap": 1-5 sentences in simple English, written to {name} as "you", using the names '
                "of the others. No emoji, no placeholders."
            ),
        },
    ]


_NOUNS = {"call": ("call", "calls"), "note": ("voice note", "voice notes"), "letter": ("letter", "letters"),
          "photo": ("photo", "photos"), "wish": ("wish", "wishes"), "care": ("follow-up", "follow-ups")}


def fallback_recap(items: list[dict], month: str, who: str | None) -> str:
    counts = {k: sum(1 for i in items if i["kind"] == k) for k in KINDS}
    parts = [f"{n} {_NOUNS[k][0] if n == 1 else _NOUNS[k][1]}" for k, n in counts.items() if n]
    listed = ", ".join(parts[:-1]) + f" and {parts[-1]}" if len(parts) > 1 else (parts[0] if parts else "a few moments")
    scope = f" with {who}" if who else " with your family"
    text = f"In {month_label(month).split(' ')[0]} you shared {listed}{scope}."
    call = next((i for i in sorted(items, key=lambda i: i["at"]) if i["kind"] == "call"
                 and not i["meta"].get("fallback")), None)
    if call:
        first = re.split(r"(?<=[.!?])\s+", call["text"].strip())[0]
        text += f" {sentence(first)}"
    return text + " Every one of these kept you close."


async def write_recap(*, provider, viewer: dict, items: list[dict], month: str, who: str | None) -> tuple[str, bool]:
    """Sarvam 105B writes the English recap. Returns (text, is_fallback)."""
    try:
        raw = await run_in_threadpool(provider.chat_json, build_recap_prompt(viewer, items, month, who), max_tokens=600)
    except Exception as exc:
        code = getattr(exc, "code", None)
        if code in _HARD_ERRORS:
            raise from_provider_error(exc) from None
        log.warning("memory recap request failed: %s", code if code in SARVAM_STATUS else "upstream_error")
        raw = None
    text = parse_recap(raw)
    if text:
        return text, False
    return fallback_recap(items, month, who), True


# ---------------- recap storage ----------------

def get_recap(db: "Database", user_id: int, with_id: int | None, month: str, language: str) -> dict | None:
    with db.tx() as c:
        row = c.execute(
            "SELECT * FROM memory_recaps WHERE user_id = ? AND with_id = ? AND month = ? AND language = ?",
            (user_id, with_id or 0, month, language),
        ).fetchone()
        return dict(row) if row else None


def save_recap(db: "Database", user_id: int, with_id: int | None, month: str, language: str, *, text_en: str,
               text: str, fallback: bool, sig: str) -> None:
    with db.tx() as c:
        c.execute(
            "INSERT OR REPLACE INTO memory_recaps (user_id, with_id, month, language, text_en, text, fallback, "
            "signature, audio_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)",
            (user_id, with_id or 0, month, language, text_en, text, int(fallback), sig, _now()),
        )


def set_recap_audio(db: "Database", user_id: int, with_id: int | None, month: str, language: str, path: str) -> None:
    with db.tx() as c:
        c.execute(
            "UPDATE memory_recaps SET audio_path = ? WHERE user_id = ? AND with_id = ? AND month = ? AND language = ?",
            (path, user_id, with_id or 0, month, language),
        )


def recap_audio_name(user_id: int, with_id: int | None, month: str, language: str) -> str:
    return f"recap-{user_id}-{with_id or 0}-{month}-{language}.wav"


def recap_audio_file(audio_dir: Path, row: dict | None) -> Path | None:
    if not row or not row.get("audio_path"):
        return None
    path = audio_dir / "memory" / Path(row["audio_path"]).name  # never trust a stored path
    return path if path.is_file() else None


def recap_out(row: dict, user_id: int, with_id: int | None, audio_dir: Path, cached: bool, stale: bool = False) -> dict:
    has_audio = recap_audio_file(audio_dir, row) is not None
    q = f"month={row['month']}" + (f"&with={with_id}" if with_id else "")
    return {
        "month": row["month"],
        "label": month_label(row["month"]),
        "with_id": with_id,
        "language": row["language"],
        "text": row["text"],
        "text_en": row["text_en"],
        "fallback": bool(row["fallback"]),
        "cached": cached,
        "stale": stale,
        "audio_url": sign_url(f"/api/users/{user_id}/memory-book/recap/audio.wav?{q}") if has_audio else None,
        "created_at": row["created_at"],
    }
