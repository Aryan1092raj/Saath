"""A fake Sarvam provider with the same interface as app.sarvam's provider."""

from __future__ import annotations

import io
import wave


class FakeSarvamError(Exception):
    def __init__(self, code: str, message: str = "", status: int | None = None):
        super().__init__(message or code)
        self.code = code
        self.message = message or code
        self.status = status


def make_wav(seconds: float, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))
    return buf.getvalue()


class FakeProvider:
    def __init__(self):
        self.calls: list[tuple] = []
        self.fail: dict[str, Exception] = {}  # method name -> exception to raise
        self.transcript = "namaste, kaise ho?"
        self.detected_language = "hi-IN"
        self.chat_response: object = {
            "summary": "Asha and Ravi talked about the weekend.",
            "follow_ups": ["How was the wedding?", "Did the rain stop?", "What are you cooking?"],
            "mood": "happy",
        }
        self.companion_text = "சரி, நான் கேட்கிறேன். இன்று என்ன சாப்பிட்டீர்கள்?"
        self.companion_query = None
        self.document_text = "# Dal recipe\n\n**2 cups** rice, 1 cup dal.\n\n| Item | Qty |\n|---|---|\n| Salt | 1 tsp |"

    def _record(self, method, *args, **kwargs):
        self.calls.append((method, args, kwargs))
        if method in self.fail:
            raise self.fail[method]

    def transcribe(self, wav, language_code=None, mode="codemix", keyterms=None):
        self._record("transcribe", wav, language_code=language_code, mode=mode, keyterms=keyterms)
        return {"transcript": self.transcript, "language_code": self.detected_language}

    def detect_language(self, text):
        self._record("detect_language", text)
        return self.detected_language

    def translate(self, text, source, target):
        self._record("translate", text, source, target)
        return f"[{target}] {text}"

    def translate_in_context(self, text, source, target, earlier):
        if not earlier:  # a first turn: tests script and fail it through translate()
            return self.translate(text, source, target)
        self._record("translate_in_context", text, source, target, earlier)
        return f"[{target}] {text}"

    def companion_reply(self, messages, tools=None):
        self._record("companion_reply", messages, tools)
        return self.companion_text, self.companion_query if tools else None

    def transliterate(self, text, source, target):
        self._record("transliterate", text, source, target)
        return text

    def tts(self, text, language_code, speaker=None):
        self._record("tts", text, language_code, speaker=speaker)
        return make_wav(1.0)

    def create_voice(self, wav, name, language="en-IN"):
        self._record("create_voice", wav, name=name, language=language)
        return "voice-123"

    def delete_voice(self, voice_id):
        self._record("delete_voice", voice_id)

    def detect_watermark(self, wav):
        self._record("detect_watermark", wav)
        return {"verdict": "watermarked", "analysed_seconds": 6.0}

    def speak_as(self, voice_id, text, language_code):
        self._record("speak_as", voice_id, text, language_code)
        return make_wav(1.0)

    def chat_json(self, messages, max_tokens=800):
        self._record("chat_json", messages, max_tokens=max_tokens)
        return self.chat_response

    def parse_document(self, data, filename, mime, language=None):
        self._record("parse_document", data, filename, mime, language=language)
        return {"text": self.document_text, "language": language, "pages": 1}

    def names(self) -> list[str]:
        return [c[0] for c in self.calls]
