"""Ops plumbing: request ids, access log, Server-Timing, the generic 500, health, ready, metrics."""

from __future__ import annotations

import json
import logging
import re

import pytest

from app import metrics
from app.logs import JsonFormatter, QueryRedactFilter, RequestIdFilter, TextFormatter, request_id_var

from .conftest import new_user


def http_lines(caplog) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == "saath.http"]


# ---------------- request id ----------------


def test_request_id_is_made_when_missing(client):
    r = client.get("/api/health")
    assert re.fullmatch(r"[0-9a-f]{32}", r.headers["x-request-id"])
    assert r.headers["x-request-id"] != client.get("/api/health").headers["x-request-id"]


def test_sane_incoming_request_id_is_kept(client):
    r = client.get("/api/health", headers={"X-Request-ID": "edge-1234abcd"})
    assert r.headers["x-request-id"] == "edge-1234abcd"


@pytest.mark.parametrize("bad", [b"short", b"has space in it", b"x" * 65, "evil\u00e9id1234".encode(), b"a;b=c<script>"])
def test_odd_incoming_request_id_is_replaced(client, bad):
    r = client.get("/api/health", headers={"X-Request-ID": bad})
    assert re.fullmatch(r"[0-9a-f]{32}", r.headers["x-request-id"])


def test_server_timing_header(client):
    r = client.get("/api/health")
    assert re.fullmatch(r"app;dur=\d+(\.\d)?", r.headers["server-timing"])


# ---------------- access log ----------------


def test_one_log_line_per_request_with_template_and_no_query(client, caplog):
    caplog.set_level(logging.INFO)
    r = client.get("/api/audio/999.wav?exp=1&sig=SIGNATUREVALUE123456", headers={"Authorization": "Bearer TOKENVALUE"})
    assert r.status_code in (401, 403, 404)
    lines = http_lines(caplog)
    assert len(lines) == 1
    rec = lines[0]
    assert rec.path == "/api/audio/{turn_id}.wav"
    assert rec.method == "GET" and rec.status == r.status_code and rec.duration_ms >= 0
    assert rec.request_id == r.headers["x-request-id"]
    for secret in ("SIGNATUREVALUE", "TOKENVALUE", "exp=1", "?"):
        assert secret not in rec.getMessage()


def test_no_secret_reaches_any_saath_log(client, caplog):
    caplog.set_level(logging.DEBUG)
    user = new_user(client)
    token = client.tokens[user["id"]]
    client.get(f"/api/users/{user['id']}?token=QUERYSECRET", headers={"Authorization": f"Bearer {token}"})
    saath = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("saath"))
    assert token not in saath
    assert "QUERYSECRET" not in saath


def test_websocket_log_line_has_no_token(client, caplog):
    caplog.set_level(logging.INFO)
    with client.no_auto():
        with client.websocket_connect("/ws/live/ABCDEF?user_id=1&token=WSSECRETTOKEN") as ws:
            ws.receive_json()
    lines = [r for r in http_lines(caplog) if r.method == "WS"]
    assert lines and "WSSECRETTOKEN" not in lines[0].getMessage()
    assert "?" not in lines[0].path


# ---------------- unhandled errors ----------------


@pytest.fixture
def boom_client(app, client):
    def boom():
        raise RuntimeError("internal detail that must stay on the server")

    app.add_api_route("/api/test-boom", boom, methods=["GET"])
    return client


def test_unhandled_error_is_generic_with_error_id(boom_client, caplog):
    caplog.set_level(logging.INFO)
    r = boom_client.get("/api/test-boom", headers={"X-Request-ID": "trace-abc12345"})
    assert r.status_code == 500
    body = r.json()
    assert set(body) == {"error"}
    assert body["error"]["code"] == "internal"
    assert body["error"]["message"] == "Something went wrong on the server"
    assert re.fullmatch(r"[0-9a-f]{8}", body["error"]["error_id"])
    assert "internal detail" not in r.text and "Traceback" not in r.text
    assert r.headers["x-request-id"] == "trace-abc12345"
    errors = [rec for rec in caplog.records if rec.levelno >= logging.ERROR]
    assert len(errors) == 1  # logged once
    assert errors[0].error_id == body["error"]["error_id"]
    assert errors[0].request_id == "trace-abc12345"
    assert errors[0].exc_info is not None


def test_500s_are_counted(boom_client):
    metrics.reset()
    boom_client.get("/api/test-boom")
    snap = metrics.snapshot()
    assert snap["routes"]["GET /api/test-boom"]["errors"] == 1
    assert snap["status"]["5xx"] == 1


# ---------------- formatters ----------------


