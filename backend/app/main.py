"""Saath API: speak in your language, family hears it in theirs, in your voice."""

from __future__ import annotations

from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .care import fail_interrupted
from .config import Settings
from .db import Database
from .errors import init_sentry, install_handlers
from .logs import configure_logging
from .middleware import RequestContextMiddleware
from .routes import auth, media, rooms, share, users
from .routes import family
from .routes import live
from .routes import care as care_routes, letters as letters_routes
from .routes import memory_book as memory_book_routes, wishes as wishes_routes
from .routes import account as account_routes
from .routes import ops as ops_routes
from .routes import rings as rings_routes, schedules as schedules_routes
from .routes import assistant as assistant_routes, cowork as cowork_routes, dost_live as dost_live_routes, shared_memory
from .routes import events as events_routes, family_groups as family_groups_routes, family_times as family_times_routes
from .routes import contacts as contacts_routes, family_chat as family_chat_routes
from . import web
from .limits import LimitsMiddleware, ProxySecretMiddleware
from .sessions import RateLimiter, configure_media, load_secret
from .pipeline import save_missing_memories
from .ws import RoomHub

load_dotenv()
configure_logging()  # SAATH_LOG_FORMAT=json|text; request ids on every line


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.db.init()
        fail_interrupted(app.state.db)
        save_missing_memories(app.state.db)
        settings.audio_dir.mkdir(parents=True, exist_ok=True)
        yield

    app = FastAPI(title="Saath", lifespan=lifespan)
    app.state.settings = settings
    app.state.db = Database(settings.db_path)
    app.state.hub = RoomHub()
    app.state.limiter = RateLimiter(settings.rate_limit_per_min)
    configure_media(load_secret(settings.data_dir, settings.secret), settings.media_ttl_s)

    init_sentry()  # only when SENTRY_DSN is set and sentry_sdk is installed
    # Request ids, access log, Server-Timing, metrics. Added before CORS so CORS wraps it
    # and its own 500 answers still get CORS headers.
    app.add_middleware(LimitsMiddleware, limiter=app.state.limiter)  # inside it, so refusals are logged too
    app.add_middleware(ProxySecretMiddleware)
    app.add_middleware(RequestContextMiddleware)
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    install_handlers(app)
    app.include_router(ops_routes.router)
    app.include_router(media.router)
    app.include_router(users.router)
    app.include_router(auth.router)
    app.include_router(rooms.router)
    app.include_router(family.router)
    app.include_router(share.router)
    app.include_router(live.router)
    app.include_router(care_routes.router)
    app.include_router(letters_routes.router)
    app.include_router(wishes_routes.router)
    app.include_router(memory_book_routes.router)
    app.include_router(account_routes.router)
    app.include_router(schedules_routes.router)
    app.include_router(family_groups_routes.router)
    app.include_router(family_times_routes.router)
    app.include_router(family_chat_routes.router)
    app.include_router(contacts_routes.router)
    app.include_router(rings_routes.router)
    app.include_router(events_routes.router)
    app.include_router(assistant_routes.router)
    app.include_router(dost_live_routes.router)
    app.include_router(cowork_routes.router)
    app.include_router(shared_memory.router)

    # Serve the built web app from the same server so one deploy gives one link. Mounted last,
    # with cache headers and an index.html fallback for deep links (see app/web.py).
    web.install(app, settings)
    return app


app = create_app()
