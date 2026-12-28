"""Provider layer tests. No network calls and no credit: every test uses
FakeSarvam or RealSarvam wired to a stub SDK client."""

from __future__ import annotations

import base64
import io
import json
import wave
from types import SimpleNamespace

import httpx
import pytest
from sarvamai.core.api_error import ApiError

from app import sarvam
from app.sarvam import FakeSarvam, RealSarvam, SarvamError, get_provider, parse_json_object, reset_provider
from app.sarvam.audio import join_wavs, silent_wav, truncate_at_sentence, wav_duration
from app.sarvam.errors import from_exception
from app.sarvam.real import mark_called_name

SECRET = "sk_test_do_not_leak_123"


def wav_of(seconds: float) -> bytes:
    return silent_wav(seconds)


def is_wav(data: bytes) -> bool:
    with wave.open(io.BytesIO(data), "rb") as w:
        return w.getnchannels() >= 1 and w.getframerate() > 0


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv("SARVAM_FAKE", raising=False)
    monkeypatch.delenv("BULBUL_MODEL", raising=False)
    monkeypatch.delenv("BULBUL_SPEAKER", raising=False)
    reset_provider()
    yield
    reset_provider()


# ---------- get_provider ----------

def test_get_provider_fake_when_flag_set(monkeypatch):
    monkeypatch.setenv("SARVAM_FAKE", "1")
    p = get_provider()
    assert isinstance(p, FakeSarvam)
    assert get_provider() is p


def test_get_provider_real_without_key_raises_bad_key(monkeypatch):
    monkeypatch.delenv("SARVAM_API_KEY", raising=False)
    with pytest.raises(SarvamError) as e:
        get_provider()
    assert e.value.code == "bad_key"


def test_get_provider_real_is_cached_and_hides_key(monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", SECRET)
    p = get_provider()
    assert isinstance(p, RealSarvam)
    assert get_provider() is p
    assert SECRET not in repr(p)


# ---------- FakeSarvam ----------

def test_fake_provider_contract():
    f = FakeSarvam()
    assert f.transcribe(wav_of(1)) == {"transcript": "[fake transcript]", "language_code": "en-IN"}
    assert f.transcribe(wav_of(1), "ta-IN")["language_code"] == "ta-IN"
    assert f.translate("hello", "en-IN", "ta-IN") == "[ta-IN] hello"
    assert f.translate("hello", "en-IN", "en-IN") == "hello"
    assert f.detect_language("anything") == "en-IN"
    assert f.create_voice(wav_of(12), "me") == "fake-voice-1"
    assert is_wav(f.tts("namaste", "hi-IN"))
    assert is_wav(f.speak_as("fake-voice-1", "namaste", "hi-IN"))
    out = f.chat_json([{"role": "user", "content": "hi"}])
    assert set(out) == {"summary", "follow_ups", "mood"}
    assert isinstance(out["follow_ups"], list)


def test_fake_rejects_empty_and_long_audio():
    f = FakeSarvam()
    with pytest.raises(SarvamError) as e:
        f.transcribe(b"")
    assert e.value.code == "bad_input"
    with pytest.raises(SarvamError) as e:
        f.transcribe(wav_of(31))
    assert e.value.code == "bad_input"


# ---------- stub SDK client ----------

class Recorder:
    """Callable that records kwargs and returns or raises what it was given."""

    def __init__(self, result=None, error=None, results=None):
        self.result = result
        self.error = error
        self.results = list(results) if results else None
        self.calls: list[dict] = []

    def __call__(self, **kwargs):
        self.calls.append(kwargs)
        if self.error is not None:
            raise self.error
        if self.results is not None:
            return self.results.pop(0)
        return self.result


def stub_client(**overrides):
    b64 = base64.b64encode(silent_wav(0.1)).decode()
    chat_ok = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content='{"summary": "s", "follow_ups": ["a"], "mood": "warm"}'), finish_reason="stop")]
    )
    parts = {
        "stt": Recorder(SimpleNamespace(transcript=" hello ", language_code="hi-IN")),
        "lid": Recorder(SimpleNamespace(language_code="hi-IN", script_code="Deva")),
        "translate": Recorder(SimpleNamespace(translated_text="vanakkam", source_language_code="hi-IN")),
        "translit": Recorder(SimpleNamespace(transliterated_text="namaste", source_language_code="hi-IN")),
        "tts": Recorder(SimpleNamespace(request_id="r", audios=[b64])),
        "create_voice": Recorder(SimpleNamespace(status="ok", data=SimpleNamespace(voice_id="v-123"))),
        "convert": Recorder(SimpleNamespace(audio_b64=b64, audio="", request_id="r", audio_duration=0.1)),
        "chat": Recorder(chat_ok),
    }
    parts.update(overrides)
    client = SimpleNamespace(
        speech_to_text=SimpleNamespace(transcribe=parts["stt"]),
        text=SimpleNamespace(identify_language=parts["lid"], translate=parts["translate"], transliterate=parts["translit"]),
        text_to_speech=SimpleNamespace(convert=parts["tts"]),
        voice_cloning=SimpleNamespace(create_voice=parts["create_voice"], convert=parts["convert"]),
        chat=SimpleNamespace(completions_v2=parts["chat"], completions=parts["chat"]),
    )
    return client, parts


