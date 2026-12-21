#!/usr/bin/env bash
# Deploy from your own computer (Git Bash, macOS or Linux):
#   bash deploy/remote-deploy.sh            # deploys main
#   BRANCH=development bash deploy/remote-deploy.sh
# The commits must be pushed to GitHub first: the server pulls from there.
set -euo pipefail

HOST="${DEPLOY_HOST:-157.20.173.174}"
USER_NAME="${DEPLOY_USER:-azureuser}"
APP_DIR="${APP_DIR:-/opt/genesis}"
BRANCH="${BRANCH:-main}"

ssh -t "$USER_NAME@$HOST" "BRANCH='$BRANCH' bash '$APP_DIR/deploy/deploy.sh'"
