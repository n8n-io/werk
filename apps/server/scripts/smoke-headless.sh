#!/usr/bin/env bash
# Exercise the extracted package without a checkout, install, credentials or network.
set -euo pipefail
image=${1:-loop-headless:prototype}
container=$(docker create --platform linux/amd64 "$image")
trap 'docker rm "$container" >/dev/null' EXIT

docker cp "$container:/opt/loop/." - | docker run --rm -i --platform linux/amd64 \
  --network none --user node node:24.21.0-bookworm sh -ec '
    mkdir /tmp/runtime
    cd /tmp/runtime
    tar xf -
    export N8N_WERK_DATA_DIR=/tmp/data
    export N8N_WERK_SECRET_KEY=$(openssl rand -base64 32)
    export TELEMETRY_DISABLED=1
    export DO_NOT_TRACK=1
    export WERK_TEST=1
    node --import tsx --import ./packages/host/raw-loader.mjs apps/server/src/main.ts >/dev/null &
    pid=$!
    for i in $(seq 1 60); do
      kill -0 "$pid" || exit 1
      if curl -fs --max-time 1 http://127.0.0.1:4317/healthz; then
        kill -TERM "$pid"
        wait "$pid"
        exit 0
      fi
      sleep 1
    done
    echo "Server did not become healthy" >&2
    exit 1
  '
