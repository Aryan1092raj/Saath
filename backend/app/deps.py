"""FastAPI dependencies. Tests override `provider` with a fake."""

from __future__ import annotations

from fastapi import Depends, Request

from . import sessions
from .config import Settings
from .db import Database
from .errors import ApiError, forbidden, from_provider_error, unauthenticated
from .ws import RoomHub


def provider():
    """Return the Sarvam provider. Imported lazily so the app starts without it."""
    try:
        from .sarvam import get_provider
    except ImportError:
        raise ApiError(503, "upstream_error", "Speech provider is not installed on the server") from None
    try:
        return get_provider()
    except Exception as exc:  # missing key, bad config
        raise from_provider_error(exc) from None


def get_db(request: Request) -> Database:
    return request.app.state.db


def get_hub(request: Request) -> RoomHub:
    return request.app.state.hub


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


# ---------------- who is calling ----------------


def current_session(request: Request) -> tuple[dict, dict]:
    """(session, user) for the Bearer token, or 401. Cached per request by FastAPI."""
    token = sessions.bearer_token(request.headers.get("authorization"))
    found = sessions.lookup(request.app.state.db, token) if token else None
    if not found:
        raise unauthenticated()
    return found


def current_user(found: tuple[dict, dict] = Depends(current_session)) -> dict:
    return found[1]


def require_self(user: dict, user_id: int | None) -> None:
    """The id in the path or body must be the signed-in person."""
    if user_id is None or int(user_id) != int(user["id"]):
        raise forbidden("You can only see or change your own things")


def require_member(room: dict, user: dict) -> None:
    """Anyone who has been in the call (group calls list them in ``member_ids``)."""
    members = room.get("member_ids") or (room["host_user_id"], room["guest_user_id"])
    if int(user["id"]) not in members:
        raise ApiError(403, "not_in_room", "You are not part of this call")


def rate_limited(bucket: str):
    """Dependency factory: per-user and per-address limits on expensive calls."""

    def check(request: Request, user: dict = Depends(current_user)) -> dict:
        from .limits import client_ip

        limiter = request.app.state.limiter
        address = f"ip:{client_ip(request.scope)}"
        if bucket not in limiter.FREE and not limiter.allow_for_address(int(user["id"]), bucket, address):
            raise ApiError(429, "rate_limited", "That's a lot at once. Wait a minute and try again.")
        if bucket in limiter.FREE and not limiter.allow(int(user["id"]), bucket):
            raise ApiError(429, "rate_limited", "That's a lot at once. Wait a minute and try again.")
        return user

    return check


def signed_media(request: Request) -> None:
    """For file routes used straight by <audio>/<img>: the link must carry a valid signature."""
    query = request.scope.get("query_string", b"").decode("latin-1")
    problem = sessions.check_signature(request.url.path, query)
    if problem:
        raise forbidden("This link has expired. Reload the page to get a fresh one."
                        if problem == "expired" else "This link isn't valid")
