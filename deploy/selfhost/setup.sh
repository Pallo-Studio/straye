#!/usr/bin/env bash
# Runs once per `docker compose up`, after the backend is healthy:
#   1. the admin key, from the instance secret the backend keeps in its volume
#   2. secrets Straye needs (made once, kept next to the backend's own credentials)
#   3. the deployment's env, from .env
#   4. the functions, deployed
#   5. the app, built with the public URLs baked in, into the volume Caddy serves
set -euo pipefail

: "${APP_URL:?Set APP_URL in .env}"
: "${SYNC_URL:?Set SYNC_URL in .env}"
: "${API_URL:?Set API_URL in .env}"

CREDENTIALS=/convex/data/credentials
export CONVEX_SELF_HOSTED_URL=http://backend:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY="$(cd /convex && ./generate_admin_key.sh)"

secret() {
  local file="$CREDENTIALS/$1"
  [ -s "$file" ] || openssl rand -hex 32 > "$file"
  cat "$file"
}

cd /app
echo "straye setup: setting the deployment's env"
env_set() { [ -n "$2" ] && bunx convex env set "$1" "$2" > /dev/null; return 0; }
env_unset() { bunx convex env remove "$1" > /dev/null 2>&1 || true; }
env_set BETTER_AUTH_SECRET "$(secret better_auth_secret)"
env_set ROOM_TOKEN_SECRET "$(secret room_token_secret)"
env_set SITE_URL "$APP_URL"
env_set SIGNUP "${SIGNUP:-invite}"
env_set ADMIN_EMAILS "${ADMIN_EMAILS:-}"
env_set PASSKEY_RP_ID "${PASSKEY_RP_ID:-}"
env_set EMAIL_FROM "${EMAIL_FROM:-}"
# Optional services: set when configured, removed when not, so turning one off in .env takes effect.
for name in CHROMIUM_URL SMTP_URL R2_BUCKET R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY ASSET_ORIGIN; do
  if [ -n "${!name:-}" ]; then env_set "$name" "${!name}"; else env_unset "$name"; fi
done

echo "straye setup: deploying functions"
bunx convex deploy -y

echo "straye setup: building the app for $APP_URL"
VITE_CONVEX_URL="$SYNC_URL" VITE_CONVEX_SITE_URL="$API_URL" VITE_ASSET_ORIGIN="${ASSET_ORIGIN:-}" bun run build
rm -rf /srv/app/*
cp -a dist/. /srv/app/

echo "straye setup: done. Open $APP_URL"
