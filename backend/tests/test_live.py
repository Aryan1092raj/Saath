"""Live mode: streaming speech to text over /ws/live, with the fake stream (no network)."""

from __future__ import annotations

import asyncio
import base64
from contextlib import asynccontextmanager

import pytest
from starlette.websockets import WebSocketDisconnect

from app.live_hub import LiveLimits, LiveRegistry
from app.live_stream import (
    FakeStreamSession,
    RealStreamSession,
    error_from_close,
    normalize_event,
    realtime_language,
)
from app.live_session import LiveConnection
from app.sarvam.errors import SarvamError

from .conftest import new_user, unsigned
from .fakes import FakeSarvamError, make_wav

VOICED = b"\x10\x27" * 1600  # 100 ms at amplitude 10000
QUIET = b"\x00\x00" * 1600


@pytest.fixture
def streams(app, fake):
    """Give the test provider a fake stream and fast limits. Returns the sessions made."""
    made: list[FakeStreamSession] = []
    options: dict = {}

    def open_stream(language_code=None, keyterms=None):
        session = FakeStreamSession(language_code, **options)
        made.append(session)
        return session

    fake.open_stream = open_stream
    app.state.live_registry = LiveRegistry(
        LiveLimits(idle_s=30, max_session_s=60, partial_interval_s=0, drain_s=1, turn_drain_s=5, tick_s=0.05)
    )

    class Handle:
        sessions = made
        opts = options
        limits = app.state.live_registry.limits

    return Handle


def live_url(code, user_id):
    return f"/ws/live/{code}?user_id={user_id}"


def until(ws, kind, limit=20):
    """Read room events until one of type ``kind``; returns (it, everything before it)."""
    seen = []
    for _ in range(limit):
        msg = ws.receive_json()
        if msg["type"] == kind:
            return msg, seen
        seen.append(msg)
    raise AssertionError(f"no {kind} event in {seen}")


def start_live(live):
    live.send_json({"type": "start"})
    ready = live.receive_json()
    assert ready["type"] == "live_ready", ready
    return ready


def test_live_utterance_becomes_a_turn_with_partials(client, room, streams):
    code, host, guest = room["code"], room["host"], room["guest"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest['id']}") as room_ws:
        assert room_ws.receive_json()["type"] == "joined"
        with client.websocket_connect(live_url(code, host["id"])) as live:
            live.send_bytes(VOICED)  # before start: dropped
            ready = start_live(live)
            assert ready["language_code"] == "hi-IN"
            assert streams.sessions[0].language_code == "hi-IN"
            assert room_ws.receive_json() == {"type": "live_state", "user_id": host["id"], "on": True}

            for _ in range(5):
                live.send_bytes(VOICED)
            turn_msg, before = until(room_ws, "turn")

            partials = [m for m in before if m["type"] == "live_partial" and "language" not in m]
            assert [p["text"] for p in partials if not p.get("final")] == ["[fake", "[fake live"]
            assert partials[-1] == {"type": "live_partial", "user_id": host["id"], "text": "[fake live 1]", "final": True}
            assert {"type": "processing", "speaker_id": host["id"], "user_id": host["id"], "mode": "live"} in before

            turn = turn_msg["turn"]
            assert turn["speaker_id"] == host["id"] and turn["listener_id"] == guest["id"]
            assert turn["transcript"] == "[fake live 1]"
            assert turn["translation"] == "[ta-IN] [fake live 1]"
            assert turn["source_language"] == "hi-IN" and turn["target_language"] == "ta-IN"
            assert turn["mode"] == "live" and turn["voice"] == "bulbul"
            assert unsigned(turn["audio_url"]) == f"/api/audio/{turn['id']}.wav"

            live.send_json({"type": "stop"})
            closed = live.receive_json()
            assert closed["type"] == "live_closed" and closed["reason"] == "stopped"
            with pytest.raises(WebSocketDisconnect):
                live.receive_json()

        state, _ = until(room_ws, "live_state")
        assert state["on"] is False and state["user_id"] == host["id"]

    # Saved like any other turn, so the room history and the call memory include it.
    turns = client.get(f"/api/rooms/{code}/turns").json()["turns"]
    assert [t["transcript"] for t in turns] == ["[fake live 1]"]
    assert streams.sessions[0].closed


