"""Settings and privacy: download my data, delete my cloned voice, delete my account.

What "delete my account" removes is listed in ``delete_account``. Rows other people need for their own history (a shared
call, a note they sent you) stay, with your name replaced by "Deleted user".
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from .. import sessions
from ..companion import solo_rooms
from ..config import Settings
from ..db import Database, now
from ..deps import current_user, get_db, get_settings, require_self
from ..errors import ApiError
from ..family_chat import requests_for
from ..family_groups import groups_of
from ..letters import is_sealed
from ..live_hub import get_registry
from ..schemas import user_out

log = logging.getLogger("saath.account")
router = APIRouter(prefix="/api")

DELETED_NAME = "Deleted user"
CONFIRM_WORD = "DELETE"


class DeleteIn(BaseModel):
    # The app asks the person to type DELETE; the server checks it too, so a stray request can't do it.
    confirm: str = Field(max_length=20)


def _rows(c, sql: str, params: tuple) -> list[dict]:
    return [dict(r) for r in c.execute(sql, params).fetchall()]


async def _delete_voice_upstream(request: Request, voice_id: str | None) -> str:
    """Ask Sarvam to delete the cloned voice. Returns "deleted", "none", "unsupported" or "failed"."""
    if not voice_id:
        return "none"
    from ..deps import provider as provider_dep

    factory = request.app.dependency_overrides.get(provider_dep, provider_dep)
    try:
        sarvam = factory()
    except Exception:
        log.warning("voice delete: provider unavailable")
        return "failed"
    delete = getattr(sarvam, "delete_voice", None)
    if not callable(delete):
        return "unsupported"
    try:
        await run_in_threadpool(delete, voice_id)
    except Exception as exc:  # the local copy is still removed; the person is told
        log.warning("voice delete at Sarvam failed: %s", getattr(exc, "code", type(exc).__name__))
        return "failed"
    return "deleted"


# ---------------- delete my cloned voice ----------------


@router.delete("/users/{user_id}/voice")
async def delete_voice(
    user_id: int, request: Request, db: Database = Depends(get_db), me: dict = Depends(current_user)
):
    require_self(me, user_id)
    upstream = await _delete_voice_upstream(request, me.get("voice_id"))
    with db.tx() as c:
        c.execute("UPDATE users SET voice_id = NULL, voice_consent_at = NULL WHERE id = ?", (user_id,))
    log.info("voice deleted user=%s upstream=%s", user_id, upstream)
    return {"user": user_out(db.get_user(user_id)), "upstream": upstream}


# ---------------- download my data ----------------


def build_export(db: Database, user_id: int) -> dict:
    """Everything this person made, plus what was sent straight to them. Other people appear by name only."""
    with db.tx() as c:
        user = dict(c.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())
        names = {r["id"]: r["name"] for r in c.execute("SELECT id, name FROM users")}

        def name(uid):
            return names.get(uid) if uid else None

        rooms = _rows(c, "SELECT * FROM rooms WHERE code IN (SELECT room_code FROM room_people WHERE user_id = ?) "
                         "ORDER BY created_at", (user_id,))
        calls = []
        for r in rooms:
            others = [p["user_id"] for p in _rows(c, "SELECT user_id FROM room_people WHERE room_code = ? "
                                                     "AND user_id != ? ORDER BY joined_at", (r["code"], user_id))]
            memory = c.execute("SELECT * FROM calls WHERE room_code = ?", (r["code"],)).fetchone()
            calls.append({
                "room_code": r["code"],
                "with": name(others[0]) if others else None,
                "with_all": [name(o) for o in others],
                "status": r["status"],
                "started_at": r["created_at"],
                "ended_at": r["ended_at"],
                "memory": {
                    "summary": memory["summary"],
                    "follow_ups": json.loads(memory["follow_ups_json"]),
                    "mood": memory["mood"],
                } if memory else None,
            })
        my_turns = [
            {"room_code": t["room_code"], "said": t["transcript"], "language": t["source_language"],
             "translation": t["translation"], "translated_to": t["target_language"], "to": name(t["listener_id"]),
             "voice": t["voice"], "at": t["created_at"]}
            for t in _rows(c, "SELECT * FROM turns WHERE speaker_id = ? ORDER BY id", (user_id,))
        ]

        def notes(where: str, col: str):
            return [
                {"id": n["id"], col: name(n["recipient_id"] if col == "to" else n["sender_id"]),
                 "transcript": n["transcript"], "translation": n["translation"],
                 "source_language": n["source_language"], "target_language": n["target_language"],
                 "at": n["created_at"], "read_at": n["read_at"]}
                for n in _rows(c, f"SELECT * FROM voice_notes WHERE {where} = ? ORDER BY id", (user_id,))
            ]

        def letters(where: str, col: str):
            return [
                {"id": x["id"], col: name(x["recipient_id"] if col == "to" else x["sender_id"]),
                 # A sealed letter stays sealed for its recipient here too.
                 "text": None if is_sealed(x, user_id) else x["text"],
                 "translation": None if is_sealed(x, user_id) else x["translation"],
                 "source_language": x["source_language"], "target_language": x["target_language"],
                 "at": x["created_at"], "read_at": x["read_at"], "opens_at": x["opens_at"]}
                for x in _rows(c, f"SELECT * FROM letters WHERE {where} = ? ORDER BY id", (user_id,))
            ]

        def wishes(sql: str, col: str):
            return [
                {"id": w["id"], col: name(w["recipient_id"] if col == "to" else w["sender_id"]),
                 "occasion": w["occasion"], "status": w["status"], "card_line": w["card_line"],
                 "text": w["text"], "translation": w["translation"], "personal_note": w["personal_note"]
                 if col == "to" else None, "at": w["created_at"], "sent_at": w["sent_at"]}
                for w in _rows(c, sql, (user_id,))
            ]

        shares = [
            {"id": s["id"], "room_code": s["room_code"], "kind": s["kind"], "text": s["original_text"],
             "translation": s["translation"], "at": s["created_at"]}
            for s in _rows(c, "SELECT * FROM shares WHERE sharer_id = ? ORDER BY id", (user_id,))
        ]
        care_notes = [
            {"room_code": n["room_code"], "kind": n["kind"], "probability": n["probability"],
             "flagged": bool(n["flagged"]), "done_at": n["done_at"], "at": n["created_at"]}
            for n in _rows(c, "SELECT * FROM care_notes WHERE about_user_id = ? ORDER BY id", (user_id,))
        ]
        export = {
            "format": "saath-export-1",
            "exported_at": now(),
            "account": {
                "id": user["id"], "name": user["name"], "language": user["language"],
                "email": user.get("email"), "google_linked": bool(user.get("google_sub")),
                "has_cloned_voice": bool(user["voice_id"]), "voice_consent_at": user["voice_consent_at"],
                "created_at": user["created_at"],
            },
            "sessions": sessions.list_sessions(db, user_id),
            "calls": calls,
            "my_call_turns": my_turns,
            "voice_notes": {"sent": notes("sender_id", "to"), "received": notes("recipient_id", "from")},
            "letters": {"sent": letters("sender_id", "to"), "received": letters("recipient_id", "from")},
            "wishes": {
                "sent_and_drafts": wishes("SELECT * FROM wishes WHERE sender_id = ? ORDER BY id", "to"),
                "received": wishes(
                    "SELECT * FROM wishes WHERE recipient_id = ? AND status = 'sent' ORDER BY id", "from"),
            },
            "photos_shared": shares,
            "nicknames": [
                {"for": name(r["other_id"]), "nickname": r["nickname"]}
                for r in _rows(c, "SELECT * FROM family_nicknames WHERE owner_id = ?", (user_id,))
            ],
            "family_dates": [
                {"for": name(r["other_id"]), "kind": r["kind"], "month": r["month"], "day": r["day"],
                 "year": r["year"]}
                for r in _rows(c, "SELECT * FROM family_dates WHERE owner_id = ?", (user_id,))
            ],
            "call_recaps": [
                {"room_code": r["room_code"], "language": r["language"], "text": r["text"]}
                for r in _rows(c, "SELECT * FROM recaps WHERE user_id = ?", (user_id,))
            ],
            "memory_book_recaps": [
                {"month": r["month"], "with": name(r["with_id"]), "language": r["language"], "text": r["text"]}
                for r in _rows(c, "SELECT * FROM memory_recaps WHERE user_id = ?", (user_id,))
            ],
            "care_notes_about_me": care_notes,
            "planned_calls": [
                {"with": name(r["with_user_id"]), "weekdays": r["weekdays"], "time": r["time"],
                 "tz_offset": r["tz_offset"], "note": r["note"]}
                for r in _rows(c, "SELECT * FROM call_schedules WHERE owner_id = ?", (user_id,))
            ],
            "family_links": [name(r["other_id"]) for r in _rows(
                c, "SELECT other_id FROM family_links WHERE user_id = ? ORDER BY other_id", (user_id,))],
            "contact_requests": {way: [p["name"] for p in people]
                                 for way, people in requests_for(c, user_id).items()},
            "saath_remembers": _rows(
                c, "SELECT source, text, created_at FROM memory_notes WHERE user_id = ? ORDER BY id", (user_id,)),
            "week_plan": _rows(
                c, "SELECT summary, items_json, created_at FROM week_plans WHERE user_id = ?", (user_id,)),
            "contacts_removed": [name(r["other_id"]) for r in _rows(
                c, "SELECT other_id FROM contact_removed WHERE owner_id = ? ORDER BY other_id", (user_id,))],
            "chat_messages": [
                {"chat": r["name"], "text": r["text"], "at": r["created_at"]}
                for r in _rows(c, "SELECT m.*, c.name FROM chat_messages m JOIN chats c ON c.id = m.chat_id "
                                  "WHERE m.sender_id = ? ORDER BY m.id", (user_id,))
            ],
            "family_groups": [
                {"name": g["name"], "people": [name(u) for u in g["member_ids"]]} for g in groups_of(c, user_id)
            ],
            "family_times": [
                {"title": r["title"], "made_by": name(r["owner_id"]), "dates": r["dates"].split(","),
                 "start_hour": r["start_hour"], "end_hour": r["end_hour"], "tz_offset": r["tz_offset"],
                 "timezone": r["timezone"],
                 "my_free_slots": [s["slot"] for s in _rows(
                     c, "SELECT slot FROM family_time_slots WHERE poll_id = ? AND user_id = ? ORDER BY slot",
                     (r["id"], user_id))],
                 "chosen_slot": r["chosen_slot"]}
                for r in _rows(
                    c, "SELECT * FROM family_times WHERE id IN "
                       "(SELECT poll_id FROM family_time_members WHERE user_id = ?) ORDER BY id", (user_id,))
            ],
            "easy_mode": bool(user.get("easy_mode")),
        }
    return export


@router.get("/users/{user_id}/export")
def export_data(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    data = build_export(db, user_id)
    return JSONResponse(
        data,
        headers={
            "Content-Disposition": f'attachment; filename="saath-data-{user_id}.json"',
            "Cache-Control": "no-store",
        },
    )


# ---------------- delete my account ----------------


def _files_to_remove(c, audio_dir: Path, user_id: int) -> list[Path]:
    """Audio and photo files that belong to this person. Names come from our own rows, never input."""
    out: list[Path] = []

    def add(folder: Path, stored: str | None):
        if stored:
            out.append(folder / Path(stored).name)

    for r in _rows(c, "SELECT audio_path FROM turns WHERE speaker_id = ?", (user_id,)):
        add(audio_dir, r["audio_path"])
    # Group calls: the same words voiced in each listener's language.
    for r in _rows(c, "SELECT audio_path FROM turn_renditions WHERE turn_id IN "
                      "(SELECT id FROM turns WHERE speaker_id = ?)", (user_id,)):
        add(audio_dir, r["audio_path"])
    for code in solo_rooms(c, user_id):  # Dost's replies to this person
        for r in _rows(c, "SELECT audio_path FROM turns WHERE room_code = ? UNION SELECT audio_path FROM turn_renditions "
                          "WHERE turn_id IN (SELECT id FROM turns WHERE room_code = ?)", (code, code)):
            add(audio_dir, r["audio_path"])
    for r in _rows(c, "SELECT audio_path FROM voice_notes WHERE sender_id = ?", (user_id,)):
        add(audio_dir, r["audio_path"])
    for r in _rows(c, "SELECT audio_path FROM letters WHERE sender_id = ?", (user_id,)):
        add(audio_dir / "letters", r["audio_path"])
    for r in _rows(c, "SELECT audio_path FROM wishes WHERE sender_id = ?", (user_id,)):
        add(audio_dir / "wishes", r["audio_path"])
    for r in _rows(c, "SELECT file_path, audio_path FROM shares WHERE sharer_id = ?", (user_id,)):
        add(audio_dir / "shares", r["file_path"])
        add(audio_dir / "shares", r["audio_path"])
    for r in _rows(c, "SELECT audio_path FROM share_translations WHERE share_id IN "
                      "(SELECT id FROM shares WHERE sharer_id = ?)", (user_id,)):
        add(audio_dir / "shares", r["audio_path"])
    for r in _rows(c, "SELECT audio_path FROM recaps WHERE user_id = ?", (user_id,)):
        add(audio_dir / "recaps", r["audio_path"])
    for r in _rows(c, "SELECT audio_path FROM memory_recaps WHERE user_id = ?", (user_id,)):
        add(audio_dir / "memory", r["audio_path"])
    return out


def delete_account_rows(db: Database, audio_dir: Path, user_id: int) -> dict:
    """Remove or anonymise everything of this person's, in one transaction. Returns counts and files."""
    counts: dict[str, int] = {}
    with db.tx() as c:
        files = _files_to_remove(c, audio_dir, user_id)

        def run(key: str, sql: str, params: tuple) -> None:
            counts[key] = counts.get(key, 0) + c.execute(sql, params).rowcount

        run("sessions", "DELETE FROM sessions WHERE user_id = ?", (user_id,))
        # Wishes point at the voice note they became, so they go first.
        run("wishes", "DELETE FROM wishes WHERE sender_id = ?", (user_id,))
        # Someone else's reply to one of my notes keeps the reply, just not the link to mine.
        c.execute(
            "UPDATE voice_notes SET reply_to_id = NULL WHERE reply_to_id IN "
            "(SELECT id FROM voice_notes WHERE sender_id = ?)", (user_id,))
        c.execute(
            "UPDATE wishes SET note_id = NULL WHERE note_id IN (SELECT id FROM voice_notes WHERE sender_id = ?)",
            (user_id,))
        run("voice_notes", "DELETE FROM voice_notes WHERE sender_id = ?", (user_id,))
        run("letters", "DELETE FROM letters WHERE sender_id = ?", (user_id,))
        run("photos", "DELETE FROM shares WHERE sharer_id = ?", (user_id,))
        run("call_recaps", "DELETE FROM recaps WHERE user_id = ?", (user_id,))
        run("memory_recaps", "DELETE FROM memory_recaps WHERE user_id = ?", (user_id,))
        run("nicknames", "DELETE FROM family_nicknames WHERE owner_id = ?", (user_id,))
        run("family_dates", "DELETE FROM family_dates WHERE owner_id = ?", (user_id,))
        run("care_notes", "DELETE FROM care_notes WHERE about_user_id = ?", (user_id,))
        from ..schedules import delete_user_rows as delete_schedules  # planned calls and rings

        counts["schedules_and_rings"] = delete_schedules(c, user_id)
        from ..family_groups import delete_user_rows as delete_family_groups
        from ..family_times import delete_user_rows as delete_family_times

        counts["family_groups"] = delete_family_groups(c, user_id)
        from ..family_chat import delete_user_rows as delete_chats  # family links and chats

        counts["chat_messages"] = delete_chats(c, user_id)
        counts["family_times"] = delete_family_times(c, user_id)
        from .cowork import delete_user_rows as delete_cowork_key

        counts["cowork_key"] = delete_cowork_key(c, user_id)
        from .shared_memory import delete_user_rows as delete_memory

        counts["shared_memory"] = delete_memory(c, user_id)
        # Nobody else was in a call with Dost (AI), so there is no one to keep its words for.
        for code in solo_rooms(c, user_id):
            run("companion_calls", "UPDATE rooms SET status = 'ended', ended_at = COALESCE(ended_at, ?) WHERE code = ?",
                (now(), code))
            c.execute("UPDATE turns SET transcript = '', translation = '', audio_path = NULL WHERE room_code = ?", (code,))
            c.execute("UPDATE turn_renditions SET translation = '', audio_path = NULL WHERE turn_id IN "
                      "(SELECT id FROM turns WHERE room_code = ?)", (code,))
            c.execute("UPDATE roman_captions SET text = '' WHERE turn_id IN (SELECT id FROM turns WHERE room_code = ?)",
                      (code,))
            c.execute("UPDATE calls SET summary = '', follow_ups_json = '[]', mood = '' WHERE room_code = ?", (code,))
        # Shared calls stay for the other person: the words stay, the audio in my voice goes.
        run("call_turns_anonymised", "UPDATE turns SET audio_path = NULL WHERE speaker_id = ?", (user_id,))
        c.execute("UPDATE turn_renditions SET audio_path = NULL WHERE turn_id IN "
                  "(SELECT id FROM turns WHERE speaker_id = ?)", (user_id,))
        c.execute("UPDATE rooms SET status = 'ended', ended_at = ? WHERE status = 'waiting' AND host_user_id = ?",
                  (now(), user_id))
        c.execute(
            "UPDATE users SET name = ?, voice_id = NULL, voice_consent_at = NULL, google_sub = NULL, "
            "email = NULL, picture = NULL, deleted_at = ? WHERE id = ?",
            (DELETED_NAME, now(), user_id),
        )
    removed = 0
    for path in files:
        try:
            path.unlink()
            removed += 1
        except FileNotFoundError:
            pass
        except OSError as exc:
            log.warning("could not remove %s: %s", path.name, exc)
    counts["files"] = removed
    return counts


@router.delete("/users/{user_id}")
async def delete_account(
    user_id: int,
    body: DeleteIn,
    request: Request,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    me: dict = Depends(current_user),
):
    require_self(me, user_id)
    if body.confirm.strip().upper() != CONFIRM_WORD:
        raise ApiError(400, "bad_input", f"Type {CONFIRM_WORD} to confirm")
    upstream = await _delete_voice_upstream(request, me.get("voice_id"))
    counts = delete_account_rows(db, settings.audio_dir, user_id)
    request.app.state.limiter.forget(user_id)
    get_registry(request.app).finish("disconnected", user_id=user_id)
    await request.app.state.hub.drop_user(user_id, 4401)
    log.info("account deleted user=%s voice_upstream=%s", user_id, upstream)
    return {"deleted": True, "voice_upstream": upstream, "removed": counts}
