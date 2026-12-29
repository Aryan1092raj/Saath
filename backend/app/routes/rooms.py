from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import time

from fastapi import (
    APIRouter, BackgroundTasks, Depends, File, Form, Request, UploadFile, WebSocket, WebSocketDisconnect,
)
from fastapi.responses import FileResponse

from ..audio import check_wav, read_upload
from ..care import get_check, run_care_check, start_care_check
from ..companion import companion_for, companion_ids, heard
from ..config import LANGUAGES, TURN_MAX_SECONDS, TURN_MIN_SECONDS, Settings, room_max
from ..db import Database
from .. import sessions
from ..deps import (
    current_user, get_db, get_hub, get_settings, provider, rate_limited, require_member, require_self, signed_media,
)
from ..errors import ApiError, error_body, not_found
from ..group import deliver, failed_summary, fan_out_turn, listeners_for, missed_summary, render_for, room_people, turn_view, turns_for_viewer
from ..live_hub import get_registry
from ..pipeline import run_turn, write_memory
from ..schemas import CompanionIn, JoinIn, ReactionIn, RoomIn, call_out, user_out
from ..ws import RoomHub

log = logging.getLogger("saath.rooms")
# How long ending a call waits for words still being translated: a little over what a live
# stream may take to finish (LiveLimits.drain_s + turn_drain_s).
END_WAIT_S = 36.0
TEXT_MAX_CHARS = 500  # one typed message
WS_SEAT_LEFT = 4410  # the app closes the call on this code and does not reconnect

router = APIRouter()


def _code(code: str) -> str:
    return code.strip().upper()


def seat_limit(room: dict) -> int:
    """Seats in this call: the host's choice when they made it, never above SAATH_ROOM_MAX."""
    chosen = room.get("max_members")
    return min(int(chosen), room_max()) if chosen else room_max()


def room_state(db: Database, room: dict, hub: RoomHub | None = None, viewer: dict | None = None,
               with_turns: bool = True) -> dict:
    """The room as one person sees it. Turns carry the viewer's own language.

    ``host``/``guest`` stay for two-person clients; ``members`` lists everyone (up to
    ``max_members``) with their role and whether they are still in the call.
    """
    people = room_people(db, room)
    host = people.get(room["host_user_id"]) or db.get_user(room["host_user_id"])
    guest = people.get(room["guest_user_id"]) if room["guest_user_id"] else None
    active = set(room.get("active_ids") or [])
    members = [
        {"user": user_out(people[m["user_id"]]), "role": m["role"], "joined_at": m["joined_at"],
         "left_at": m["left_at"], "active": m["user_id"] in active}
        for m in db.room_members(room["code"]) if m["user_id"] in people
    ]
    limit = seat_limit(room)
    state = {
        "code": room["code"],
        "status": room["status"],
        "host": user_out(host) if host else None,
        "guest": user_out(guest) if guest else None,
        "created_at": room["created_at"],
        "ended_at": room["ended_at"],
        # Flat list and history, so a client can render the room from one call
        "users": [user_out(u) for u in people.values()],
        "members": members,
        "max_members": limit,
        "seats_left": max(0, limit - len(active)),
        "ended": room["status"] == "ended",
    }
    if with_turns:
        who = viewer or host
        state["turns"] = turns_for_viewer(db, room["code"], who) if who else []
    if hub is not None:
        # Dost (AI) has no socket: she is there for as long as she has a seat.
        state["online"] = sorted({*hub.online(room["code"]), *(active & companion_ids(db))})
    return state


def _room_or_404(db: Database, code: str) -> dict:
    room = db.get_room(_code(code))
    if not room:
        raise not_found("Room")
    return room


async def _announce_members(db: Database, hub: RoomHub, code: str, user_id: int, action: str) -> None:
    """Tell everyone connected that someone took or gave up a seat (no turns: same for all)."""
    room = db.get_room(code)
    if room:
        await hub.broadcast(code, {"type": "members", "action": action, "user_id": user_id,
                                   "room": room_state(db, room, hub, with_turns=False)})


