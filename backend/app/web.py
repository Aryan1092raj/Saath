"""Serving the built web app: cache headers, and a fallback to index.html for deep links.

- Hashed Vite assets under ``/assets/`` never change, so browsers keep them for a year.
- ``index.html`` (and the fallback below) is revalidated on every load, so a deploy shows up.
- Other public files (icons, manifest, robots.txt, sitemap.xml, og-image.png) keep for a day.
- A path with no file extension that isn't an API or WebSocket path gets ``index.html``, so
  ``/privacy`` or an old link still opens the app. Known client pages answer 200; anything
  else answers 404 with the same page, which shows the app's "page not found" screen.
- Unknown ``/api/...`` paths keep the JSON 404 from ``errors.py``.
- API responses that set no Cache-Control get ``no-store``; audio and photos (signed links)
  get a short private cache instead, so replaying a clip doesn't download it again.
"""

from __future__ import annotations

import mimetypes
import os

from fastapi import FastAPI
from fastapi.responses import FileResponse
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .config import Settings

# Not in every system's mime table; browsers expect this type for the web app manifest.
mimetypes.add_type("application/manifest+json", ".webmanifest")

# Pages the client answers at their own path (see client/src/lib/routes.ts).
CLIENT_PAGES = frozenset({
    "", "faq", "guide", "privacy", "terms", "sarvam",
    "family", "contacts", "chats", "care", "find-a-time", "planned-calls",
    "letters", "wishes", "voice-notes", "past-calls", "memory-book", "settings",
})

CACHE_IMMUTABLE = "public, max-age=31536000, immutable"
CACHE_HTML = "no-cache"
CACHE_PUBLIC = "public, max-age=86400"
CACHE_API = "no-store"
CACHE_MEDIA = "private, max-age=3600"

_SERVER_PREFIXES = ("/api/", "/ws/")


def _is_server_path(path: str) -> bool:
    return path in ("/api", "/ws") or path.startswith(_SERVER_PREFIXES)


def _wants_app_shell(scope: Scope) -> bool:
    """A page address the client should handle: GET or HEAD, not the API, and no file extension."""
    path = scope.get("path", "")
    if scope.get("method") not in ("GET", "HEAD") or _is_server_path(path):
        return False
    last = path.rstrip("/").rsplit("/", 1)[-1]
    return "." not in last


class ClientFiles(StaticFiles):
    """StaticFiles(html=True) plus cache headers and the index.html fallback."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        try:
            response = await super().get_response(path, scope)
        except HTTPException as exc:
            if exc.status_code != 404 or not _wants_app_shell(scope):
                raise
            return self._app_shell(path)
        html = response.headers.get("content-type", "").startswith("text/html")
        response.headers["Cache-Control"] = CACHE_HTML if html else cache_control_for(path)
        return response

    def _app_shell(self, path: str) -> Response:
        index = os.path.join(str(self.directory), "index.html")
        if not os.path.isfile(index):
            raise HTTPException(status_code=404)
        status = 200 if path.strip("/") in CLIENT_PAGES else 404
        return FileResponse(index, status_code=status, media_type="text/html", headers={"Cache-Control": CACHE_HTML})


def cache_control_for(path: str) -> str:
    """Cache-Control for a file served from the client build, by its path inside the build."""
    clean = path.replace("\\", "/").strip("/")
    if clean in ("", ".") or clean.endswith(".html"):
        return CACHE_HTML
    if clean.startswith("assets/"):
        return CACHE_IMMUTABLE
    return CACHE_PUBLIC


class ApiCacheHeaders:
    """Adds Cache-Control to /api responses that don't set their own (plain ASGI, so file
    responses and WebSockets pass through untouched)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not _is_server_path(scope.get("path", "")):
            await self.app(scope, receive, send)
            return

        async def send_with_cache(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                if "cache-control" not in headers:
                    kind = headers.get("content-type", "")
                    headers["Cache-Control"] = CACHE_MEDIA if kind.startswith(("audio/", "image/")) else CACHE_API
            await send(message)

        await self.app(scope, receive, send_with_cache)


def install(app: FastAPI, settings: Settings) -> None:
    """API cache headers, then the built client mounted at / (after every router)."""
    app.add_middleware(ApiCacheHeaders)
    if settings.client_dist.is_dir():
        app.mount("/", ClientFiles(directory=settings.client_dist, html=True), name="client")
