"""Run the evals and print a pass/fail table.

    python -m evals.run                          # offline model, no network, no credit
    python -m evals.run --only care              # cases whose id or feature contains "care"
    python -m evals.run --real --yes-spend-credits   # the real Sarvam API (spends credit)

Exit code 0 when every check passed, 1 when any failed, 2 for a refused or bad command.
"""

from __future__ import annotations

import argparse
import sys

from .cases import CASES, Case


class Recording:
    """Passes every call through and keeps the last chat prompt as one string."""

    def __init__(self, provider):
        self._provider = provider
        self.last_chat: str | None = None

    def chat_json(self, messages, max_tokens=800):
        self.last_chat = "\n".join(str(m.get("content", "")) for m in messages if isinstance(m, dict))
        return self._provider.chat_json(messages, max_tokens=max_tokens)

    def __getattr__(self, name):
        return getattr(self._provider, name)


def make_provider(real: bool):
    if real:
        from app.sarvam import RealSarvam

        return RealSarvam()
    from .fake import ExtractiveFake

    return ExtractiveFake()


def run_case(case: Case, provider, real: bool) -> list[tuple[str, str, str]]:
    """Rows of (check, result, note). A case that raises fails every check."""
    try:
        out = case.run(Recording(provider))
    except Exception as exc:  # report, keep going with the other cases
        note = f"{type(exc).__name__}: {str(getattr(exc, 'message', exc))[:80]}"
        return [(c.name, "FAIL", note) for c in case.checks]
    rows = []
    for c in case.checks:
        if c.real_only and not real:
            rows.append((c.name, "skip", "real model only"))
            continue
        try:
            ok = bool(c.test(out))
        except Exception as exc:
            rows.append((c.name, "FAIL", f"{type(exc).__name__} in check"))
            continue
        rows.append((c.name, "PASS" if ok else "FAIL", ""))
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m evals.run", description=__doc__.split("\n\n")[0])
    parser.add_argument("--real", action="store_true", help="use the real Sarvam API (spends credit)")
    parser.add_argument("--yes-spend-credits", action="store_true", help="required with --real")
    parser.add_argument("--only", default="", help="run cases whose id or feature contains this")
    args = parser.parse_args(argv)
    if args.real and not args.yes_spend_credits:
        print("--real calls the Sarvam API and spends credit; add --yes-spend-credits to go ahead.", file=sys.stderr)
        return 2

    cases = [c for c in CASES if args.only in c.id or args.only in c.feature]
    if not cases:
        print(f"No case matches {args.only!r}.", file=sys.stderr)
        return 2
    provider = make_provider(args.real)

    table: list[tuple[str, str, str, str]] = []
    for case in cases:
        for check, result, note in run_case(case, provider, args.real):
            table.append((case.id, check, result, note))

    w_case = max(len(r[0]) for r in table)
    w_check = max(len(r[1]) for r in table)
    mode = "real Sarvam API" if args.real else "offline model"
    print(f"Saath evals ({mode})\n")
    print(f"{'case'.ljust(w_case)}  {'check'.ljust(w_check)}  result")
    print(f"{'-' * w_case}  {'-' * w_check}  ------")
    for case_id, check, result, note in table:
        line = f"{case_id.ljust(w_case)}  {check.ljust(w_check)}  {result}"
        print(f"{line}  ({note})" if note else line)
    passed = sum(1 for r in table if r[2] == "PASS")
    failed = sum(1 for r in table if r[2] == "FAIL")
    skipped = sum(1 for r in table if r[2] == "skip")
    print(f"\n{passed} passed, {failed} failed, {skipped} skipped")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
