#!/usr/bin/env bash
# Fail if a tracked file looks like it holds a secret.
#
#   scripts/check_secrets.sh        # run from anywhere inside the repo; CI runs it too
#
# Checks only files git tracks (git ls-files), so .env and data folders that are ignored
# never count. Prints the file and line number of each hit, never the matched value.
# A line that must keep a key-shaped test value can end with "secrets-scan: allow".
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

fail=0
self="scripts/check_secrets.sh"

# 1. Files that should never be tracked at all.
while IFS= read -r -d '' f; do
    base="$(basename "$f")"
    case "$base" in
        .env.example | .env.sample) ;;
        .env | .env.*) echo "tracked env file: $f"; fail=1 ;;
        .saath_secret | *.pem | *.key | id_rsa | id_ed25519 | *.p12 | *.pfx)
            echo "tracked secret file: $f"; fail=1 ;;
        *.db | *.sqlite3 | *.db-wal | *.db-shm) echo "tracked database file: $f"; fail=1 ;;
    esac
done < <(git ls-files -z)

# 2. Secret-shaped text inside tracked files (binary files are skipped).
patterns=(
    'sk_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}'                          # Sarvam-style API key
    'sk-[A-Za-z0-9_-]{32,}'                                       # sk- style API keys
    '(SARVAM_API_KEY|SAATH_SECRET|SAATH_METRICS_TOKEN|SENTRY_DSN)[[:space:]]*[=:][[:space:]]*["'"'"']?[A-Za-z0-9_/+.:@-]{12,}'
    '-----BEGIN ([A-Z]+ )?PRIVATE KEY-----'
    'AKIA[0-9A-Z]{16}'                                            # AWS access key id
    'gh[pousr]_[A-Za-z0-9]{36,}'                                  # GitHub token
    'github_pat_[A-Za-z0-9_]{40,}'
    'AIza[0-9A-Za-z_-]{35}'                                       # Google API key
    'xox[abprs]-[A-Za-z0-9-]{10,}'                                # Slack token
    'GOCSPX-[A-Za-z0-9_-]{20,}'                                   # Google OAuth client secret
)
regex="$(IFS='|'; echo "${patterns[*]}")"

hits="$(git ls-files -z | grep -zv "^${self}\$" \
    | xargs -0 grep -I -n -E -- "$regex" 2>/dev/null \
    | grep -v 'secrets-scan: allow' \
    | cut -d: -f1,2 || true)"
if [ -n "$hits" ]; then
    echo "possible secrets (file:line):"
    echo "$hits" | sed 's/^/  /'
    fail=1
fi

if [ "$fail" -ne 0 ]; then
    echo "secrets check failed: move the value to .env (git-ignored) or a host secret, and rotate it if it was pushed."
    exit 1
fi
echo "secrets check passed ($(git ls-files | wc -l | tr -d ' ') tracked files)"
