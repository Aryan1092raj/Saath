"""RealSarvam.decide (Sarvam Prism) and RealSarvam.dictate (Sarvam Dictate) against stub SDK
clients, including the real SDK response models. No network and no credit."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from sarvamai.core.api_error import ApiError
from sarvamai.types.dictate_response import DictateResponse
from sarvamai.types.system_one_response import SystemOneResponse

from app.sarvam import FakeSarvam, RealSarvam, SarvamError, config
from app.sarvam.audio import silent_wav


class Rec:
    def __init__(self, result=None, exc=None):
        self.result, self.exc, self.kwargs = result, exc, None

    def __call__(self, **kwargs):
        self.kwargs = kwargs
        if self.exc:
            raise self.exc
        return self.result


QUESTIONS = {
    "health": {"type": "noul", "instructions": "Health problem?"},
    "health_who": {"type": "choice", "instructions": "Whose?", "criteria": {"u1": "Aryan", "u2": "Nani"}},
}


def prism(result=None, exc=None):
    rec = Rec(result, exc)
    return RealSarvam(client=SimpleNamespace(decisions=SimpleNamespace(create=rec))), rec


def test_decide_reads_sdk_models():
    res = SystemOneResponse.model_validate({
        "model": "sarvam-prism",
        "answers": {
            "health": {"type": "noul", "noul": 0.8123},
            "health_who": {"type": "choice", "choice": "u2", "confidence": 0.7,
                           "probabilities": {"u1": 0.1, "u2": 0.9}},
        },
        "usage": {"input_tokens": 100, "output_tokens": 0},
    })
    sv, rec = prism(res)
    out = sv.decide("x" * 20000, QUESTIONS)
    assert out == {
        "health": {"type": "noul", "yes": 0.8123},
        "health_who": {"type": "choice", "choice": "u2", "probabilities": {"u1": 0.1, "u2": 0.9}},
    }
    assert rec.kwargs["model"] == "sarvam-prism"
    assert rec.kwargs["questions"] is QUESTIONS
    assert len(rec.kwargs["state"]) == config.PRISM_STATE_MAX_CHARS


def test_decide_reads_plain_dicts_and_drops_junk():
    sv, _ = prism({"answers": {"health": {"noul": 1.4}, "health_who": {"choice": None}}})
    assert sv.decide("s", QUESTIONS) == {"health": {"type": "noul", "yes": 1.0}}
    sv, _ = prism({"answers": {"health": {"noul": "yes"}}})
    assert sv.decide("s", QUESTIONS) == {}


def test_decide_errors_are_mapped():
    sv, _ = prism(exc=ApiError(status_code=429, headers={}, body={"error": {"message": "slow"}}))
    with pytest.raises(SarvamError) as e:
        sv.decide("s", QUESTIONS)
    assert e.value.code == "rate_limited"
    sv, _ = prism({"answers": "nope"})
    with pytest.raises(SarvamError):
        sv.decide("s", QUESTIONS)
    assert RealSarvam(client=SimpleNamespace()).decide("s", {}) == {}
    with pytest.raises(SarvamError):
        RealSarvam(client=SimpleNamespace()).decide("s", QUESTIONS)


def dictate_client(result=None, exc=None):
    rec = Rec(result, exc)
    return RealSarvam(client=SimpleNamespace(dictate=SimpleNamespace(transcribe=rec))), rec


def dictate_response(**over):
    body = {
        "request_id": "r1", "model": "dictate-v1-2026-11-05", "transcript": "um so hello Nani",
        "text": "So, hello Nani.", "language_code": "en-IN", "corrections": [], "degraded": None,
        "usage": {"audio_duration_s": 2.0, "words": 3, "llm_input_tokens": 10, "llm_output_tokens": 3},
    }
    body.update(over)
    return DictateResponse.model_validate(body)


def test_dictate_sends_clip_and_reads_text():
    sv, rec = dictate_client(dictate_response())
    out = sv.dictate(silent_wav(2.0), language_code="en-IN")
    assert out == {"text": "So, hello Nani.", "transcript": "um so hello Nani", "language_code": "en-IN",
                   "degraded": None}
    assert rec.kwargs["model"] == "dictate-v1-2026-11-05"
    assert rec.kwargs["language_code"] == "en-IN"
    name, data, mime = rec.kwargs["file"]
    assert name.endswith(".wav") and mime == "audio/wav" and data[:4] == b"RIFF"


def test_dictate_maps_odia_and_degraded():
    sv, rec = dictate_client(dictate_response(language_code="or-IN", text="", degraded="llm_timeout"))
    out = sv.dictate(silent_wav(1.0), language_code="od-IN")
    assert rec.kwargs["language_code"] == "or-IN"
    assert out["language_code"] == "od-IN"
    assert out["text"] == "um so hello Nani"  # empty text falls back to the transcript
    assert out["degraded"] == "llm_timeout"


def test_dictate_checks_clip_before_calling():
    sv, rec = dictate_client(dictate_response())
    with pytest.raises(SarvamError) as e:
        sv.dictate(silent_wav(31.0))
    assert e.value.code == "bad_input" and rec.kwargs is None
    with pytest.raises(SarvamError):
        sv.dictate(b"")
    sv, rec = dictate_client(dictate_response())
    sv.dictate(silent_wav(1.0))
    assert "language_code" not in rec.kwargs


def test_dictate_errors_are_mapped():
    sv, _ = dictate_client(exc=ApiError(status_code=402, headers={}, body={}))
    with pytest.raises(SarvamError) as e:
        sv.dictate(silent_wav(1.0))
    assert e.value.code == "out_of_credit"


def test_fake_provider_has_prism_and_dictate():
    f = FakeSarvam()
    out = f.decide("Nani said her knee hurts", QUESTIONS)
    assert out["health"]["yes"] > 0.6 and out["health_who"]["choice"] == "u1"
    assert f.decide("all fine", {"health": {"type": "noul"}})["health"]["yes"] < 0.6
    assert f.dictate(silent_wav(1.0), "hi-IN")["text"]
    with pytest.raises(SarvamError):
        f.dictate(silent_wav(31.0))
