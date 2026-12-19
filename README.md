# Zorv (CRDT STUDIO)

Local-first peer-to-peer collaborative code and Markdown studio built on a custom C++20 YATA/Fugue-inspired CRDT engine compiled to WebAssembly.

## Architecture Overview

```text
+-----------------------------------------------------------------------+
|  Browser Main Thread (React + CodeMirror 6)                           |
|  - Local editor transactions & remote cursor/text patches             |
|  - Chaos Inspector (latency/drop simulation & live CRDT stats)        |
+-----------------------------------+-----------------------------------+
                                    | postMessage (binary deltas)
                                    v
+-----------------------------------------------------------------------+
|  Dedicated Web Worker (web/src/worker/crdt.worker.ts)                 |
|  - Zorv C++20 -> Emscripten ES6 WASM (46.03 KiB crdt_engine.wasm)    |
|  - B+ Tree block index, RLE coalescing, varint binary codec           |
+-----------------+---------------------------------+-------------------+
                  |                                 |
                  v                                 v
+---------------------------------+   +---------------------------------+
|  IndexedDB Persistence          |   |  P2P Transport Layer            |
|  - Local binary snapshot log    |   |  - WebRTC DataChannels (Mesh)   |
|  - Offline-first boot & reload  |   |  - BroadcastChannel (same-tab)  |
+---------------------------------+   |  - WebSocket SDP/ICE Signaling  |
                                      +---------------------------------+
```

### Core Engineering Principles
- **Local-first P2P**: Collaborative editing with peer-to-peer synchronization and IndexedDB local persistence.
- **Zero External CRDT Libraries**: Custom CRDT implementation with **no** `Yjs`, `Automerge`, or `Loro` in production code (`engine/`, `signaling/`, `web/`). `Yjs` is permitted **only** inside `benchmarks/` for comparative benchmarking.
- **Pure C++20 Engine**: Core CRDT engine in `engine/` with zero web or browser dependencies, compiled to WebAssembly via Emscripten (`-std=c++20 -O3 -flto -Wall -Wextra -Werror`) with ES6 module output.
- **Compact Binary Wire Format**: Custom varint/little-endian binary encoding for operations and State Vectors (no JSON over the wire for edits or synchronization payloads).

## Repository Layout

- `engine/` — Pure C++20 core CRDT engine, CMake build configuration, Emscripten build script, and property-based fuzz test suite.
- `signaling/` — Stateless WebSocket SDP/ICE relay server (`Dockerfile` included).
- `web/` — Vite + React + TypeScript frontend, CodeMirror 6 integration, Web Worker, IndexedDB persistence, and Vercel/Cloudflare deployment configs.
- `benchmarks/` — Comparative benchmark suite (`Yjs` allowed here only) and raw CSV output.

## Build & Test Commands

### 1. C++20 Engine & Property-Based Fuzz Tests (GCC/Clang)
```bash
cmake -S engine -B engine/build
cmake --build engine/build
ctest --test-dir engine/build --output-on-failure
```

### 2. Emscripten WebAssembly Build
Requires Emscripten (`em++`):
```bash
./engine/build_wasm.sh
```
Outputs `web/src/worker/wasm/crdt_engine.js` and `web/src/worker/wasm/crdt_engine.wasm`.

### 3. Signaling Server
```bash
cd signaling
npm install
npm run build
npm start
```
Or via Docker:
```bash
docker build -t zorv-signaling ./signaling
docker run -p 8080:8080 zorv-signaling
```

### 4. Web Frontend (Dev & Production Build)
```bash
cd web
npm install
npm run typecheck
npm run dev      # local dev server
npm run build    # outputs web/dist/
```

### 5. Benchmarks
```bash
cd benchmarks
npm install
cd ..
node benchmarks/run_bench.mjs
```
Outputs a Markdown summary table to stdout and raw metrics to `benchmarks/results.csv`.

## Free-Tier Deployment Guide

