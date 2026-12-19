# crdt-studio — Hard Constraints & Engineering Rules

All work in this repository MUST strictly adhere to the following non-negotiable constraints.

## Architecture
- **Local-first P2P**: Collaborative code and Markdown studio with peer-to-peer synchronization and local persistence.

## Zero External CRDT Libraries
- **NO** external CRDT libraries (`Yjs`, `Automerge`, `Loro`, etc.) anywhere in production code (`engine/`, `signaling/`, `web/`).
- `Yjs` is permitted **ONLY** inside `benchmarks/` for comparative benchmarking.

## Core Engine (`engine/`)
- Written in **pure C++20** with **zero** web or browser dependencies.
- Compiled to WebAssembly via **Emscripten** with **ES6 module** output.

## Wire Format
- Custom compact **binary encoding** (varints / little-endian) for all operations and State Vectors.
- **No JSON** over the wire for edits or synchronization payloads.

## Repository Layout
- `engine/` — Pure C++20 core CRDT engine, CMake build configuration, and test suites.
- `signaling/` — Stateless WebSocket SDP/ICE relay server.
- `web/` — Vite + TypeScript frontend, CodeMirror 6 integration, Web Worker, and IndexedDB persistence.
- `benchmarks/` — Performance and size benchmarks (the sole location where `Yjs` is allowed for comparison).

## Code Style & Testing Requirements
- **C++20 Style**: Clean, **uncommented** C++20 code.
- **Compiler Warnings**: Strict warnings enforced (`-Wall -Wextra -Werror`).
- **Fuzz Testing**: Property-based fuzz testing of the C++20 CRDT engine is **mandatory** and must pass before starting any UI work (`web/`).

## Verification Rule
- **Phase Gate**: Do **not** move to the next phase until all builds and tests for the current phase pass and exit with status `0`.