def _record(msg="hello %s", args=("there",), **extra) -> logging.LogRecord:
    rec = logging.LogRecord("saath.test", logging.INFO, __file__, 1, msg, args, None)
    for k, v in extra.items():
        setattr(rec, k, v)
    return rec


def test_json_formatter_carries_request_id_and_fields():
    token = request_id_var.set("rid-12345678")
    try:
        rec = _record(method="GET", path="/api/x", status=200, duration_ms=1.5)
        RequestIdFilter().filter(rec)
    finally:
        request_id_var.reset(token)
    out = json.loads(JsonFormatter().format(rec))
    assert out["msg"] == "hello there"
    assert out["request_id"] == "rid-12345678"
    assert out["level"] == "INFO" and out["logger"] == "saath.test"
    assert out["path"] == "/api/x" and out["status"] == 200 and out["duration_ms"] == 1.5


def test_text_formatter_adds_rid_only_when_known():
    rec = _record()
    RequestIdFilter().filter(rec)
    assert TextFormatter().format(rec) == "INFO saath.test: hello there"
    rec.request_id = "abc"
    assert TextFormatter().format(rec).endswith("[rid=abc]")


def test_uvicorn_lines_lose_their_query():
    rec = _record('%s - "WebSocket %s" [accepted]', ("127.0.0.1:5000", "/ws/live/AB?user_id=1&token=SECRET"))
    QueryRedactFilter().filter(rec)
    assert "SECRET" not in rec.getMessage() and "/ws/live/AB" in rec.getMessage()


# ---------------- health and ready ----------------


def test_health_has_version(client, monkeypatch):
    monkeypatch.setenv("SAATH_VERSION", "v1.2.3")
    body = client.get("/api/health").json()
    assert body["ok"] is True and body["version"] == "v1.2.3" and "key_set" in body


def test_ready_ok(client):
    r = client.get("/api/ready")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    assert body["checks"] == {"db": True, "audio_dir": True, "provider": True}
    assert body["provider"] == "fake"


def test_ready_fails_when_audio_dir_is_gone(client, app):
    audio = app.state.settings.audio_dir
    audio.rmdir()
    audio.write_text("not a folder")
    r = client.get("/api/ready")
    assert r.status_code == 503
    assert r.json()["checks"]["audio_dir"] is False


def test_ready_fails_without_a_key_in_real_mode(client, monkeypatch):
    monkeypatch.delenv("SARVAM_FAKE", raising=False)
    monkeypatch.delenv("SARVAM_API_KEY", raising=False)
    r = client.get("/api/ready")
    assert r.status_code == 503
    assert r.json()["provider"] == "real" and r.json()["checks"]["provider"] is False


def test_ready_fails_when_database_is_broken(client, app, monkeypatch):
    def broken():
        raise OSError("disk gone")

    monkeypatch.setattr(app.state.db, "tx", broken)
    r = client.get("/api/ready")
    assert r.status_code == 503 and r.json()["checks"]["db"] is False


# ---------------- metrics ----------------


def test_metrics_off_without_token_env(client, monkeypatch):
    monkeypatch.delenv("SAATH_METRICS_TOKEN", raising=False)
    r = client.get("/api/metrics", headers={"X-Metrics-Token": "anything"})
    assert r.status_code == 404
    assert r.json() == client.get("/api/no-such-thing").json()  # looks like any other missing page


def test_metrics_needs_the_right_token(client, monkeypatch):
    monkeypatch.setenv("SAATH_METRICS_TOKEN", "metrics-token-123")
    assert client.get("/api/metrics").status_code == 404
    assert client.get("/api/metrics", headers={"X-Metrics-Token": "wrong"}).status_code == 404
    metrics.reset()
    client.get("/api/health")
    client.get("/api/health")
    r = client.get("/api/metrics", headers={"X-Metrics-Token": "metrics-token-123"})
    assert r.status_code == 200
    body = r.json()
    health = body["routes"]["GET /api/health"]
    assert health["count"] == 2 and health["errors"] == 0
    assert health["p50_ms"] is not None and health["p95_ms"] >= health["p50_ms"]
    assert body["status"]["2xx"] >= 2
    assert "sarvam_daily" in body and "providers" in body


def test_metrics_histogram_quantiles():
    metrics.reset()
    for ms in [1] * 50 + [40] * 45 + [2000] * 5:
        metrics.record_request("GET /x", 200, ms)
    s = metrics.snapshot()["routes"]["GET /x"]
    assert s["count"] == 100 and s["p50_ms"] == 5.0 and s["p95_ms"] == 50.0 and s["max_ms"] == 2000.0