@router.post("/api/rooms")
def create_room(body: RoomIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, body.host_user_id)
    if not db.get_user(body.host_user_id):
        raise not_found("User")
    limit = min(body.max_members, room_max()) if body.max_members else None
    return {"code": db.create_room(body.host_user_id, limit)}


@router.get("/api/rooms/{code}")
def get_room(code: str, db: Database = Depends(get_db), hub: RoomHub = Depends(get_hub),
             me: dict = Depends(current_user)):
    room = _room_or_404(db, code)
    require_member(room, me)
    return room_state(db, room, hub, me)


@router.post("/api/rooms/{code}/join")
async def join_room(code: str, body: JoinIn, db: Database = Depends(get_db), hub: RoomHub = Depends(get_hub),
                    me: dict = Depends(current_user)):
    require_self(me, body.user_id)
    room = _room_or_404(db, code)
    if not db.get_user(body.user_id):
        raise not_found("User")
    if room["status"] == "ended":
        if body.user_id in room["member_ids"]:
            return room_state(db, room, hub, me)
        raise ApiError(409, "conflict", "This call has already ended")
    limit = seat_limit(room)
    result = db.join_room(room["code"], body.user_id, limit)
    if result == "full":
        raise ApiError(409, "room_full", f"This call is full. Up to {limit} people can be in this call.")
    if result == "ended":
        raise ApiError(409, "conflict", "This call has already ended")
    if result in ("joined", "rejoined"):
        await _announce_members(db, hub, room["code"], body.user_id, result)
    return room_state(db, db.get_room(room["code"]), hub, me)


@router.post("/api/rooms/{code}/companion")
async def invite_companion(code: str, body: CompanionIn, db: Database = Depends(get_db),
                           hub: RoomHub = Depends(get_hub), settings: Settings = Depends(get_settings),
                           sarvam=Depends(provider), me: dict = Depends(rate_limited("turns"))):
    """The host, alone in their call, brings in Dost (AI) to talk to."""
    room = _room_or_404(db, code)
    require_member(room, me)
    if room["host_user_id"] != me["id"]:
        raise ApiError(403, "forbidden", "Only the person who started the call can do that")
    language = body.language or ("hi-IN" if me["language"] == "ta-IN" else "ta-IN")
    if room["status"] == "ended":
        raise ApiError(409, "conflict", "This call has already ended")
    if set(room["active_ids"]) != {me["id"]}:
        raise ApiError(409, "conflict", "Dost can only join while you are alone in the call")
    companion = companion_for(db, language)
    # Two seats at most, so if someone joins at this very moment only one of them gets in.
    result = db.join_room(room["code"], companion, 2)
    if result not in ("joined", "rejoined"):
        raise ApiError(409, "conflict",
                       "This call has already ended" if result == "ended" else "Someone just joined your call")
    await _announce_members(db, hub, room["code"], companion, result)
    heard(db=db, hub=hub, provider=sarvam, audio_dir=settings.audio_dir, code=room["code"])
    return room_state(db, db.get_room(room["code"]), hub, me)


@router.post("/api/rooms/{code}/leave")
async def leave_room(code: str, body: JoinIn, request: Request, db: Database = Depends(get_db),
                     hub: RoomHub = Depends(get_hub), me: dict = Depends(current_user)):
    """Give up your seat: the call goes on for the others, and you can join again while a
    seat is free. What was said stays readable for you."""
    require_self(me, body.user_id)
    room = _room_or_404(db, code)
    require_member(room, me)
    left = db.leave_room(room["code"], body.user_id) if room["status"] != "ended" else False
    if left:
        # A live stream of theirs stops with their seat.
        get_registry(request.app).finish("stopped", code=room["code"], user_id=body.user_id)
        # Dost is the host's company only: she must not stay for whoever joins next.
        gone = [body.user_id]
        if body.user_id == room["host_user_id"]:
            gone += [uid for uid in companion_ids(db) if db.leave_room(room["code"], uid)]
        for uid in gone:
            await _announce_members(db, hub, room["code"], uid, "left")
        # The same call open in another tab must stop getting what is said.
        await hub.drop_user(body.user_id, WS_SEAT_LEFT, only_room=room["code"])
    return {"left": left, "room": room_state(db, db.get_room(room["code"]), hub, me)}


