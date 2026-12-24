"""One error shape for every response: {"error": {"code", "message"}}."""

from __future__ import annotations

import logging
import os
import secrets

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("saath")

# Provider error code -> HTTP status
SARVAM_STATUS = {
    "out_of_credit": 402,
    "bad_key": 503,
    "rate_limited": 429,
    "bad_input": 400,
    "upstream_error": 502,
}


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def not_found(what: str) -> ApiError:
    return ApiError(404, "not_found", f"{what} not found")


def unauthenticated(message: str = "Please sign in again") -> ApiError:
    return ApiError(401, "unauthenticated", message)


def forbidden(message: str = "You don't have access to that") -> ApiError:
    return ApiError(403, "forbidden", message)


def from_provider_error(exc: Exception) -> ApiError:
    """Map a provider exception to an ApiError.

    Matches on the `.code` attribute so it works with the real SarvamError and
    with test fakes alike. Anything else becomes a generic upstream error and
    its details stay in the server log.
    """
    code = getattr(exc, "code", None)
    if code in SARVAM_STATUS:
        message = str(getattr(exc, "message", "") or exc or code)[:300]
        return ApiError(SARVAM_STATUS[code], code, message)
    log.exception("unexpected provider failure", exc_info=exc)
    return ApiError(502, "upstream_error", "The speech service failed. Please try again.")


def error_body(code: str, message: str, **extra) -> dict:
    return {"error": {"code": code, "message": message, **extra}}


INTERNAL_MESSAGE = "Something went wrong on the server"


def new_error_id() -> str:
    """Short id the user can quote; the same id is in the server log line."""
    return secrets.token_hex(4)


def report_unhandled(exc: BaseException, request_id: str | None) -> str:
    """Log one unhandled error (with its traceback) and send it to Sentry if that is on.
    Returns the error id to show the client. Never puts request bodies or queries in the log."""
    error_id = new_error_id()
    log.error("unhandled error id=%s: %s", error_id, type(exc).__name__, exc_info=exc,
              extra={"error_id": error_id})
    _sentry_capture(exc, error_id, request_id)
    return error_id


def internal_error_response(error_id: str, request_id: str | None = None) -> JSONResponse:
    headers = {"X-Request-ID": request_id} if request_id else None
    return JSONResponse(error_body("internal", INTERNAL_MESSAGE, error_id=error_id), status_code=500,
                        headers=headers)


# ---------------- optional Sentry ----------------
# On only when SENTRY_DSN is set and sentry_sdk is installed (it is not in requirements.txt).

_sentry = {"on": False}


def _scrub(event, _hint):
    """Drop query strings (signed media links, ?token=), cookies and auth headers."""
    req = event.get("request")
    if isinstance(req, dict):
        req.pop("query_string", None)
        req.pop("cookies", None)
        req.pop("data", None)
        if isinstance(req.get("url"), str):
            req["url"] = req["url"].split("?", 1)[0]
        headers = req.get("headers")
        if isinstance(headers, dict):
            for key in list(headers):
                if key.lower() in ("authorization", "cookie", "x-metrics-token"):
                    headers.pop(key)
    return event


def init_sentry() -> bool:
    dsn = (os.environ.get("SENTRY_DSN") or "").strip()
    if not dsn or _sentry["on"]:
        return _sentry["on"]
    try:
        import sentry_sdk
        from sentry_sdk.integrations.logging import LoggingIntegration
    except ImportError:
        log.warning("SENTRY_DSN is set but sentry_sdk is not installed; error tracking stays in the logs")
        return False
    sentry_sdk.init(
        dsn=dsn,
        environment=os.environ.get("SAATH_ENV") or "production",
        release=os.environ.get("SAATH_VERSION") or None,
        send_default_pii=False,
        traces_sample_rate=0.0,
        before_send=_scrub,
        # Errors are sent once, from report_unhandled; log lines stay breadcrumbs only.
        integrations=[LoggingIntegration(level=logging.INFO, event_level=None)],
    )
    _sentry["on"] = True
    log.info("Sentry error tracking is on")
    return True


def _sentry_capture(exc: BaseException, error_id: str, request_id: str | None) -> None:
    if not _sentry["on"]:
        return
    try:
        import sentry_sdk

        with sentry_sdk.new_scope() as scope:
            scope.set_tag("error_id", error_id)
            if request_id:
                scope.set_tag("request_id", request_id)
            scope.capture_exception(exc)
    except Exception:  # error tracking must never break a response
        log.warning("could not send error %s to Sentry", error_id)


def install_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError):
        return JSONResponse(error_body(exc.code, exc.message), status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError):
        errors = exc.errors()
        if errors:
            first = errors[0]
            where = ".".join(str(p) for p in first.get("loc", ()) if p != "body")
            message = f"{where}: {first.get('msg', 'invalid')}" if where else first.get("msg", "invalid")
        else:
            message = "Invalid request"
        return JSONResponse(error_body("bad_input", message), status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException):
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "http_error")
        return JSONResponse(error_body(code, str(exc.detail)), status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception):
        # Normally app/middleware.py answers first; this is the fallback for errors outside it.
        request_id = request.scope.get("saath.request_id")
        return internal_error_response(report_unhandled(exc, request_id), request_id)
