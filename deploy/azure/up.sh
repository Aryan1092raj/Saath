#!/usr/bin/env bash
# Builds Saath here, runs it on the Azure server, then points the Cloudflare Worker at it.
# The server needs Docker and a /opt/saath folder owned by the SSH user. Data stays in its volume.
# The server address is ORIGIN in wrangler.jsonc, which Cloudflare also deploys on every push.
# Usage: deploy/azure/up.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

SAATH_HOST=$(sed -n 's|.*"ORIGIN": "https://\([^"]*\)".*|\1|p' wrangler.jsonc)
: "${SAATH_HOST:?wrangler.jsonc has no ORIGIN}"
conf="$HOME/.config/saath"
remote() { ssh -4 -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -i "$conf/azure_key" -o "UserKnownHostsFile=$conf/known_hosts" "saath@$SAATH_HOST" "$@"; }

# Only the Worker knows this, so the server refuses visitors who come straight to it.
# Kept between deploys, so the Worker and the server never disagree while one is updating.
SAATH_PROXY_SECRET=$(remote "sed -n 's/^SAATH_PROXY_SECRET=//p' /opt/saath/.env 2>/dev/null || true")
: "${SAATH_PROXY_SECRET:=$(openssl rand -hex 32)}"
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
printf '{"SAATH_PROXY_SECRET":"%s"}' "$SAATH_PROXY_SECRET" > "$tmp/secrets.json"
{
  grep -vE '^(SAATH_PROXY_SECRET|SAATH_DAILY_CALL_CAP|SAATH_HOST)=' .env
  printf '\nSAATH_PROXY_SECRET=%s\nSAATH_DAILY_CALL_CAP=%s\nSAATH_HOST=%s\n' \
    "$SAATH_PROXY_SECRET" "${SAATH_DAILY_CALL_CAP:-3000}" "$SAATH_HOST"
} > "$tmp/.env"

docker compose build --build-arg "VITE_SITE_URL=${SAATH_SITE_URL:-https://saath.llm-atlas.workers.dev}" \
  --build-arg "SAATH_VERSION=$(git rev-parse --short HEAD)"
# A backup failure must stop here, before the server image or compose files change.
remote 'set -e; cd /opt/saath; if [ -n "$(docker compose ps -q saath 2>/dev/null)" ]; then
  docker compose exec -T -u 10001 saath sh -ec '\''test -f /app/scripts/backup_db.py; mkdir -p /app/data/backups; test -w /app/data/backups'\''
  docker compose exec -T -u 10001 saath python /app/scripts/backup_db.py --out /app/data/backups --keep 14
  docker tag saath:local saath:previous
fi'
docker save saath:local | gzip | remote 'gunzip | docker load'
tar -C "$tmp" -cf - .env -C "$PWD/deploy/azure" docker-compose.yml Caddyfile | remote 'umask 077; tar -C /opt/saath -xf -'
remote 'cd /opt/saath && docker compose up -d && docker compose restart caddy'

ready=""
for _ in $(seq 40); do
  if curl -sf -m 5 -H "x-saath-proxy: $SAATH_PROXY_SECRET" "https://$SAATH_HOST/api/ready" >/dev/null; then ready=1; break; fi
  sleep 2
done
[ -n "$ready" ] || { echo "The server did not come up: docker compose logs, in /opt/saath" >&2; exit 1; }

npx --yes wrangler@4 deploy --config wrangler.jsonc \
  --secrets-file "$tmp/secrets.json"
