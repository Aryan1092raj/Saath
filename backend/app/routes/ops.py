"""Health, readiness and metrics for uptime monitors and the person on call.

    GET /api/health   liveness: cheap, no database or provider work
    GET /api/ready    readiness: database answers, audio folder takes writes, provider set up
    GET /api/metrics  per-route and per-product counters; needs X-Metrics-Token, else 404
"""

from __future__ import annotations

import hmac
import logging
import os
import tempfile

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from .. import metrics, spend
from ..config import Settings
from ..db import Database
from ..deps import get_db, get_settings
from ..sarvam import config as sarvam_config

log = logging.getLogger("saath.ops")

router = APIRouter(prefix="/api")


def app_version() -> str:
    """SAATH_VERSION (set at image build), else the host's commit id, else "dev"."""
    for name in ("SAATH_VERSION", "RENDER_GIT_COMMIT", "FLY_IMAGE_REF"):
        value = (os.environ.get(name) or "").strip()
        if value:
            return value[:40]
    return "dev"


def _key_set() -> bool:
    return bool(os.environ.get("SARVAM_API_KEY"))


@router.get("/health")
async def health():
    return {"ok": True, "key_set": _key_set(), "version": app_version()}


@router.get("/ready")
def ready(db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
    checks: dict[str, bool] = {}
    try:
        with db.tx() as c:
            checks["db"] = c.execute("SELECT 1").fetchone()[0] == 1
    except Exception as exc:
        log.warning("ready: database check failed (%s)", type(exc).__name__)
        checks["db"] = False
    try:
        with tempfile.NamedTemporaryFile(dir=settings.audio_dir, prefix=".ready-"):
            pass
        checks["audio_dir"] = True
    except OSError as exc:
        log.warning("ready: audio folder is not writable (%s)", type(exc).__name__)
        checks["audio_dir"] = False
    # Never calls Sarvam: only says which provider would be used and whether it can be.
    mode = "fake" if sarvam_config.fake_enabled() else "real"
    checks["provider"] = mode == "fake" or _key_set()
    ok = all(checks.values())
    body = {"ok": ok, "checks": checks, "provider": mode, "version": app_version(),
            "daily_cap_reached": spend.status()["cap_reached"]}
    return JSONResponse(body, status_code=200 if ok else 503)


@router.get("/metrics")
def metrics_view(request: Request):
    expected = (os.environ.get("SAATH_METRICS_TOKEN") or "").strip()
    given = request.headers.get("x-metrics-token") or ""
    # Off (404) unless a token is configured; a wrong token looks the same as off.
    if not expected or not hmac.compare_digest(given.encode(), expected.encode()):
        raise HTTPException(404)
    return {**metrics.snapshot(), "sarvam_daily": spend.status(), "version": app_version()}
