#!/usr/bin/env bash
# Deploy (or redeploy) the backend on the server:
#   bash /opt/genesis/deploy/deploy.sh
# Options (environment variables):
#   BRANCH=main            branch to deploy
#   SKIP_PULL=1            deploy the code already checked out
#   SKIP_MIGRATIONS=1      do not run database migrations
set -euo pipefail

# everything runs inside main(): bash has read the whole script before `git pull`
# can replace this file
main() {
  cd "$(dirname "$0")/.."
  local compose=(docker compose -f docker-compose.prod.yml --env-file .env)
  local branch="${BRANCH:-main}"

  [ -f .env ] || { echo "Missing $(pwd)/.env (copy deploy/env.production.example)"; exit 1; }
  local domain
  domain="$(grep -E '^DOMAIN=' .env | tail -1 | cut -d= -f2- | tr -d "'\"")"
  domain="${domain:-genesisbackend.qmarkdesk.com}"

  if [ "${SKIP_PULL:-0}" != 1 ]; then
    echo "==> Updating code ($branch)"
    git fetch --prune origin
    git checkout "$branch"
    git pull --ff-only origin "$branch"
  fi
  echo "==> Deploying $(git rev-parse --short HEAD): $(git log -1 --format=%s)"

  echo "==> Building images"
  "${compose[@]}" --profile tools build --pull

  if [ "${SKIP_MIGRATIONS:-0}" != 1 ]; then
    echo "==> Running database migrations"
    "${compose[@]}" --profile tools run --rm migrate
  fi

  echo "==> Starting containers"
  if ! "${compose[@]}" up -d --remove-orphans; then
    echo "==> Containers failed to start. Recent logs:"
    "${compose[@]}" logs --tail 40 api worker
    exit 1
  fi

  echo "==> Waiting for the API to be healthy"
  local id status=""
  id="$("${compose[@]}" ps -q api)"
  for _ in $(seq 1 45); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || true)"
    [ "$status" = healthy ] && break
    sleep 2
  done
  if [ "$status" != healthy ]; then
    echo "API is not healthy ($status). Last logs:"
    "${compose[@]}" logs --tail 50 api
    exit 1
  fi

  if curl -fsS --max-time 10 "https://$domain/health" >/dev/null 2>&1; then
    echo "==> Live: https://$domain/health"
  else
    echo "==> API is healthy, but https://$domain is not answering yet."
    echo "    Check the DNS A record and: ${compose[*]} logs caddy"
  fi

  docker image prune -f >/dev/null
  "${compose[@]}" ps
}

main "$@"
