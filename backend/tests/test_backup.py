"""scripts/backup_db.py and scripts/restore_db.py: back up a live database, wipe it, restore it."""

from __future__ import annotations

import importlib.util
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.db import Database

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


backup_db = load("backup_db")
restore_db = load("restore_db")


def wipe(path: Path) -> None:
    for p in (path, path.with_name(path.name + "-wal"), path.with_name(path.name + "-shm")):
        p.unlink(missing_ok=True)


@pytest.fixture
def live_db(tmp_path) -> Database:
    db = Database(tmp_path / "data" / "saath.db")
    db.init()  # WAL mode, like the running app
    db.create_user("Asha", "hi-IN")
    db.create_user("Ravi", "ta-IN")
    return db


def names(db: Database) -> list[str]:
    with db.tx() as c:
        return [r["name"] for r in c.execute("SELECT name FROM users ORDER BY id")]


def test_backup_wipe_restore_brings_the_data_back(live_db, tmp_path):
    keep_open = sqlite3.connect(live_db.path)  # the app still has it open
    try:
        out = backup_db.backup(live_db.path, tmp_path / "backups")
    finally:
        keep_open.close()
    assert out.name.startswith("saath-") and out.suffix == ".db"
    wipe(live_db.path)
    assert not live_db.path.exists()
    assert restore_db.restore(out, live_db.path) is None
    assert names(live_db) == ["Asha", "Ravi"]
    live_db.init()  # the app starts cleanly on the restored file
    assert names(live_db) == ["Asha", "Ravi"]


def test_restore_refuses_to_overwrite_without_force_and_keeps_the_old_db(live_db, tmp_path):
    out = backup_db.backup(live_db.path, tmp_path / "backups")
    live_db.create_user("Zed", "en-IN")  # written after the backup
    with pytest.raises(restore_db.RestoreError, match="--force"):
        restore_db.restore(out, live_db.path)
    assert names(live_db) == ["Asha", "Ravi", "Zed"]
    kept = restore_db.restore(out, live_db.path, force=True)
    assert names(live_db) == ["Asha", "Ravi"]
    assert kept and kept.exists()
    assert names(Database(kept)) == ["Asha", "Ravi", "Zed"]


def test_restore_rejects_a_corrupt_backup(live_db, tmp_path):
    bad = tmp_path / "saath-bad.db"
    bad.write_bytes(b"SQLite format 3\x00" + b"\xff" * 4000)
    with pytest.raises(restore_db.RestoreError, match="integrity"):
        restore_db.restore(bad, live_db.path, force=True)
    assert names(live_db) == ["Asha", "Ravi"]  # untouched


def test_prune_keeps_the_newest(live_db, tmp_path):
    out_dir = tmp_path / "backups"
    start = datetime(2026, 12, 25, tzinfo=timezone.utc)
    made = [backup_db.backup(live_db.path, out_dir, now=start + timedelta(hours=i)) for i in range(5)]
    removed = backup_db.prune(out_dir, keep=2)
    assert sorted(removed) == made[:3]
    assert sorted(out_dir.glob("saath-*.db")) == made[3:]


def test_audio_round_trip(live_db, tmp_path):
    audio = tmp_path / "data" / "audio"
    audio.mkdir()
    (audio / "turn-1.wav").write_bytes(b"RIFF1")
    db_backup = backup_db.backup(live_db.path, tmp_path / "backups")
    archive = backup_db.backup_audio(audio, db_backup)
    (audio / "turn-1.wav").unlink()
    (audio / "turn-2.wav").write_bytes(b"RIFF2")
    kept = restore_db.restore_audio(archive, audio)
    assert (audio / "turn-1.wav").read_bytes() == b"RIFF1"
    assert not (audio / "turn-2.wav").exists()
    assert (kept / "turn-2.wav").exists()


def test_cli(live_db, tmp_path, capsys):
    out_dir = tmp_path / "backups"
    assert backup_db.main(["--db", str(live_db.path), "--out", str(out_dir), "--keep", "3"]) == 0
    made = next(out_dir.glob("saath-*.db"))
    assert restore_db.main([str(made), "--db", str(live_db.path)]) == 1  # exists, no --force
    assert "--force" in capsys.readouterr().err
    assert restore_db.main([str(made), "--db", str(live_db.path), "--force"]) == 0
