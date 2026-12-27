"""One error type for every Sarvam failure, with a small fixed set of codes.

Routes turn ``SarvamError.code`` straight into the API's ``{error: {code, message}}``.
Messages never include the API key or request headers.
"""

from __future__ import annotations

from typing import Any

ERROR_CODES = ("out_of_credit", "bad_key", "rate_limited", "bad_input", "upstream_error")

_STATUS_TO_CODE = {
    402: "out_of_credit",
    401: "bad_key",
    403: "bad_key",
    429: "rate_limited",
    400: "bad_input",
    413: "bad_input",
    422: "bad_input",
}

_DEFAULT_MESSAGES = {
    "out_of_credit": "Sarvam credit is used up. Top up on the Sarvam dashboard.",
    "bad_key": "The Sarvam API key is missing or invalid.",
    "rate_limited": "Too many requests to Sarvam. Wait a moment and try again.",
    "bad_input": "Sarvam rejected the input.",
    "upstream_error": "Sarvam had a problem handling the request.",
}

_MAX_MESSAGE_CHARS = 300


class SarvamError(Exception):
    def __init__(self, code: str, message: str | None = None, status: int | None = None):
        if code not in ERROR_CODES:
            code = "upstream_error"
        self.code = code
        self.message = message or _DEFAULT_MESSAGES[code]
        self.status = status
        super().__init__(self.message)

    def to_dict(self) -> dict:
        return {"error": {"code": self.code, "message": self.message}}

    def __repr__(self) -> str:
        return f"SarvamError(code={self.code!r}, status={self.status!r}, message={self.message!r})"


def code_for_status(status: int | None) -> str:
    if status is None:
        return "upstream_error"
    return _STATUS_TO_CODE.get(status, "upstream_error")


def _body_message(body: Any) -> str | None:
    """Pull a short human message out of an error body without trusting its shape."""
    if body is None:
        return None
    if isinstance(body, dict):
        err = body.get("error", body)
        if isinstance(err, dict):
            for key in ("message", "detail", "code"):
                val = err.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()[:_MAX_MESSAGE_CHARS]
        elif isinstance(err, str) and err.strip():
            return err.strip()[:_MAX_MESSAGE_CHARS]
        detail = body.get("detail")
        if isinstance(detail, str):
            return detail[:_MAX_MESSAGE_CHARS]
        return None
    if isinstance(body, (bytes, bytearray)):
        body = body.decode("utf-8", "replace")
    if isinstance(body, str) and body.strip():
        return body.strip()[:_MAX_MESSAGE_CHARS]
    return None


def from_exception(exc: BaseException) -> SarvamError:
    """Map any exception raised by the SDK or the HTTP layer to a SarvamError.

    The status code is checked first; the body is only read for a message.
    ``str(exc)`` is never used because the SDK's ApiError prints headers.
    """
    if isinstance(exc, SarvamError):
        return exc

    status = getattr(exc, "status_code", None)
    if status is None:
        response = getattr(exc, "response", None)
        status = getattr(response, "status_code", None)
    if not isinstance(status, int):
        status = None

    if status is not None:
        code = code_for_status(status)
        detail = _body_message(getattr(exc, "body", None))
        # A saved-voice cap comes back as 403 TIER_LIMIT_REACHED; that is not a bad key.
        if status == 403 and detail and "TIER_LIMIT" in detail.upper():
            return SarvamError(
                "upstream_error",
                "Saath can't copy another voice right now. Tap Skip, and it will speak in a standard voice.",
                status,
            )
        message = _DEFAULT_MESSAGES[code]
        if detail and code in ("bad_input", "upstream_error"):
            message = f"{message} ({detail})"
        return SarvamError(code, message, status)

    # No HTTP status: timeouts, connection resets, bad JSON from the server, etc.
    name = type(exc).__name__
    if "Timeout" in name:
        return SarvamError("upstream_error", "Sarvam did not answer in time.", None)
    if "Connect" in name or "Network" in name:
        return SarvamError("upstream_error", "Could not reach Sarvam.", None)
    return SarvamError("upstream_error", f"Unexpected error talking to Sarvam ({name}).", None)
