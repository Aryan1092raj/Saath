#!/usr/bin/env bash
# Check dependencies for known vulnerabilities: the backend's Python packages and the
# client's production npm packages. The weekly .github/workflows/audit.yml runs this too.
#
#   scripts/audit_deps.sh
#
# Needs pip-audit for the Python half (pip install pip-audit) and network access to the
# advisory databases. Exits 1 if either audit finds a problem (npm: high or critical only).
set -uo pipefail

cd "$(git rev-parse --show-toplevel)"
status=0

echo "== Python (backend/requirements.txt) =="
if command -v pip-audit >/dev/null 2>&1; then
    pip-audit -r backend/requirements.txt --progress-spinner off || status=1
else
    echo "pip-audit is not installed, so the Python audit was skipped."
    echo "Install it with: pip install pip-audit   (it is a dev tool, not in requirements.txt)"
    status=1
fi

echo
echo "== npm (client, production dependencies) =="
if command -v npm >/dev/null 2>&1; then
    (cd client && npm audit --omit=dev --audit-level=high) || status=1
else
    echo "npm is not installed, so the npm audit was skipped."
    status=1
fi

echo
if [ "$status" -eq 0 ]; then
    echo "dependency audit passed"
else
    echo "dependency audit found problems or could not run (see above)"
fi
exit "$status"
