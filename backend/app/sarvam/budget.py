"""Token budgets for model prompts, and splitting long text for the per-request limits.

Sarvam does not ship a tokenizer we can call offline, so tokens are estimated on the
safe side: Latin text at about 3.5 chars a token, and every other char (Devanagari,
Tamil, Bengali, ...) as a whole token. Real counts are lower, so a prompt that fits
here fits upstream.
"""

from __future__ import annotations

import math
import re
import unicodedata

from .audio import safe_cut, truncate_at_sentence

CUT_MARKER = "[...earlier part of the call cut...]"

# Sarvam 105B has a 128K context; we stay far below it to keep cost and latency bounded.
PROMPT_MAX_TOKENS = 24000      # whole request (all messages) after the per-feature trims
OUTPUT_MAX_TOKENS = 2048       # the documented max_tokens default; never ask for more
OUTPUT_MIN_TOKENS = 64


def estimate_tokens(text: str | None) -> int:
    """A conservative token count: ASCII at 3.5 chars a token, anything else 1 char a token."""
    if not text:
        return 0
    ascii_chars = sum(1 for ch in text if ord(ch) < 128)
    return math.ceil(ascii_chars / 3.5) + (len(text) - ascii_chars)


def messages_tokens(messages: list[dict]) -> int:
    """Estimated tokens of a chat request, with a few per message for the role wrapper."""
    total = 0
    for m in messages:
        if isinstance(m, dict):
            total += 4 + estimate_tokens(str(m.get("content") or ""))
    return total


def cap_max_tokens(value: int | None, default: int = 800) -> int:
    """max_tokens kept between OUTPUT_MIN_TOKENS and OUTPUT_MAX_TOKENS."""
    try:
        n = int(value) if value is not None else default
    except (TypeError, ValueError):
        n = default
    return max(OUTPUT_MIN_TOKENS, min(OUTPUT_MAX_TOKENS, n))


def _cut_head(entry: str, max_chars: int) -> str:
    """The end of one long entry, at most ``max_chars``, never starting inside a letter cluster."""
    if len(entry) <= max_chars:
        return entry
    start = len(entry) - max_chars
    while 0 < start < len(entry) and (unicodedata.category(entry[start]) in ("Mn", "Mc", "Me")
                                      or entry[start] in ("\u200c", "\u200d")
                                      or unicodedata.combining(entry[start - 1]) == 9):
        start += 1
    return entry[start:]


def _cut_tail(entry: str, max_chars: int) -> str:
    if len(entry) <= max_chars:
        return entry
    return entry[:safe_cut(entry, max_chars)]


def fit_entries(entries: list[str], *, max_chars: int | None = None, max_tokens: int | None = None,
                head: int = 2, marker: str = CUT_MARKER) -> str:
    """Join entries (one per turn) with newlines so the result fits both limits.

    When everything fits, the entries come back joined and unchanged. Otherwise the first
    ``head`` entries (how the call started, at most a fifth of the budget) and the newest
    entries that fit are kept, with ``marker`` on its own line where the middle was cut.
    A newest entry that alone is too long keeps its end.
    """
    entries = [str(e) for e in entries]
    joined = "\n".join(entries)
    max_chars = max_chars if max_chars is not None else len(joined)
    max_tokens = max_tokens if max_tokens is not None else estimate_tokens(joined)
    if len(joined) <= max_chars and estimate_tokens(joined) <= max_tokens:
        return joined

    sep_chars, sep_tokens = len(marker) + 1, estimate_tokens(marker) + 1
    budget_chars, budget_tokens = max_chars - sep_chars, max_tokens - sep_tokens
    if budget_chars <= 0 or budget_tokens <= 0:
        return _cut_tail(marker, max_chars)

    kept_head: list[str] = []
    head_chars = head_tokens = 0
    for entry in entries[:max(0, head)]:
        c, t = len(entry) + 1, estimate_tokens(entry) + 1
        if head_chars + c > budget_chars // 5 or head_tokens + t > budget_tokens // 5:
            break
        kept_head.append(entry)
        head_chars += c
        head_tokens += t

    rest = entries[len(kept_head):]
    left_chars, left_tokens = budget_chars - head_chars, budget_tokens - head_tokens
    tail: list[str] = []
    for entry in reversed(rest):
        c, t = len(entry) + (1 if tail else 0), estimate_tokens(entry) + 1
        if c > left_chars or t > left_tokens:
            if not tail:  # the newest entry alone is too long: keep its end
                room = left_chars
                piece = _cut_head(entry, room)
                while piece and estimate_tokens(piece) > left_tokens:
                    room = max(0, room - max(1, room // 10))
                    piece = _cut_head(entry, room)
                if piece:
                    tail.append(piece)
            break
        tail.append(entry)
        left_chars -= c
        left_tokens -= t
    tail.reverse()
    return "\n".join([*kept_head, marker, *tail])


def fit_text(text: str, *, max_chars: int | None = None, max_tokens: int | None = None) -> str:
    """One block of text cut at a sentence end so it fits both limits (keeps the start)."""
    text = (text or "").strip()
    if max_chars is not None and len(text) > max_chars:
        text = truncate_at_sentence(text, max_chars)
    if max_tokens is not None:
        while text and estimate_tokens(text) > max_tokens:
            text = truncate_at_sentence(text, max(1, int(len(text) * 0.85)))
    return text


def fit_messages(messages: list[dict], max_tokens: int = PROMPT_MAX_TOKENS) -> list[dict]:
    """A last guard before the request goes out: if the messages are still over budget,
    the longest message is cut from its middle until the request fits. Feature code
    trims first, so this only fires for prompts built without a budget."""
    if messages_tokens(messages) <= max_tokens:
        return messages
    out = [dict(m) if isinstance(m, dict) else m for m in messages]
    for _ in range(20):
        over = messages_tokens(out) - max_tokens
        if over <= 0:
            break
        i = max(range(len(out)), key=lambda k: len(str(out[k].get("content") or "")) if isinstance(out[k], dict) else -1)
        content = str(out[i].get("content") or "")
        keep_tokens = max(0, estimate_tokens(content) - over - 16)
        lines = content.split("\n")
        out[i]["content"] = fit_entries(lines, max_tokens=keep_tokens, head=max(1, len(lines) // 10))
    return out


_PARA = re.compile(r"\n{2,}")


def split_text(text: str, limit: int) -> list[str]:
    """Pieces of at most ``limit`` chars, cut at paragraph, sentence or word ends, never
    inside a letter cluster. Joining them with a space or newline gives the text back."""
    text = (text or "").strip()
    if not text:
        return []
    if len(text) <= limit:
        return [text]
    pieces: list[str] = []
    mergeable = False  # the last piece ends a whole paragraph
    for para in _PARA.split(text):
        para = para.strip()
        split = False
        while len(para) > limit:
            head = truncate_at_sentence(para, limit) or para[:safe_cut(para, limit)] or para[:limit]
            pieces.append(head)
            para = para[len(head):].strip()
            split = True
        if not para:
            mergeable = False
            continue
        if mergeable and not split and len(pieces[-1]) + 2 + len(para) <= limit:
            pieces[-1] = f"{pieces[-1]}\n\n{para}"
        else:
            pieces.append(para)
        mergeable = True
    return pieces
