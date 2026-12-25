"""Print how long each stage of a spoken turn took, from the times Saath stores per turn.

    python scripts/latency.py --db backend/saath.db

Reads times only, never transcripts. A stage that did not run (same language, or no
speech made) is stored as 0 and left out. Demo and SARVAM_FAKE=1 turns count too, so
use a database with real calls. Standard library only.
"""

from __future__ import annotations

import argparse
import math
import sqlite3
from pathlib import Path

STAGES = (("Speech to text", "stt_ms"), ("Translation", "translate_ms"), ("Speech", "tts_ms"))


def percentile(values: list[int], p: float) -> int:
    """Nearest rank."""
    return sorted(values)[max(0, math.ceil(p * len(values)) - 1)]


def table(conn: sqlite3.Connection) -> str:
    lines = ["| Stage | Turns | Median (ms) | 95th percentile (ms) |", "|---|---|---|---|"]
    for label, column in STAGES:
        values = [row[0] for row in conn.execute(f"SELECT {column} FROM turns WHERE {column} > 0")]
        numbers = f"{percentile(values, 0.5)} | {percentile(values, 0.95)}" if values else "none | none"
        lines.append(f"| {label} | {len(values)} | {numbers} |")
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--db", type=Path, required=True)
    path = parser.parse_args().db.resolve()
    print(table(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)))
