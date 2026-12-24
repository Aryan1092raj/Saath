"""Logging setup: text or JSON lines, each tagged with the current request id.

    SAATH_LOG_FORMAT=json   one JSON object per line (for log search tools)
    SAATH_LOG_FORMAT=text   the default, plain lines

The request id lives in a context variable set by app/middleware.py, so any log line
written while a request is handled carries it, including lines from worker threads.
"""

from __future__ import annotations

import contextvars
import json
import logging
import os
import re
from datetime import datetime, timezone

request_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("saath_request_id", default=None)

TEXT_FORMAT = "%(levelname)s %(name)s: %(message)s"
# Extra fields a log call may pass (extra={...}) that the JSON formatter keeps.
EXTRA_FIELDS = ("method", "path", "status", "duration_ms", "error_id", "product")


def current_request_id() -> str | None:
    return request_id_var.get()


class RequestIdFilter(logging.Filter):
    """Puts the current request id (or None) on every record as ``record.request_id``."""

    def filter(self, record: logging.LogRecord) -> bool:
        if getattr(record, "request_id", None) is None:
            record.request_id = request_id_var.get()
        return True


class TextFormatter(logging.Formatter):
    def __init__(self) -> None:
        super().__init__(TEXT_FORMAT)

    def format(self, record: logging.LogRecord) -> str:
        line = super().format(record)
        rid = getattr(record, "request_id", None)
        return f"{line} [rid={rid}]" if rid else line


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out: dict = {
            "ts": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        rid = getattr(record, "request_id", None)
        if rid:
            out["request_id"] = rid
        for key in EXTRA_FIELDS:
            value = getattr(record, key, None)
            if value is not None:
                out[key] = value
        if record.exc_info:
            out["exc"] = self.formatException(record.exc_info)
        return json.dumps(out, ensure_ascii=False, default=str)


def log_format() -> str:
    return "json" if (os.environ.get("SAATH_LOG_FORMAT") or "").strip().lower() == "json" else "text"


def make_formatter(fmt: str | None = None) -> logging.Formatter:
    return JsonFormatter() if (fmt or log_format()) == "json" else TextFormatter()


# uvicorn prints the full path with its query string ("WebSocket /ws/live/X?token=..."),
# and media links carry ?exp=&sig=. Cut anything after "?" in its log arguments.
_QUERY = re.compile(r"\?[^\s\"']*")


class QueryRedactFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple) and record.args:
            record.args = tuple(_QUERY.sub("?…", a) if isinstance(a, str) and "?" in a else a for a in record.args)
        if isinstance(record.msg, str) and "?" in record.msg and not record.args:
            record.msg = _QUERY.sub("?…", record.msg)
        return True


def configure_logging() -> None:
    """Like ``logging.basicConfig(level=INFO)``: adds one handler to the root logger only when
    it has none yet, so a test runner's or server's own handlers are left alone."""
    handler = logging.StreamHandler()
    handler.setFormatter(make_formatter())
    handler.addFilter(RequestIdFilter())
    logging.basicConfig(level=logging.INFO, handlers=[handler])
    for name in ("uvicorn.access", "uvicorn.error"):
        logger = logging.getLogger(name)
        if not any(isinstance(f, QueryRedactFilter) for f in logger.filters):
            logger.addFilter(QueryRedactFilter())
