"""Family invites (open someone's link to become family) and the translated family chats."""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field, field_validator
from starlette.concurrency import run_in_threadpool

from .. import family_chat
from ..db import Database, now
from ..deps import current_user, get_db, get_hub, provider, rate_limited
from ..errors import ApiError, not_found
from ..family import typed_language
from ..family_db import FamilyStore
from ..group import CONTEXT_TURNS, _translate
from ..sarvam.guard import bound_output
from ..schemas import user_out
from ..ws import RoomHub

log = logging.getLogger("saath.chat")
router = APIRouter(prefix="/api")

MAX_PEOPLE = 20
MAX_CHATS = 30
PAGE = 50
TEXT_MAX_CHARS = 1000


def _clean(v: str) -> str:
    v = " ".join(v.split())
    if not v:
        raise ValueError("Write something first")
    return v


class ChatIn(BaseModel):
    name: str = Field(max_length=40)
    member_ids: list[int] = Field(min_length=1, max_length=MAX_PEOPLE - 1)

    _name = field_validator("name")(_clean)


class PeopleIn(BaseModel):
    member_ids: list[int] = Field(min_length=1, max_length=MAX_PEOPLE - 1)


class MessageIn(BaseModel):
    text: str = Field(max_length=TEXT_MAX_CHARS)
    client_key: str = Field(min_length=8, max_length=64)

    _text = field_validator("text")(_clean)


# ---------------- invites ----------------


