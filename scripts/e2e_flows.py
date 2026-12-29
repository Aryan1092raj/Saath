"""Walk every Saath flow against a running server, as two (and then three) real users would.

    backend/.venv/bin/python scripts/e2e_flows.py                      # http://127.0.0.1:8000
    backend/.venv/bin/python scripts/e2e_flows.py --url http://localhost:8030

Start the server with SARVAM_FAKE=1 first (see Setup in README.md): the checks expect the
offline fake provider, so no credit is spent. Against a server with a real key the script
still runs, but checks that need fake output (live mode, care notes) are skipped.

Needs httpx and websockets (both in the backend venv). Prints a PASS/FAIL table and exits 1
if anything failed. If user creation returns a ``token``, it is sent as
``Authorization: Bearer`` on every later call and as ``?token=`` on sockets.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import queue
import struct
import sys
import threading
import time
import traceback
import wave
import zlib
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlencode

import httpx
from websockets.sync.client import connect as ws_connect

# ---------------------------------------------------------------- test data


def make_wav(seconds: float, rate: int = 16000, tone: bool = True) -> bytes:
    """16 kHz mono 16-bit WAV: a quiet 220 Hz tone (or silence)."""
    frames = int(rate * seconds)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        if tone:
            w.writeframes(b"".join(
                struct.pack("<h", int(3000 * math.sin(2 * math.pi * 220 * i / rate))) for i in range(frames)
            ))
        else:
            w.writeframes(b"\x00\x00" * frames)
    return buf.getvalue()


def pcm_frame(voiced: bool, ms: int = 100, rate: int = 16000) -> bytes:
    """One raw PCM16 frame for live mode (the fake stream counts loud frames as speech)."""
    n = rate * ms // 1000
    if not voiced:
        return b"\x00\x00" * n
    return b"".join(struct.pack("<h", int(10000 * math.sin(2 * math.pi * 300 * i / rate))) for i in range(n))


def make_png(width: int = 8, height: int = 8) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + b"\xff\xff\xff" * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def make_pdf(pages: int = 1) -> bytes:
    """A tiny valid PDF with ``pages`` pages of text."""
    objs = ["<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{3 + i * 2} 0 R" for i in range(pages))
    objs.append(f"<< /Type /Pages /Kids [{kids}] /Count {pages} >>")
    font = 3 + pages * 2
    for i in range(pages):
        objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents {4 + i * 2} 0 R "
                    f"/Resources << /Font << /F1 {font} 0 R >> >> >>")
        text = f"BT /F1 12 Tf 20 100 Td (Rice and dal, page {i + 1}) Tj ET".encode()
        objs.append(f"<< /Length {len(text)} >>\nstream\n{text.decode()}\nendstream")
    objs.append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for n, body in enumerate(objs, start=1):
        offsets.append(out.tell())
        out.write(f"{n} 0 obj\n{body}\nendobj\n".encode())
    xref = out.tell()
    out.write(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode())
    for off in offsets:
        out.write(f"{off:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()


WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00" + b"\x00" * 14

# ---------------------------------------------------------------- plumbing


class CheckFailed(Exception):
    pass


def ensure(cond, message: str) -> None:
    if not cond:
        raise CheckFailed(message)


class Api:
    """HTTP client that sends the acting user's token when the server issued one."""

    def __init__(self, base: str, timeout: float):
        self.base = base.rstrip("/")
        self.http = httpx.Client(base_url=self.base, timeout=timeout)
        self.tokens: dict[int, str] = {}

    def headers(self, as_user: int | None) -> dict:
        token = self.tokens.get(as_user) if as_user else None
        return {"Authorization": f"Bearer {token}"} if token else {}

    def call(self, method: str, path: str, *, as_user: int | None = None, expect: int | tuple = 200, **kw):
        r = self.http.request(method, path, headers=self.headers(as_user), **kw)
        wanted = expect if isinstance(expect, tuple) else (expect,)
        if r.status_code not in wanted:
            raise CheckFailed(f"{method} {path} -> {r.status_code} (wanted {wanted}): {r.text[:200]}")
        return r

    def json(self, method: str, path: str, **kw):
        return self.call(method, path, **kw).json()

    def error(self, method: str, path: str, status: int | tuple, code: str | tuple | None, **kw) -> dict:
        """Call and check the error shape {"error": {"code", "message"}}."""
        body = self.call(method, path, expect=status, **kw).json()
        err = body.get("error") if isinstance(body, dict) else None
        ensure(isinstance(err, dict) and err.get("message"), f"{path}: no error body in {body}")
        codes = code if isinstance(code, tuple) else (code,)
        if code is not None:
            ensure(err.get("code") in codes, f"{path}: error code {err.get('code')!r}, wanted {codes}")
        return err

    def ws_url(self, path: str, user_id: int, **params) -> str:
        q = {"user_id": user_id, **params}
        if self.tokens.get(user_id):
            q["token"] = self.tokens[user_id]
        scheme = "wss" if self.base.startswith("https") else "ws"
        return f"{scheme}{self.base[self.base.index(':'):]}{path}?{urlencode(q)}"


class Socket:
    """A WebSocket read on a background thread, so events can be waited for by type."""

    def __init__(self, url: str):
        self.ws = ws_connect(url, open_timeout=10, close_timeout=2, max_size=2**22)
        self.events: queue.Queue = queue.Queue()
        self.seen: list[dict] = []
        self.close_code: int | None = None
        self._thread = threading.Thread(target=self._read, daemon=True)
        self._thread.start()

    def _read(self) -> None:
        try:
            for raw in self.ws:
                if isinstance(raw, str):
                    try:
                        self.events.put(json.loads(raw))
                    except ValueError:
                        pass
        except Exception:
            pass
        finally:
            self.close_code = getattr(self.ws, "close_code", None)
            self.events.put(None)

    def wait(self, kind: str, timeout: float = 10.0, match=None) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                msg = self.events.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty:
                break
            if msg is None:
                self.events.put(None)
                raise CheckFailed(f"socket closed (code {self.close_code}) before a {kind!r} event; saw "
                                  f"{[m.get('type') for m in self.seen]}")
            self.seen.append(msg)
            if msg.get("type") == kind and (match is None or match(msg)):
                return msg
        raise CheckFailed(f"no {kind!r} event within {timeout:.0f}s; saw {[m.get('type') for m in self.seen]}")

    def send_json(self, obj: dict) -> None:
        self.ws.send(json.dumps(obj))

    def send_bytes(self, data: bytes) -> None:
        self.ws.send(data)

    def wait_closed(self, timeout: float = 10.0) -> int | None:
        self._thread.join(timeout)
        return self.close_code

    def close(self) -> None:
        try:
            self.ws.close()
        except Exception:
            pass


# ---------------------------------------------------------------- the flows