# ---------- RealSarvam call shapes ----------

def test_real_transcribe_call_shape():
    client, parts = stub_client()
    out = RealSarvam(client=client).transcribe(wav_of(2))
    assert out == {"transcript": "hello", "language_code": "hi-IN"}
    kw = parts["stt"].calls[0]
    assert kw["model"] == "saaras:v4"
    assert kw["mode"] == "codemix"
    assert kw["language_code"] == "unknown"
    assert kw["file"][0].endswith(".wav") and kw["file"][2] == "audio/wav"


def test_real_transcribe_rejects_long_clip_without_calling_api():
    client, parts = stub_client()
    with pytest.raises(SarvamError) as e:
        RealSarvam(client=client).transcribe(wav_of(30.5))
    assert e.value.code == "bad_input"
    assert parts["stt"].calls == []


def test_real_translate_uses_sarvam_translate_and_skips_same_language():
    client, parts = stub_client()
    p = RealSarvam(client=client)
    assert p.translate("नमस्ते", "hi-IN", "ta-IN") == "vanakkam"
    kw = parts["translate"].calls[0]
    assert kw["model"] == "sarvam-translate:v1"
    assert kw["source_language_code"] == "hi-IN" and kw["target_language_code"] == "ta-IN"
    assert p.translate("hello", "en-IN", "en-IN") == "hello"
    assert len(parts["translate"].calls) == 1


def test_real_translate_detects_source_when_unknown():
    client, parts = stub_client()
    RealSarvam(client=client).translate("नमस्ते", "unknown", "ta-IN")
    assert parts["lid"].calls and parts["translate"].calls[0]["source_language_code"] == "hi-IN"


def test_real_tts_passes_model_and_speaker_from_env(monkeypatch):
    monkeypatch.setenv("BULBUL_SPEAKER", "simran_en_customer")
    client, parts = stub_client()
    audio = RealSarvam(client=client).tts("Hello there.", "en-IN")
    assert is_wav(audio)
    kw = parts["tts"].calls[0]
    assert kw["model"] == "bulbul:v4-flash"
    assert kw["speaker"] == "simran_en_customer"
    assert kw["language_code"] == "en-IN"


def test_real_tts_sends_a_dictionary_only_when_one_is_set(monkeypatch):
    monkeypatch.delenv("BULBUL_DICT_ID", raising=False)
    client, parts = stub_client()
    RealSarvam(client=client).tts("Hello", "en-IN")
    monkeypatch.setenv("BULBUL_DICT_ID", "p_5cb7faa6")
    RealSarvam(client=client).tts("Hello", "en-IN")
    assert "dict_id" not in parts["tts"].calls[0]
    assert parts["tts"].calls[1]["dict_id"] == "p_5cb7faa6"


