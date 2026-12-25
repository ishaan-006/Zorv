#!/usr/bin/env bash
set -euo pipefail

if ! command -v em++ >/dev/null 2>&1; then
  if [ -f /etc/profile.d/emscripten.sh ]; then
    source /etc/profile.d/emscripten.sh
  elif [ -x /usr/lib/emscripten/em++ ]; then
    export PATH="/usr/lib/emscripten:$PATH"
  fi
fi

mkdir -p packages/core/src/wasm web/src/worker/wasm

em++ \
  -std=c++20 -O3 -flto -Wall -Wextra -Werror \
  -Iengine/include \
  engine/src/yata_doc.cpp engine/src/binary_codec.cpp engine/src/undo_manager.cpp engine/wasm_bridge.cpp \
  -sWASM_BIGINT=1 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker,web -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=2MB \
  -sEXPORTED_FUNCTIONS='["_malloc","_free"]' \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPU32"]' \
  -o packages/core/src/wasm/crdt_engine.js

cp packages/core/src/wasm/crdt_engine.js web/src/worker/wasm/crdt_engine.js
cp packages/core/src/wasm/crdt_engine.wasm web/src/worker/wasm/crdt_engine.wasm
