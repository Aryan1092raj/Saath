import importlib.util
import sqlite3
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "latency.py"


def test_latency_table_skips_stages_that_did_not_run():
    spec = importlib.util.spec_from_file_location("latency", SCRIPT)
    latency = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(latency)
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE turns (stt_ms, translate_ms, tts_ms)")
    conn.executemany("INSERT INTO turns VALUES (?, ?, 0)", [(100, 0), (200, 50), (300, 0)])
    out = latency.table(conn)
    assert "| Speech to text | 3 | 200 | 300 |" in out
    assert "| Translation | 1 | 50 | 50 |" in out
    assert "| Speech | 0 | none | none |" in out
