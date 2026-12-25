"""Google sign-in, the session behind it, and signing out.

Every sign-in (here and POST /api/users) returns a session token; see app/sessions.py.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Request
from starlette.concurrency import run_in_threadpool

from ..config import LANGUAGES, Settings
from ..db import Database
from .. import sessions
from ..deps import current_session, get_db, get_settings
from ..errors import ApiError, not_found
from ..google_auth import BadToken, Verifier, VerifierUnavailable, check_claims, get_verifier
from ..schemas import GoogleAuthIn, google_user_out
from .users import signed_in

router = APIRouter(prefix="/api/auth")
log = logging.getLogger("saath.auth")

DEFAULT_LANGUAGE = "en-IN"


@router.get("/config")
def auth_config(settings: Settings = Depends(get_settings)):
    return {"google_client_id": settings.google_client_id}


def _name_from(claims: dict) -> str:
    for key in ("given_name", "name"):
        value = claims.get(key)
        if isinstance(value, str) and value.split():
            return " ".join(value.split())[:40]
    email = claims.get("email")
    if isinstance(email, str) and "@" in email:
        return email.split("@", 1)[0][:40] or "Friend"
    return "Friend"


def _picture_from(claims: dict) -> str | None:
    pic = claims.get("picture")
    # Only plain https links; the client puts this in an <img src>.
    if isinstance(pic, str) and pic.startswith("https://") and len(pic) <= 1000:
        return pic
    return None


def _email_from(claims: dict) -> str | None:
    email = claims.get("email")
    return email[:320] if isinstance(email, str) and "@" in email else None


@router.post("/google")
async def google_sign_in(
    body: GoogleAuthIn,
    request: Request,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
    verify: Verifier = Depends(get_verifier),
):
    client_id = settings.google_client_id
    if not client_id:
        raise ApiError(503, "auth_disabled", "Google sign-in is not set up on this server")
    try:
        # Verifying may fetch Google's public keys, so keep it off the event loop.
        claims = await run_in_threadpool(verify, body.credential, client_id)
        claims = check_claims(claims, client_id)
    except BadToken as exc:
        log.warning("google sign-in rejected: %s", exc)
        raise ApiError(401, "bad_token", "Google sign-in failed. Please try again.") from None
    except VerifierUnavailable as exc:
        log.error("google sign-in unavailable: %s", exc)
        raise ApiError(502, "upstream_error", "Couldn't check your Google sign-in. Please try again.") from None

    language = body.language if body.language in LANGUAGES else None
    user, created = db.upsert_google_user(
        sub=claims["sub"],
        name=_name_from(claims),
        language=language or DEFAULT_LANGUAGE,
        email=_email_from(claims),
        picture=_picture_from(claims),
    )
    log.info("google sign-in user=%s new=%s", user["id"], created)
    return signed_in(db, settings, request, user, google_user_out(user, needs_language=created and language is None))


@router.get("/me")
def me(found: tuple[dict, dict] = Depends(current_session)):
    """Who this token belongs to. The app calls it on start to check a saved sign-in."""
    session, user = found
    return {**google_user_out(user, needs_language=False), "session_id": session["id"]}


@router.get("/sessions")
def list_sessions(found: tuple[dict, dict] = Depends(current_session), db: Database = Depends(get_db)):
    """Where this account is signed in, newest first. Tokens are never shown, only their hashes are kept."""
    session, user = found
    return {
        "sessions": [
            {**s, "current": s["id"] == session["id"]} for s in sessions.list_sessions(db, user["id"])
        ]
    }


@router.delete("/sessions/{session_id}")
def revoke_session(session_id: int, found: tuple[dict, dict] = Depends(current_session),
                   db: Database = Depends(get_db)):
    _, user = found
    if not any(s["id"] == session_id for s in sessions.list_sessions(db, user["id"])):
        raise not_found("Session")
    sessions.revoke(db, session_id)
    return {"revoked": 1}


@router.post("/logout")
def logout(found: tuple[dict, dict] = Depends(current_session), db: Database = Depends(get_db)):
    session, user = found
    sessions.revoke(db, session["id"])
    log.info("sign-out user=%s", user["id"])
    return {"revoked": 1}


@router.post("/logout-all")
def logout_all(found: tuple[dict, dict] = Depends(current_session), db: Database = Depends(get_db)):
    _, user = found
    count = sessions.revoke_all(db, user["id"])
    log.info("sign-out everywhere user=%s sessions=%s", user["id"], count)
    return {"revoked": count}
