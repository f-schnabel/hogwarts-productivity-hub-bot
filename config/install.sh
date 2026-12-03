#!/bin/bash

set -euo pipefail

# Get the directory where this script is located
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"

# Make all parent directories traversable
path="$REPO_DIR"
while [[ "$path" != "/" ]]; do
    sudo chmod o+x "$path"
    path="$(dirname "$path")"
done
chmod -R o+rX "$REPO_DIR"

# Create symlinks
sudo mkdir -p /etc/caddy
sudo mkdir -p /etc/alloy
sudo ln -sf "$REPO_DIR/grafana/grafana.ini" /etc/grafana/grafana.ini
sudo ln -sf "$REPO_DIR/caddy/Caddyfile" /etc/caddy/Caddyfile
sudo ln -sf "$REPO_DIR/caddy/hogwarts.caddyfile" /etc/caddy/hogwarts.caddyfile
sudo ln -sf "$REPO_DIR/alloy/config.alloy" /etc/alloy/config.alloy
sudo ln -sf "$REPO_DIR/loki/config.yml" /etc/loki/config.yml
sudo ln -sf "$REPO_DIR/prometheus/prometheus.yml" /etc/prometheus/prometheus.yml

sudo ln -sf "$REPO_DIR/loki/loki.service" /etc/systemd/system/loki.service
sudo ln -sf "$REPO_DIR/prometheus/prometheus.service" /etc/systemd/system/prometheus.service
# Drizzle Gateway: link the unit only. The binary, secrets file and scoped DB
# role are provisioned out-of-band by drizzle-gateway/deploy.sh, so this script
# does not enable/restart it (it may not be installed yet on a fresh box).
sudo ln -sf "$REPO_DIR/drizzle-gateway/drizzle-gateway.service" /etc/systemd/system/drizzle-gateway.service

# Ensure systemd overrides for services with ProtectHome
sudo mkdir -p /etc/systemd/system/grafana-server.service.d
echo -e "[Service]\nProtectHome=false" | sudo tee /etc/systemd/system/grafana-server.service.d/override.conf > /dev/null


echo "Symlinks created and permissions set."
# Reload and restart services
sudo systemctl daemon-reload
sudo caddy fmt --overwrite /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/hogwarts.caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable alloy
sudo systemctl restart grafana-server prometheus loki alloy
sudo systemctl reload caddy
echo "Services restarted"


echo "Setting up Hogwarts Bot service..."
sed -e "s|__REPO_DIR__|$REPO_DIR|g" -e "s|__HOME__|$HOME|g" \
    "$REPO_DIR/app/hogwarts-bot.service.template" > "$REPO_DIR/app/hogwarts-bot.service"

mkdir -p ~/.config/systemd/user
ln -sf "$REPO_DIR/app/hogwarts-bot.service" ~/.config/systemd/user/hogwarts-bot.service
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user daemon-reload
systemctl --user enable hogwarts-bot
systemctl --user restart hogwarts-bot
echo "Hogwarts Bot service set up and restarted."
