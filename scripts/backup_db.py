"""Back up the Saath SQLite database while the app is running.

    python scripts/backup_db.py                          # SAATH_DB_PATH -> ./backups
    python scripts/backup_db.py --out /backups --keep 14
    python scripts/backup_db.py --with-audio             # also tar the audio folder

Uses SQLite's online backup API, so the copy is consistent even mid-write (WAL included).
Files are named saath-YYYYmmddTHHMMSSZ.db; only the newest --keep are kept (default 14,
or SAATH_BACKUP_KEEP). Audio files are plain files, so --with-audio packs SAATH_AUDIO_DIR
into a matching saath-...-audio.tar.gz. Standard library only; prints the paths it wrote.
Restore with scripts/restore_db.py.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
import tarfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PREFIX = "saath-"


def default_db() -> Path:
    return Path(os.environ.get("SAATH_DB_PATH") or ROOT / "backend" / "saath.db")


def default_audio() -> Path:
    return Path(os.environ.get("SAATH_AUDIO_DIR") or ROOT / "backend" / "audio")


def stamp(now: datetime | None = None) -> str:
    return (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")


def backup(db: Path, out_dir: Path, now: datetime | None = None) -> Path:
    """Copy ``db`` into ``out_dir`` with the online backup API and return the new file."""
    if not db.is_file():
        raise FileNotFoundError(f"no database at {db}")
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / f"{PREFIX}{stamp(now)}.db"
    partial = target.with_suffix(".db.partial")
    src = sqlite3.connect(db, timeout=30)
    try:
        dst = sqlite3.connect(partial)
        try:
            src.backup(dst)
            ok = dst.execute("PRAGMA integrity_check").fetchone()[0]
        finally:
            dst.close()
    finally:
        src.close()
    if ok != "ok":
        partial.unlink(missing_ok=True)
        raise RuntimeError(f"backup failed its integrity check: {ok}")
    partial.replace(target)  # never leave a half-written file under the final name
    return target


def backup_audio(audio_dir: Path, db_backup: Path) -> Path | None:
    if not audio_dir.is_dir():
        return None
    target = db_backup.with_name(db_backup.stem + "-audio.tar.gz")
    with tarfile.open(target, "w:gz") as tar:
        tar.add(audio_dir, arcname="audio")
    return target


def prune(out_dir: Path, keep: int) -> list[Path]:
    """Delete all but the newest ``keep`` database backups (and their audio archives)."""
    dbs = sorted(out_dir.glob(f"{PREFIX}*.db"))
    removed = []
    for old in dbs[: max(0, len(dbs) - keep)]:
        for path in (old, old.with_name(old.stem + "-audio.tar.gz")):
            if path.exists():
                path.unlink()
                removed.append(path)
    return removed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Back up the Saath database (safe while running).")
    parser.add_argument("--db", type=Path, default=default_db(), help="database file (default: SAATH_DB_PATH)")
    parser.add_argument("--out", type=Path, default=Path(os.environ.get("SAATH_BACKUP_DIR") or "backups"),
                        help="backup folder (default: SAATH_BACKUP_DIR or ./backups)")
    parser.add_argument("--keep", type=int, default=int(os.environ.get("SAATH_BACKUP_KEEP") or 14),
                        help="how many backups to keep (default: 14)")
    parser.add_argument("--with-audio", action="store_true", help="also archive the audio folder")
    parser.add_argument("--audio-dir", type=Path, default=default_audio(), help="default: SAATH_AUDIO_DIR")
    args = parser.parse_args(argv)
    try:
        path = backup(args.db, args.out)
    except (FileNotFoundError, RuntimeError, sqlite3.Error) as exc:
        print(f"backup failed: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {path}")
    if args.with_audio:
        audio = backup_audio(args.audio_dir, path)
        print(f"wrote {audio}" if audio else f"no audio folder at {args.audio_dir}, skipped")
    for old in prune(args.out, max(1, args.keep)):
        print(f"removed {old}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
