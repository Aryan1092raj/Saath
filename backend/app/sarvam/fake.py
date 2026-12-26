"""Deterministic offline provider for tests and local UI work (SARVAM_FAKE=1).

No network, no credit. Input checks match the real provider so tests catch
empty or too-long audio the same way.
"""

from __future__ import annotations

from . import config
from .audio import check_clip, silent_wav, truncate_at_sentence
from .errors import SarvamError


class FakeSarvam:
    is_fake = True

    def transcribe(self, wav: bytes, language_code: str | None = None, mode: str = "codemix",
                   keyterms: list[str] | None = None) -> dict:
        check_clip(wav, config.STT_MAX_SECONDS)
        code = language_code if language_code and language_code != "unknown" else "en-IN"
        return {"transcript": "[fake transcript]", "language_code": code}

    def detect_language(self, text: str) -> str:
        return "en-IN"

    def translate(self, text: str, source: str, target: str) -> str:
        if not text.strip():
            return ""
        if source == target:
            return text
        return f"[{target}] {text}"

    def translate_in_context(self, text: str, source: str, target: str, earlier: list[tuple[str, str]]) -> str:
        return self.translate(text, source, target)

    def companion_reply(self, messages: list[dict], tools: list[dict] | None = None) -> tuple[str, str | None]:
        from ..companion import GREETINGS  # a line in the right script for each language
        from ..config import LANGUAGES

        wanted = str(messages[-1]["content"]).rsplit("everyday spoken ", 1)[-1]
        return next(GREETINGS[code] for code, name in LANGUAGES.items() if wanted.startswith(name)), None

    def transliterate(self, text: str, source: str, target: str) -> str:
        if source == target:
            return text
        return f"[{target}] {text}"

    def tts(self, text: str, language_code: str, speaker: str | None = None) -> bytes:
        if not text.strip():
            raise SarvamError("bad_input", "Nothing to speak.")
        truncate_at_sentence(text, config.TTS_MAX_CHARS)
        return silent_wav()

    def create_voice(self, wav: bytes, name: str, language: str = "en-IN") -> str:
        if not wav:
            raise SarvamError("bad_input", "The reference audio is empty.")
        return "fake-voice-1"

    def delete_voice(self, voice_id: str) -> None:
        if not voice_id:
            raise SarvamError("bad_input", "No voice id given.")

    def detect_watermark(self, wav: bytes) -> dict:
        return {"verdict": "inconclusive", "analysed_seconds": 0.0}

    def speak_as(self, voice_id: str, text: str, language_code: str) -> bytes:
        if not voice_id:
            raise SarvamError("bad_input", "No voice id given.")
        if not text.strip():
            raise SarvamError("bad_input", "Nothing to speak.")
        return silent_wav()

    def chat_json(self, messages: list[dict], max_tokens: int = 800) -> dict:
        """Answers in the shape the prompt asks for (call memory, wish or month recap), so the
        offline app shows real-looking drafts instead of the fallback templates."""
        prompt = " ".join(str(m.get("content", "")) for m in messages if isinstance(m, dict))
        if '"wish"' in prompt:
            return {
                "wish": "Happy New Year! I loved our last call and I can't wait to talk again soon. "
                        "Take care of yourself and stay warm.",
                "card_line": "Happy New Year!",
            }
        if '"recap"' in prompt:
            return {
                "recap": "This month you stayed close to your family. You talked about the week and your "
                         "plans for the new year, and you shared a few warm moments along the way.",
            }
        return {
            "summary": "You caught up about the week and plans for the new year.",
            "follow_ups": ["Ask how the new year plans turned out."],
            "mood": "warm",
        }

    def parse_document(self, data: bytes, filename: str, mime: str, language: str | None = None) -> dict:
        if not data:
            raise SarvamError("bad_input", "The file is empty.")
        return {
            "text": "# Recipe\n\n2 cups rice, 1 cup dal. Soak for one hour.",
            "language": language or "en-IN",
            "pages": 1,
        }

    # ---------- Live mode: streaming speech to text ----------

    def open_stream(self, language_code: str | None = None, keyterms: list[str] | None = None):
        """A deterministic offline stream (see app/live_stream.py)."""
        from ..live_stream import FakeStreamSession

        return FakeStreamSession(language_code)

    # ---- Sarvam Prism and Sarvam Dictate (care check, voice letters) ----

    # Words that make the fake Prism say "yes", so the demo and the UI show care notes offline.
    _CARE_WORDS = {
        "health": ("pain", "hurt", "knee", "doctor", "fever", "medicine", "dard", "dawai", "sick", "ill"),
        "low_mood": ("lonely", "alone", "sad", "miss you", "akela", "udaas", "low"),
        "follow_up": ("promise", "will send", "will visit", "call back", "next week", "visit", "send money"),
        "risk": ("chest pain", "hits me", "overdose"),
        "safety": ("fell", "fall", "emergency", "ambulance", "unsafe", "bleeding"),
    }

    def decide(self, state: str, questions: dict[str, dict]) -> dict[str, dict]:
        text = (state or "").lower()
        out: dict[str, dict] = {}
        for qid, q in questions.items():
            if q.get("type") == "noul":
                words = self._CARE_WORDS.get(qid, ())
                out[qid] = {"type": "noul", "yes": 0.86 if any(w in text for w in words) else 0.07}
            elif q.get("type") == "choice":
                keys = list((q.get("criteria") or {}).keys())
                if keys:
                    out[qid] = {"type": "choice", "choice": keys[0],
                                "probabilities": {k: (0.8 if i == 0 else 0.2 / max(1, len(keys) - 1))
                                                  for i, k in enumerate(keys)}}
        return out

    def dictate(self, wav: bytes, language_code: str | None = None, vocabulary: list[str] | None = None) -> dict:
        check_clip(wav, config.DICTATE_MAX_SECONDS)
        return {
            "text": "[fake letter text]",
            "transcript": "[fake letter text]",
            "language_code": language_code or "en-IN",
            "degraded": None,
        }

    # ---- Mayura (styled translation for wishes) ----

    def translate_styled(self, text: str, source: str, target: str, mode: str = "classic-colloquial") -> str:
        if not text.strip():
            return ""
        if source == target:
            return text
        if mode not in config.MAYURA_MODES:
            raise SarvamError("bad_input", f"Unknown translation mode: {mode}")
        return f"[{target}:{mode}] {text}"