### Frontend (`web/`) — Vercel or Cloudflare Pages
Both platforms provide free static hosting with automatic HTTPS and global CDN:
- **Vercel**:
  - Keep **Root Directory** at the repository root (`.`).
  - Root `vercel.json` configures `npm ci`, builds `@zorv/core`, `@zorv/codemirror`, and `crdt-studio-web`, serves `web/dist`, and sets SPA fallback rewrites (`/(.*) -> /index.html`), `COOP` headers, and immutable asset caching.
- **Cloudflare Pages**:
  - Set **Root Directory** to `web`.
  - Build Command: `npm run build` | Build Output Directory: `dist`.
  - `web/public/_headers` configures `COOP`/`COEP` headers and immutable asset caching alongside Cloudflare's built-in SPA fallback.

### Signaling Server (`signaling/`) — Render or Fly.io
`signaling/Dockerfile` packages the stateless WebSocket SDP/ICE relay on Node 22 Alpine (port `8080`):
- **Render**: Create a new **Web Service** from the repository, set **Root Directory** to `signaling`, Runtime to **Docker**, and select the Free instance tier.
- **Fly.io**: Run `fly launch` inside `signaling/` using `signaling/Dockerfile` (exposed port `8080`).

Set the resulting `wss://...` signaling URL in `VITE_SIGNALING_URL` (see [web/.env.example](./web/.env.example)) when deploying across devices.

### NAT Traversal & TURN Relay
By default, WebRTC uses `stun:stun.l.google.com:19302` for ICE discovery. Peers behind symmetric NATs or strict corporate firewalls require a TURN relay—configure `VITE_TURN_URL`, `VITE_TURN_USER`, and `VITE_TURN_PASS` in your deployment environment (no hardcoded public TURN credentials are baked into the client bundle).

## Benchmark Results

Measured with `node --expose-gc benchmarks/run_bench.mjs` (Node.js v26.14.0, comparing `web/src/worker/wasm/crdt_engine.wasm` with `-sINITIAL_MEMORY=2MB` against `yjs`):

- **Exact apples-to-apples metrics**: `Binary Delta Wire Size (bytes)` and `p99 Local Insert Latency (ms)`.
- **Memory metrics**: `Structural Est. (B/char)` is an engine-reported estimate (Zorv uses `128 B/block + rawBytes`; Yjs uses `Y.encodeStateAsUpdate` bytes/char). `Allocated Mem Growth (B/char)` measures actual WASM linear memory page growth (with the active WASM base reservation noted) vs. Node `heapUsed` delta after `global.gc()`.

| Trace | Engine | Ops/sec | Structural Est. (B/char) | Allocated Mem Growth (B/char) | Binary Delta Wire Size (bytes) | p99 Local Insert Latency (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Trace A: 50k Sequential Inserts | Zorv C++20 WASM | 1,451,837 | 1.00 | 27.53 (+2 MiB base) | 50,008 | 0.0032 |
| Trace A: 50k Sequential Inserts | Yjs (JS) | 413,179 | 1.00 | 70.67 | 50,018 | 0.0075 |
| Trace B: 50k Random Inserts/Deletes | Zorv C++20 WASM | 614,012 | 226.90 | 323.42 (+4 MiB base) | 481,462 | 0.0068 |
| Trace B: 50k Random Inserts/Deletes | Yjs (JS) | 162,657 | 31.05 | 921.44 | 616,635 | 0.0207 |
| Trace C: 2-Peer Anti-Entropy Merge (10k ops) | Zorv C++20 WASM | 746,128 | 177.85 | 0.00 (+24 MiB base) | 94,764 | 0.0049 |
| Trace C: 2-Peer Anti-Entropy Merge (10k ops) | Yjs (JS) | 446,694 | 21.00 | 1356.53 | 129,063 | 0.0124 |

Raw CSV data is stored in [benchmarks/results.csv](./benchmarks/results.csv).
