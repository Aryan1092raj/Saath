"""Show which Saath settings are set before (or right after) a deploy.

    python scripts/check_env.py                 # reads the process environment
    python scripts/check_env.py --env-file .env # also reads a .env file (process env wins)

Secret values are never printed, only "set" or "missing". Exits 1 when SARVAM_API_KEY
is missing, so it can gate a deploy script. The container entrypoint runs it at start,
so the same table shows up in the host's logs.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

# name, secret, default, what it does
VARS: list[tuple[str, bool, str, str]] = [
    ("SARVAM_API_KEY", True, "", "Sarvam key (required)"),
    ("GOOGLE_CLIENT_ID", False, "", "Google sign-in; empty hides the button"),
    ("GEMINI_API_KEY", True, "", "assistant: optional Gemini key, used when Sarvam can't answer"),
    ("GROQ_API_KEY", True, "", "assistant: optional Groq key, used when Sarvam and Gemini can't"),
    ("GEMINI_MODEL", False, "gemini-3.8-flash", "assistant backup model at Google"),
    ("GROQ_MODEL", False, "openai/gpt-oss-120b", "assistant backup model at Groq"),
    ("SAATH_TURN_URL", False, "", "TURN server for video; empty: direct connections only"),
    ("SAATH_TURN_USERNAME", False, "", "TURN user name"),
    ("SAATH_TURN_PASSWORD", True, "", "TURN password"),
    ("SARVAM_FAKE", False, "off", "offline fake provider; never on in production"),
    ("SAATH_SEED_DEMO", False, "off", "seed the demo family when the database is empty"),
    ("SAATH_DB_PATH", False, "backend/saath.db", "SQLite file"),
    ("SAATH_AUDIO_DIR", False, "backend/audio", "generated audio"),
    ("BULBUL_MODEL", False, "bulbul:v4-flash", "fallback TTS model"),
    ("BULBUL_SPEAKER", False, "a voice per language", "one TTS speaker for every language"),
    ("BULBUL_DICT_ID", False, "", "pronunciation dictionary for the fallback voice; empty: none"),
    ("SAATH_CARE_THRESHOLD", False, "0.6", "care note probability (0.3-0.95)"),
    ("SAATH_STT_AUTODETECT", False, "off", "let Saaras detect the spoken language"),
    ("SARVAM_TIMEOUT_S", False, "60", "Sarvam request timeout (s)"),
    ("SARVAM_DOC_TIMEOUT_S", False, "90", "Document AI wait limit (s)"),
    ("SAATH_LIVE_MAX_S", False, "600", "hard cap on one live session (s)"),
    ("SAATH_LIVE_IDLE_S", False, "60", "live stream closes after this much silence (s)"),
    ("SAATH_LIVE_MIN_UTTERANCE_S", False, "0.4", "shorter live finals are dropped (s)"),
    ("SAATH_LIVE_SILENCE_MS", False, "800", "pause that ends a live utterance (ms)"),
    ("SAATH_LIVE_STREAM_TYPE", False, "fast", "Saaras realtime stream type"),
    ("PORT", False, "8000", "listen port; set by Render, Railway and Fly"),
    ("SAATH_SECRET", True, "", "signs media links; empty: kept in .saath_secret"),
    ("SAATH_DAILY_CALL_CAP", False, "off", "max real Sarvam calls per UTC day (0 = off)"),
    ("SAATH_LOG_FORMAT", False, "text", "log lines: text or json"),
    ("SAATH_METRICS_TOKEN", True, "", "turns on GET /api/metrics (X-Metrics-Token)"),
    ("SENTRY_DSN", True, "", "optional error tracking; needs sentry_sdk installed"),
    ("SAATH_VERSION", False, "", "version shown by /api/health"),
]

NUMERIC = {
    "SAATH_CARE_THRESHOLD", "SARVAM_TIMEOUT_S", "SARVAM_DOC_TIMEOUT_S", "SAATH_LIVE_MAX_S",
    "SAATH_LIVE_IDLE_S", "SAATH_LIVE_MIN_UTTERANCE_S", "SAATH_LIVE_SILENCE_MS", "PORT",
    "SAATH_DAILY_CALL_CAP",
}
TRUTHY = ("1", "true", "yes")


def read_env_file(path: Path) -> dict[str, str]:
    """Plain KEY=VALUE lines; comments and blank lines skipped, surrounding quotes removed."""
    out: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip().removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        out[key] = value
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Check Saath environment variables.")
    parser.add_argument("--env-file", type=Path, help="also read this .env file")
    args = parser.parse_args()

    env: dict[str, str] = {}
    if args.env_file:
        if not args.env_file.is_file():
            print(f"no such file: {args.env_file}", file=sys.stderr)
            return 2
        env.update(read_env_file(args.env_file))
    env.update({k: v for k, v in os.environ.items() if k in {name for name, *_ in VARS}})

    warnings: list[str] = []
    width = max(len(name) for name, *_ in VARS)
    print(f"{'variable':<{width}}  {'state':<8}  value / default")
    for name, secret, default, about in VARS:
        value = (env.get(name) or "").strip()
        if not value:
            shown = f"(default: {default})" if default else "(empty)"
            state = "missing" if name == "SARVAM_API_KEY" else "default"
        elif secret:
            shown, state = "(hidden)", "set"
        else:
            shown, state = value, "set"
            if name in NUMERIC:
                try:
                    float(value)
                except ValueError:
                    warnings.append(f"{name}={value!r} is not a number; the app falls back to {default}")
        print(f"{name:<{width}}  {state:<8}  {shown}   # {about}")

    if (env.get("SARVAM_FAKE") or "").strip().lower() in TRUTHY:
        warnings.append("SARVAM_FAKE is on: every Sarvam call is faked. Turn it off for the real demo.")
    key = (env.get("SARVAM_API_KEY") or "").strip()
    if key and key != key.strip("'\" "):
        warnings.append("SARVAM_API_KEY has quotes or spaces around it; paste the bare key.")

    log_format = (env.get("SAATH_LOG_FORMAT") or "").strip().lower()
    if log_format and log_format not in ("text", "json"):
        warnings.append(f"SAATH_LOG_FORMAT={log_format!r} is not text or json; the app uses text")

    for w in warnings:
        print(f"warning: {w}")
    if not key:
        print("error: SARVAM_API_KEY is missing; real calls will fail.", file=sys.stderr)
        return 1
    print("ok: SARVAM_API_KEY is set")
    return 0


if __name__ == "__main__":
    sys.exit(main())