class Flows:
    def __init__(self, api: Api, verbose: bool = False):
        self.api = api
        self.verbose = verbose
        self.results: list[tuple[str, str, str, int]] = []
        self.s: dict = {}  # shared state between flows
        self.fake = True

    def run(self, name: str, fn) -> None:
        t0 = time.perf_counter()
        try:
            detail = fn() or ""
            status = "PASS"
        except CheckFailed as exc:
            status, detail = "FAIL", str(exc)
        except Exception as exc:  # a crash in a flow is a failure too
            status, detail = "FAIL", f"{type(exc).__name__}: {exc}"
            if self.verbose:
                traceback.print_exc()
        if detail == "SKIP":
            status, detail = "SKIP", "needs the fake provider (SARVAM_FAKE=1)"
        self.results.append((name, status, str(detail)[:160], int((time.perf_counter() - t0) * 1000)))

    # ---- helpers ----
    def uid(self, who: str) -> int:
        return self.s[who]["id"]

    def make_user(self, name: str, language: str) -> dict:
        body = self.api.json("POST", "/api/users", json={"name": name, "language": language})
        user = body["user"] if isinstance(body.get("user"), dict) and "id" not in body else body
        ensure(isinstance(user.get("id"), int), f"no user id in {body}")
        ensure(user.get("language") == language and user.get("name") == name, f"bad user shape {user}")
        token = body.get("token") or body.get("access_token")
        if token:
            self.api.tokens[user["id"]] = token
        return user

    def turn(self, who: str, seconds: float = 2.0, expect=200, wav: bytes | None = None, code: str | None = None):
        return self.api.call(
            "POST", f"/api/rooms/{self.s['code']}/turns", as_user=self.uid(who), expect=expect,
            data={"user_id": str(self.uid(who))},
            files={"audio": ("turn.wav", make_wav(seconds) if wav is None else wav, "audio/wav")},
        )

    def fetch_wav(self, url: str | None, who: str) -> int:
        ensure(url, "no audio_url")
        r = self.api.call("GET", url, as_user=self.uid(who))
        ensure(r.content[:4] == b"RIFF" and r.content[8:12] == b"WAVE", f"{url} is not a WAV")
        return len(r.content)

    def poll(self, fn, until, timeout: float = 15.0, every: float = 0.3):
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            last = fn()
            if until(last):
                return last
            time.sleep(every)
        raise CheckFailed(f"timed out waiting; last value {str(last)[:160]}")

    # ---- 1. basics ----
    def health(self):
        h = self.api.json("GET", "/api/health")
        ensure(h.get("ok") is True, f"health {h}")
        return f"key_set={h.get('key_set')}"

    def google_config(self):
        c = self.api.json("GET", "/api/auth/config")
        ensure("google_client_id" in c, f"auth config {c}")
        bad = self.api.error("POST", "/api/auth/google", (400, 401, 503), None,
                             json={"credential": "x" * 40})
        return f"client_id={'set' if c['google_client_id'] else 'none'}; bad credential -> {bad['code']}"

    def users(self):
        self.s["a"] = self.make_user("Aryan", "en-IN")
        self.s["b"] = self.make_user("Nani", "ta-IN")
        self.s["c"] = self.make_user("Papa", "hi-IN")
        self.api.error("POST", "/api/users", 400, "bad_input", json={"name": "X", "language": "xx-IN"})
        self.api.error("POST", "/api/users", 400, "bad_input", json={"name": "  ", "language": "en-IN"})
        self.api.error("GET", "/api/users/999999", (401, 403, 404), None, as_user=self.uid("a"))
        got = self.api.json("GET", f"/api/users/{self.uid('b')}", as_user=self.uid("b"))
        ensure(got["id"] == self.uid("b"), "get user")
        return f"users {self.uid('a')},{self.uid('b')},{self.uid('c')} tokens={'yes' if self.api.tokens else 'no'}"

    def voice_clone(self):
        a = self.uid("a")
        self.api.error("POST", f"/api/users/{a}/voice", 400, "no_consent", as_user=a,
                       files={"reference": ("ref.wav", make_wav(12), "audio/wav")}, data={"consent": "false"})
        self.api.error("POST", f"/api/users/{a}/voice", 400, "bad_input", as_user=a,
                       files={"reference": ("ref.wav", make_wav(2), "audio/wav")}, data={"consent": "true"})
        body = self.api.json("POST", f"/api/users/{a}/voice", as_user=a,
                             files={"reference": ("ref.wav", make_wav(12), "audio/wav")}, data={"consent": "true"})
        ensure(body.get("voice_id"), f"no voice_id: {body}")
        me = self.api.json("GET", f"/api/users/{a}", as_user=a)
        ensure(me["voice_id"] == body["voice_id"], "voice not saved on the user")
        return f"voice_id={body['voice_id']}"

    # ---- 2. room ----
    def room(self):
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")
        # A two-seat call, so Papa stays a stranger here; the group call has its own flow.
        code = self.api.json("POST", "/api/rooms", as_user=a, json={"host_user_id": a, "max_members": 2})["code"]
        ensure(isinstance(code, str) and len(code) == 6, f"room code {code}")
        self.s["code"] = code
        st = self.api.json("POST", f"/api/rooms/{code.lower()}/join", as_user=b, json={"user_id": b})
        ensure(st["status"] == "active" and st["guest"]["id"] == b, f"join state {st}")
        again = self.api.json("POST", f"/api/rooms/{code}/join", as_user=b, json={"user_id": b})
        ensure(again["status"] == "active", "re-join is idempotent")
        self.api.error("POST", f"/api/rooms/{code}/join", (403, 409), None, as_user=c, json={"user_id": c})
        self.api.error("POST", "/api/rooms/ZZZZZZ/join", 404, "not_found", as_user=b, json={"user_id": b})
        self.api.error("GET", "/api/rooms/ZZZZZZ", (403, 404), None, as_user=a)
        return f"room {code}"

    def room_sockets(self):
        code, a, b, c = self.s["code"], self.uid("a"), self.uid("b"), self.uid("c")
        self.s["ws_a"] = wa = Socket(self.api.ws_url(f"/ws/rooms/{code}", a))
        wa.wait("joined", match=lambda m: m.get("user_id") == a)
        self.s["ws_b"] = wb = Socket(self.api.ws_url(f"/ws/rooms/{code}", b))
        joined = wb.wait("joined", match=lambda m: m.get("user_id") == b)
        ensure(sorted(joined["room"]["online"]) == sorted([a, b]), f"online {joined['room'].get('online')}")
        wa.wait("joined", match=lambda m: m.get("user_id") == b)
        wa.send_json({"type": "ping"})
        wa.wait("pong")
        stranger = Socket(self.api.ws_url(f"/ws/rooms/{code}", c))
        err = stranger.wait("error")
        ensure(err["error"]["code"] in ("not_in_room", "forbidden", "bad_token"), f"stranger error {err}")
        ensure(stranger.wait_closed() in (4403, 4401, 1008), f"stranger close code {stranger.close_code}")
        nowhere = Socket(self.api.ws_url("/ws/rooms/ZZZZZZ", a))
        ensure(nowhere.wait("error")["error"]["code"] in ("not_found", "not_in_room"), "unknown room socket")
        nowhere.wait_closed()
        return "joined/pong/4403/4404 ok"

    def push_to_talk(self):
        a, b = self.uid("a"), self.uid("b")
        turn = self.turn("a").json()
        for key in ("id", "speaker_id", "listener_id", "source_language", "target_language", "transcript",
                    "translation", "audio_url", "voice", "timings_ms", "speaker_language", "language_switched"):
            ensure(key in turn, f"turn has no {key}")
        ensure(turn["speaker_id"] == a and turn["listener_id"] == b, "speaker/listener")
        ensure(turn["source_language"] == "en-IN" and turn["target_language"] == "ta-IN", "languages")
        ensure(turn["voice"] == "cloned", f"voice {turn['voice']} (A has a cloned voice)")
        self.fake = turn["transcript"].startswith("[fake")
        self.s["turn_a"] = turn
        for ws in (self.s["ws_a"], self.s["ws_b"]):
            ws.wait("processing", match=lambda m: m.get("speaker_id") == a)
            pushed = ws.wait("turn")
            ensure(pushed["turn"]["id"] == turn["id"], "pushed turn id")
        size = self.fetch_wav(turn["audio_url"], "b")
        turn_b = self.turn("b").json()
        ensure(turn_b["voice"] == "bulbul" and turn_b["target_language"] == "en-IN", f"B turn {turn_b['voice']}")
        self.s["turn_b"] = turn_b
        self.s["ws_a"].wait("turn", match=lambda m: m["turn"]["id"] == turn_b["id"])
        hist = self.api.json("GET", f"/api/rooms/{self.s['code']}/turns", as_user=a)["turns"]
        ensure([t["id"] for t in hist] == [turn["id"], turn_b["id"]], "history order")
        return f"turns {turn['id']},{turn_b['id']} audio {size} B fake={self.fake}"

    def turn_errors(self):
        code = self.s["code"]
        self.api.error("POST", f"/api/rooms/{code}/turns", 400, "no_audio", as_user=self.uid("a"),
                       data={"user_id": str(self.uid("a"))}, files={"audio": ("e.wav", b"", "audio/wav")})
        self.api.error("POST", f"/api/rooms/{code}/turns", 400, "no_audio", as_user=self.uid("a"),
                       data={"user_id": str(self.uid("a"))})
        self.api.error("POST", f"/api/rooms/{code}/turns", 400, "audio_too_long", as_user=self.uid("a"),
                       data={"user_id": str(self.uid("a"))},
                       files={"audio": ("l.wav", make_wav(31, tone=False), "audio/wav")})
        self.api.error("POST", f"/api/rooms/{code}/turns", 400, "bad_input", as_user=self.uid("a"),
                       data={"user_id": str(self.uid("a"))},
                       files={"audio": ("x.webm", b"\x1aE\xdf\xa3notawav" * 20, "audio/webm")})
        self.api.error("POST", f"/api/rooms/{code}/turns", (401, 403), None, as_user=self.uid("c"),
                       data={"user_id": str(self.uid("c"))}, files={"audio": ("t.wav", make_wav(1), "audio/wav")})
        self.api.error("POST", "/api/rooms/ZZZZZZ/turns", (403, 404), None, as_user=self.uid("a"),
                       data={"user_id": str(self.uid("a"))}, files={"audio": ("t.wav", make_wav(1), "audio/wav")})
        self.api.error("GET", "/api/audio/999999.wav", (403, 404), None, as_user=self.uid("a"))
        return "empty, missing, 31 s, webm, stranger, wrong room, missing audio"

    def live_mode(self):
        code, a, b = self.s["code"], self.uid("a"), self.uid("b")
        live = Socket(self.api.ws_url(f"/ws/live/{code}", a))
        try:
            live.send_json({"type": "start"})
            ready = live.wait("live_ready", timeout=15)
            ensure(ready.get("language_code") in ("en-IN", None, "unknown", "auto"), f"ready {ready}")
            self.s["ws_b"].wait("live_state", match=lambda m: m.get("user_id") == a and m.get("on") is True)
            live.send_json({"type": "ping"})
            live.wait("pong")
            if not self.fake:
                live.send_json({"type": "stop"})
                live.wait("live_closed")
                return "SKIP"
            live.send_bytes(b"\x01\x02\x03")  # odd-sized: dropped
            for i in range(6):
                live.send_bytes(pcm_frame(voiced=i < 5))
            partial = self.s["ws_b"].wait("live_partial", match=lambda m: m.get("user_id") == a and m.get("text"))
            turn = self.s["ws_b"].wait("turn", timeout=15, match=lambda m: m["turn"].get("mode") == "live")["turn"]
            ensure(turn["speaker_id"] == a and turn["transcript"], f"live turn {turn}")
            ensure(turn["voice"] == "cloned", f"live voice {turn['voice']}")
            self.fetch_wav(turn["audio_url"], "b")
            live.send_json({"type": "stop"})
            closed = live.wait("live_closed", timeout=10)
            ensure(closed["reason"] == "stopped", f"closed {closed}")
            ensure(live.wait_closed() == 1000, f"close code {live.close_code}")
            self.s["ws_b"].wait("live_state", match=lambda m: m.get("user_id") == a and m.get("on") is False)
            self.s["live_turn"] = turn
            return f"partial {partial['text']!r} -> turn {turn['id']}"
        finally:
            live.close()

    def live_errors(self):
        c = self.uid("c")
        w = Socket(self.api.ws_url(f"/ws/live/{self.s['code']}", c))
        ensure(w.wait("error")["error"]["code"] in ("not_in_room", "bad_token", "forbidden"), "stranger live")
        ensure(w.wait_closed() in (4403, 4401, 1008), f"stranger live close {w.close_code}")
        w = Socket(self.api.ws_url("/ws/live/ZZZZZZ", self.uid("a")))
        ensure(w.wait("error")["error"]["code"] in ("not_found", "not_in_room"), "unknown live room")
        ensure(w.wait_closed() in (4404, 4403), f"unknown room close {w.close_code}")
        return "4403/4404"

    # ---- 3. share ----
    def share_photo(self):
        code, a, b = self.s["code"], self.uid("a"), self.uid("b")
        share = self.api.json("POST", f"/api/rooms/{code}/shares", as_user=b, data={"user_id": str(b)},
                              files={"file": ("recipe.png", make_png(), "image/png")})
        ensure(share["kind"] == "image" and share["sharer_id"] == b and share["listener_id"] == a, "share shape")
        ensure(share["translation"] and share["original_text"], "share text")
        ensure(share["target_language"] == "en-IN", f"share target {share['target_language']}")
        self.s["ws_a"].wait("share_processing", match=lambda m: m.get("share_id") == share["id"])
        self.s["ws_a"].wait("share", match=lambda m: m["share"]["id"] == share["id"])
        img = self.api.call("GET", share["image_url"], as_user=a)
        ensure(img.content[:8] == b"\x89PNG\r\n\x1a\n" and img.headers.get("x-content-type-options") == "nosniff",
               "image served with nosniff")
        spoken = self.api.json("POST", f"/api/shares/{share['id']}/speak", as_user=a, json={"user_id": a})
        self.fetch_wav(spoken["audio_url"], "a")
        again = self.api.json("POST", f"/api/shares/{share['id']}/speak", as_user=a, json={"user_id": a})
        ensure(again["audio_url"] == spoken["audio_url"], "speak is cached")
        pdf = self.api.json("POST", f"/api/rooms/{code}/shares", as_user=a, data={"user_id": str(a)},
                            files={"file": ("page.pdf", make_pdf(1), "application/pdf")})
        ensure(pdf["kind"] == "pdf" and pdf["image_url"] is None, "pdf share")
        listed = self.api.json("GET", f"/api/rooms/{code}/shares", as_user=a)["shares"]
        ensure([s["id"] for s in listed] == [share["id"], pdf["id"]], "share list")
        self.s["share"] = share
        return f"png {share['id']}, pdf {pdf['id']}"

    def share_errors(self):
        code, a, c = self.s["code"], self.uid("a"), self.uid("c")
        data = {"user_id": str(a)}
        self.api.error("POST", f"/api/rooms/{code}/shares", 400, "bad_file", as_user=a, data=data,
                       files={"file": ("two.pdf", make_pdf(2), "application/pdf")})
        self.api.error("POST", f"/api/rooms/{code}/shares", 415, "bad_file", as_user=a, data=data,
                       files={"file": ("x.webp", WEBP, "image/webp")})
        self.api.error("POST", f"/api/rooms/{code}/shares", 415, "bad_file", as_user=a, data=data,
                       files={"file": ("x.png", b"just text, not a picture", "image/png")})
        self.api.error("POST", f"/api/rooms/{code}/shares", 400, "bad_file", as_user=a, data=data,
                       files={"file": ("empty.png", b"", "image/png")})
        self.api.error("POST", f"/api/rooms/{code}/shares", 413, "file_too_large", as_user=a, data=data,
                       files={"file": ("big.png", make_png() + b"\x00" * (5 * 1024 * 1024), "image/png")})
        self.api.error("POST", f"/api/rooms/{code}/shares", (401, 403), None, as_user=c,
                       data={"user_id": str(c)}, files={"file": ("r.png", make_png(), "image/png")})
        self.api.error("POST", f"/api/shares/{self.s['share']['id']}/speak", (401, 403), None, as_user=c,
                       json={"user_id": c})
        self.api.error("POST", f"/api/rooms/{code}/recap", 409, "conflict", as_user=a, json={"user_id": a})
        return "2-page pdf, webp, text, empty, >5 MB, stranger, recap before end"

    def roman(self):
        code, b = self.s["code"], self.uid("b")
        ids = [self.s["turn_a"]["id"], self.s["turn_b"]["id"]]
        caps = self.api.json("POST", f"/api/rooms/{code}/roman", as_user=b, json={"user_id": b, "turn_ids": ids})
        ensure(set(caps["captions"]) == {str(i) for i in ids}, f"captions {caps}")
        for cap in caps["captions"].values():
            ensure(set(cap) == {"transcript", "translation"}, f"caption shape {cap}")
        one = self.api.json("GET", f"/api/turns/{ids[0]}/roman",
                            params={"user_id": b, "side": "translation"}, as_user=b)
        ensure(one["turn_id"] == ids[0] and "text" in one, f"roman {one}")
        self.api.error("POST", f"/api/rooms/{code}/roman", 400, "bad_input", as_user=b,
                       json={"user_id": b, "turn_ids": []})
        self.api.error("GET", f"/api/turns/{ids[0]}/roman", (401, 403), None, as_user=self.uid("c"),
                       params={"user_id": self.uid("c")})
        return f"{len(caps['captions'])} captions"

    # ---- 4. end of call ----
    def wait_memory(self, code: str, uid: int) -> dict:
        """The call memory is written after the call ends."""
        for _ in range(120):
            memory = self.api.json("GET", f"/api/rooms/{code}/memory", as_user=uid)
            if memory["status"] == "ready":
                return memory
            time.sleep(0.5)
        raise AssertionError("the call memory was not written within a minute")

    def end_call(self):
        code, a, b = self.s["code"], self.uid("a"), self.uid("b")
        ended_now = self.api.json("POST", f"/api/rooms/{code}/end", as_user=a)
        ensure(ended_now["status"] == "pending", f"end {ended_now}")
        memory = self.wait_memory(code, a)
        ensure(memory["summary"] and memory["follow_ups"] and memory["mood"], f"memory {memory}")
        ensure(memory.get("care") in ("pending", "ready", "skipped"), f"care {memory.get('care')}")
        ensure(memory["fallback"] is False, "memory fell back; the server log says why")
        for ws in (self.s["ws_a"], self.s["ws_b"]):
            ended = ws.wait("ended")
            ensure(ended["participants"] == ended_now["participants"], "ended event")
        again = self.api.json("POST", f"/api/rooms/{code}/end", as_user=b)
        ensure(again["summary"] == memory["summary"], "ending twice returns the saved memory")
        self.api.error("POST", f"/api/rooms/{code}/turns", 409, "conflict", as_user=a, data={"user_id": str(a)},
                       files={"audio": ("t.wav", make_wav(1), "audio/wav")})
        self.api.error("POST", f"/api/rooms/{code}/shares", 409, "conflict", as_user=a, data={"user_id": str(a)},
                       files={"file": ("r.png", make_png(), "image/png")})
        self.s["memory"] = memory
        for ws in (self.s["ws_a"], self.s["ws_b"]):
            ws.close()
        return f"mood={memory['mood']} care={memory['care']}"

    def care_notes(self):
        code, a = self.s["code"], self.uid("a")
        care = self.poll(lambda: self.api.json("GET", f"/api/rooms/{code}/care", as_user=a,
                                               params={"user_id": a}),
                         lambda c: c["status"] not in ("pending",))
        ensure(care["status"] in ("ready", "skipped"), f"care status {care['status']} ({care.get('reason')})")
        ensure(care["disclaimer"], "disclaimer")
        if care["status"] == "ready":
            ensure({c["kind"] for c in care["checked"]} == {"health", "low_mood", "follow_up", "safety"},
                   f"checked {care['checked']}")
        mine = self.api.json("GET", f"/api/users/{a}/care", as_user=a)
        ensure({"open_count", "notes", "by_person", "disclaimer"} <= set(mine), f"user care {mine}")
        self.api.error("GET", f"/api/rooms/{code}/care", (401, 403), None, as_user=self.uid("c"),
                       params={"user_id": self.uid("c")})
        if care["status"] == "ready":
            self.api.error("POST", f"/api/rooms/{code}/care/retry", 409, "conflict", as_user=a, json={"user_id": a})
        for n in care["notes"][:1]:
            done = self.api.json("POST", f"/api/care/{n['id']}/done", as_user=a, json={"user_id": a, "done": True})
            ensure(done["done"] is True, "care done")
        return f"status={care['status']} flagged={len(care['notes'])}"

    def recap(self):
        code, a, b = self.s["code"], self.uid("a"), self.uid("b")
        r = self.api.json("POST", f"/api/rooms/{code}/recap", as_user=b, json={"user_id": b})
        ensure(r["language"] == "ta-IN" and r["text"] and r["cached"] is False, f"recap {r}")
        self.fetch_wav(r["audio_url"], "b")
        again = self.api.json("POST", f"/api/rooms/{code}/recap", as_user=b, json={"user_id": b})
        ensure(again["cached"] is True, "recap cached")
        mine = self.api.json("POST", f"/api/rooms/{code}/recap", as_user=a, json={"user_id": a})
        ensure(mine["language"] == "en-IN", "A's recap is English")
        calls = self.api.json("GET", f"/api/users/{a}/calls", as_user=a)["calls"]
        ensure(calls and calls[0]["room_code"] == code and calls[0]["turn_count"] >= 2, "call list")
        nxt = self.api.json("GET", f"/api/users/{a}/next-call", as_user=a)
        ensure(nxt["follow_ups"] and nxt["last_call"]["room_code"] == code, f"next call {nxt}")
        return f"recap {len(r['text'])} chars; {len(calls)} call(s)"

    # ---- 5. family ----
    def family(self):
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")
        fam = self.api.json("GET", f"/api/users/{a}/family", as_user=a, params={"tz": 330})["family"]
        ensure(len(fam) == 1 and fam[0]["user"]["id"] == b and fam[0]["call_count"] == 1, f"family {fam}")
        ensure(fam[0]["days_since_last_call"] == 0 and fam[0]["starters"], "family member details")
        nick = self.api.json("PUT", f"/api/users/{a}/family/{b}", as_user=a, json={"nickname": "  Nani   ma "})
        ensure(nick["display_name"] == "Nani ma", f"nickname {nick}")
        self.api.error("PUT", f"/api/users/{a}/family/{c}", 403, "not_family", as_user=a, json={"nickname": "x"})
        self.api.error("PUT", f"/api/users/{a}/family/{b}", 400, "bad_input", as_user=a, json={"nickname": "x" * 31})
        streak = self.api.json("GET", f"/api/users/{a}/streak", as_user=a, params={"tz": 330})
        ensure(streak["current_weeks"] >= 1 and streak["called_this_week"] is True, f"streak {streak}")
        ensure(len(streak["history"]) == 8 and streak["nudges"] == [], "streak history and nudges")
        self.api.error("GET", f"/api/users/{a}/streak", 400, "bad_input", as_user=a, params={"tz": 9999})
        return f"streak {streak['current_weeks']} week(s), nickname set"

    def voice_notes(self):
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")

        def send(sender, recipient, expect=200, **extra):
            return self.api.call("POST", "/api/notes", as_user=sender, expect=expect,
                                 data={"sender_id": str(sender), "recipient_id": str(recipient), **extra},
                                 files={"audio": ("n.wav", make_wav(2), "audio/wav")})

        note = send(a, b).json()
        ensure(note["voice"] == "cloned" and note["target_language"] == "ta-IN" and note["unread"], f"note {note}")
        self.fetch_wav(note["audio_url"], "b")
        box = self.api.json("GET", f"/api/users/{b}/notes", as_user=b)
        ensure(box["unread"] >= 1 and box["inbox"][0]["id"] == note["id"], "inbox")
        fam = self.api.json("GET", f"/api/users/{b}/family", as_user=b)["family"]
        ensure(fam[0]["unread_notes"] >= 1, "unread on the family card")
        self.api.error("POST", f"/api/notes/{note['id']}/read", 403, "not_recipient", as_user=a, json={"user_id": a})
        read = self.api.json("POST", f"/api/notes/{note['id']}/read", as_user=b, json={"user_id": b})
        ensure(read["unread"] is False and read["read_at"], "read")
        reply = send(b, a, reply_to_id=str(note["id"])).json()
        ensure(reply["reply_to_id"] == note["id"] and reply["target_language"] == "en-IN", "reply")
        self.api.error("POST", "/api/notes", 403, "not_family", as_user=a,
                       data={"sender_id": str(a), "recipient_id": str(c)},
                       files={"audio": ("n.wav", make_wav(2), "audio/wav")})
        self.api.error("POST", "/api/notes", 400, "bad_input", as_user=a,
                       data={"sender_id": str(a), "recipient_id": str(a)},
                       files={"audio": ("n.wav", make_wav(2), "audio/wav")})
        self.api.error("POST", "/api/notes", 400, "audio_too_long", as_user=a,
                       data={"sender_id": str(a), "recipient_id": str(b)},
                       files={"audio": ("n.wav", make_wav(31, tone=False), "audio/wav")})
        self.api.error("POST", "/api/notes", 404, "not_found", as_user=a,
                       data={"sender_id": str(a), "recipient_id": str(b), "reply_to_id": "999999"},
                       files={"audio": ("n.wav", make_wav(2), "audio/wav")})
        self.s["note"] = note
        return f"note {note['id']}, reply {reply['id']}"

    def letters(self):
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")
        parts = [("audio", (f"p{i}.wav", make_wav(3), "audio/wav")) for i in range(2)]
        parts.append(("audio", ("tail.wav", make_wav(0.2), "audio/wav")))  # a tap at the end: skipped
        letter = self.api.json("POST", "/api/letters", as_user=b,
                               data={"sender_id": str(b), "recipient_id": str(a)}, files=parts)
        ensure(letter["chunk_count"] == 2 and letter["target_language"] == "en-IN", f"letter {letter}")
        ensure(letter["translation"] and letter["preview"] and letter["unread"], "letter text")
        box = self.api.json("GET", f"/api/users/{a}/letters", as_user=a)
        ensure(box["unread"] == 1 and box["inbox"][0]["id"] == letter["id"], "letter inbox")
        self.api.error("GET", f"/api/letters/{letter['id']}", (403, 404), None, as_user=c, params={"user_id": c})
        self.api.error("POST", f"/api/letters/{letter['id']}/read", 403, "not_recipient", as_user=b,
                       json={"user_id": b})
        read = self.api.json("POST", f"/api/letters/{letter['id']}/read", as_user=a, json={"user_id": a})
        ensure(read["unread"] is False, "letter read")
        spoken = self.api.json("POST", f"/api/letters/{letter['id']}/speak", as_user=a, json={"user_id": a})
        ensure(spoken["cached"] is False and spoken["voice"] == "bulbul", f"speak {spoken}")
        self.fetch_wav(spoken["audio_url"], "a")
        ensure(self.api.json("POST", f"/api/letters/{letter['id']}/speak", as_user=a,
                             json={"user_id": a})["cached"] is True, "letter audio cached")
        many = [("audio", (f"p{i}.wav", make_wav(1), "audio/wav")) for i in range(13)]
        self.api.error("POST", "/api/letters", 400, "audio_too_long", as_user=b,
                       data={"sender_id": str(b), "recipient_id": str(a)}, files=many)
        self.api.error("POST", "/api/letters", 400, "bad_input", as_user=b,
                       data={"sender_id": str(b), "recipient_id": str(a)},
                       files=[("audio", ("x.wav", b"not a wav at all", "audio/wav"))])
        self.api.error("POST", "/api/letters", 400, "no_audio", as_user=b,
                       data={"sender_id": str(b), "recipient_id": str(a)},
                       files=[("audio", ("t.wav", make_wav(0.2), "audio/wav"))])
        self.api.error("POST", "/api/letters", 403, "not_family", as_user=b,
                       data={"sender_id": str(b), "recipient_id": str(c)},
                       files=[("audio", ("t.wav", make_wav(2), "audio/wav"))])
        self.s["letter"] = letter
        return f"letter {letter['id']} ({letter['duration_s']} s)"

    def wishes(self):
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")
        occ = self.api.json("GET", "/api/wishes/occasions", as_user=a)
        ensure({"new_year", "pongal", "birthday"} <= {o["id"] for o in occ["occasions"]}, "occasions")
        draft = self.api.json("POST", "/api/wishes", as_user=a, json={
            "sender_id": a, "recipient_id": b, "occasion": "new_year", "note": "see you at Pongal", "tz": 330})
        ensure(draft["status"] == "draft" and draft["text"] and draft["translation"], f"draft {draft}")
        ensure(draft["translator"] in ("mayura", "sarvam-translate"), f"translator {draft['translator']}")
        ensure(draft["memories_used"] >= 1, f"memories_used {draft['memories_used']}")
        ensure(not self.fake or draft["fallback"] is False, "the wish fell back to the template")
        wid = draft["id"]
        self.api.error("GET", f"/api/wishes/{wid}", (403, 404), None, as_user=b, params={"user_id": b})
        edited = self.api.json("PATCH", f"/api/wishes/{wid}", as_user=a, json={
            "user_id": a, "text": "Happy New Year, Nani! I will come for Pongal.", "style": "formal"})
        ensure(edited["text"].startswith("Happy New Year") and edited["style"] == "formal", "edit")
        ensure(edited["translation"] != draft["translation"], "edit re-translated")
        regen = self.api.json("POST", f"/api/wishes/{wid}/regenerate", as_user=a, json={"user_id": a, "tz": 330})
        ensure(regen["status"] == "draft" and regen["text"], "regenerate")
        heard = self.api.json("POST", f"/api/wishes/{wid}/speak", as_user=a, json={"user_id": a})
        ensure(heard["voice"] == "cloned", f"wish voice {heard['voice']}")
        self.fetch_wav(heard["audio_url"], "a")
        sent = self.api.json("POST", f"/api/wishes/{wid}/send", as_user=a, json={"user_id": a})
        ensure(sent["status"] == "sent" and sent["note_id"], f"sent {sent}")
        self.api.error("POST", f"/api/wishes/{wid}/send", 409, "already_sent", as_user=a, json={"user_id": a})
        self.api.error("PATCH", f"/api/wishes/{wid}", 409, "already_sent", as_user=a, json={"user_id": a, "text": "x" * 20})
        box = self.api.json("GET", f"/api/users/{b}/wishes", as_user=b)
        ensure(box["unread"] == 1 and box["inbox"][0]["id"] == wid, "wish inbox")
        ensure(box["inbox"][0]["personal_note"] == "", "personal note hidden from the recipient")
        notes = self.api.json("GET", f"/api/users/{b}/notes", as_user=b)["inbox"]
        ensure(any(n["id"] == sent["note_id"] for n in notes), "wish landed as a voice note")
        read = self.api.json("POST", f"/api/wishes/{wid}/read", as_user=b, json={"user_id": b})
        ensure(read["unread"] is False, "wish read")
        extra = self.api.json("POST", "/api/wishes", as_user=a, json={
            "sender_id": a, "recipient_id": b, "occasion": "just_because"})
        ensure(self.api.json("DELETE", f"/api/wishes/{extra['id']}", as_user=a,
                             params={"user_id": a})["deleted"] is True, "delete draft")
        self.api.error("POST", "/api/wishes", 403, "not_family", as_user=a,
                       json={"sender_id": a, "recipient_id": c, "occasion": "diwali"})
        self.api.error("POST", "/api/wishes", 400, "bad_input", as_user=a,
                       json={"sender_id": a, "recipient_id": b, "occasion": "halloween"})
        self.api.error("POST", "/api/wishes", 400, "bad_input", as_user=a,
                       json={"sender_id": a, "recipient_id": b, "occasion": "diwali", "note": "x" * 201})
        self.s["wish"] = sent
        return f"wish {wid} sent as note {sent['note_id']}"

    def occasions(self):
        a, b = self.uid("a"), self.uid("b")
        today = (datetime.now(timezone.utc) + timedelta(minutes=330)).date()
        soon = today + timedelta(days=5)
        dates = self.api.json("PUT", f"/api/users/{a}/family/{b}/dates", as_user=a,
                              json={"birthday": f"1950-{soon:%m-%d}", "anniversary": "02-29"})
        ensure(dates["birthday"]["month"] == soon.month and dates["anniversary"]["value"] == "02-29", f"dates {dates}")
        self.api.error("PUT", f"/api/users/{a}/family/{b}/dates", 400, "bad_input", as_user=a,
                       json={"birthday": "2001-02-30"})
        listed = self.api.json("GET", f"/api/users/{a}/family-dates", as_user=a, params={"tz": 330})["dates"]
        ensure(listed[0]["birthday"]["year"] == 1950, "family dates")
        up = self.api.json("GET", f"/api/users/{a}/occasions/upcoming", as_user=a,
                           params={"tz": 330, "days": 45})
        first = up["upcoming"][0]
        ensure(first["occasion"] == "birthday" and first["days_until"] == 5, f"upcoming {up['upcoming'][:2]}")
        ensure(first["turning"] == soon.year - 1950, f"turning {first['turning']}")
        cleared = self.api.json("PUT", f"/api/users/{a}/family/{b}/dates", as_user=a, json={"anniversary": None})
        ensure(cleared["anniversary"] is None and cleared["birthday"], "clear one date, keep the other")
        return f"birthday in {first['days_until']} days, turning {first['turning']}"

    def memory_book(self):
        a, b = self.uid("a"), self.uid("b")
        book = self.api.json("GET", f"/api/users/{a}/memory-book", as_user=a, params={"tz": 330})
        kinds = {it["kind"] for m in book["months"] for it in m["items"]}
        ensure({"call", "note", "letter", "photo", "wish"} <= kinds, f"memory book kinds {kinds}")
        ensure(book["people"] and book["people"][0]["user"]["id"] == b, "people chips")
        month = book["months"][0]["month"]
        only = self.api.json("GET", f"/api/users/{a}/memory-book", as_user=a,
                             params={"tz": 330, "with": b, "kinds": "letter,wish", "month": month})
        ensure({it["kind"] for m in only["months"] for it in m["items"]} <= {"letter", "wish"}, "kind filter")
        self.api.error("GET", f"/api/users/{a}/memory-book", 400, "bad_input", as_user=a, params={"month": "2026-13"})
        self.api.error("GET", f"/api/users/{a}/memory-book", 400, "bad_input", as_user=a, params={"kinds": "selfie"})
        recap = self.api.json("POST", f"/api/users/{a}/memory-book/recap", as_user=a,
                              json={"month": month, "with": b, "tz": 330})
        ensure(recap["text"] and recap["cached"] is False, f"recap {recap}")
        ensure(not self.fake or recap["fallback"] is False, "the month recap fell back to the template")
        again = self.api.json("POST", f"/api/users/{a}/memory-book/recap", as_user=a,
                              json={"month": month, "with": b, "tz": 330})
        ensure(again["cached"] is True, "month recap cached")
        spoken = self.api.json("POST", f"/api/users/{a}/memory-book/recap/speak", as_user=a,
                               json={"month": month, "with": b})
        self.fetch_wav(spoken["audio_url"], "a")
        book2 = self.api.json("GET", f"/api/users/{a}/memory-book", as_user=a, params={"tz": 330, "with": b})
        ensure(book2["months"][0]["recap"] and book2["months"][0]["recap"]["stale"] is False, "recap on the book")
        self.api.error("POST", f"/api/users/{a}/memory-book/recap", 400, "nothing_to_recap", as_user=a,
                       json={"month": "2001-01"})
        self.api.error("POST", f"/api/users/{a}/memory-book/recap/speak", 404, "not_found", as_user=a,
                       json={"month": "2001-01"})
        return f"{book['total']} items in {len(book['months'])} month(s)"

    def easy_mode(self):
        b = self.uid("b")
        on = self.api.json("PATCH", f"/api/users/{b}", as_user=b, json={"easy_mode": True})
        ensure(on["easy_mode"] is True and on["name"] == self.s["b"]["name"], f"easy mode {on}")
        if self.api.tokens.get(b):
            me = self.api.json("GET", "/api/auth/me", as_user=b)
            ensure(me["easy_mode"] is True, "easy mode on /auth/me")
        self.api.error("PATCH", f"/api/users/{b}", 400, "bad_input", as_user=b, json={"easy_mode": "yes please"})
        if self.api.tokens:
            self.api.error("PATCH", f"/api/users/{b}", (401, 403), None, as_user=self.uid("c"), json={"easy_mode": False})
        return "Nani is in easy mode"

    def schedules(self):
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")
        made = self.api.json("POST", f"/api/users/{a}/schedules", as_user=a, expect=201, json={
            "with_user_id": b, "weekdays": [6], "time": "19:00", "tz_offset": 330, "note": "Ask about the knee"})
        ensure(made["mine"] and made["weekdays"] == [6] and made["next_at"], f"plan {made}")
        ensure(made["next_at"].endswith("13:30:00+00:00"), f"19:00 IST is 13:30 UTC, got {made['next_at']}")
        sid = made["id"]
        mine = self.api.json("GET", f"/api/users/{a}/schedules", as_user=a)
        ensure([x["id"] for x in mine["schedules"]] == [sid] and mine["next"]["id"] == sid, "plan list")
        hers = self.api.json("GET", f"/api/users/{b}/schedules", as_user=b)
        ensure([x["id"] for x in hers["shared"]] == [sid] and hers["shared"][0]["mine"] is False, "shared with Nani")
        ics = self.api.call("GET", f"/api/users/{a}/schedules/{sid}/calendar.ics", as_user=a)
        ensure(ics.headers["content-type"].startswith("text/calendar"), "ics content type")
        ensure("RRULE:FREQ=WEEKLY;BYDAY=SU" in ics.text and "DTSTART:" in ics.text and ics.text.endswith("\r\n"),
               "weekly rule in UTC")
        changed = self.api.json("PATCH", f"/api/users/{a}/schedules/{sid}", as_user=a,
                                json={"weekdays": [5, 6], "time": "08:30"})
        ensure(changed["weekdays"] == [5, 6] and changed["time"] == "08:30", f"patch {changed}")
        self.api.error("POST", f"/api/users/{a}/schedules", 400, "bad_input", as_user=a,
                       json={"with_user_id": b, "weekdays": [], "time": "19:00"})
        self.api.error("POST", f"/api/users/{a}/schedules", 400, "bad_input", as_user=a,
                       json={"with_user_id": b, "weekdays": [6], "time": "7pm"})
        self.api.error("POST", f"/api/users/{a}/schedules", 403, "not_family", as_user=a,
                       json={"with_user_id": c, "weekdays": [6], "time": "19:00"})
        self.api.error("PATCH", f"/api/users/{b}/schedules/{sid}", 404, "not_found", as_user=b, json={"time": "10:00"})
        if self.api.tokens:
            self.api.error("GET", f"/api/users/{a}/schedules", (401, 403), None, as_user=c)
        self.api.call("PATCH", f"/api/users/{a}/schedules/{sid}", as_user=a, json={"weekdays": [6], "time": "19:00"})
        extra = self.api.json("POST", f"/api/users/{a}/schedules", as_user=a, expect=201,
                              json={"with_user_id": b, "weekdays": [2], "time": "10:00", "tz_offset": 330})
        ensure(self.api.json("DELETE", f"/api/users/{a}/schedules/{extra['id']}", as_user=a)["deleted"], "delete plan")
        self.s["schedule"] = made
        return f"plan {sid}: Sundays 19:00 IST, next {made['next_at']}"

    def rings(self):
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")
        code = self.api.json("POST", "/api/rooms", as_user=a, json={"host_user_id": a})["code"]
        ring = self.api.json("POST", "/api/rings", as_user=a, expect=201, json={"to_user_id": b, "room_code": code})
        ensure(ring["status"] == "ringing" and ring["room_code"] == code and 55 <= ring["seconds_left"] <= 60,
               f"ring {ring}")
        listed = self.api.json("GET", f"/api/users/{b}/rings", as_user=b)
        ensure([r["id"] for r in listed["rings"]] == [ring["id"]], f"Nani's rings {listed}")
        ensure(listed["rings"][0]["caller"]["id"] == a, "caller shown")
        if self.api.tokens:
            self.api.error("GET", f"/api/rings/{ring['id']}", 404, "not_found", as_user=c)
            self.api.error("POST", f"/api/rings/{ring['id']}/accept", 404, "not_found", as_user=c)
        self.api.error("POST", f"/api/rings/{ring['id']}/accept", 403, "forbidden", as_user=a)
        accepted = self.api.json("POST", f"/api/rings/{ring['id']}/accept", as_user=b)
        ensure(accepted["status"] == "accepted", "accepted")
        ensure(self.api.json("GET", f"/api/rings/{ring['id']}", as_user=a)["status"] == "accepted", "caller sees it")
        joined = self.api.json("POST", f"/api/rooms/{code}/join", as_user=b, json={"user_id": b})
        ensure(len(joined["users"]) == 2, "Nani joined the rung room")
        self.api.error("POST", f"/api/rings/{ring['id']}/decline", 409, "conflict", as_user=b)

        code2 = self.api.json("POST", "/api/rooms", as_user=a, json={"host_user_id": a})["code"]
        second = self.api.json("POST", "/api/rings", as_user=a, expect=201, json={"to_user_id": b, "room_code": code2})
        ensure(self.api.json("POST", f"/api/rings/{second['id']}/decline", as_user=b)["status"] == "declined", "declined")
        third = self.api.json("POST", "/api/rings", as_user=a, expect=201, json={"to_user_id": b, "room_code": code2})
        ensure(self.api.json("POST", f"/api/rings/{third['id']}/cancel", as_user=a)["status"] == "cancelled", "cancel")
        ensure(self.api.json("GET", f"/api/users/{b}/rings", as_user=b)["rings"] == [], "nothing left ringing")
        self.api.error("POST", "/api/rings", 403, "not_family", as_user=a, json={"to_user_id": c, "room_code": code2})
        self.api.error("POST", "/api/rings", 403, "not_in_room", as_user=b, json={"to_user_id": a, "room_code": code2})
        self.api.error("POST", "/api/rings", 404, "not_found", as_user=a, json={"to_user_id": b, "room_code": "ZZZZZZ"})
        return f"rang, answered and joined {code}; decline and cancel checked"

    def wrong_user(self):
        """Ids that don't exist, and people acting on things that aren't theirs."""
        a, b, c = self.uid("a"), self.uid("b"), self.uid("c")
        self.api.error("POST", "/api/rooms", (401, 403, 404), None, as_user=a, json={"host_user_id": 999999})
        self.api.error("GET", "/api/users/999999/family", (401, 403, 404), None, as_user=a)
        self.api.error("POST", f"/api/wishes/{self.s['wish']['id']}/read", (401, 403, 404), None, as_user=c,
                       json={"user_id": c})
        self.api.error("POST", f"/api/letters/{self.s['letter']['id']}/speak", (401, 403, 404), None, as_user=c,
                       json={"user_id": c})
        self.api.error("POST", f"/api/notes/{self.s['note']['id']}/read", (401, 403), None, as_user=c,
                       json={"user_id": c})
        if not self.api.tokens:
            return "404/403 as expected; impersonation not checked (no tokens: the API trusts user_id)"
        # With tokens, Papa's token must not read Aryan's letter by sending Aryan's id.
        self.api.error("GET", f"/api/letters/{self.s['letter']['id']}", (401, 403, 404), None, as_user=c,
                       params={"user_id": a})
        self.api.error("GET", f"/api/users/{a}/notes", (401, 403), None, as_user=c)
        return "404/403 as expected, impersonation refused"

    def group_call(self):
        """Three people, three languages: each hears every turn in their own language."""
        a, c = self.uid("a"), self.uid("c")
        self.s["d"] = self.make_user("Didi", "bn-IN")
        d = self.uid("d")
        code = self.api.json("POST", "/api/rooms", as_user=a, json={"host_user_id": a})["code"]
        st = self.api.json("POST", f"/api/rooms/{code}/join", as_user=c, json={"user_id": c})
        ensure(st["max_members"] >= 3 and st["seats_left"] >= 1, f"seats {st.get('max_members')}/{st.get('seats_left')}")
        st = self.api.json("POST", f"/api/rooms/{code}/join", as_user=d, json={"user_id": d})
        ensure([m["user"]["id"] for m in st["members"]] == [a, c, d], f"members {st['members']}")
        sockets = {who: Socket(self.api.ws_url(f"/ws/rooms/{code}", self.uid(who))) for who in ("a", "c", "d")}
        try:
            for who, ws in sockets.items():
                ws.wait("joined", match=lambda m, u=self.uid(who): m.get("user_id") == u)
            turn = self.api.call(
                "POST", f"/api/rooms/{code}/turns", as_user=a, data={"user_id": str(a)},
                files={"audio": ("turn.wav", make_wav(2.0), "audio/wav")},
            ).json()
            ensure(sorted(turn["listener_ids"]) == sorted([c, d]), f"listeners {turn.get('listener_ids')}")
            ensure({r["language"] for r in turn["renditions"]} == {"hi-IN", "bn-IN"}, f"renditions {turn['renditions']}")
            ensure(not turn.get("failed"), f"failed languages {turn.get('failed')}")
            urls = set()
            for who, lang in (("c", "hi-IN"), ("d", "bn-IN")):
                got = sockets[who].wait("turn", match=lambda m: m["turn"]["id"] == turn["id"])["turn"]
                ensure(got["listener_id"] == self.uid(who) and got["target_language"] == lang,
                       f"{who} got {got['target_language']} for {got['listener_id']}")
                ensure(not self.fake or got["translation"].startswith(f"[{lang}]"), f"{who} text {got['translation']!r}")
                self.fetch_wav(got["audio_url"], who)
                urls.add(got["audio_url"].split("?")[0])
            ensure(len(urls) == 2, f"each language has its own audio: {urls}")
            sockets["a"].wait("turn", match=lambda m: m["turn"]["id"] == turn["id"])

            # Didi leaves her seat; Papa's next turn reaches only Aryan.
            left = self.api.json("POST", f"/api/rooms/{code}/leave", as_user=d, json={"user_id": d})
            ensure(left["left"] is True, f"leave {left}")
            sockets["a"].wait("members", match=lambda m: m.get("action") == "left" and m.get("user_id") == d)
            turn2 = self.api.call(
                "POST", f"/api/rooms/{code}/turns", as_user=c, data={"user_id": str(c)},
                files={"audio": ("turn.wav", make_wav(1.5), "audio/wav")},
            ).json()
            ensure(turn2["listener_ids"] == [a], f"after leaving {turn2['listener_ids']}")
            self.api.error("POST", f"/api/rooms/{code}/turns", 409, "conflict", as_user=d, data={"user_id": str(d)},
                           files={"audio": ("turn.wav", make_wav(1.0), "audio/wav")})
            self.api.json("POST", f"/api/rooms/{code}/join", as_user=d, json={"user_id": d})

            end = self.api.json("POST", f"/api/rooms/{code}/end", as_user=a)
            ensure(sorted(p["id"] for p in end["participants"]) == sorted([a, c, d]), f"participants {end}")
        finally:
            for ws in sockets.values():
                ws.close()
        fam = self.api.json("GET", f"/api/users/{d}/family", as_user=d)["family"]
        ensure({m["user"]["id"] for m in fam} == {a, c}, f"Didi's family {[m['user']['name'] for m in fam]}")
        streak = self.api.json("GET", f"/api/users/{d}/streak", as_user=d)
        ensure(streak["total_calls"] == 1, f"a group call counts once: {streak['total_calls']}")
        return f"room {code}: 2 languages, leave/rejoin, memory with 3 people"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default="http://127.0.0.1:8000", help="server base URL")
    ap.add_argument("--timeout", type=float, default=60.0, help="seconds per request")
    ap.add_argument("-v", "--verbose", action="store_true", help="print tracebacks")
    args = ap.parse_args(argv)

    api = Api(args.url, args.timeout)
    try:
        api.http.get("/api/health")
    except httpx.HTTPError as exc:
        print(f"Cannot reach {args.url}: {exc}. Start the server first (see Setup in README.md).")
        return 2

    f = Flows(api, args.verbose)
    flows = [
        ("Health", f.health), ("Google sign-in config", f.google_config), ("Create users", f.users),
        ("Voice clone with consent", f.voice_clone), ("Room create/join", f.room),
        ("Room WebSocket events", f.room_sockets), ("Hold-to-talk turn + audio", f.push_to_talk),
        ("Turn errors", f.turn_errors), ("Live mode (streaming)", f.live_mode), ("Live socket errors", f.live_errors),
        ("Photo + PDF share, read aloud", f.share_photo), ("Share errors", f.share_errors),
        ("Roman captions", f.roman), ("End call -> memory", f.end_call), ("Care notes (poll)", f.care_notes),
        ("Spoken recap + call list", f.recap), ("Family, nickname, streak", f.family),
        ("Voice notes", f.voice_notes), ("Voice letters", f.letters), ("Voice wishes", f.wishes),
        ("Family dates + upcoming", f.occasions), ("Memory book + recap", f.memory_book),
        ("Easy mode", f.easy_mode), ("Call plans + calendar", f.schedules), ("Ringing", f.rings),
        ("Wrong user / unknown ids", f.wrong_user), ("Group call: 3 people, 3 languages", f.group_call),
    ]
    for name, fn in flows:
        f.run(name, fn)

    width = max(len(n) for n, *_ in f.results)
    print(f"\nSaath end-to-end flows against {args.url}  ({date.today()})\n")
    print(f"{'#':>2}  {'Flow':<{width}}  Result  {'ms':>6}  Detail")
    print(f"{'-' * 2}  {'-' * width}  ------  {'-' * 6}  {'-' * 40}")
    for i, (name, status, detail, ms) in enumerate(f.results, start=1):
        print(f"{i:>2}  {name:<{width}}  {status:<6}  {ms:>6}  {detail}")
    failed = sum(1 for r in f.results if r[1] == "FAIL")
    passed = sum(1 for r in f.results if r[1] == "PASS")
    skipped = sum(1 for r in f.results if r[1] == "SKIP")
    print(f"\n{passed} passed, {failed} failed, {skipped} skipped")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
