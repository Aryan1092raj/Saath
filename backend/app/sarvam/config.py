"""Model names, limits and env-driven settings for the Sarvam layer.

Each model is named once here so it is easy to see which Sarvam products are used.
"""

from __future__ import annotations

import os

STT_MODEL = "saaras:v4"                    # Saaras v4 speech to text
TRANSLATE_MODEL = "sarvam-translate:v1"    # Sarvam-Translate, needs an explicit source
CONTEXT_MODEL = "deepseekv4.1-flash-1214"  # DeepSeek V4.1 Flash on Sarvam: call turns, given the last few turns
CONTEXT_TIMEOUT_S = 3                      # then Sarvam 105B tries (its own rate limit), then Sarvam-Translate
COMPANION_TIMEOUT_S = 8                    # one try at a reply from Dost (app/companion.py)
LLM_MODEL = "sarvam-105b"                  # Sarvam 105B, call memory + next-call ideas
VISION_MODEL = "sarvam-vision-v1"          # Sarvam Vision via Document AI (client.doc_ai)
# Language Identification: client.text.identify_language
# Transliteration:         client.text.transliterate
# Instant Voice Cloning:   client.voice_cloning.create_voice / convert

DEFAULT_TTS_MODEL = "bulbul:v4-flash"
# Bulbul v4 Flash rejects requests without a speaker. If BULBUL_MODEL is changed,
# BULBUL_SPEAKER must name a speaker that model supports.
DEFAULT_TTS_SPEAKER = "aparna_hi_customer"
# Bulbul v4 Flash voices are built for one language each.
TTS_SPEAKERS = {
    "hi-IN": "roopa_hi_companion",
    "en-IN": "shalini_en_companion",
    "bn-IN": "roopa_bn_conversational",
    "mr-IN": "ishita_mr_conversational",
    "gu-IN": "pooja_gu_conversational",
    "pa-IN": "anand_pa_conversation",
    "te-IN": "sravani_te_companion",
    "ta-IN": "nila_ta_customer",
    "kn-IN": "sahana_kn_customer",
    "ml-IN": "anagha_ml_companion",
    "od-IN": "rashmita_or_companion",
}

STT_MAX_SECONDS = 30.0
TTS_MAX_CHARS = 2500
CLONE_TEXT_MAX_CHARS = 1000
LID_MAX_CHARS = 1000            # Language Identification input limit
TRANSLATE_MAX_CHARS = 2000      # sarvam-translate:v1 input limit per request
TRANSLIT_MAX_CHARS = 1000       # Transliteration input, kept under 1000 per request

# Document AI jobs run asynchronously; we poll until a terminal status.
DOC_TERMINAL = ("completed", "partially_completed", "failed", "rejected")
DOC_POLL_SECONDS = 2.0


def doc_timeout_s() -> float:
    try:
        return float(os.environ.get("SARVAM_DOC_TIMEOUT_S") or 90)
    except ValueError:
        return 90.0


def tts_model() -> str:
    return os.environ.get("BULBUL_MODEL") or DEFAULT_TTS_MODEL


def tts_speaker(language_code: str) -> str:
    return os.environ.get("BULBUL_SPEAKER") or TTS_SPEAKERS.get(language_code, DEFAULT_TTS_SPEAKER)


def tts_dictionary() -> str | None:
    """Id of a Bulbul pronunciation dictionary (``p_...``), or None for none."""
    return os.environ.get("BULBUL_DICT_ID", "").strip() or None


def fake_enabled() -> bool:
    return os.environ.get("SARVAM_FAKE", "").strip().lower() in ("1", "true", "yes")


# ---------- Sarvam Prism (Decisions API) and Sarvam Dictate ----------
# Checked against docs.sarvam.ai and sarvamai 0.1.52 (client.decisions.create,
# client.dictate.transcribe) in Dec 2026.
PRISM_MODEL = "sarvam-prism"               # Decisions API, POST /v2/systemone
PRISM_STATE_MAX_CHARS = 12000              # well under 32,768 tokens per question
DICTATE_MODEL = "dictate-v1-2026-11-05"    # Dictate clip API, POST /v2/dictate
DICTATE_MAX_SECONDS = 30.0                 # a Dictate clip is at most 30 s
DICTATE_MAX_BYTES = 10_000_000             # and at most 10,000,000 bytes
# Dictate names Odia "or-IN"; the rest of Saath uses "od-IN".
DICTATE_LANGUAGE_ALIASES = {"od-IN": "or-IN"}

# ---------- Mayura (styled translation, used for wishes) ----------
# Checked against docs.sarvam.ai and sarvamai 0.1.52 (client.text.translate takes mode).
MAYURA_MODEL = "mayura:v1"                 # 11 languages, every mode, 1,000 chars per request
MAYURA_MAX_CHARS = 1000
MAYURA_MODES = ("formal", "classic-colloquial", "modern-colloquial", "code-mixed")
