from __future__ import annotations

import io
import sys

import pytest

from credify_ml.console import utf8_output


def test_reports_print_on_a_cp1252_console(monkeypatch: pytest.MonkeyPatch) -> None:
    raw = io.BytesIO()
    stream = io.TextIOWrapper(raw, encoding="cp1252")
    monkeypatch.setattr(sys, "stdout", stream)
    utf8_output()
    print("threshold ≤ 0.13, contribution −0.31")
    stream.flush()
    assert raw.getvalue().decode("utf-8").startswith("threshold ≤ 0.13, contribution −0.31")
