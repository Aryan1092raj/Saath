"""The offline model the evals use by default.

It answers only from what is inside the prompt's tags, like a model that restates what
it was given. So in fake mode an eval checks the plumbing: the facts of the call reach
the prompt inside the right tags, survive the token budget, and come back through
output validation. The real provider (``--real``) checks the model itself.
"""

from __future__ import annotations

import re

from app.care import EVIDENCE_WORDS
from app.sarvam import FakeSarvam


def inside(text: str, tag: str) -> str:
    m = re.search(rf"<{tag}>\n(.*?)\n</{tag}>", text, re.DOTALL)
    return m.group(1) if m else ""


def _said(block: str) -> list[str]:
    """What each line of a tagged block says, without the speaker or bullet prefix."""
    out = []
    for line in block.splitlines():
        line = line.strip()
        if not line or line.startswith(("[...", "- [...")):
            continue
        out.append(line.split(": ", 1)[-1])
    return out


class ExtractiveFake(FakeSarvam):
    def chat_json(self, messages: list[dict], max_tokens: int = 800) -> dict:
        text = "\n".join(str(m.get("content", "")) for m in messages if isinstance(m, dict))
        if '"wish"' in text:
            label = (re.search(r"sending an? (.+?) wish to", text) or [None, "warm"])[1]
            name = (re.search(r"wish to (.+?), a family member", text) or [None, "you"])[1]
            note = inside(text, "note").strip()
            wish = f"Happy {label}, {name}! {note + ' ' if note else ''}I miss you and I will call you soon."
            return {"wish": wish, "card_line": f"Happy {label}"}
        if '"recap"' in text:
            said = " ".join(_said(inside(text, "items")))
            return {"recap": f"This month you shared a lot with your family. {said}"[:1000]}
        said = " ".join(_said(inside(text, "transcript")))
        return {"summary": (said or "A short call.")[:900], "follow_ups": ["How did it go?"], "mood": "warm"}

    def decide(self, state: str, questions: dict[str, dict]) -> dict[str, dict]:
        convo = inside(state, "conversation").lower()
        out: dict[str, dict] = {}
        for qid, q in questions.items():
            if q.get("type") == "noul":
                words = EVIDENCE_WORDS.get(qid, ())
                hit = any(re.search(rf"(?<!\w){re.escape(w)}", convo) for w in words)
                out[qid] = {"type": "noul", "yes": 0.9 if hit else 0.05}
            else:
                keys = list((q.get("criteria") or {}).keys())
                if keys:
                    out[qid] = {"type": "choice", "choice": keys[0], "probabilities": {}}
        return out
