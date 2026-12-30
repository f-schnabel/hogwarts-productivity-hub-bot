#!/bin/bash
# Installs the bot's user service. Monitoring and web server config live outside this repo.
# Run it only on the host that should run the bot: two running bots count events twice.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
UNIT=~/.config/systemd/user/hogwarts-bot.service

mkdir -p "$(dirname "$UNIT")"
sed -e "s|__REPO_DIR__|$REPO_DIR|g" -e "s|__HOME__|$HOME|g" "$REPO_DIR/config/app/hogwarts-bot.service.template" > "$UNIT"

sudo loginctl enable-linger "$USER"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user daemon-reload
systemctl --user enable hogwarts-bot
systemctl --user restart hogwarts-bot