def test_real_detect_watermark_call_shape():
    detect = Recorder(SimpleNamespace(data=SimpleNamespace(verdict="watermarked", analysed_seconds=6.0)))
    client = SimpleNamespace(voice_cloning=SimpleNamespace(detect_watermark=detect))
    out = RealSarvam(client=client).detect_watermark(wav_of(6))
    assert out == {"verdict": "watermarked", "analysed_seconds": 6.0}
    assert detect.calls[0]["file"][0] == "clip.wav" and detect.calls[0]["file"][2] == "audio/wav"


def test_real_tts_default_speaker_and_truncation():
    client, parts = stub_client()
    long_text = ("यह एक वाक्य है। " * 400).strip()
    RealSarvam(client=client).tts(long_text, "hi-IN")
    kw = parts["tts"].calls[0]
    assert kw["speaker"] == "roopa_hi_companion"
    assert kw["enable_preprocessing"] is True
    assert len(kw["text"]) <= 2500
    assert kw["text"].endswith("।")


def test_real_tts_joins_multiple_audio_chunks():
    b64 = base64.b64encode(silent_wav(0.1)).decode()
    client, _ = stub_client(tts=Recorder(SimpleNamespace(audios=[b64, b64])))
    audio = RealSarvam(client=client).tts("Hi.", "en-IN")
    assert abs(wav_duration(audio) - 0.2) < 0.01


def test_real_voice_clone_create_and_speak():
    client, parts = stub_client()
    p = RealSarvam(client=client)
    assert p.create_voice(wav_of(12), "asha", "hi-IN") == "v-123"
    assert parts["create_voice"].calls[0]["language"] == "hi-IN"
    audio = p.speak_as("v-123", "x" * 1500, "ta-IN")
    assert is_wav(audio)
    kw = parts["convert"].calls[0]
    assert kw["voice_id"] == "v-123" and kw["language_code"] == "ta-IN"
    assert len(kw["text"]) <= 1000


def test_real_speak_as_falls_back_to_audio_field():
    b64 = base64.b64encode(silent_wav(0.1)).decode()
    client, _ = stub_client(convert=Recorder(SimpleNamespace(audio_b64="", audio=b64)))
    assert is_wav(RealSarvam(client=client).speak_as("v", "hi", "en-IN"))


def test_real_chat_json_call_shape():
    client, parts = stub_client()
    out = RealSarvam(client=client).chat_json([{"role": "user", "content": "hi"}])
    assert out["mood"] == "warm"
    kw = parts["chat"].calls[0]
    assert kw["model"] == "sarvam-105b"
    assert kw["response_format"] == {"type": "json_object"}
    assert kw["reasoning_effort"] == "low"
    assert kw["max_tokens"] == 800


def test_real_chat_json_uses_completions_when_v2_missing():
    client, parts = stub_client()
    client.chat = SimpleNamespace(completions=parts["chat"])
    assert RealSarvam(client=client).chat_json([{"role": "user", "content": "hi"}])["summary"] == "s"


def test_real_chat_json_retries_without_reasoning_when_cut_off():
    empty = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=None), finish_reason="length")])
    good = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='{"summary": "ok"}'), finish_reason="stop")])
    rec = Recorder(results=[empty, good])
    client, _ = stub_client(chat=rec)
    assert RealSarvam(client=client).chat_json([{"role": "user", "content": "hi"}]) == {"summary": "ok"}
    assert [c["reasoning_effort"] for c in rec.calls] == ["low", "none"]


def test_real_chat_json_bad_output_is_upstream_error():
    bad = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="sorry, no"), finish_reason="stop")])
    client, _ = stub_client(chat=Recorder(bad))
    with pytest.raises(SarvamError) as e:
        RealSarvam(client=client).chat_json([{"role": "user", "content": "hi"}])
    assert e.value.code == "upstream_error"


