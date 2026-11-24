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
  bind="${GAMESPARKER_BIND:-127.0.0.1}"
  password="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
  admin="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
  godot="${GAMESPARKER_GODOT_BIN:-$(command -v godot || command -v godot4 || true)}"
  codex="${GAMESPARKER_CODEX_BIN:-$(command -v codex || printf '%s' codex)}"
  cat > "$settings" <<ENV
DATABASE_URL=postgresql://gamesparker:$password@127.0.0.1:55432/gamesparker
GAMESPARKER_DB_PASSWORD=$password
GAMESPARKER_BIND=$bind
GAMESPARKER_PORT=${GAMESPARKER_PORT:-8770}
${GAMESPARKER_ORIGIN:+GAMESPARKER_ORIGIN=$GAMESPARKER_ORIGIN}
${GAMESPARKER_OWNER:+GAMESPARKER_OWNER=$GAMESPARKER_OWNER}
GAMESPARKER_ADMIN_TOKEN=$admin
GAMESPARKER_DATA_DIR=$data_dir
${GAMESPARKER_PI_URL:+GAMESPARKER_PI_URL=$GAMESPARKER_PI_URL}
${GAMESPARKER_PI_MODEL:+GAMESPARKER_PI_MODEL=$GAMESPARKER_PI_MODEL}
${GAMESPARKER_PI_KEY:+GAMESPARKER_PI_KEY=$GAMESPARKER_PI_KEY}
${GAMESPARKER_PI_CONTEXT:+GAMESPARKER_PI_CONTEXT=$GAMESPARKER_PI_CONTEXT}
${GAMESPARKER_PI_LOCAL_URL:+GAMESPARKER_PI_LOCAL_URL=$GAMESPARKER_PI_LOCAL_URL}
${GAMESPARKER_PI_LOCAL_MODEL:+GAMESPARKER_PI_LOCAL_MODEL=$GAMESPARKER_PI_LOCAL_MODEL}
${GAMESPARKER_PI_LOCAL_KEY:+GAMESPARKER_PI_LOCAL_KEY=$GAMESPARKER_PI_LOCAL_KEY}
${GAMESPARKER_PI_LOCAL_CONTEXT:+GAMESPARKER_PI_LOCAL_CONTEXT=$GAMESPARKER_PI_LOCAL_CONTEXT}
${GAMESPARKER_IMAGE_LOCAL_URL:+GAMESPARKER_IMAGE_LOCAL_URL=$GAMESPARKER_IMAGE_LOCAL_URL}
GAMESPARKER_LOCAL_ONLY=${GAMESPARKER_LOCAL_ONLY:-false}
${GAMESPARKER_VISION_URL:+GAMESPARKER_VISION_URL=$GAMESPARKER_VISION_URL}
${GAMESPARKER_VISION_MODEL:+GAMESPARKER_VISION_MODEL=$GAMESPARKER_VISION_MODEL}
${GAMESPARKER_VISION_KEY:+GAMESPARKER_VISION_KEY=$GAMESPARKER_VISION_KEY}
GAMESPARKER_CODEX_BIN=$codex
GAMESPARKER_NATIVE_AGENT_HOSTS=${GAMESPARKER_NATIVE_AGENT_HOSTS:-workspace-host}
${godot:+GAMESPARKER_GODOT_BIN=$godot}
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
launcher="$HOME/.config/gamesparker/agent-launch"
mkdir -p "$(dirname "$launcher")"
temporary="$(mktemp "$launcher.XXXXXX")"
printf '#!/usr/bin/env bash\nexec %q --env-file=%q %q\n' "$node_bin" "$settings" "$app_dir/server/remote-agent-worker.ts" > "$temporary"
chmod 700 "$temporary"
mv -f "$temporary" "$launcher"
cat > "$systemd_dir/gamesparker.service" <<UNIT
[Unit]
Description=GameSparker private workspace
After=network-online.target

[Service]
WorkingDirectory=$app_dir
EnvironmentFile=$settings
Environment=GAMESPARKER_SSH_WORKSPACE=true
Environment=GAMESPARKER_NATIVE_AGENT_HOSTS=workspace-host
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart="$node_bin" "$app_dir/server/index.ts"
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
