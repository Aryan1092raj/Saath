"""Live mode socket: hands-free talking with Saaras v4 realtime speech to text.

``GET /ws/live/{code}?token=`` (WebSocket; ``user_id`` is optional and must match). See app/live_session.py for frames
and events, and docs/CONTRACT.md ("Live mode").
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, WebSocket

from .. import sessions
from ..deps import provider as provider_dep
from ..errors import error_body
from ..family_db import spoken_names
from ..langdetect import stt_autodetect
from ..group import listeners_for
from ..live_hub import get_registry
from ..live_session import LiveConnection

log = logging.getLogger("saath.live")
router = APIRouter()


async def _reject(websocket: WebSocket, code: str, message: str, close_code: int) -> None:
    await websocket.send_json({"type": "error", **error_body(code, message)})
    await websocket.close(code=close_code)


def _provider(app):
    """The Sarvam provider, honouring test overrides of the ``provider`` dependency."""
    factory = app.dependency_overrides.get(provider_dep, provider_dep)
    return factory()


@router.websocket("/ws/live/{code}")
async def live_socket(websocket: WebSocket, code: str, user_id: int = 0, token: str = ""):
    app = websocket.app
    db = app.state.db
    hub = app.state.hub
    settings = app.state.settings
    await websocket.accept()

    found = sessions.lookup(db, token)
    if not found:
        await _reject(websocket, "unauthenticated", "Please sign in again", 4401)
        return
    if user_id and user_id != found[1]["id"]:
        await _reject(websocket, "forbidden", "That isn't your account", 4403)
        return
    user_id = int(found[1]["id"])
    if not app.state.limiter.allow(user_id, "live"):
        await _reject(websocket, "rate_limited", "That's a lot at once. Wait a minute and try again.", 4429)
        return

    room = db.get_room(code.strip().upper())
    if not room:
        await _reject(websocket, "not_found", "Room not found", 4404)
        return
    if user_id <= 0 or user_id not in room["member_ids"]:
        await _reject(websocket, "not_in_room", "Join the room first", 4403)
        return
    if room["status"] == "ended":
        await _reject(websocket, "conflict", "This call has already ended", 4409)
        return
    if user_id not in room["active_ids"]:
        await _reject(websocket, "conflict", "You left this call. Join again to talk.", 4409)
        return
    if room["status"] != "active" or not listeners_for(db, room, user_id):
        await _reject(websocket, "conflict", "The other person has not joined yet", 4409)
        return

    try:
        sarvam = _provider(app)
    except Exception as exc:
        await _reject(websocket, getattr(exc, "code", "upstream_error"), getattr(exc, "message", "Speech service unavailable"), 4503)
        return
    if not callable(getattr(sarvam, "open_stream", None)):
        await _reject(websocket, "live_unavailable", "Live mode is not available on this server", 4503)
        return

    room_code = room["code"]
    speaker = db.get_user(user_id)
    if not speaker:
        await _reject(websocket, "not_found", "User not found", 4404)
        return

    registry = get_registry(app)
    conn = LiveConnection(
        websocket=websocket,
        db=db,
        hub=hub,
        provider=sarvam,
        audio_dir=settings.audio_dir,
        room_code=room_code,
        speaker=speaker,
        language_code=None if stt_autodetect() else speaker["language"],
        limits=registry.limits,
        # These travel in the socket's URL, so fewer than a recording can carry.
        keyterms=spoken_names(db, speaker, listeners_for(db, room, user_id))[:20],
    )
    previous = registry.claim(room_code, user_id, conn)
    if previous is not None:
        previous.finish("replaced")
    try:
        await conn.run()
    finally:
        registry.release(room_code, user_id, conn)