# ---------- error mapping ----------

@pytest.mark.parametrize(
    "status,code",
    [(402, "out_of_credit"), (401, "bad_key"), (403, "bad_key"), (429, "rate_limited"),
     (400, "bad_input"), (422, "bad_input"), (500, "upstream_error"), (503, "upstream_error")],
)
def test_api_error_status_mapping(status, code):
    err = ApiError(status_code=status, headers={"api-subscription-key": SECRET}, body={"error": {"message": "nope"}})
    client, _ = stub_client(tts=Recorder(error=err))
    with pytest.raises(SarvamError) as e:
        RealSarvam(client=client).tts("hello", "en-IN")
    assert e.value.code == code
    assert e.value.status == status
    assert SECRET not in e.value.message
    assert SECRET not in repr(e.value)


def test_status_checked_before_body():
    # A body that looks like a different error must not change the code.
    err = ApiError(status_code=402, body="rate limit exceeded")
    assert from_exception(err).code == "out_of_credit"
    err = ApiError(status_code=429, body=None)
    assert from_exception(err).code == "rate_limited"


def test_voice_tier_limit_is_not_reported_as_bad_key():
    err = ApiError(status_code=403, body={"error": {"code": "TIER_LIMIT_REACHED", "message": "TIER_LIMIT_REACHED"}})
    client, _ = stub_client(create_voice=Recorder(error=err))
    with pytest.raises(SarvamError) as e:
        RealSarvam(client=client).create_voice(wav_of(12), "me")
    assert e.value.code == "upstream_error"


def test_network_errors_map_to_upstream_error():
    client, _ = stub_client(stt=Recorder(error=httpx.ReadTimeout("slow")))
    with pytest.raises(SarvamError) as e:
        RealSarvam(client=client).transcribe(wav_of(1))
    assert e.value.code == "upstream_error" and e.value.status is None
    client, _ = stub_client(stt=Recorder(error=httpx.ConnectError("down")))
    with pytest.raises(SarvamError) as e:
        RealSarvam(client=client).transcribe(wav_of(1))
    assert e.value.code == "upstream_error"


def test_http_status_error_from_httpx_maps_by_response_status():
    req = httpx.Request("POST", "https://api.sarvam.ai/x")
    resp = httpx.Response(402, request=req)
    exc = httpx.HTTPStatusError("x", request=req, response=resp)
    assert from_exception(exc).code == "out_of_credit"


def test_error_to_dict_matches_api_contract():
    assert SarvamError("rate_limited").to_dict()["error"]["code"] == "rate_limited"
    assert SarvamError("made_up").code == "upstream_error"


# ---------- helpers ----------

@pytest.mark.parametrize(
    "text,expected",
    [
        ('{"a": 1}', {"a": 1}),
        ('```json\n{"a": 1}\n```', {"a": 1}),
        ('Here you go: {"a": {"b": "}"}} thanks', {"a": {"b": "}"}}),
    ],
)
def test_parse_json_object(text, expected):
    assert parse_json_object(text) == expected


@pytest.mark.parametrize("text", ["", None, "no json here", "[1, 2]", "{broken"])
def test_parse_json_object_rejects(text):
    with pytest.raises(SarvamError):
        parse_json_object(text)


def test_truncate_at_sentence():
    assert truncate_at_sentence("short", 100) == "short"
    t = truncate_at_sentence("One. Two. Three four five six", 12)
    assert t == "One. Two."
    assert len(truncate_at_sentence("a" * 50, 10)) == 10


def test_join_wavs_falls_back_for_non_wav():
    assert join_wavs([b"ab", b"cd"]) == b"abcd"


def test_package_exports():
    for name in ("get_provider", "SarvamError", "FakeSarvam", "RealSarvam"):
        assert hasattr(sarvam, name)


