"""Cost ablation for call translation: the same call through different models, context sizes and settings.

    cd backend && python -m evals.cost --yes-spend-credits

Uses the real Sarvam API (needs SARVAM_API_KEY; about a rupee or two). Every setting translates the
same turns with the same prompt the app uses, and is charged from the token usage Sarvam returns. A
judge outside the test (GPT-OSS 120B on Groq, needs GROQ_API_KEY) scores all versions of a turn side
by side, in a random order and without names. Results go to evals/cost_results.json.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import statistics
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
from sarvamai import SarvamAI
from sarvamai.errors import TooManyRequestsError

from app.config import LANGUAGES
from app.sarvam import config, guard
from app.sarvam.real import CONTEXT_PROMPT, in_script_of

OUT = Path(__file__).with_name("cost_results.json")
PRICED_ON = "2026-12-25"
# ₹ per 1M tokens (input, cached input, output). Reasoning tokens are billed as output.
# https://docs.sarvam.ai/api-reference-docs/pricing
TOKENS = {
    "deepseekv4.1-flash-1214": (14, 0.25, 55),
    "glm5.3-flash": (13.5, 2.5, 45),
    "gemma4": (35, 10, 90),
    "sarvam-105b": (10, 0.25, 25),
}
TRANSLATE_CHAR = 2.0 / 1000  # Sarvam-Translate, ₹ per character

# (name, model, reasoning_effort, earlier turns sent). The first is what the app does.
SETTINGS = [
    ("DeepSeek V4.1 Flash, 3 turns, no reasoning", "deepseekv4.1-flash-1214", "none", 3),
    ("DeepSeek V4.1 Flash, 3 turns, default reasoning", "deepseekv4.1-flash-1214", None, 3),
    ("DeepSeek V4.1 Flash, no context", "deepseekv4.1-flash-1214", "none", 0),
    ("DeepSeek V4.1 Flash, whole call as context", "deepseekv4.1-flash-1214", "none", 99),
    ("Gemma 4, 3 turns, no reasoning", "gemma4", "none", 3),
    ("GLM 5.3 Flash, 3 turns, low reasoning", "glm5.3-flash", "low", 3),
    ("Sarvam 105B, 3 turns, no reasoning", "sarvam-105b", "none", 3),
]
BASELINE = "Sarvam-Translate, one line at a time"

# Two made-up calls. Pronouns, "it" and words with two meanings need the turns before them.
CALLS = {
    "Asha and Paati": [
        ("en-IN", "ta-IN", "Hi Grandma, did you take the blue tablet after breakfast?"),
        ("ta-IN", "en-IN", "ஆமாம் கண்ணா, சாப்பிட்டேன். ஆனா தலை கொஞ்சம் சுத்துது."),
        ("en-IN", "ta-IN", "Then please don't take it again tonight until you call Doctor Kumar."),
        ("ta-IN", "en-IN", "சரி, நாளைக்கு காலையில பத்து மணிக்கு அவரைப் பார்க்கப் போறேன்."),
        ("en-IN", "ta-IN", "Good. Will Ravi uncle drive you there?"),
        ("ta-IN", "en-IN", "இல்லை, அவன் ஊர்ல இல்லை. பக்கத்து வீட்டு மீனா கூட்டிட்டுப் போவா."),
        ("en-IN", "ta-IN", "That's kind of her. Tell her I said thank you."),
        ("ta-IN", "en-IN", "சொல்றேன். நீ எப்போ வருவ? உனக்குப் பிடிச்ச சாம்பார் செஞ்சு வைக்கிறேன்."),
        ("en-IN", "ta-IN", "I booked the train for the 13th of January, so I'll be home for Pongal."),
        ("ta-IN", "en-IN", "ரொம்ப சந்தோஷம்! உன் தம்பியும் வருவானா?"),
        ("en-IN", "ta-IN", "He has an exam on the 16th, but he'll come the day after."),
        ("ta-IN", "en-IN", "அவன் நல்லா படிக்கட்டும். நான் அவனுக்காக வேண்டிக்கிறேன்."),
    ],
    "Kabir and Dida": [
        ("hi-IN", "bn-IN", "दीदा, प्रणाम! घर में सब ठीक है ना?"),
        ("bn-IN", "hi-IN", "সব ঠিক আছে বাবা। শুধু কলের জল দুদিন ধরে আসছে না।"),
        ("hi-IN", "bn-IN", "अरे, तो प्लंबर को बुलाया क्या?"),
        ("bn-IN", "hi-IN", "ডেকেছিলাম, ও বলল কাল বিকেল চারটেয় আসবে।"),
        ("hi-IN", "bn-IN", "उसे पाँच सौ रुपये से ज़्यादा मत देना।"),
        ("bn-IN", "hi-IN", "আচ্ছা। তোর নতুন চাকরি কেমন চলছে?"),
        ("hi-IN", "bn-IN", "काम तो अच्छा है, पर मैनेजर थोड़ी सख़्त हैं। वो रोज़ देर तक रोकती हैं।"),
        ("bn-IN", "hi-IN", "শরীরের যত্ন নিস। রাতে ঠিক করে খাস তো?"),
        ("hi-IN", "bn-IN", "हाँ दीदा, अब मैं ख़ुद खाना बनाता हूँ। कल खिचड़ी बनाई थी।"),
        ("bn-IN", "hi-IN", "বাহ! ওতে একটু ঘি দিস, ভালো লাগবে।"),
        ("hi-IN", "bn-IN", "अगली बार वैसे ही बनाऊँगा। माँ को मत बताना कि मैंने उसे जला दिया था।"),
        ("bn-IN", "hi-IN", "হা হা, বলব না। রবিবার আবার ফোন করিস।"),
    ],
}

JUDGE = (
    "You grade translations of lines from a family phone call. You get the earlier lines of the call, one line to "
    "translate, and several numbered translations of it. Score each from 1 to 5: 5 means every fact, name, number, "
    "person and tone is right and it sounds like everyday speech; 4 means a small slip in style; 3 means understandable "
    "but stiff or slightly off; 2 means a wrong fact, person or meaning; 1 means unusable. The same text gets the same "
    'score. Answer with JSON only: {"scores": [n, n, ...]} in the order given.'
)


def turns():
    for call, lines in CALLS.items():
        for i, (source, target, text) in enumerate(lines):
            yield call, i, source, target, text


def messages(source: str, target: str, text: str, earlier: list[tuple[str, str, str, str]]) -> list[dict]:
    """The prompt translate_in_context sends, for any number of earlier turns."""
    pairs = "\n".join(f"{LANGUAGES[s]}: {said}\n{LANGUAGES[t]}: {out}" for s, t, said, out in earlier)
    return [
        {"role": "system", "content": CONTEXT_PROMPT.format(dst=LANGUAGES[target])},
        {"role": "user", "content": f"{guard.wrap('earlier', pairs)}\n\nTranslate from {LANGUAGES[source]} to "
                                    f"{LANGUAGES[target]}:\n{guard.wrap('line', text)}"},
    ]


def timed(fn):
    """The answer and how long it took. Waiting out a rate limit is not part of the time."""
    for wait in (5, 10, 20, 30, None):
        start = time.perf_counter()
        try:
            return fn(), time.perf_counter() - start
        except TooManyRequestsError:
            if wait is None:
                raise
            time.sleep(wait)


def baseline(client, row) -> dict:
    _, _, source, target, text = row
    res, s = timed(lambda: client.text.translate(
        input=text, source_language_code=source, target_language_code=target, model=config.TRANSLATE_MODEL))
    return {"text": res.translated_text, "cost": len(text) * TRANSLATE_CHAR, "s": s, "ok": True}


def translate(client, setting, row, first: dict) -> dict:
    _, model, effort, context = setting
    call, i, source, target, text = row
    earlier = [(s, t, said, first[call, j]["text"])
               for j, (s, t, said) in enumerate(CALLS[call][:i]) if j >= i - context]
    extra = {"reasoning_effort": effort} if effort else {}
    res, s = timed(lambda: client.chat.completions_v2(
        model=model, messages=messages(source, target, text, earlier), max_tokens=2000, temperature=0, **extra))
    use, choice = res.usage, res.choices[0]
    cached = getattr(use.prompt_tokens_details, "cached_tokens", 0) or 0
    into, hit, out = TOKENS[model]
    said = guard.clean_model_text(choice.message.content or "")
    return {
        "text": said, "s": s, "in": use.prompt_tokens, "cached": cached, "out": use.completion_tokens,
        "cost": ((use.prompt_tokens - cached) * into + cached * hit + use.completion_tokens * out) / 1_000_000,
        # The app drops an answer that is cut off or in the wrong script, and pays for another call.
        "ok": choice.finish_reason == "stop" and bool(said) and in_script_of(said, target),
    }


def judge(http: httpx.Client, row, versions: dict[str, str]) -> dict[str, int]:
    call, i, source, target, text = row
    names = list(versions)
    random.Random(f"{call}{i}").shuffle(names)
    earlier = "\n".join(said for _, _, said in CALLS[call][:i])
    prompt = (f"Earlier lines:\n{earlier or '(none)'}\n\nLine in {LANGUAGES[source]}:\n{text}\n\n"
              f"Translations into {LANGUAGES[target]}:\n" + "\n".join(f"{n}. {versions[k]}" for n, k in enumerate(names, 1)))
    for attempt in range(6):
        res = http.post("https://api.groq.com/openai/v1/chat/completions", json={
            "model": "openai/gpt-oss-120b", "temperature": 0, "response_format": {"type": "json_object"},
            "messages": [{"role": "system", "content": JUDGE}, {"role": "user", "content": prompt}]})
        if res.status_code == 429:
            time.sleep(min(float(res.headers.get("retry-after", 5)), 20))
            continue
        res.raise_for_status()
        scores = json.loads(res.json()["choices"][0]["message"]["content"])["scores"]
        if len(scores) == len(names):
            return dict(zip(names, map(int, scores)))
    raise RuntimeError("the judge gave no usable answer")


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m evals.cost", description=__doc__.split("\n\n")[0])
    parser.add_argument("--yes-spend-credits", action="store_true", help="required: this calls the real API")
    if not parser.parse_args().yes_spend_credits:
        parser.error("this spends Sarvam credit; add --yes-spend-credits")
    client = SarvamAI(api_subscription_key=os.environ["SARVAM_API_KEY"], timeout=60)
    rows = list(turns())
    with ThreadPoolExecutor(3) as pool:
        first = {r[:2]: got for r, got in zip(rows, pool.map(lambda r: baseline(client, r), rows))}
        runs = {BASELINE: first}
        for setting in SETTINGS:
            made = pool.map(lambda r, s=setting: translate(client, s, r, first), rows)
            runs[setting[0]] = {r[:2]: got for r, got in zip(rows, made)}
            print("done:", setting[0], flush=True)
    with httpx.Client(timeout=60, headers={"Authorization": f"Bearer {os.environ['GROQ_API_KEY']}"}) as http:
        graded = [judge(http, r, {name: run[r[:2]]["text"] or "(empty)" for name, run in runs.items()}) for r in rows]
    table = []
    for name, run in runs.items():
        got = [run[r[:2]] for r in rows]
        scores = [g[name] for g in graded]
        table.append({
            "setting": name, "turns": len(got),
            "rupees_per_1000_turns": round(1000 * statistics.mean(g["cost"] for g in got), 2),
            "median_s": round(statistics.median(g["s"] for g in got), 2),
            "usable": sum(g["ok"] for g in got),
            "score": round(statistics.mean(scores), 2), "scored_2_or_less": sum(s <= 2 for s in scores),
            "tokens_in": round(statistics.mean(g.get("in", 0) for g in got)),
            "tokens_cached": round(statistics.mean(g.get("cached", 0) for g in got)),
            "tokens_out": round(statistics.mean(g.get("out", 0) for g in got)),
        })
    table.sort(key=lambda r: r["rupees_per_1000_turns"])
    OUT.write_text(json.dumps({
        "prices_read_on": PRICED_ON, "results": table,
        "turns": [{"call": r[0], "turn": r[1], "to": r[3], "said": r[4],
                   "versions": {n: {"text": run[r[:2]]["text"], "score": g[n]} for n, run in runs.items()}}
                  for r, g in zip(rows, graded)],
    }, ensure_ascii=False, indent=1) + "\n")
    print(f"{'setting':50} ₹/1000 turns  median s  usable  score  <=2  in/cached/out")
    for r in table:
        print(f"{r['setting']:50} {r['rupees_per_1000_turns']:12} {r['median_s']:9} {r['usable']:4}/{r['turns']} {r['score']:6} "
              f"{r['scored_2_or_less']:4}  {r['tokens_in']}/{r['tokens_cached']}/{r['tokens_out']}")


if __name__ == "__main__":
    main()
