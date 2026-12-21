#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu/Debian VPS for the Genesis backend.
# Run on the server as the deploy user (azureuser), which needs sudo.
# From your computer (the repository is private, so copy the file over):
#   scp deploy/setup-server.sh azureuser@157.20.173.174:~
#   ssh azureuser@157.20.173.174 'bash ~/setup-server.sh'
# Safe to run again: every step checks before it changes anything.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/genesis}"
REPO="${REPO:-git@github.com:pmqmark/first_century_genesis_backend.git}"
BRANCH="${BRANCH:-main}"
DEPLOY_USER="${DEPLOY_USER:-$(id -un)}"
KEY="$HOME/.ssh/genesis_deploy"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

main() {
  command -v apt-get >/dev/null || { echo "This script supports Ubuntu/Debian (apt) only."; exit 1; }

  say "Updating packages"
  sudo apt-get update -y
  sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
    ca-certificates curl git ufw fail2ban unattended-upgrades

  say "Enabling automatic security updates"
  sudo dpkg-reconfigure -f noninteractive unattended-upgrades

  if ! command -v docker >/dev/null; then
    say "Installing Docker Engine and the Compose plugin"
    curl -fsSL https://get.docker.com | sudo sh
  else
    say "Docker already installed: $(docker --version)"
  fi
  sudo systemctl enable --now docker
  if ! id -nG "$DEPLOY_USER" | grep -qw docker; then
    sudo usermod -aG docker "$DEPLOY_USER"
    echo "Added $DEPLOY_USER to the docker group (takes effect at the next login)."
  fi

  say "Configuring the firewall"
  # keep whatever port sshd really listens on open, so enabling ufw cannot lock us out
  SSH_PORT="$(sudo sshd -T 2>/dev/null | awk '/^port /{print $2; exit}')"
  SSH_PORT="${SSH_PORT:-22}"
  sudo ufw allow "${SSH_PORT}/tcp" comment 'ssh'
  sudo ufw allow 80/tcp comment 'http (certificates + redirect)'
  sudo ufw allow 443/tcp comment 'https'
  sudo ufw allow 443/udp comment 'http/3'
  sudo ufw --force enable
  sudo systemctl enable --now fail2ban

  # Docker builds need memory; a small VPS without swap can be killed mid-build
  if [ "$(swapon --show | wc -l)" -eq 0 ]; then
    MEM_MB="$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)"
    if [ "$MEM_MB" -lt 4096 ]; then
      say "Adding a 2 GB swap file (RAM is ${MEM_MB} MB)"
      sudo fallocate -l 2G /swapfile
      sudo chmod 600 /swapfile
      sudo mkswap /swapfile
      sudo swapon /swapfile
      grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
    fi
  fi

  say "Preparing $APP_DIR"
  sudo mkdir -p "$APP_DIR"
  sudo chown "$DEPLOY_USER:$DEPLOY_USER" "$APP_DIR"

  # read-only GitHub deploy key, so the server can pull the private repository
  if [ ! -f "$KEY" ]; then
    say "Creating a GitHub deploy key"
    mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
    ssh-keygen -t ed25519 -N "" -C "genesis-deploy@$(hostname)" -f "$KEY"
  fi
  if ! grep -q "genesis_deploy" "$HOME/.ssh/config" 2>/dev/null; then
    cat >> "$HOME/.ssh/config" <<EOF

Host github.com
  HostName github.com
  User git
  IdentityFile $KEY
  IdentitiesOnly yes
EOF
    chmod 600 "$HOME/.ssh/config"
  fi
  ssh-keyscan -t ed25519 github.com 2>/dev/null >> "$HOME/.ssh/known_hosts"
  sort -u -o "$HOME/.ssh/known_hosts" "$HOME/.ssh/known_hosts"

  if [ ! -d "$APP_DIR/.git" ]; then
    echo
    echo "Add this public key to GitHub: repository > Settings > Deploy keys > Add deploy key"
    echo "(read-only access is enough):"
    echo
    cat "$KEY.pub"
    echo
    if [ -t 0 ]; then
      read -r -p "Press Enter once the key is added on GitHub... "
      git clone --branch "$BRANCH" "$REPO" "$APP_DIR"
    else
      echo "Then clone with: git clone --branch $BRANCH $REPO $APP_DIR"
    fi
  fi

  if [ -d "$APP_DIR/.git" ] && [ ! -f "$APP_DIR/.env" ]; then
    cp "$APP_DIR/deploy/env.production.example" "$APP_DIR/.env"
    chmod 600 "$APP_DIR/.env"
    say "Created $APP_DIR/.env from the template: fill it in before deploying"
  fi

  say "Server ready. Next steps:"
  cat <<EOF
  1. Log out and back in (so the docker group applies).
  2. Edit $APP_DIR/.env with the production values.
  3. Make sure the DNS A record for the domain points at this server.
  4. Deploy:  bash $APP_DIR/deploy/deploy.sh
EOF
}

main "$@"
