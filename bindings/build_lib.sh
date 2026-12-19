#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/bindings/lib"
mkdir -p "${OUT_DIR}"

CXX="${CXX:-g++}"

"${CXX}" -std=c++20 -O2 -fPIC -shared -Wall -Wextra -Werror \
  -I"${ROOT_DIR}/engine/include" \
  "${ROOT_DIR}/engine/src/yata_doc.cpp" \
  "${ROOT_DIR}/engine/src/binary_codec.cpp" \
  "${ROOT_DIR}/engine/src/undo_manager.cpp" \
  "${ROOT_DIR}/engine/wasm_bridge.cpp" \
  -o "${OUT_DIR}/libzorv.so"