@router.get("/family-invite")
def my_invite(db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        return family_chat.invite_for(c, me["id"])


def _inviter(c, code: str, me: dict) -> dict:
    person = family_chat.inviter(c, code)
    if not person or family_chat.has_removed(c, person["id"], me["id"]):
        raise ApiError(404, "not_found", "This family link no longer works. Ask them for a new one")
    if person["id"] == me["id"]:
        raise ApiError(400, "bad_input", "This is your own link. Send it to someone in your family")
    return person


@router.get("/family-invite/{code}")
def see_invite(code: str, db: Database = Depends(get_db), me: dict = Depends(rate_limited("invites"))):
    with db.tx() as c:
        person = _inviter(c, code, me)
    return {"user": user_out(person)}


@router.post("/family-invite/{code}")
def accept_invite(code: str, db: Database = Depends(get_db), me: dict = Depends(rate_limited("invites"))):
    with db.tx() as c:
        person = _inviter(c, code, me)
        family_chat.link(c, me["id"], person["id"])
    return {"user": user_out(person)}


# ---------------- chats ----------------


def _family_only(db: Database, me: dict, ids: list[int]) -> list[int]:
    wanted = sorted(set(ids) - {me["id"]})
    store = FamilyStore(db)
    people = store.users_by_id(wanted)
    if not wanted or any(i not in people or people[i]["deleted_at"] or not store.is_family(me["id"], i) for i in wanted):
        raise ApiError(403, "not_family", "You can only add people from your family list")
    return wanted


def _seat(c, chat_id: int, user_id: int) -> dict:
    row = c.execute("SELECT m.*, c.name FROM chat_members m JOIN chats c ON c.id = m.chat_id "
                    "WHERE m.chat_id = ? AND m.user_id = ?", (chat_id, user_id)).fetchone()
    if not row:
        raise not_found("Chat")
    return dict(row)


def _members(c, chat_id: int) -> list[dict]:
    return [dict(r) for r in c.execute(
        "SELECT u.* FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.chat_id = ? ORDER BY m.rowid",
        (chat_id,)).fetchall()]


def _message_out(row, me: dict) -> dict:
    """In the reader's language when there is one; ``original`` is set when that differs from what was written."""
    text = row["translation"] or row["text"]
    return {"id": row["id"], "sender_id": row["sender_id"], "text": text, "created_at": row["created_at"],
            "language": me["language"] if row["translation"] else row["language"],
            "original": {"text": row["text"], "language": row["language"]} if text != row["text"] else None}


_MESSAGES = ("SELECT m.*, t.text AS translation FROM chat_messages m "
             "LEFT JOIN chat_translations t ON t.message_id = m.id AND t.language = ? WHERE ")


def _chat_out(c, seat: dict, me: dict) -> dict:
    last = c.execute(_MESSAGES + "m.chat_id = ? AND m.id > ? ORDER BY m.id DESC LIMIT 1",
                     (me["language"], seat["chat_id"], seat["from_id"])).fetchone()
    unread = c.execute("SELECT COUNT(*) FROM chat_messages WHERE chat_id = ? AND id > ? AND sender_id != ?",
                       (seat["chat_id"], max(seat["read_id"], seat["from_id"]), me["id"])).fetchone()[0]
    return {"id": seat["chat_id"], "name": seat["name"], "unread": unread,
            "members": [user_out(u) for u in _members(c, seat["chat_id"])],
            "last": _message_out(last, me) if last else None}


@router.get("/chats")
def list_chats(db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        seats = c.execute("SELECT m.*, c.name FROM chat_members m JOIN chats c ON c.id = m.chat_id WHERE m.user_id = ?",
                          (me["id"],)).fetchall()
        chats = [_chat_out(c, dict(s), me) for s in seats]
    return {"chats": sorted(chats, key=lambda x: (x["last"]["id"] if x["last"] else 0, x["id"]), reverse=True)}


@router.post("/chats", status_code=201)
def create_chat(body: ChatIn, db: Database = Depends(get_db), me: dict = Depends(rate_limited("chats"))):
    people = _family_only(db, me, body.member_ids)
    with db.tx() as c:
        if c.execute("SELECT COUNT(*) FROM chat_members WHERE user_id = ?", (me["id"],)).fetchone()[0] >= MAX_CHATS:
            raise ApiError(409, "conflict", f"You can be in up to {MAX_CHATS} chats. Leave an old one first")
        chat_id = c.execute("INSERT INTO chats (name, created_at) VALUES (?, ?)", (body.name, now())).lastrowid
        c.executemany("INSERT INTO chat_members (chat_id, user_id) VALUES (?, ?)", [(chat_id, u) for u in [me["id"], *people]])
        return _chat_out(c, _seat(c, chat_id, me["id"]), me)


@router.post("/chats/{chat_id}/members")
def add_people(chat_id: int, body: PeopleIn, db: Database = Depends(get_db), me: dict = Depends(rate_limited("chats"))):
    people = _family_only(db, me, body.member_ids)
    with db.tx() as c:
        c.execute("BEGIN IMMEDIATE")
        seat = _seat(c, chat_id, me["id"])
        here = {u["id"] for u in _members(c, chat_id)}
        if len(here | set(people)) > MAX_PEOPLE:
            raise ApiError(409, "conflict", f"A chat can have up to {MAX_PEOPLE} people")
        c.execute("INSERT INTO chat_members (chat_id, user_id, from_id) SELECT ?, u.id, "
                  "(SELECT COALESCE(MAX(id), 0) FROM chat_messages WHERE chat_id = ?) FROM users u "
                  f"WHERE u.id IN ({','.join('?' * len(people))}) ON CONFLICT DO NOTHING", (chat_id, chat_id, *people))
        return _chat_out(c, seat, me)


@router.post("/chats/{chat_id}/leave")
def leave_chat(chat_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        _seat(c, chat_id, me["id"])
        family_chat.leave(c, chat_id, me["id"])
    return {"left": True}


@router.get("/chats/{chat_id}")
def read_chat(chat_id: int, after: int = Query(0, ge=0), before: int = Query(0, ge=0), db: Database = Depends(get_db),
              me: dict = Depends(current_user)):
    """The newest messages, those ``after`` an id, or a page of older ones. Reading marks them read."""
    with db.tx() as c:
        seat = _seat(c, chat_id, me["id"])
        rows = c.execute(
            _MESSAGES + "m.chat_id = ? AND m.id > ? AND (? = 0 OR m.id < ?) ORDER BY m.id DESC LIMIT ?",
            (me["language"], chat_id, max(after, seat["from_id"]), before, before, PAGE)).fetchall()
        if rows and rows[0]["id"] > seat["read_id"]:
            c.execute("UPDATE chat_members SET read_id = ? WHERE chat_id = ? AND user_id = ?",
                      (rows[0]["id"], chat_id, me["id"]))
            seat["read_id"] = rows[0]["id"]
        return {**_chat_out(c, seat, me), "messages": [_message_out(r, me) for r in reversed(rows)],
                "more": len(rows) == PAGE}


def _earlier(c, chat_id: int, source: str, target: str) -> list[tuple[str, str]]:
    pairs = []
    for r in c.execute("SELECT id, language, text FROM chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?",
                       (chat_id, CONTEXT_TURNS)).fetchall():
        texts = {t["language"]: t["text"] for t in c.execute(
            "SELECT language, text FROM chat_translations WHERE message_id = ?", (r["id"],))}
        texts[r["language"]] = r["text"]
        if texts.get(source) and texts.get(target):
            pairs.append((texts[source], texts[target]))
    return pairs[::-1]


@router.post("/chats/{chat_id}/messages", status_code=201)
async def send_message(chat_id: int, body: MessageIn, db: Database = Depends(get_db), sarvam=Depends(provider),
                       hub: RoomHub = Depends(get_hub), me: dict = Depends(rate_limited("chats"))):
    """Translated once for each language in the chat. A language that fails shows the original words."""
    # The same key again is a retry after a lost answer: wait for the first try, then return its message.
    async with hub.send_lock("chat", me["id"], body.client_key):
        with db.tx() as c:
            _seat(c, chat_id, me["id"])
            sent = c.execute(_MESSAGES + "m.sender_id = ? AND m.client_key = ?",
                             (me["language"], me["id"], body.client_key)).fetchone()
            if sent:
                if sent["chat_id"] != chat_id or sent["text"] != body.text:
                    raise ApiError(409, "conflict", "This message was already sent. Write it again")
                return _message_out(sent, me)
            languages = {u["language"] for u in _members(c, chat_id)}
        source = await run_in_threadpool(typed_language, sarvam, body.text, me["language"])
        targets = sorted(languages - {source})
        with db.tx() as c:
            earlier = {t: _earlier(c, chat_id, source, t) for t in targets}

        async def one(target: str) -> str:
            try:
                return bound_output((await _translate(sarvam, body.text, source, target, earlier[target]) or "").strip(),
                                    body.text)
            except ApiError as exc:
                log.warning("chat translation to %s failed: %s", target, exc.code)
                return ""

        texts = await asyncio.gather(*map(one, targets))
        with db.tx() as c:
            _seat(c, chat_id, me["id"])  # they may have left while it was translated
            message_id = c.execute(
                "INSERT INTO chat_messages (chat_id, sender_id, language, text, created_at, client_key) "
                "VALUES (?, ?, ?, ?, ?, ?)", (chat_id, me["id"], source, body.text, now(), body.client_key)).lastrowid
            c.executemany("INSERT INTO chat_translations (message_id, language, text) VALUES (?, ?, ?)",
                          [(message_id, lang, text) for lang, text in zip(targets, texts) if text])
            return _message_out(c.execute(_MESSAGES + "m.id = ?", (me["language"], message_id)).fetchone(), me)
