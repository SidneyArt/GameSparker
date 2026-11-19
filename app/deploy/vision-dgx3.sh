#!/usr/bin/env bash
set -euo pipefail

weights="${GAMESPARKER_VISION_WEIGHTS:?Set the local Qwen3.5 4B NVFP4 weights directory}"
image="${GAMESPARKER_VLLM_IMAGE:-omniecho-benchmark-vllm:20261014}"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/gamesparker/vision"
test -r "$weights/config.json"
mkdir -p "$cache"

tools=()
case "${GAMESPARKER_QWEN_PROFILE:-vision}" in
  vision)
    name=gamesparker-vision port=8092 context=4096 memory=0.14
    ;;
  pi-local)
    name=gamesparker-local-pi port=8094 context=8192 memory=0.12
    tools=(--enable-auto-tool-choice --tool-call-parser qwen3_coder)
    ;;
  *)
    echo "Expected GAMESPARKER_QWEN_PROFILE=vision or pi-local." >&2
    exit 2
    ;;
esac

if docker container inspect "$name" >/dev/null 2>&1; then
  docker start "$name" >/dev/null
else
  docker run -d --pull never --name "$name" --restart unless-stopped --gpus all --shm-size 2g \
    --entrypoint vllm -p "127.0.0.1:$port:8000" \
    --mount "type=bind,source=$weights,target=/models,readonly" \
    --mount "type=bind,source=$cache,target=/root/.cache" \
    "$image" serve /models --served-model-name qwen3.5-4b-nvfp4 \
    --host 0.0.0.0 --port 8000 --dtype bfloat16 --max-model-len "$context" --max-num-seqs 2 \
    --max-num-batched-tokens "$context" --gpu-memory-utilization "$memory" --limit-mm-per-prompt '{"image":1,"video":0}' \
    --reasoning-parser qwen3 --default-chat-template-kwargs '{"enable_thinking":false}' \
    --generation-config vllm --no-enable-prefix-caching --enforce-eager "${tools[@]}"
fi

docker ps --filter "name=^/$name$" --format '{{.Names}} {{.Status}} {{.Ports}}'