@router.get("/api/rooms/{code}/turns")
def list_turns(code: str, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    room = _room_or_404(db, code)
    require_member(room, me)
    return {"turns": turns_for_viewer(db, room["code"], me)}


@router.post("/api/rooms/{code}/turns")
async def create_turn(
    code: str,
    user_id: int = Form(..., gt=0),
    audio: UploadFile | None = File(None),
    text: str | None = Form(None, max_length=TEXT_MAX_CHARS),
    client_key: str | None = Form(None, min_length=8, max_length=64),
    db: Database = Depends(get_db),
    hub: RoomHub = Depends(get_hub),
    settings: Settings = Depends(get_settings),
    sarvam=Depends(provider),
    me: dict = Depends(rate_limited("turns")),
):
    """Something said (``audio``) or typed (``text``), heard by everyone else in their language."""
    require_self(me, user_id)
    typed = (text or "").strip()
    if typed and audio is not None:
        raise ApiError(400, "bad_input", "Send a recording or a typed message, not both")
    if text is not None and not typed and audio is None:
        raise ApiError(400, "bad_input", "Type a message first")
    room = _room_or_404(db, code)
    if user_id not in room["member_ids"]:
        raise ApiError(403, "not_in_room", "You are not part of this call")
    # Marked before the first await, so ending the call can never slip in ahead of this turn.
    with hub.turn_running(room["code"]):
        async with hub.send_lock(room["code"], user_id, client_key or secrets.token_hex(8)):
            sent = db.find_sent_turn(room["code"], user_id, client_key) if client_key else None
            if sent:  # the first try did get through, only its answer was lost
                renditions = db.renditions([sent["id"]]).get(sent["id"], [])
                turn = turn_view(sent, renditions, user_id)
                missed = missed_summary(sent, renditions, listeners_for(db, room, user_id))
                if missed:
                    turn["failed"] = missed
                return turn
            if room["status"] == "ended":
                raise ApiError(409, "conflict", "This call has already ended")
            if user_id not in room["active_ids"]:
                raise ApiError(409, "conflict", "You left this call. Join again to talk.")
            listeners = listeners_for(db, room, user_id)
            if room["status"] != "active" or not listeners:
                raise ApiError(409, "conflict", "The other person has not joined yet")

            if not typed:
                wav = await read_upload(audio)
                check_wav(wav, min_s=TURN_MIN_SECONDS, max_s=TURN_MAX_SECONDS)

            speaker = db.get_user(user_id)
            turn_args = dict(db=db, provider=sarvam, audio_dir=settings.audio_dir, room_code=room["code"],
                             speaker=speaker, listeners=listeners, client_key=client_key, hub=hub)
            await hub.broadcast(room["code"], {"type": "processing", "speaker_id": user_id, "user_id": user_id})
            try:
                if typed:
                    result = await fan_out_turn(**turn_args, transcript=typed, detected_language=None, stt_ms=0)
                else:
                    result = await run_turn(**turn_args, wav=wav)
            except ApiError as exc:
                await hub.broadcast(
                    room["code"], {"type": "error", "speaker_id": user_id, "user_id": user_id, **error_body(exc.code, exc.message)}
                )
                raise
            languages = {int(u["id"]): u["language"] for u in room_people(db, room).values()}
            await deliver(hub, room["code"], result, user_id, languages)
            heard(db=db, hub=hub, provider=sarvam, audio_dir=settings.audio_dir, code=room["code"])
            turn = result.view(user_id)
            if result.failures:
                turn["failed"] = failed_summary(result)
            return turn


@router.post("/api/rooms/{code}/reactions")
async def react(code: str, body: ReactionIn, db: Database = Depends(get_db), hub: RoomHub = Depends(get_hub),
                me: dict = Depends(rate_limited("reactions"))):
    """A heart or a laugh, shown to everyone in the call for a moment. Nothing is stored."""
    room = _room_or_404(db, code)
    require_member(room, me)
    if room["status"] == "ended":
        raise ApiError(409, "conflict", "This call has already ended")
    if me["id"] not in room["active_ids"]:
        raise ApiError(409, "conflict", "You left this call. Join again to talk.")
    await hub.broadcast(room["code"], {"type": "reaction", "user_id": me["id"], "reaction": body.reaction})
    return {"ok": True}


@router.post("/api/rooms/{code}/turns/{turn_id}/translate")
async def translate_turn(
    code: str, turn_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings),
    sarvam=Depends(provider), me: dict = Depends(rate_limited("turns")),
):
    """An earlier message in my language, for someone who joined after it was said."""
    room = _room_or_404(db, code)
    require_member(room, me)
    turn = db.get_turn(turn_id)
    if not turn or turn["room_code"] != room["code"]:
        raise not_found("Message")
    return await render_for(db=db, provider=sarvam, audio_dir=settings.audio_dir, turn=turn, viewer=me)


