"""Limits checked before a request reaches a route: how big its body may be, and how many
wrong room codes one address may try."""

from __future__ import annotations

import hmac
import os
import re

from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

from .errors import ApiError, error_body, not_found
from .letters import LETTER_MAX_BYTES

# Twice the largest letter, so a letter that is only a bit too long still gets its own clear message.
MAX_REQUEST_BYTES = 2 * LETTER_MAX_BYTES
TOO_LARGE = f"That upload is larger than {MAX_REQUEST_BYTES // (1024 * 1024)} MB"

TAKES_ROOM_CODE = re.compile(r"^/(?:api/rooms/[^/]+|ws/rooms/|ws/live/|api/rings$)")
WS_NOT_FOUND = 4404
ROOM_NOT_FOUND = not_found("Room").message.encode()
WS_TRY_LATER = 1013


def client_ip(scope: dict) -> str:
    return (scope.get("client") or ("unknown",))[0]


class ProxySecretMiddleware:
    """With SAATH_PROXY_SECRET set, only requests carrying it in X-Saath-Proxy get in.

    The Cloudflare Worker adds the header. Without this, anyone who finds the tunnel's own
    address could send any X-Forwarded-For and get around the per-address limits.
    /api/health stays open for health checks.
    """

    def __init__(self, app):
        self.app = app
        self.secret = (os.environ.get("SAATH_PROXY_SECRET") or "").strip().encode()

    async def __call__(self, scope, receive, send):
        if self.secret and scope["type"] in ("http", "websocket") and scope["path"] != "/api/health":
            given = dict(scope["headers"]).get(b"x-saath-proxy", b"")
            if not hmac.compare_digest(given, self.secret):
                if scope["type"] == "websocket":
                    return await send({"type": "websocket.close", "code": 4403})
                return await _refuse(ApiError(403, "forbidden", "Open Saath from its own address."))(scope, receive, send)
        await self.app(scope, receive, send)


class LimitsMiddleware:
    def __init__(self, app, limiter):
        self.app = app
        self.limiter = limiter

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)

        if scope["type"] == "http":
            length = dict(scope["headers"]).get(b"content-length", b"")
            if length.isdigit() and int(length) > MAX_REQUEST_BYTES:
                return await _refuse(ApiError(413, "file_too_large", TOO_LARGE))(scope, receive, send)
            receive = _bounded(receive)

        if TAKES_ROOM_CODE.match(scope["path"]):
            key = f"ip:{client_ip(scope)}"
            if self.limiter.is_full(key, "wrong-codes"):
                if scope["type"] == "websocket":
                    return await send({"type": "websocket.close", "code": WS_TRY_LATER})
                error = ApiError(429, "rate_limited", "Too many wrong codes. Wait a minute and try again.")
                return await _refuse(error)(scope, receive, send)
            send = self._counting_misses(send, key)
        await self.app(scope, receive, send)

    def _counting_misses(self, send, key: str):
        missing = False

        async def counted(message):
            nonlocal missing
            if message["type"] == "http.response.start":
                missing = message["status"] == 404
            # Other 404s under a room (a message, a photo) come from someone who has the right code.
            wrong_code = missing and ROOM_NOT_FOUND in message.get("body", b"")
            if wrong_code or message.get("code") == WS_NOT_FOUND:
                self.limiter.allow(key, "wrong-codes")
            await send(message)

        return counted


def _bounded(receive):
    """Stops a body sent without a Content-Length once it passes the limit."""
    seen = 0

    async def bounded():
        nonlocal seen
        message = await receive()
        seen += len(message.get("body", b""))
        if seen > MAX_REQUEST_BYTES:
            raise HTTPException(413, TOO_LARGE)
        return message

    return bounded


def _refuse(error: ApiError) -> JSONResponse:
    return JSONResponse(error_body(error.code, error.message), status_code=error.status)
