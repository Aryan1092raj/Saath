#!/usr/bin/env bash
# Puts Saath online for free: this computer runs the server, a Cloudflare quick tunnel reaches it,
# and the Worker gives it a fixed address. Run it again after a restart: the tunnel's address changes.
# Needs Docker, a filled .env and one `npx wrangler login`. Offline again: docker stop saath-tunnel saath-live
set -euo pipefail
cd "$(dirname "$0")/../.."

# Only the Worker knows this, so the server refuses visitors who come straight to the tunnel.
SAATH_PROXY_SECRET=$(openssl rand -hex 32)
export SAATH_PROXY_SECRET
secrets=$(mktemp)
trap 'rm -f "$secrets"' EXIT
printf '{"SAATH_PROXY_SECRET":"%s"}' "$SAATH_PROXY_SECRET" > "$secrets"

docker compose build
docker rm -f saath-live saath-tunnel >/dev/null 2>&1 || true # the data is in a volume and stays
SAATH_PORT=127.0.0.1:8040 docker compose -p saath-live run -d --name saath-live --service-ports \
  -e SAATH_PROXY_SECRET -e SAATH_DAILY_CALL_CAP="${SAATH_DAILY_CALL_CAP:-1000}" saath
docker run -d --name saath-tunnel --network host cloudflare/cloudflared:latest \
  tunnel --no-autoupdate --url http://127.0.0.1:8040

origin=""
for _ in $(seq 40); do
  origin=$(docker logs saath-tunnel 2>&1 | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | head -1 || true)
  if [ -n "$origin" ] && curl -sf -m 5 "$origin/api/health" >/dev/null; then break; fi
  sleep 2
done
curl -sf -m 10 "$origin/api/health" >/dev/null || { echo "The tunnel did not come up: docker logs saath-tunnel" >&2; exit 1; }

npx --yes wrangler@4 deploy --config deploy/cloudflare/wrangler.jsonc --var "ORIGIN:$origin" \
  --secrets-file "$secrets"