@router.get("/api/audio/{turn_id}/{language}.wav", dependencies=[Depends(signed_media)])
def rendition_audio(turn_id: int, language: str, db: Database = Depends(get_db),
                    settings: Settings = Depends(get_settings)):
    """One language's audio for a group turn (the first language is at /api/audio/{id}.wav)."""
    if language not in LANGUAGES:
        raise not_found("Audio")
    found = next((r for r in db.renditions([turn_id]).get(turn_id, []) if r["language"] == language), None)
    if not found or not found["audio_path"]:
        raise not_found("Audio")
    # The file name comes from our own database, never from the request.
    path = settings.audio_dir / os.path.basename(found["audio_path"])
    if not path.is_file():
        raise not_found("Audio")
    return FileResponse(path, media_type="audio/wav")


@router.post("/api/rooms/{code}/end")
async def end_call(
    code: str,
    request: Request,
    background: BackgroundTasks,
    db: Database = Depends(get_db),
    hub: RoomHub = Depends(get_hub),
    sarvam=Depends(provider),
    me: dict = Depends(current_user),
):
    room = _room_or_404(db, code)
    require_member(room, me)
    registry = get_registry(request.app)
    if room["status"] != "ended":
        # Let the last words finish translating; once the room is marked ended they are refused.
        registry.finish("ended", code=room["code"])
        deadline = time.monotonic() + END_WAIT_S
        while (hub.has_running_turn(room["code"]) or registry.active(room["code"])) and time.monotonic() < deadline:
            await asyncio.sleep(0.05)
    if not db.mark_ended(room["code"]):
        return _memory_state(db, room["code"])
    registry.finish("ended", code=room["code"])

    # Everyone who took part, so the memory and the care check name them all.
    users = room_people(db, room)
    background.add_task(_finish_call, db=db, sarvam=sarvam, code=room["code"], users=users)
    result = {"status": "pending", "participants": [user_out(u) for u in users.values()]}
    await hub.broadcast(room["code"], {"type": "ended", **result})
    return result


async def _finish_call(*, db: Database, sarvam, code: str, users: dict[int, dict]) -> None:
    """Write the call memory, then run the care check. Nobody waits for this on the call screen."""
    turns = db.list_turns(code)
    ai = companion_ids(db) & set(users)
    memory, fallback, reason = await write_memory(provider=sarvam, turns=turns, users=users, companions=ai)
    if fallback and reason in ("upstream_error", "bad_model_output"):
        log.warning("call memory failed, trying once more: %s", reason)
        memory, fallback, reason = await write_memory(provider=sarvam, turns=turns, users=users, companions=ai)
    if fallback:
        log.info("call memory is the fallback one: %s", reason)
    summary = None if fallback else memory["summary"]
    # Stored before the memory, so whoever sees the memory also sees the care check's status.
    care = start_care_check(None, db=db, provider=sarvam, room_code=code, turns=turns, users=users, summary=summary)
    db.save_call(code, memory["summary"], memory["follow_ups"], memory["mood"], fallback)
    if care == "pending":
        await run_care_check(db=db, provider=sarvam, room_code=code, turns=turns, users=users, summary=summary)


