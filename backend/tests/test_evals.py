"""The eval harness runs offline in CI: the plumbing (tags, budgets, validation) must pass."""

from __future__ import annotations

import pytest

from evals import run as evals_run
from evals.cases import CASES


def test_evals_pass_on_the_offline_model(capsys):
    assert evals_run.main([]) == 0
    out = capsys.readouterr().out
    assert "offline model" in out and " 0 failed" in out
    for case in CASES:
        assert case.id in out


def test_real_mode_needs_the_spend_flag(monkeypatch, capsys):
    def boom(real):
        raise AssertionError("no provider may be made without --yes-spend-credits")

    monkeypatch.setattr(evals_run, "make_provider", boom)
    assert evals_run.main(["--real"]) == 2
    assert "--yes-spend-credits" in capsys.readouterr().err


def test_a_failing_check_fails_the_run(monkeypatch, capsys):
    from evals.cases import Case, Check

    monkeypatch.setattr(evals_run, "CASES", [Case("broken", "x", lambda p: {"a": 1}, [Check("never", lambda o: False)]),
                                             Case("raises", "x", lambda p: 1 / 0, [Check("ok", lambda o: True)])])
    assert evals_run.main([]) == 1
    out = capsys.readouterr().out
    assert "ZeroDivisionError" in out and "2 failed" in out


@pytest.mark.parametrize("only", ["care", "memory-patna"])
def test_only_filters_cases(only, capsys):
    assert evals_run.main(["--only", only]) == 0
    out = capsys.readouterr().out
    assert all(only in line.split()[0] for line in out.splitlines()[4:-2] if line.strip())
