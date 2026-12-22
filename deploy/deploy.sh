#!/usr/bin/env bash
# Deploy (or redeploy) the backend on the server.
#
# Registry mode (what GitHub Actions runs): images were built in CI and pushed
# to GHCR; the server only pulls them. The server must be logged in to ghcr.io.
#   IMAGE_TAG=<full commit sha> bash /opt/genesis/deploy/deploy.sh
#
# Build mode (manual fallback, no registry needed): pull the branch and build here.
#   bash /opt/genesis/deploy/deploy.sh
#
# Options (environment variables):
#   IMAGE_REPO=ghcr.io/...   registry path in registry mode
#   BRANCH=main              branch to build in build mode
#   SKIP_PULL=1              build mode: build the code already checked out
#   SKIP_MIGRATIONS=1        do not run database migrations
#
# If the new version does not become healthy, the previous one is started again.
set -euo pipefail

# everything runs inside main(): bash has read the whole script before
# `git checkout` can replace this file
main() {
  cd "$(dirname "$0")/.."
  [ -f .env ] || { echo "Missing $(pwd)/.env (copy deploy/env.production.example)"; exit 1; }

  local state=".deploy-state" # "<IMAGE_REPO> <IMAGE_TAG>" of the last healthy deploy
  local compose=(docker compose -f docker-compose.prod.yml --env-file .env)
  local domain
  domain="$(grep -E '^DOMAIN=' .env | tail -1 | cut -d= -f2- | tr -d "'\"")"
  domain="${domain:-genesisbackend.qmarkdesk.com}"

  local previous_repo="" previous_tag=""
  [ -f "$state" ] && read -r previous_repo previous_tag < "$state" || true

  if [ -n "${IMAGE_TAG:-}" ]; then
    # ---- registry mode ----
    export IMAGE_REPO="${IMAGE_REPO:-ghcr.io/pmqmark/first_century_genesis_backend}"
    export IMAGE_TAG
    echo "==> Checking out $IMAGE_TAG (compose file, Caddyfile and scripts must match the images)"
    git fetch -q --prune origin
    git checkout -q --detach "$IMAGE_TAG"
    echo "==> Deploying $(git log -1 --format='%h %s')"
    echo "==> Pulling images from $IMAGE_REPO"
    "${compose[@]}" --profile tools pull api worker migrate
  else
    # ---- build mode ----
    local branch="${BRANCH:-main}"
    if [ "${SKIP_PULL:-0}" != 1 ]; then
      echo "==> Updating code ($branch)"
      git fetch -q --prune origin
      git checkout -q "$branch"
      git pull -q --ff-only origin "$branch"
    fi
    export IMAGE_REPO="genesis-backend"
    export IMAGE_TAG="local-$(git rev-parse --short HEAD)"
    echo "==> Deploying $(git log -1 --format='%h %s')"
    echo "==> Building images on the server"
    "${compose[@]}" --profile tools build --pull
  fi

  if [ "${SKIP_MIGRATIONS:-0}" != 1 ]; then
    echo "==> Running database migrations"
    "${compose[@]}" --profile tools run --rm migrate
  fi

  echo "==> Starting $IMAGE_REPO:$IMAGE_TAG"
  if ! "${compose[@]}" up -d --no-build --remove-orphans || ! wait_healthy; then
    echo "==> The new version is not healthy. Recent logs:"
    "${compose[@]}" logs --tail 40 api worker || true
    rollback
    exit 1
  fi
  echo "$IMAGE_REPO $IMAGE_TAG" > "$state"

  if curl -fsS --max-time 10 "https://$domain/health" >/dev/null 2>&1; then
    echo "==> Live: https://$domain/health"
  else
    echo "==> API is healthy, but https://$domain is not answering yet."
    echo "    Check the DNS A record and: ${compose[*]} logs caddy"
  fi

  # unused images older than a week; recent ones stay for a quick rollback
  docker image prune -af --filter "until=168h" >/dev/null || true
  "${compose[@]}" ps
}

wait_healthy() {
  local id status=""
  id="$("${compose[@]}" ps -q api)"
  [ -n "$id" ] || return 1
  for _ in $(seq 1 60); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || true)"
    case "$status" in
      healthy) return 0 ;;
      unhealthy) return 1 ;;
    esac
    sleep 2
  done
  return 1
}

rollback() {
  if [ -z "$previous_tag" ]; then
    echo "==> No previous healthy version recorded: nothing to roll back to."
    return
  fi
  if [ "$previous_repo $previous_tag" = "$IMAGE_REPO $IMAGE_TAG" ]; then
    echo "==> The failing version is the recorded one: not rolling back."
    return
  fi
  echo "==> Rolling back to $previous_repo:$previous_tag"
  IMAGE_REPO="$previous_repo" IMAGE_TAG="$previous_tag" \
    "${compose[@]}" up -d --no-build --remove-orphans api worker caddy || true
  echo "    Database migrations are not rolled back."
}

main "$@"