def _memory_state(db: Database, code: str) -> dict:
    saved = db.get_call(code)
    if not saved:
        return {"status": "pending"}
    check = get_check(db, code)
    return {"status": "ready", **call_out(saved), "care": check["status"] if check else "none"}


@router.get("/api/rooms/{code}/memory")
def get_memory(code: str, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """The memory of an ended call, or ``pending`` while it is being written."""
    room = _room_or_404(db, code)
    require_member(room, me)
    if room["status"] != "ended":
        raise ApiError(409, "conflict", "This call has not ended yet")
    return _memory_state(db, room["code"])


@router.get("/api/ice-servers")
def ice_servers(me: dict = Depends(current_user)):
    """How browsers find a direct path to each other for video. Without a TURN server some mobile networks can't."""
    servers: list[dict] = [{"urls": "stun:stun.l.google.com:19302"}]
    turn = (os.environ.get("SAATH_TURN_URL") or "").strip()
    if turn:
        servers.append({"urls": turn, "username": os.environ.get("SAATH_TURN_USERNAME") or "",
                        "credential": os.environ.get("SAATH_TURN_PASSWORD") or ""})
    return {"ice_servers": servers}


RTC_MAX_CHARS = 32_000  # a video offer is a few thousand


async def _relay_rtc(db: Database, hub: RoomHub, code: str, sender_id: int, msg: dict) -> None:
    """Pass one video setup message to one other person with a seat. The video itself never comes here."""
    to, data = msg.get("to"), msg.get("data")
    if type(to) is not int or to == sender_id or not isinstance(data, dict) or len(json.dumps(data)) > RTC_MAX_CHARS:
        return
    room = db.get_room(code)
    if room and room["status"] != "ended" and {sender_id, to} <= set(room["active_ids"]):
        await hub.send_to(code, [to], {"type": "rtc", "user_id": sender_id, "data": data})


@router.websocket("/ws/rooms/{code}")
async def room_socket(websocket: WebSocket, code: str, user_id: int = 0, token: str = ""):
    app = websocket.app
    db: Database = app.state.db
    hub: RoomHub = app.state.hub
    await websocket.accept()
    found = sessions.lookup(db, token)
    if not found:
        await websocket.send_json({"type": "error", **error_body("unauthenticated", "Please sign in again")})
        await websocket.close(code=4401)
        return
    if user_id and user_id != found[1]["id"]:
        await websocket.send_json({"type": "error", **error_body("forbidden", "That isn't your account")})
        await websocket.close(code=4403)
        return
    user_id = int(found[1]["id"])
    room = db.get_room(_code(code))
    if not room:
        await websocket.send_json({"type": "error", **error_body("not_found", "Room not found")})
        await websocket.close(code=4404)
        return
    if user_id <= 0 or user_id not in room["member_ids"]:
        await websocket.send_json({"type": "error", **error_body("not_in_room", "Join the room first")})
        await websocket.close(code=4403)
        return
    if room["status"] != "ended" and user_id not in room["active_ids"]:
        await websocket.send_json({"type": "error", **error_body("not_in_room", "You left this call. Join again to talk.")})
        await websocket.close(code=WS_SEAT_LEFT)
        return

    code = room["code"]
    hub.add(code, user_id, websocket)
    # Each person's copy of the room has the turns in their own language.
    current = db.get_room(code)
    await hub.send_each(code, lambda uid: {
        "type": "joined", "user_id": user_id,
        "room": room_state(db, current, hub, db.get_user(uid) or found[1]),
    })
    try:
        while True:
            msg = await websocket.receive_json()
            if not isinstance(msg, dict):
                continue
            if msg.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
            elif msg.get("type") == "rtc":
                await _relay_rtc(db, hub, code, user_id, msg)
    except WebSocketDisconnect:
        pass
    except Exception:  # bad frame (not JSON); close this socket only
        log.info("closing socket after bad frame in room %s", code)
    finally:
        if hub.remove(code, user_id, websocket):
            await hub.broadcast(code, {"type": "left", "user_id": user_id, "online": hub.online(code)})
