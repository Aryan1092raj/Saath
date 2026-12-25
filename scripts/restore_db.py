"""Restore the Saath SQLite database from a backup made by scripts/backup_db.py.

    python scripts/restore_db.py backups/saath-20261225T020000Z.db --db data/saath.db
    python scripts/restore_db.py BACKUP --force          # replace an existing database
    python scripts/restore_db.py BACKUP --force --audio backups/saath-...-audio.tar.gz

Stop the app first. Steps: the backup must pass PRAGMA integrity_check; an existing
database is only replaced with --force, and is first copied to <db>.replaced-<time>;
the backup is then written into place with SQLite's backup API (stale -wal/-shm files
cannot mix with it) and checked again. --audio unpacks an audio archive into
SAATH_AUDIO_DIR, keeping the old folder as <dir>.replaced-<time>. Standard library only.
"""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import sys
import tarfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class RestoreError(Exception):
    pass


def integrity(path: Path) -> str:
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            return str(conn.execute("PRAGMA integrity_check").fetchone()[0])
        finally:
            conn.close()
    except sqlite3.DatabaseError as exc:
        return f"not a readable SQLite database ({exc})"


def _copy_db(src_path: Path, dst_path: Path) -> None:
    src = sqlite3.connect(src_path)
    try:
        dst = sqlite3.connect(dst_path)
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()


def restore(backup: Path, db: Path, force: bool = False, now: datetime | None = None) -> Path | None:
    """Put ``backup`` in place of ``db``. Returns where the replaced database was kept, if any."""
    if not backup.is_file():
        raise RestoreError(f"no backup at {backup}")
    check = integrity(backup)
    if check != "ok":
        raise RestoreError(f"backup failed its integrity check: {check}")
    kept = None
    if db.exists():
        if not force:
            raise RestoreError(f"{db} already exists; stop the app and pass --force to replace it")
        stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
        kept = db.with_name(f"{db.name}.replaced-{stamp}")
        _copy_db(db, kept)  # through SQLite, so rows still in the -wal file come along
    db.parent.mkdir(parents=True, exist_ok=True)
    _copy_db(backup, db)
    check = integrity(db)
    if check != "ok":
        raise RestoreError(f"restored database failed its integrity check: {check}")
    return kept


def restore_audio(archive: Path, audio_dir: Path, now: datetime | None = None) -> Path | None:
    if not archive.is_file():
        raise RestoreError(f"no audio archive at {archive}")
    kept = None
    if audio_dir.exists():
        stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
        kept = audio_dir.with_name(f"{audio_dir.name}.replaced-{stamp}")
        audio_dir.rename(kept)
    staging = audio_dir.with_name(f"{audio_dir.name}.restoring")
    shutil.rmtree(staging, ignore_errors=True)
    with tarfile.open(archive, "r:gz") as tar:
        tar.extractall(staging, filter="data")  # refuses absolute paths and ../ escapes
    (staging / "audio").rename(audio_dir)
    staging.rmdir()
    return kept


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Restore the Saath database from a backup.")
    parser.add_argument("backup", type=Path, help="a saath-*.db file from backup_db.py")
    parser.add_argument("--db", type=Path,
                        default=Path(os.environ.get("SAATH_DB_PATH") or ROOT / "backend" / "saath.db"),
                        help="database to restore into (default: SAATH_DB_PATH)")
    parser.add_argument("--force", action="store_true", help="replace an existing database")
    parser.add_argument("--audio", type=Path, help="also restore this saath-*-audio.tar.gz")
    parser.add_argument("--audio-dir", type=Path,
                        default=Path(os.environ.get("SAATH_AUDIO_DIR") or ROOT / "backend" / "audio"))
    args = parser.parse_args(argv)
    try:
        kept = restore(args.backup, args.db, force=args.force)
        print(f"restored {args.db} from {args.backup}")
        if kept:
            print(f"the replaced database is kept at {kept}")
        if args.audio:
            old = restore_audio(args.audio, args.audio_dir)
            print(f"restored {args.audio_dir} from {args.audio}")
            if old:
                print(f"the replaced audio folder is kept at {old}")
    except (RestoreError, sqlite3.Error, OSError, tarfile.TarError) as exc:
        print(f"restore failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
