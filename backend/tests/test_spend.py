"""Daily Sarvam call cap and per-product provider metrics (no network: a stub SDK client)."""

from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace

import pytest

from app import metrics, spend
from app.errors import from_provider_error
from app.live_stream import BYTES_PER_CALL, RealStreamSession
from app.sarvam import FakeSarvam, RealSarvam, SarvamError

from .test_live import _FakeSdkClient


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv("SAATH_DAILY_CALL_CAP", raising=False)
    spend.reset()
    metrics.reset()
    yield
    spend.reset()
    metrics.reset()


def stub_provider(fail: bool = False) -> RealSarvam:
    def identify_language(input):
        if fail:
            raise TimeoutError("slow")
        return SimpleNamespace(language_code="hi-IN")

    client = SimpleNamespace(text=SimpleNamespace(identify_language=identify_language))
    return RealSarvam(client=client)


def test_off_by_default():
    sv = stub_provider()
    for _ in range(50):
        assert sv.detect_language("namaste") == "hi-IN"
    assert spend.status()["calls"] == 50
    assert spend.status()["cap"] is None and spend.status()["cap_reached"] is False


def test_cap_refuses_calls_like_an_empty_account(monkeypatch, caplog):
    monkeypatch.setenv("SAATH_DAILY_CALL_CAP", "5")
    caplog.set_level(logging.WARNING, logger="saath.spend")
    sv = stub_provider()
    for _ in range(5):
        sv.detect_language("namaste")
    with pytest.raises(SarvamError) as e:
        sv.detect_language("namaste")
    assert e.value.code == "out_of_credit"
    assert "daily" in e.value.message.lower()
    api = from_provider_error(e.value)  # what a route sends back
    assert api.status == 402 and api.code == "out_of_credit"
    st = spend.status()
    assert st["calls"] == 5 and st["refused"] == 1 and st["cap_reached"] is True
    warnings = [r.getMessage() for r in caplog.records]
    assert any("at 80%" in w for w in warnings)
    assert any("cap reached" in w for w in warnings)
    # Each warning fires once per day, not on every refused call.
    with pytest.raises(SarvamError):
        sv.detect_language("namaste")
    assert len([r for r in caplog.records if "cap reached" in r.getMessage()]) == 1


def test_count_resets_on_a_new_utc_day(monkeypatch):
    monkeypatch.setenv("SAATH_DAILY_CALL_CAP", "1")
    sv = stub_provider()
    monkeypatch.setattr(spend, "_today", lambda: "2026-12-25")
    sv.detect_language("a")
    with pytest.raises(SarvamError):
        sv.detect_language("a")
    monkeypatch.setattr(spend, "_today", lambda: "2026-12-26")
    assert sv.detect_language("a") == "hi-IN"


def test_bad_cap_value_means_off(monkeypatch):
    monkeypatch.setenv("SAATH_DAILY_CALL_CAP", "lots")
    assert spend.daily_cap() == 0


def test_fake_provider_never_counts(monkeypatch):
    monkeypatch.setenv("SAATH_DAILY_CALL_CAP", "1")
    fake = FakeSarvam()
    for _ in range(5):
        fake.detect_language("namaste")
    assert spend.status()["calls"] == 0


def test_provider_calls_and_failures_are_counted():
    stub_provider().detect_language("namaste")
    with pytest.raises(SarvamError):
        stub_provider(fail=True).detect_language("namaste")
    lid = metrics.snapshot()["providers"]["language_id"]
    assert lid["count"] == 2 and lid["errors"] == 1


def test_route_fails_gracefully_at_the_cap(client, app, monkeypatch):
    """Over the cap, a route that needs Sarvam answers 402 out_of_credit, as when the account is empty."""
    from app.deps import provider

    from .conftest import new_user
    from .fakes import make_wav

    made = []

    def create_voice(**kwargs):
        made.append(kwargs["name"])
        return SimpleNamespace(data=SimpleNamespace(voice_id="v-1"))

    sv = RealSarvam(client=SimpleNamespace(voice_cloning=SimpleNamespace(create_voice=create_voice)))
    app.dependency_overrides[provider] = lambda: sv
    monkeypatch.setenv("SAATH_DAILY_CALL_CAP", "1")
    asha = new_user(client)
    upload = {"data": {"consent": "true"}, "files": {"reference": ("v.wav", make_wav(10.0), "audio/wav")}}
    assert client.post(f"/api/users/{asha['id']}/voice", **upload).status_code == 200
    r = client.post(f"/api/users/{asha['id']}/voice", **upload)
    assert r.status_code == 402, r.text
    assert r.json()["error"]["code"] == "out_of_credit"
    assert len(made) == 1  # the second call never reached Sarvam


def test_live_streams_count_toward_the_cap(monkeypatch):
    monkeypatch.setenv("SAATH_DAILY_CALL_CAP", "2")

    async def scenario():
        stream = RealStreamSession("hi-IN", client=_FakeSdkClient([]))
        await stream.start()  # call 1
        half_minute = b"\0" * BYTES_PER_CALL
        await stream.send(half_minute)
        await stream.send(half_minute)  # call 2
        with pytest.raises(SarvamError) as mid:
            await stream.send(half_minute)
        await stream.close()
        assert mid.value.code == "out_of_credit"
        sdk = _FakeSdkClient([])
        with pytest.raises(SarvamError) as start:
            await RealStreamSession("hi-IN", client=sdk).start()
        assert start.value.code == "out_of_credit" and sdk.kwargs is None  # Sarvam was never contacted

    asyncio.run(scenario())
