#!/usr/bin/env python3
"""
Unified CLI entry point for the Yomiori Motion Analyzer sidecar.
Dispatches to webtoon (analyze_chapter) or manga (analyze_manga) analyzer.
"""

from __future__ import annotations

import argparse
import sys

import analyze_chapter
import analyze_manga


def configure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def main() -> int:
    configure_utf8_stdio()
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument(
        "--mode",
        choices=("webtoon", "manga"),
        default="webtoon",
        help="Analyzer mode: webtoon (manhwa) or manga",
    )
    known, remaining = parser.parse_known_args()
    sys.argv = [sys.argv[0], *remaining]
    if known.mode == "manga":
        return analyze_manga.main()
    return analyze_chapter.main()


if __name__ == "__main__":
    raise SystemExit(main())
