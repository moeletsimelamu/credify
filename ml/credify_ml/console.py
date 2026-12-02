"""Console output for the command-line entry points."""

from __future__ import annotations

import io
import sys


def utf8_output() -> None:
    """Write UTF-8 whatever the platform's default.

    The reports contain characters such as "−" and "≤". On Windows, Python writes piped or
    redirected output in the ANSI code page (cp1252), which cannot encode them, so a command
    that had already written its files would still end with a UnicodeEncodeError.
    """
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8", errors="replace")
