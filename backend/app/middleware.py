"""Request ids, one log line per request, Server-Timing, route metrics and the last-resort 500.

Plain ASGI (not BaseHTTPMiddleware) so streamed files and WebSockets pass straight through.
Log lines name the route template ("/api/rooms/{code}") or the bare path. Query strings,
headers and bodies are never logged: media links carry ?exp=&sig= and WebSockets ?token=.
"""

from __future__ import annotations

import logging
import re
import time
import uuid

from . import metrics
from .errors import internal_error_response, report_unhandled
from .logs import request_id_var

log = logging.getLogger("saath.http")

HEADER = b"x-request-id"
# An incoming id is reused only if it looks like an id, so nothing odd reaches the logs.
_SANE_ID = re.compile(r"^[A-Za-z0-9._:-]{8,64}$")


def pick_request_id(headers: list[tuple[bytes, bytes]]) -> str:
    for key, value in headers:
        if key.lower() == HEADER:
            candidate = value.decode("latin-1").strip()
            if _SANE_ID.match(candidate):
                return candidate
            break
    return uuid.uuid4().hex


def route_label(scope: dict) -> str | None:
    """The matched route's template, or None when no API route matched."""
    route = scope.get("route")
    template = getattr(route, "path_format", None) or getattr(route, "path", None)
    return template if isinstance(template, str) else None


class RequestContextMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            await self._http(scope, receive, send)
        elif scope["type"] == "websocket":
            await self._websocket(scope, receive, send)
        else:
            await self.app(scope, receive, send)

    async def _http(self, scope, receive, send):
        start = time.perf_counter()
        request_id = pick_request_id(scope.get("headers") or [])
        scope["saath.request_id"] = request_id
        token = request_id_var.set(request_id)
        state = {"status": 500, "started": False}

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                state["started"] = True
                state["status"] = message["status"]
                ms = (time.perf_counter() - start) * 1000
                headers = [(k, v) for k, v in message.get("headers", []) if k.lower() != HEADER]
                headers.append((HEADER, request_id.encode("latin-1")))
                headers.append((b"server-timing", f"app;dur={ms:.1f}".encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:
            error_id = report_unhandled(exc, request_id)
            if state["started"]:
                raise  # headers already went out; nothing more can be sent
            await internal_error_response(error_id, request_id)(scope, receive, send_wrapper)
        finally:
            ms = (time.perf_counter() - start) * 1000
            template = route_label(scope)
            path = template or scope.get("path", "")
            status = state["status"]
            metrics.record_request(f"{scope['method']} {template or _unmatched(scope)}", status, ms)
            level = logging.WARNING if status >= 500 else logging.INFO
            log.log(level, "%s %s %s %.1fms", scope["method"], path, status, ms,
                    extra={"method": scope["method"], "path": path, "status": status,
                           "duration_ms": round(ms, 1)})
            request_id_var.reset(token)

    async def _websocket(self, scope, receive, send):
        start = time.perf_counter()
        request_id = pick_request_id(scope.get("headers") or [])
        scope["saath.request_id"] = request_id
        token = request_id_var.set(request_id)
        state = {"status": 403}  # closed before accept, unless we see the accept

        async def send_wrapper(message):
            if message["type"] == "websocket.accept":
                state["status"] = 101
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            ms = (time.perf_counter() - start) * 1000
            path = route_label(scope) or scope.get("path", "")
            log.info("WS %s %s %.1fms", path, state["status"], ms,
                     extra={"method": "WS", "path": path, "status": state["status"], "duration_ms": round(ms, 1)})
            request_id_var.reset(token)


def _unmatched(scope: dict) -> str:
    """Metrics key for requests no API route matched: the web app's files, or junk."""
    path = scope.get("path", "")
    return "(api 404)" if path.startswith("/api/") else "(static)"
