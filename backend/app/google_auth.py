"""Check Google ID tokens from the "Continue with Google" button (Google Identity Services).

The browser gets a signed ID token from Google and posts it to us. We check the
signature, audience (our client id), expiry, issuer and that the email is verified.
google-auth is imported lazily so the app still starts without it.
"""

from __future__ import annotations

from typing import Any, Callable

GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}

Verifier = Callable[[str, str], dict[str, Any]]


class BadToken(Exception):
    """The token is invalid, expired, for another app, or the email isn't verified."""


class VerifierUnavailable(Exception):
    """We couldn't check the token right now (library missing or Google's keys unreachable)."""


def verify_google_token(credential: str, client_id: str) -> dict[str, Any]:
    try:
        from google.auth import exceptions as gexc
        from google.auth.transport import requests as grequests
        from google.oauth2 import id_token
    except ImportError as exc:
        raise VerifierUnavailable("google-auth is not installed on the server") from exc

    try:
        claims = id_token.verify_oauth2_token(
            credential, grequests.Request(), client_id, clock_skew_in_seconds=10
        )
    except gexc.TransportError as exc:  # could not fetch Google's public keys
        raise VerifierUnavailable(str(exc)) from exc
    except (ValueError, gexc.GoogleAuthError) as exc:  # bad signature, expired, wrong audience or issuer
        raise BadToken(str(exc)) from exc
    return check_claims(claims, client_id)


def check_claims(claims: Any, client_id: str) -> dict[str, Any]:
    """Checks we run on top of the library's, so they also cover a stubbed verifier."""
    if not isinstance(claims, dict):
        raise BadToken("token has no claims")
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise BadToken("wrong issuer")
    aud = claims.get("aud")
    if aud != client_id and not (isinstance(aud, list) and client_id in aud):
        raise BadToken("token is for another app")
    if not isinstance(claims.get("sub"), str) or not claims["sub"]:
        raise BadToken("token has no subject")
    if claims.get("email_verified") not in (True, "true"):
        raise BadToken("Google account email is not verified")
    return claims


def get_verifier() -> Verifier:
    """FastAPI dependency. Tests override it so no network call is made."""
    return verify_google_token
