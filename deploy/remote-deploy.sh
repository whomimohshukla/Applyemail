#!/usr/bin/env bash
#
# Runs ON the EC2 instance after CI has rsynced a release directory.
# Invoked by .github/workflows/deploy.yml, but safe to run by hand:
#
#   APP_DIR=/var/www/applyemail RELEASE_SHA=<sha> bash deploy/remote-deploy.sh
#
# It installs dependencies, generates the Prisma client, applies migrations,
# builds the server, atomically switches the "current" symlink, reloads PM2,
# and rolls back if the API does not answer its health check.
set -Eeuo pipefail

APP_DIR="${APP_DIR:-/var/www/applyemail}"
RELEASE_SHA="${RELEASE_SHA:?RELEASE_SHA is required}"
RELEASE_DIR="$APP_DIR/releases/$RELEASE_SHA"
SHARED_DIR="$APP_DIR/shared"
CURRENT_LINK="$APP_DIR/current"

log() { printf '\n[deploy] %s\n' "$*"; }

trap 'log "Deploy failed. Recent API log:"; pm2 logs applyemail-api --lines 60 --nostream 2>/dev/null || true' ERR

log "Preparing $RELEASE_DIR"
mkdir -p "$SHARED_DIR/uploads" "$SHARED_DIR/logs" "$SHARED_DIR/backups" "$RELEASE_DIR"
chmod 755 "$APP_DIR" "$SHARED_DIR" "$SHARED_DIR/uploads" "$SHARED_DIR/logs"

if [ ! -s "$SHARED_DIR/.env" ]; then
  echo "Missing $SHARED_DIR/.env. Add the PRODUCTION_ENV GitHub secret first." >&2
  exit 1
fi
chmod 600 "$SHARED_DIR/.env"

# Persist user uploads and the environment across releases.
rm -rf "$RELEASE_DIR/server/uploads"
ln -sfn "$SHARED_DIR/uploads" "$RELEASE_DIR/server/uploads"
rm -f "$RELEASE_DIR/server/.env"
ln -sfn "$SHARED_DIR/.env" "$RELEASE_DIR/server/.env"

test -f "$RELEASE_DIR/client/dist/index.html" || true

# Keep a copy of the environment for a quick manual rollback of secrets.
if [ ! -f "$SHARED_DIR/backups/env.latest" ]; then
  cp "$SHARED_DIR/.env" "$SHARED_DIR/backups/env.latest"
  chmod 600 "$SHARED_DIR/backups/env.latest"
fi

cd "$RELEASE_DIR"

log "Installing dependencies"
# NODE_ENV is intentionally not exported here: npm omits devDependencies when
# it is production, and tsc/prisma-cli are devDependencies needed for the build.
npm ci --include=dev --no-audit --no-fund

if [ ! -f "$RELEASE_DIR/client/dist/index.html" ]; then
  log "client/dist was not uploaded; building it on the server"
  npm run build --workspace client
fi
test -f "$RELEASE_DIR/client/dist/index.html" || {
  echo "client/dist/index.html is missing from the release." >&2
  exit 1
}

log "Generating Prisma client and applying migrations"
( cd server && npx prisma generate && npx prisma migrate deploy )

log "Building the server"
NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1536}" npm run build --workspace server

log "Publishing PM2 process definition"
cp "$RELEASE_DIR/deploy/ecosystem.config.cjs" "$SHARED_DIR/ecosystem.config.cjs"

PREVIOUS_RELEASE="$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)"

log "Switching current -> $RELEASE_SHA"
ln -sfn "$RELEASE_DIR" "$CURRENT_LINK"

if pm2 describe applyemail-api >/dev/null 2>&1; then
  pm2 startOrReload "$SHARED_DIR/ecosystem.config.cjs" --update-env
else
  pm2 start "$SHARED_DIR/ecosystem.config.cjs"
fi
pm2 save

log "Waiting for the API health check"
healthy=0
for _ in $(seq 1 25); do
  if curl -fsS --max-time 3 http://127.0.0.1:4000/api/v1/health >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 1
done

if [ "$healthy" -ne 1 ]; then
  log "Health check failed; rolling back to ${PREVIOUS_RELEASE:-previous release}"
  if [ -n "$PREVIOUS_RELEASE" ] && [ -d "$PREVIOUS_RELEASE" ]; then
    ln -sfn "$PREVIOUS_RELEASE" "$CURRENT_LINK"
    pm2 startOrReload "$SHARED_DIR/ecosystem.config.cjs" --update-env || true
  fi
  exit 1
fi

# Keep the five most recent releases; fail-safe if the listing is empty.
log "Pruning old releases"
ls -1dt "$APP_DIR"/releases/* 2>/dev/null | tail -n +6 | xargs -r rm -rf

log "Deployed $RELEASE_SHA successfully"
