"""A live connection whose handler is cancelled mid-shutdown must not leak tasks or the stream."""

from __future__ import annotations

import asyncio

import pytest

from app.live_hub import LiveLimits
from app.live_session import LiveConnection
from app.live_stream import FakeStreamSession


class SocketStub:
    """Just enough of a WebSocket: frames come from a queue, sends are recorded."""

    def __init__(self) -> None:
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.sent: list[dict] = []

    async def receive(self) -> dict:
        return await self.inbox.get()

    async def send_json(self, message: dict) -> None:
        self.sent.append(message)

    async def close(self, code: int = 1000) -> None:
        self.sent.append({"closed": code})


class HubStub:
    async def broadcast(self, code: str, message: dict) -> None:
        pass


class SlowCloseStream(FakeStreamSession):
    """close() hangs the first time, so the shutdown can be cancelled while it waits."""

    def __init__(self) -> None:
        super().__init__("hi-IN")
        self.close_calls = 0
        self.release = asyncio.Event()

    async def close(self) -> None:
        self.close_calls += 1
        if self.close_calls == 1:
            await self.release.wait()
        await super().close()


class ProviderStub:
    def __init__(self, stream) -> None:
        self.stream = stream

    def open_stream(self, language_code=None, keyterms=None):
        return self.stream


def test_cancelled_shutdown_stops_tasks_and_closes_the_stream(tmp_path):
    async def scenario():
        stream = SlowCloseStream()
        ws = SocketStub()
        conn = LiveConnection(
            websocket=ws, db=None, hub=HubStub(), provider=ProviderStub(stream), audio_dir=tmp_path,
            room_code="ABC234", speaker={"id": 1, "language": "hi-IN"}, listener={"id": 2, "language": "ta-IN"},
            language_code="hi-IN", limits=LiveLimits(idle_s=30, max_session_s=60, tick_s=0.05),
        )
        before = asyncio.all_tasks()
        run = asyncio.create_task(conn.run())
        await ws.inbox.put({"type": "websocket.receive", "text": '{"type": "start"}'})
        for _ in range(50):
            if any(m.get("type") == "live_ready" for m in ws.sent):
                break
            await asyncio.sleep(0.01)
        await ws.inbox.put({"type": "websocket.disconnect", "code": 1000})
        for _ in range(50):  # wait until the shutdown is stuck in stream.close()
            if stream.close_calls:
                break
            await asyncio.sleep(0.01)
        assert stream.close_calls == 1

        run.cancel()
        with pytest.raises(asyncio.CancelledError):
            await run
        stream.release.set()
        for _ in range(20):
            await asyncio.sleep(0)

        leftover = [t for t in asyncio.all_tasks() - before if t is not asyncio.current_task() and not t.done()]
        assert leftover == []
        assert stream.closed
        assert conn.reason == "disconnected"

    asyncio.run(scenario())
