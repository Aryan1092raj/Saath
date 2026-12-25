"""One question looked up on the web, for Ask Saath and for Nila (AI).

Groq runs the browser search and writes the answer. It is sent the question only: never a name
list, a transcript or an account. What comes back is untrusted text, cleaned like any model output.
"""

from __future__ import annotations

import logging
import os
import re

import httpx

from .sarvam import guard

log = logging.getLogger("saath.websearch")

URL = "https://api.groq.com/openai/v1/chat/completions"
MODELS = ("openai/gpt-oss-120b", "openai/gpt-oss-20b")  # the free limits are counted per model
TIMEOUT_S = 12.0
QUESTION_MAX_CHARS = 200
ANSWER_MAX_CHARS = 600

PROMPT = (
    "Search the web and answer the question from what you find, for a family in India. Use the language of the "
    "question, in one to three short plain sentences, with no links, markdown, lists or citations. Give the date of "
    "anything that changes. If the results do not answer it, say so. Never give medical, legal or money advice."
)

_CITATION = re.compile(r"【[^】]*】")
_PRIVATE = re.compile(r"\S+@\S+|\d(?:[\s-]?\d){7,}")  # an email address, or a phone, card or Aadhaar number

transport: httpx.MockTransport | None = None  # tests replace the network here


def enabled() -> bool:
    return bool(os.getenv("GROQ_API_KEY", "").strip()) and os.getenv("SARVAM_FAKE", "").strip() not in ("1", "true")


async def look_up(question: str) -> str | None:
    """A short answer, or None when the search did not work."""
    question = " ".join(_PRIVATE.sub(" ", guard.neutralize(question)).split())[:QUESTION_MAX_CHARS]
    if not question or not enabled():
        return None
    body = {
        "messages": [{"role": "system", "content": PROMPT}, {"role": "user", "content": question}],
        "tools": [{"type": "browser_search"}], "tool_choice": "required",
        "reasoning_effort": "low", "max_completion_tokens": 2048,
    }
    headers = {"Authorization": f"Bearer {os.environ['GROQ_API_KEY'].strip()}"}
    async with httpx.AsyncClient(timeout=TIMEOUT_S, transport=transport) as http:
        for model in MODELS:
            try:
                res = await http.post(URL, json={"model": model, **body}, headers=headers)
                res.raise_for_status()
                found = _CITATION.sub("", res.json()["choices"][0]["message"].get("content") or "")
                if found := guard.clean_model_text(found).replace("**", "").strip():
                    return found[:ANSWER_MAX_CHARS]
                log.warning("web search: %s gave an empty answer", model)
            except httpx.HTTPStatusError as exc:
                log.warning("web search: %s answered %d", model, exc.response.status_code)
            except httpx.TimeoutException:
                log.warning("web search: %s took too long", model)
                return None  # someone is waiting on a call
            except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, AttributeError) as exc:
                log.warning("web search: %s failed (%s)", model, type(exc).__name__)
    return None
