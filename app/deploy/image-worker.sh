#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/gamesparker/diffusers"
image=gamesparker-diffusers:sd15
name=gamesparker-image
mkdir -p "$cache"

if [[ "${1:-}" == "--rebuild" ]] || ! docker container inspect "$name" >/dev/null 2>&1; then
  base="${GAMESPARKER_IMAGE_BASE:?Set a container image with Python and a compatible CUDA-enabled PyTorch runtime}"
  docker build --build-arg "BASE_IMAGE=$base" --build-arg "TORCH_CU130=${GAMESPARKER_IMAGE_TORCH_CU130:-false}" \
    -t "$image" "$root/image-worker"
fi

if docker container inspect "$name" >/dev/null 2>&1; then
  if [[ "$(docker inspect --format '{{.Image}}' "$name")" != "$(docker image inspect --format '{{.Id}}' "$image")" ]]; then
    docker stop "$name" >/dev/null
    docker rm "$name"
  fi
fi

if docker container inspect "$name" >/dev/null 2>&1; then
  docker start "$name" >/dev/null
else
  docker run -d --pull never --name "$name" --restart unless-stopped --gpus all \
    --user "$(id -u):$(id -g)" --shm-size 1g -p "127.0.0.1:${GAMESPARKER_IMAGE_PORT:-7871}:7871" \
    -e HOME=/models -e HF_HOME=/models -e HF_HUB_DISABLE_TELEMETRY=1 -e HF_HUB_DISABLE_XET=1 \
    --mount "type=bind,source=$cache,target=/models" "$image"
fi

docker ps --filter "name=^/$name$" --format '{{.Names}} {{.Status}} {{.Ports}}'
