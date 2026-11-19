#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH="$HOME/.local/bin:$PATH"

app_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
settings_dir="${XDG_CONFIG_HOME:-$HOME/.config}/gamesparker"
data_dir="${XDG_STATE_HOME:-$HOME/.local/state}/gamesparker/trial"
settings="$settings_dir/trial.env"
systemd_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$settings_dir" "$data_dir" "$systemd_dir"
test -f "$app_dir/dist/index.html"
docker exec gamesparker-postgres-1 pg_isready -U gamesparker -d gamesparker

if [[ ! -e "$settings" ]]; then
  bind="$(tailscale ip -4 | head -n 1)"
  password="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
  secret="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
  godot="${GAMESPARKER_GODOT_BIN:-$HOME/.local/opt/gamesparker-godot-4.7.2/Godot_v4.7.2-stable_linux.arm64}"
  cat > "$settings" <<ENV
DATABASE_URL=postgresql://gamesparker_trial_runtime:$password@127.0.0.1:55432/gamesparker_trial
GAMESPARKER_TRIAL_SECRET=$secret
GAMESPARKER_BIND=$bind
GAMESPARKER_PORT=8771
GAMESPARKER_DATA_DIR=$data_dir
GAMESPARKER_PROJECT_BYTES=104857600
GAMESPARKER_TRIAL_MINUTES=1440
GAMESPARKER_TRIAL_EXPORT_MINUTES=1440
GAMESPARKER_TRIAL_PROJECTS=8
GAMESPARKER_TRIAL_VERSIONS=24
GAMESPARKER_TRIAL_MODEL_CALLS=18
GAMESPARKER_PI_LOCAL_URL=http://127.0.0.1:8094/v1
GAMESPARKER_IMAGE_LOCAL_URL=http://127.0.0.1:7871
GAMESPARKER_VISION_URL=http://127.0.0.1:8092/v1
GAMESPARKER_GODOT_BIN=$godot
ENV
fi

password="$(node --env-file="$settings" -e 'try {
  const url = new URL(process.env.DATABASE_URL);
  if (url.pathname !== "/gamesparker_trial" || url.username !== "gamesparker_trial_runtime") throw Error();
  process.stdout.write(url.password);
} catch {
  console.error("Invalid dedicated GameSparker trial database configuration.");
  process.exitCode = 1;
}')"
[[ "$password" =~ ^[a-f0-9]{64}$ ]]
docker exec -i gamesparker-postgres-1 psql -U gamesparker -d gamesparker -v ON_ERROR_STOP=1 <<SQL
SELECT 'CREATE ROLE gamesparker_trial_runtime LOGIN PASSWORD ''$password'''
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='gamesparker_trial_runtime')
\gexec
SELECT 'CREATE DATABASE gamesparker_trial OWNER gamesparker_trial_runtime'
  WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname='gamesparker_trial')
\gexec
SQL

node_bin="$(command -v node)"
cat > "$systemd_dir/gamesparker-trial.service" <<UNIT
[Unit]
Description=GameSparker limited trial on DGX3
After=network-online.target

[Service]
WorkingDirectory=$app_dir
EnvironmentFile=$settings
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$node_bin $app_dir/server/index.ts
Restart=on-failure
RestartSec=3
UMask=0077
Nice=5
MemoryHigh=768M
MemoryMax=1536M
TimeoutStopSec=45

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable gamesparker-trial.service
systemctl --user restart gamesparker-trial.service
systemctl --user is-active gamesparker-trial.service