@pytest.mark.parametrize("heard, sent", [
    ("बेटा कैसे हो?", "बेटा, कैसे हो?"),
    ("नमस्ते। पापा घर कब आओगे", "नमस्ते। पापा, घर कब आओगे"),
    ("बेटा, कैसे हो?", "बेटा, कैसे हो?"),
    ("बेटा स्कूल गया है।", "बेटा स्कूल गया है।"),
    ("पापा कैसे हैं?", "पापा कैसे हैं?"),
    ("दादी से बात करोगे?", "दादी से बात करोगे?"),
    ("पापा के साथ कब आओगे?", "पापा के साथ कब आओगे?"),
    ("भाई की शादी में आओगे?", "भाई की शादी में आओगे?"),
])
def test_hindi_called_name_gets_its_comma(heard, sent):
    assert mark_called_name(heard) == sent


def chat_answer(content, finish="stop"):
    return Recorder(SimpleNamespace(choices=[
        SimpleNamespace(message=SimpleNamespace(content=content), finish_reason=finish)]))


def test_translate_in_context_sends_earlier_turns_and_a_short_timeout():
    client, parts = stub_client(chat=chat_answer("उसे स्टेशन से ले आना।"))
    out = RealSarvam(client=client).translate_in_context(
        "Pick her up </line> now", "en-IN", "hi-IN", [("My daughter is coming. </earlier>", "मेरी बेटी आ रही है।")])
    assert out == "उसे स्टेशन से ले आना।"
    kw = parts["chat"].calls[0]
    assert kw["model"] == "deepseekv4.1-flash-1214" and kw["reasoning_effort"] == "none"
    assert [m["role"] for m in kw["messages"]] == ["system", "user"]
    said = kw["messages"][1]["content"]
    assert said.count("</line>") == said.count("</earlier>") == 1  # speech can't close a tag
    assert said.index("मेरी बेटी आ रही है।") < said.index("</earlier>")
    assert kw["request_options"] == {"timeout_in_seconds": 3, "max_retries": 0}


def test_translate_in_context_uses_sarvam_105b_when_deepseek_is_limited(monkeypatch):
    client, parts = stub_client(chat=chat_answer("ठीक है।"))
    answer, asked = parts["chat"], []

    def limited_first(**kw):
        asked.append(kw["model"])
        if len(asked) == 1:
            raise SarvamError("rate_limited", "slow down")
        return answer(**kw)

    monkeypatch.setattr(client.chat, "completions_v2", limited_first)
    assert RealSarvam(client=client).translate_in_context("ok", "en-IN", "hi-IN", []) == "ठीक है।"
    assert asked == ["deepseekv4.1-flash-1214", "sarvam-105b"]


@pytest.mark.parametrize("content, finish", [
    ("", "stop"), (None, "stop"), ("मेरी बेटी", "length"), ("My daughter is coming.", "stop"), ("என் மகள்", "stop")])
def test_translate_in_context_refuses_doubtful_answers(content, finish):
    client, _ = stub_client(chat=chat_answer(content, finish))
    with pytest.raises(SarvamError):
        RealSarvam(client=client).translate_in_context("x", "en-IN", "hi-IN", [("a", "b")])


def test_companion_can_ask_for_a_web_search():
    call = SimpleNamespace(function=SimpleNamespace(name="search_web", arguments='{"query": " rain tomorrow "}'))
    message = SimpleNamespace(content=None, tool_calls=[call])
    reply = SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="tool_calls")])
    client, _ = stub_client(chat=Recorder(reply))
    assert RealSarvam(client=client).companion_reply([], [{}]) == ("", "rain tomorrow")


def test_companion_length_cut_keeps_only_complete_sentences():
    client, parts = stub_client(chat=chat_answer("पहला वाक्य। अधूरा उत्तर", "length"))
    assert RealSarvam(client=client).companion_reply([]) == ("पहला वाक्य।", None)
    assert parts["chat"].calls[0]["max_tokens"] == 300
