#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH="$HOME/.local/bin:$PATH"

if [[ "$#" -lt 2 ]]; then
  echo "Usage: snapshot-dgx3.sh backup DIRECTORY | restore DIRECTORY NEW_DATABASE NEW_DATA_DIRECTORY" >&2
  exit 2
fi

app="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
settings="${GAMESPARKER_SNAPSHOT_SETTINGS:-${XDG_CONFIG_HOME:-$HOME/.config}/gamesparker/production.env}"
service="${GAMESPARKER_SNAPSHOT_SERVICE:-gamesparker.service}"
container="${GAMESPARKER_PG_CONTAINER:-gamesparker-postgres-1}"
set -a
source "$settings"
set +a

database="$(node --input-type=module -e 'console.log(new URL(process.env.DATABASE_URL).pathname.slice(1))')"
db_user="$(node --input-type=module -e 'console.log(new URL(process.env.DATABASE_URL).username)')"
[[ "$database" =~ ^gamesparker(_[a-z0-9_]+)?$ && "$db_user" == "gamesparker" &&
   "$container" =~ ^gamesparker[-a-z0-9]+$ && "$service" =~ ^gamesparker(-[a-z0-9-]+)?\.service$ ]]

case "$1" in
  backup)
    [[ "$#" -eq 2 ]]
    out="$(realpath -m -- "$2")"
    node "$app/server/snapshot.ts" idle
    mkdir -m 700 -- "$out"
    if systemctl --user is-active --quiet "$service"; then
      trap 'systemctl --user start "$service"' EXIT
      systemctl --user stop "$service"
    fi
    docker exec "$container" pg_dump -U "$db_user" -d "$database" --format=custom --no-owner --no-acl > "$out/database.dump"
    node "$app/server/snapshot.ts" capture "$out"
    ;;
  restore)
    [[ "$#" -eq 4 ]]
    source_dir="$(realpath -e -- "$2")"
    target_db="$3"
    export GAMESPARKER_RESTORE_DB="$target_db"
    target_data="$(realpath -m -- "$4")"
    [[ "$target_db" =~ ^gamesparker_[a-z0-9_]{1,48}$ && "$target_db" != "$database" && ! -e "$target_data" && ! -L "$target_data" ]]
    node "$app/server/snapshot.ts" verify-files "$source_dir"
    docker exec "$container" createdb -U "$db_user" "$target_db"
    mkdir -m 700 -- "$target_data"
    docker exec -i "$container" pg_restore -U "$db_user" -d "$target_db" --no-owner --no-acl --exit-on-error --single-transaction < "$source_dir/database.dump"
    export DATABASE_URL="$(node --input-type=module -e 'const url = new URL(process.env.DATABASE_URL); url.pathname = "/" + process.env.GAMESPARKER_RESTORE_DB; console.log(url.href)')"
    export GAMESPARKER_DATA_DIR="$target_data"
    node "$app/server/snapshot.ts" restore "$source_dir"
    ;;
  *)
    echo "Expected backup or restore." >&2
    exit 2
    ;;
esac
