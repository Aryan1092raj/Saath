#!/bin/sh
# Container entrypoint for Saath.
#
# 1. Makes sure the data folder exists and belongs to the app user. Hosted volumes
#    (Fly, Railway, Render disks) are mounted owned by root, so this step needs root.
# 2. With SAATH_SEED_DEMO=1, seeds the demo family, but only if the database has no
#    users yet. A restart with data on a persistent disk is never seeded twice.
# 3. Prints the env check (scripts/check_env.py; secrets are never shown).
# 4. Drops to the unprivileged "saath" user (uid 10001) and runs the command (uvicorn).
#
# If the container is already started as a non-root user, the chown and the drop are skipped.
set -eu

APP_UID=10001
APP_GID=10001
DB_PATH="${SAATH_DB_PATH:-/app/data/saath.db}"
AUDIO_DIR="${SAATH_AUDIO_DIR:-/app/data/audio}"
DATA_DIR="$(dirname "$DB_PATH")"

if [ "$(id -u)" = "0" ]; then
    mkdir -p "$DATA_DIR" "$AUDIO_DIR"
    # Only chown when needed, so a big volume is not walked on every start.
    for dir in "$DATA_DIR" "$AUDIO_DIR"; do
        if [ "$(stat -c %u "$dir")" != "$APP_UID" ]; then
            chown -R "$APP_UID:$APP_GID" "$dir"
        fi
    done
    export HOME=/home/saath
    as_app() { setpriv --reuid="$APP_UID" --regid="$APP_GID" --init-groups -- "$@"; }
else
    mkdir -p "$DATA_DIR" "$AUDIO_DIR" 2>/dev/null || true
    as_app() { "$@"; }
fi

if [ ! -w "$DATA_DIR" ] && [ "$(id -u)" != "0" ]; then
    echo "entrypoint: $DATA_DIR is not writable by uid $(id -u); the database cannot be saved." >&2
fi

# Print which settings are set (never secret values). Informational only.
python /app/scripts/check_env.py || true

case "$(printf '%s' "${SAATH_SEED_DEMO:-}" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes)
        users="$(as_app python - "$DB_PATH" <<'PY'
import sqlite3, sys
from pathlib import Path

path = Path(sys.argv[1])
if not path.exists():
    print(0)
else:
    try:
        with sqlite3.connect(path) as c:
            print(c.execute("SELECT COUNT(*) FROM users").fetchone()[0])
    except sqlite3.OperationalError:
        print(0)  # file exists but no schema yet
PY
)" || users="error"
        if [ "$users" = "0" ]; then
            echo "entrypoint: SAATH_SEED_DEMO is on and the database is empty, seeding the demo family"
            # A failed seed must not keep the app from starting.
            as_app python /app/scripts/seed_demo.py --db "$DB_PATH" \
                || echo "entrypoint: demo seed failed, starting anyway" >&2
        elif [ "$users" = "error" ]; then
            echo "entrypoint: could not read $DB_PATH, skipping the demo seed" >&2
        else
            echo "entrypoint: database already has $users users, demo seed skipped"
        fi
        ;;
esac

if [ "$(id -u)" = "0" ]; then
    exec setpriv --reuid="$APP_UID" --regid="$APP_GID" --init-groups -- "$@"
fi
exec "$@"
