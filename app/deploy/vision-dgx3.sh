#!/usr/bin/env bash
set -euo pipefail

weights="${GAMESPARKER_VISION_WEIGHTS:?Set the local Qwen3.5 4B NVFP4 weights directory}"
image="${GAMESPARKER_VLLM_IMAGE:-omniecho-benchmark-vllm:20261014}"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/gamesparker/vision"
test -r "$weights/config.json"
mkdir -p "$cache"

if docker container inspect gamesparker-vision >/dev/null 2>&1; then
  docker start gamesparker-vision >/dev/null
else
  docker run -d --pull never --name gamesparker-vision --restart unless-stopped --gpus all --shm-size 2g \
    --entrypoint vllm -p 127.0.0.1:8092:8000 \
    --mount "type=bind,source=$weights,target=/models,readonly" \
    --mount "type=bind,source=$cache,target=/root/.cache" \
    "$image" serve /models --served-model-name qwen3.5-4b-nvfp4 \
    --host 0.0.0.0 --port 8000 --dtype bfloat16 --max-model-len 4096 --max-num-seqs 2 \
    --max-num-batched-tokens 4096 --gpu-memory-utilization 0.14 --limit-mm-per-prompt '{"image":1,"video":0}' \
    --reasoning-parser qwen3 --default-chat-template-kwargs '{"enable_thinking":false}' \
    --generation-config vllm --no-enable-prefix-caching --enforce-eager
fi

docker ps --filter 'name=^/gamesparker-vision$' --format '{{.Names}} {{.Status}} {{.Ports}}'
