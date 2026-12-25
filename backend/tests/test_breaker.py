"""Per-product circuit breaker for Sarvam calls. No network: RealSarvam runs on a stub client."""

from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest

from app.sarvam import RealSarvam, SarvamError, breaker
from app.sarvam.breaker import OPEN_MESSAGE, Breaker

from .test_sarvam_provider import Recorder, stub_client


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def down() -> SarvamError:
    return SarvamError("upstream_error", "Could not reach Sarvam.")


def test_opens_after_n_failures_and_fails_fast(monkeypatch):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", "3")
    clock = Clock()
    b = Breaker("chat", clock)
    for _ in range(2):
        b.before()
        b.failure()
    assert b.state == "closed"
    b.before()
    b.failure()
    assert b.state == "open"
    with pytest.raises(SarvamError) as e:
        b.before()
    assert e.value.code == "upstream_error" and e.value.message == OPEN_MESSAGE


def test_half_open_lets_one_trial_through(monkeypatch):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", "1")
    monkeypatch.setenv("SAATH_BREAKER_COOLDOWN_S", "30")
    clock = Clock()
    b = Breaker("tts", clock)
    b.before()
    b.failure()
    clock.t += 29
    with pytest.raises(SarvamError):
        b.before()
    clock.t += 2
    assert b.state == "half_open"
    b.before()  # the trial
    with pytest.raises(SarvamError):
        b.before()  # a second caller while the trial runs
    b.failure()  # the trial failed: open again for a full cooldown
    assert b.state == "open"
    clock.t += 31
    b.before()
    b.success()
    assert b.state == "closed"
    b.before()


def test_a_cancelled_trial_frees_the_slot(monkeypatch):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", "1")
    clock = Clock()
    b = Breaker("tts", clock)
    b.before()
    b.failure()
    clock.t += 100
    b.before()
    b.release()
    b.before()  # another trial may go


def test_success_resets_the_count(monkeypatch):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", "2")
    b = Breaker("x", Clock())
    b.failure()
    b.success()
    b.failure()
    assert b.state == "closed"


@pytest.mark.parametrize("value,fails,cooldown", [("abc", 5, 30.0), ("0", 1, 30.0), ("", 5, 30.0)])
def test_bad_env_values_fall_back(monkeypatch, value, fails, cooldown):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", value)
    monkeypatch.setenv("SAATH_BREAKER_COOLDOWN_S", value)
    assert breaker._fails() == fails
    assert breaker._cooldown() == cooldown


@pytest.mark.parametrize("err,counts", [
    (SarvamError("upstream_error"), True),
    (SarvamError("upstream_error", status=503), True),
    (SarvamError("upstream_error", status=404), False),
    (SarvamError("bad_input"), False),
    (SarvamError("rate_limited"), False),
    (SarvamError("out_of_credit"), False),
    (SarvamError("bad_key"), False),
])
def test_only_outages_count(err, counts):
    assert breaker.counts_as_failure(err) is counts


def test_real_provider_stops_calling_a_dead_product(monkeypatch):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", "5")
    client, parts = stub_client(translate=Recorder(error=httpx.ConnectError("boom")))
    sv = RealSarvam(client=client)
    for _ in range(5):
        with pytest.raises(SarvamError) as e:
            sv.translate("hello", "en-IN", "hi-IN")
        assert e.value.message == "Could not reach Sarvam."
    assert len(parts["translate"].calls) == 5
    with pytest.raises(SarvamError) as e:
        sv.translate("hello", "en-IN", "hi-IN")
    assert e.value.code == "upstream_error" and e.value.message == OPEN_MESSAGE
    assert len(parts["translate"].calls) == 5  # failed fast, no request
    assert breaker.states()["translate"] == "open"
    # Other products are untouched.
    assert sv.tts("namaste", "hi-IN")[:4] == b"RIFF"
    assert breaker.states()["tts"] == "closed"


def test_bad_input_never_opens_the_breaker(monkeypatch):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", "2")

    class Bad(Exception):
        status_code = 400
        body = {"error": {"message": "too long"}}

    client, parts = stub_client(translate=Recorder(error=Bad()))
    sv = RealSarvam(client=client)
    for _ in range(4):
        with pytest.raises(SarvamError) as e:
            sv.translate("hello", "en-IN", "hi-IN")
        assert e.value.code == "bad_input"
    assert len(parts["translate"].calls) == 4


def test_recovers_after_the_cooldown(monkeypatch):
    monkeypatch.setenv("SAATH_BREAKER_FAILS", "1")
    clock = Clock()
    breaker.get("translate").clock = clock
    rec = Recorder(error=httpx.ConnectError("boom"))
    client, _ = stub_client(translate=rec)
    sv = RealSarvam(client=client)
    with pytest.raises(SarvamError):
        sv.translate("hello", "en-IN", "hi-IN")
    with pytest.raises(SarvamError):
        sv.translate("hello", "en-IN", "hi-IN")
    assert len(rec.calls) == 1
    clock.t += 31
    rec.error = None
    rec.result = SimpleNamespace(translated_text="namaste")
    assert sv.translate("hello", "en-IN", "hi-IN") == "namaste"
    assert breaker.states()["translate"] == "closed"
