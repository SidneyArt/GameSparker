#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH="$HOME/.local/bin:$PATH"

app_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
settings_dir="${XDG_CONFIG_HOME:-$HOME/.config}/gamesparker"
data_dir="${XDG_STATE_HOME:-$HOME/.local/state}/gamesparker/production"
settings="$settings_dir/production.env"
systemd_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$settings_dir" "$data_dir" "$systemd_dir"

if [[ ! -e "$settings" ]]; then
  bind="$(tailscale ip -4 | head -n 1)"
  owner="$(tailscale status --json | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d["User"][str(d["Self"]["UserID"])]["LoginName"])')"
  password="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
  admin="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
  godot="${GAMESPARKER_GODOT_BIN:-$HOME/.local/opt/gamesparker-godot-4.7.2/Godot_v4.7.2-stable_linux.arm64}"
  codex="${GAMESPARKER_CODEX_BIN:-$(command -v codex || printf '%s' codex)}"
  cat > "$settings" <<ENV
DATABASE_URL=postgresql://gamesparker:$password@127.0.0.1:55432/gamesparker
GAMESPARKER_DB_PASSWORD=$password
GAMESPARKER_BIND=$bind
GAMESPARKER_PORT=8770
GAMESPARKER_OWNER=$owner
GAMESPARKER_ADMIN_TOKEN=$admin
GAMESPARKER_DATA_DIR=$data_dir
${GAMESPARKER_PI_URL:+GAMESPARKER_PI_URL=$GAMESPARKER_PI_URL}
GAMESPARKER_PI_MODEL=${GAMESPARKER_PI_MODEL:-qwen3.8-flash-next}
GAMESPARKER_PI_LOCAL_URL=http://127.0.0.1:8094/v1
GAMESPARKER_IMAGE_LOCAL_URL=http://127.0.0.1:7871
GAMESPARKER_SINGLE_DGX=${GAMESPARKER_SINGLE_DGX:-false}
GAMESPARKER_VISION_URL=http://127.0.0.1:8092/v1
GAMESPARKER_VISION_MODEL=qwen3.5-4b-nvfp4
GAMESPARKER_CODEX_BIN=$codex
GAMESPARKER_GODOT_BIN=$godot
ENV
fi

cd "$app_dir"
docker compose --env-file "$settings" -f deploy/compose.yaml up -d --wait
npm ci --no-audit --no-fund
npm run build
if [[ "${1:-}" == "--prepare" ]]; then
  exit 0
fi

node_bin="$(command -v node)"
cat > "$systemd_dir/gamesparker.service" <<UNIT
[Unit]
Description=GameSparker private workspace
After=network-online.target

[Service]
WorkingDirectory=$app_dir
EnvironmentFile=$settings
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$node_bin $app_dir/server/index.ts
Restart=on-failure
RestartSec=3
UMask=0077
TimeoutStopSec=45

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable gamesparker.service
systemctl --user restart gamesparker.service
systemctl --user is-active gamesparker.service