def test_live_uses_the_cloned_voice(client, room, streams, fake):
    code, host = room["code"], room["host"]
    r = client.post(
        f"/api/users/{host['id']}/voice",
        data={"consent": "true"},
        files={"reference": ("v.wav", make_wav(12.0), "audio/wav")},
    )
    assert r.status_code == 200, r.text
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={room['guest']['id']}") as room_ws:
        room_ws.receive_json()
        with client.websocket_connect(live_url(code, host["id"])) as live:
            start_live(live)
            for _ in range(5):
                live.send_bytes(VOICED)
            turn = until(room_ws, "turn")[0]["turn"]
            assert turn["voice"] == "cloned"
            assert "speak_as" in fake.names()


def test_stop_finalises_the_last_utterance(client, room, streams):
    code, host = room["code"], room["host"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={room['guest']['id']}") as room_ws:
        room_ws.receive_json()
        with client.websocket_connect(live_url(code, host["id"])) as live:
            start_live(live)
            for _ in range(4):  # one short of a final
                live.send_bytes(VOICED)
            live.send_json({"type": "stop"})
            assert live.receive_json()["reason"] == "stopped"
        turn = until(room_ws, "turn")[0]["turn"]
        assert turn["transcript"] == "[fake live 1]"


def test_live_rejects_strangers_unknown_rooms_and_waiting_rooms(client, room, streams):
    stranger = new_user(client, "Z", "en-IN")
    lonely = new_user(client, "Solo", "en-IN")
    waiting = client.post("/api/rooms", json={"host_user_id": lonely["id"]}).json()["code"]
    cases = [
        (live_url(room["code"], stranger["id"]), "not_in_room"),
        (live_url(room["code"], 0), "unauthenticated"),  # no user, so no token
        (live_url("NOPE99", 1), "not_found"),
        (live_url(waiting, lonely["id"]), "conflict"),
    ]
    for url, code in cases:
        with client.websocket_connect(url) as ws:
            assert ws.receive_json()["error"]["code"] == code
            with pytest.raises(WebSocketDisconnect):
                ws.receive_json()
    assert streams.sessions == []


def test_live_rejected_after_the_call_ends(client, room, streams):
    client.post(f"/api/rooms/{room['code']}/end")
    with client.websocket_connect(live_url(room["code"], room["host"]["id"])) as ws:
        assert ws.receive_json()["error"]["code"] == "conflict"


def test_empty_and_short_finals_are_ignored(client, room, streams):
    code, host = room["code"], room["host"]
    streams.opts.update(texts=["   ", "  hello  "], voiced_per_utterance=5, partial_every=99)
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={room['guest']['id']}") as room_ws:
        room_ws.receive_json()
        with client.websocket_connect(live_url(code, host["id"])) as live:
            start_live(live)
            assert room_ws.receive_json()["type"] == "live_state"
            for _ in range(5):  # final text is blank
                live.send_bytes(VOICED)
            assert room_ws.receive_json() == {"type": "live_partial", "user_id": host["id"], "text": "", "final": True}
            for _ in range(5):
                live.send_bytes(VOICED)
            turn_msg, before = until(room_ws, "turn")
            assert turn_msg["turn"]["transcript"] == "hello"
            assert [m["type"] for m in before] == ["live_partial", "processing", "live_partial"]

    streams.opts.clear()
    streams.opts.update(texts=["..."], voiced_per_utterance=2, partial_every=99)  # 0.2 s of noise, no words
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={room['guest']['id']}") as room_ws:
        room_ws.receive_json()
        with client.websocket_connect(live_url(code, host["id"])) as live:
            start_live(live)
            room_ws.receive_json()  # live_state on
            live.send_bytes(VOICED)
            live.send_bytes(VOICED)
            assert room_ws.receive_json() == {"type": "live_partial", "user_id": host["id"], "text": "", "final": True}
            live.send_json({"type": "stop"})
            live.receive_json()
        rest = [room_ws.receive_json() for _ in range(2)]
        assert [m["type"] for m in rest] == ["live_partial", "live_state"]
    assert len(client.get(f"/api/rooms/{code}/turns").json()["turns"]) == 1


def test_fatal_stream_error_is_mapped_and_closes(client, room, streams):
    streams.opts.update(script={1: [{"type": "error", "code": "out_of_credit", "message": "no credit", "fatal": True}]})
    with client.websocket_connect(live_url(room["code"], room["host"]["id"])) as live:
        start_live(live)
        live.send_bytes(QUIET)
        err = live.receive_json()
        assert err == {"type": "error", "error": {"code": "out_of_credit", "message": "no credit"}}
        closed = live.receive_json()
        assert closed["type"] == "live_closed" and closed["reason"] == "error"


def test_stream_that_cannot_start_reports_the_error(client, room, streams):
    streams.opts.update(fail_start=SarvamError("bad_key"))
    with client.websocket_connect(live_url(room["code"], room["host"]["id"])) as live:
        live.send_json({"type": "start"})
        err = live.receive_json()
        assert err["type"] == "error" and err["error"]["code"] == "bad_key"
        assert live.receive_json()["reason"] == "error"


def test_turn_failure_is_reported_and_live_keeps_going(client, room, streams, fake):
    fake.fail["translate"] = FakeSarvamError("rate_limited", "slow down")
    code, host = room["code"], room["host"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={room['guest']['id']}") as room_ws:
        room_ws.receive_json()
        with client.websocket_connect(live_url(code, host["id"])) as live:
            start_live(live)
            for _ in range(5):
                live.send_bytes(VOICED)
            err, _ = until(room_ws, "error")
            assert err["kind"] == "live" and err["error"]["code"] == "rate_limited"
            assert live.receive_json()["error"]["code"] == "rate_limited"

            del fake.fail["translate"]
            for _ in range(5):
                live.send_bytes(VOICED)
            turn = until(room_ws, "turn")[0]["turn"]
            assert turn["transcript"] == "[fake live 2]"


def test_out_of_credit_during_a_turn_ends_live(client, room, streams, fake):
    fake.fail["tts"] = FakeSarvamError("out_of_credit", "no credit")
    with client.websocket_connect(live_url(room["code"], room["host"]["id"])) as live:
        start_live(live)
        for _ in range(5):
            live.send_bytes(VOICED)
        assert live.receive_json()["error"]["code"] == "out_of_credit"
        assert live.receive_json()["reason"] == "error"


def test_idle_stream_closes(client, room, streams):
    streams.limits.idle_s = 0.3
    with client.websocket_connect(live_url(room["code"], room["host"]["id"])) as live:
        start_live(live)
        live.send_bytes(QUIET)
        closed = live.receive_json()
        assert closed["type"] == "live_closed" and closed["reason"] == "idle"
    assert streams.sessions[0].closed


def test_session_length_is_capped(client, room, streams):
    streams.limits.max_session_s = 0.3
    with client.websocket_connect(live_url(room["code"], room["host"]["id"])) as live:
        start_live(live)
        assert live.receive_json()["reason"] == "too_long"


def test_one_stream_per_person_newest_wins(client, room, streams):
    url = live_url(room["code"], room["host"]["id"])
    with client.websocket_connect(url) as first:
        start_live(first)
        with client.websocket_connect(url) as second:
            closed = first.receive_json()
            assert closed["type"] == "live_closed" and closed["reason"] == "replaced"
            start_live(second)
            assert len(streams.sessions) == 2 and streams.sessions[0].closed
            second.send_json({"type": "ping"})
            assert second.receive_json() == {"type": "pong"}


def test_oversized_and_odd_frames_are_dropped(client, room, streams):
    with client.websocket_connect(live_url(room["code"], room["host"]["id"])) as live:
        start_live(live)
        live.send_bytes(b"\x01" * 3)
        live.send_bytes(b"\x00" * 64000)
        live.send_bytes(QUIET)
        live.send_text("not json")
        live.send_json({"type": "ping"})
        assert live.receive_json() == {"type": "pong"}
    assert streams.sessions[0].chunks == 1


# ---------- the event mapping and the SDK wrapper, without a network ----------


@pytest.mark.parametrize(
    "msg, code",
    [
        ({"event": "error", "code": "invalid_subscription_key", "is_fatal": True, "message": "x", "status_code": 401}, "bad_key"),
        ({"event": "error", "code": "rate_limit_exceeded", "is_fatal": True, "message": "x", "status_code": 429}, "rate_limited"),
        ({"event": "error", "code": "quota", "is_fatal": True, "message": "Quota exhausted"}, "out_of_credit"),
        ({"event": "error", "code": "x", "is_fatal": True, "message": "x", "status_code": 402}, "out_of_credit"),
        ({"event": "error", "code": "inactivity_timeout", "is_fatal": True, "message": "x", "status_code": 408}, "idle"),
        ({"event": "error", "code": "chunk_too_large", "is_fatal": False, "message": "x"}, "bad_input"),
        ({"event": "error", "code": "something_new", "is_fatal": True, "message": "x", "status_code": 500}, "upstream_error"),
    ],
)
def test_stream_errors_map_to_our_codes(msg, code):
    event = normalize_event(msg)
    assert event["type"] == "error" and event["code"] == code
    assert event["fatal"] == msg["is_fatal"]
    assert "x" != event["message"]  # our own message, never Sarvam's raw text


def test_normalize_reads_events_defensively():
    assert normalize_event({"event": "transcript.partial", "utterance_idx": 0, "text": " नमस् "}) == {
        "type": "partial", "text": "नमस्", "language_code": None,
    }
    assert normalize_event(
        {"event": "transcript.final", "utterance_idx": 0, "text": "ok", "language": "or-IN", "start_s": 1.0, "end_s": 2.5}
    ) == {"type": "final", "text": "ok", "language_code": "od-IN", "duration_s": 1.5}
    assert normalize_event({"event": "transcript.final", "text": None})["text"] == ""


@pytest.mark.anyio
async def test_short_words_are_kept_but_short_noise_is_dropped():
    conn = LiveConnection(websocket=None, db=None, hub=None, provider=None, audio_dir=None, room_code="x",
                          speaker={"id": 1}, language_code=None, limits=LiveLimits())
    events = []
    async def room(event):
        events.append(event)

    conn._room = room
    await conn._final({"text": "हाँ", "duration_s": 0.1}, 1.0)
    assert events[0]["text"] == "हाँ" and conn._finals.qsize() == 1
    events.clear()
    await conn._final({"text": "…", "duration_s": 0.1}, 1.0)
    assert events[0]["text"] == "" and conn._finals.qsize() == 1


def test_live_default_silence_is_one_second(monkeypatch):
    monkeypatch.delenv("SAATH_LIVE_SILENCE_MS", raising=False)
    assert RealStreamSession(None).connect_kwargs()["silence_duration_ms"] == "1000"
    assert normalize_event({"event": "vad.speech_start"}) == {"type": "speech_start"}
    assert normalize_event({"event": "vad.speech_end"}) == {"type": "speech_end"}
    assert normalize_event({"event": "session.end"}) == {"type": "closed"}
    assert normalize_event({"event": "session.begin"}) is None
    assert normalize_event(b"\x00") is None
    assert normalize_event(None) is None


def test_close_codes_map():
    class Rcvd:
        def __init__(self, code):
            self.code = code

    class Closed(Exception):
        def __init__(self, code):
            self.rcvd = Rcvd(code)

    assert error_from_close(Closed(1003))["code"] == "rate_limited"
    assert error_from_close(Closed(1008))["code"] == "idle"
    assert error_from_close(Closed(1000)) == {"type": "closed"}
    assert error_from_close(RuntimeError("boom"))["code"] == "upstream_error"


def test_realtime_language_codes():
    assert realtime_language("od-IN") == "or-IN"
    assert realtime_language("ta-IN") == "ta-IN"
    assert realtime_language(None) == "auto"
    assert realtime_language("unknown") == "auto"


class _FakeSdkSocket:
    def __init__(self, messages):
        self.sent = []
        self._messages = messages

    async def send_realtime_audio_input(self, message):
        self.sent.append(message.dict())

    async def send_realtime_end(self, message):
        self.sent.append(message.dict())

    def __aiter__(self):
        async def gen():
            for m in self._messages:
                yield m
        return gen()


class _FakeSdkClient:
    def __init__(self, messages):
        self.socket = _FakeSdkSocket(messages)
        self.kwargs = None
        self.closed = False
        client = self

        class Streaming:
            @asynccontextmanager
            async def connect(self, **kwargs):
                client.kwargs = kwargs
                try:
                    yield client.socket
                finally:
                    client.closed = True

        self.speech_to_text_realtime_streaming = Streaming()


def test_real_stream_session_wraps_the_sdk():
    messages = [
        {"event": "session.begin", "session_id": "s"},
        {"event": "vad.speech_start", "utterance_idx": 0},
        {"event": "transcript.partial", "utterance_idx": 0, "text": "vanakkam"},
        {"event": "transcript.final", "utterance_idx": 0, "text": "vanakkam amma", "start_s": 0.2, "end_s": 1.4},
        {"event": "session.end"},
        {"event": "transcript.final", "text": "after end"},
    ]
    sdk = _FakeSdkClient(messages)

    async def scenario():
        session = RealStreamSession("od-IN", client=sdk)
        await session.start()
        await session.send(b"\x01\x00\x02\x00")
        await session.end()
        events = [e async for e in session.events()]
        await session.close()
        return events

    events = asyncio.run(scenario())
    assert sdk.kwargs["model"] == "saaras:v4"
    assert sdk.kwargs["language_code"] == "or-IN"
    assert sdk.kwargs["encoding"] == "linear16" and sdk.kwargs["sample_rate"] == "16000"
    assert sdk.kwargs["mode"] == "codemix" and sdk.kwargs["endpointing"] == "vad"
    assert sdk.socket.sent[0] == {"event": "audio_input", "audio": base64.b64encode(b"\x01\x00\x02\x00").decode()}
    assert sdk.socket.sent[1] == {"event": "end"}
    assert [e["type"] for e in events] == ["speech_start", "partial", "final", "closed"]
    assert events[2]["duration_s"] == pytest.approx(1.2)
    assert sdk.closed


def test_real_stream_needs_a_key(monkeypatch):
    monkeypatch.delenv("SARVAM_API_KEY", raising=False)
    with pytest.raises(SarvamError) as info:
        asyncio.run(RealStreamSession("hi-IN").start())
    assert info.value.code == "bad_key"


def test_app_fake_provider_streams():
    from app.sarvam.fake import FakeSarvam

    async def scenario():
        session = FakeSarvam().open_stream("ta-IN")
        await session.start()
        for _ in range(5):
            await session.send(VOICED)
        await session.end()
        return [e async for e in session.events()]

    kinds = [e["type"] for e in asyncio.run(scenario())]
    assert kinds == ["speech_start", "partial", "partial", "speech_end", "final", "closed"]
