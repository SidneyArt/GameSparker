#!/usr/bin/env bash
set -euo pipefail

profile="${GAMESPARKER_MODEL_PROFILE:-vision}"
case "$profile" in
  vision)
    name=gamesparker-vision port=8000 context=4096
    model="${GAMESPARKER_VISION_MODEL:-}"
    ;;
  pi-local)
    name=gamesparker-local-pi port=8001 context="${GAMESPARKER_PI_LOCAL_CONTEXT:-8192}"
    model="${GAMESPARKER_PI_LOCAL_MODEL:-}"
    ;;
  *)
    echo "Expected GAMESPARKER_MODEL_PROFILE=vision or pi-local." >&2
    exit 2
    ;;
esac

if docker container inspect "$name" >/dev/null 2>&1; then
  docker start "$name" >/dev/null
else
  weights="${GAMESPARKER_MODEL_WEIGHTS:?Set the local model weights directory}"
  image="${GAMESPARKER_VLLM_IMAGE:?Set a vLLM container image for the target system}"
  : "${model:?Set the model ID for the selected profile}"
  cache="${XDG_CACHE_HOME:-$HOME/.cache}/gamesparker/vllm/$profile"
  test -r "$weights/config.json"
  mkdir -p "$cache"
  docker run -d --pull never --name "$name" --restart unless-stopped --gpus all --shm-size 2g \
    --entrypoint vllm -p "127.0.0.1:${GAMESPARKER_MODEL_PORT:-$port}:8000" \
    --mount "type=bind,source=$weights,target=/models,readonly" \
    --mount "type=bind,source=$cache,target=/root/.cache" \
    "$image" serve /models --served-model-name "$model" \
    --host 0.0.0.0 --port 8000 --max-model-len "$context" "$@"
fi

docker ps --filter "name=^/$name$" --format '{{.Names}} {{.Status}} {{.Ports}}'
