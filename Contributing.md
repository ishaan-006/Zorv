# Contributing to Zorv

Thank you for your interest in contributing to **Zorv**! Whether this is your first open-source pull request or you are a systems engineer diving into CRDT internals, we're glad to have you here.
If you like this project, please star it. It will help this project to grow and reach ore people.

Zorv is a participating project in **Winter of Code Social (WOCS) 2026** as well as **Social Winter of Code 2026** Please read this guide carefully before claiming an issue or opening a pull request.

---

## Table of Contents

1. [Code of Conduct & Communication](#code-of-conduct--communication)
2. [AI Policy](#ai-policy)
3. [Project Architecture](#project-architecture)
4. [Prerequisites & Local Setup](#prerequisites--local-setup)
5. [Running Tests & Builds](#running-tests--builds)
6. [Code Style & Project Conventions](#code-style--project-conventions)
7. [Contribution Workflow (WOCS 2026)](#contribution-workflow-wocs-2026)
8. [Labeling & Difficulty Levels](#labeling--difficulty-levels)

---

## Code of Conduct & Communication

- **Keep discussions public:** Ask questions, share progress, and discuss designs either on **GitHub Issues / PRs** or inside the **Zorv project forum** (`#find-a-project`) on the Code Social Discord server. Please avoid private DMs or separate WhatsApp groups so other contributors can learn from previous conversations.
- **Be respectful and collaborative:** Many contributors are making their first open-source PRs—give constructive, actionable feedback and ask questions freely.

---

## AI Policy

Zorv **allows AI-assisted contributions** with strict verification requirements:

- You **may** use AI tools to explore the codebase, brainstorm designs, write boilerplate tests, or draft code.
- You **must** understand and be able to explain every line of code you submit during PR review.
- You **must** run the relevant local builds and test suites before opening a PR.
- **Blind, auto-generated, or mass-submitted PRs are strictly prohibited** and will be closed without review.

---

## Project Architecture

Zorv is organized as an npm workspaces monorepo alongside a pure C++20 core engine and native bindings:

| Path | Description |
| :--- | :--- |
| `engine/` | Pure C++20 Fugue/YATA CRDT core (`YataDoc`, `ZorvMap`, `ZorvList`, `MarkSet`, `UndoManager`), fuzz tests, and Emscripten WASM build script (`build_wasm.sh`). |
| `packages/core/` | `@zorv/core` — TypeScript/JS wrapper around `crdt_engine.wasm`. |
| `packages/codemirror/` | `@zorv/codemirror` — CodeMirror 6 binding with incremental mapping and echo-loop prevention. |
| `packages/cli/` | `@zorv/cli` — One-command live file-sharing CLI (`npx zorv <file>`). |

## Verified local setup and test commands

The commands in this section are taken from the current `package.json` files and `playwright.config.ts`. Use them when the broader guidance above and a package script disagree, and update this section if scripts change.

### Install

From the repository root:

```bash
npm install
```

The root package is an npm workspaces monorepo covering `packages/*`, `web`, `signaling`, `engine` and `bindings`. The project uses Node.js 18 or newer.

### Build and typecheck

```bash
npm run build
npm run typecheck
```

`npm run build` builds the `@zorv/engine` workspace first, then the `web` workspace. `npm run typecheck` runs the engine TypeScript check with `tsc --noEmit`.

### Unit and integration tests

Engine tests:

```bash
npm test -w @zorv/engine
```

Web tests:

```bash
npm test -w web
```

Run the suite for each workspace you changed. For engine or CRDT changes, include the engine test result in the pull request. For UI changes, include the web test result and note any browser checks you performed.

### End-to-end tests

Install the Playwright browser once, then run the end-to-end suite from the repository root:

```bash
npx playwright install chromium
npx playwright test
```

The Playwright configuration starts the web app on `http://localhost:5173` and the signaling server on `http://localhost:3001`, reusing existing local servers when they are already running. If a port is already in use by another process, stop that process or update your local configuration before rerunning the suite.

### Environment files

There is no committed `.env.example` in the repository root at the time of writing, so do not rely on copying one. Create local environment files only for the workspace you are running, using the variable names in that workspace code or README. Never commit real secrets, API keys or production URLs with credentials.

For local development, the default ports are:

| Service | Default local address |
| --- | --- |
| Web app | `http://localhost:5173` |
| Signaling server | `http://localhost:3001` |

### Troubleshooting local setup

- If `npm install` fails, confirm Node.js is version 18 or newer and remove stale `node_modules` folders before reinstalling.
- If the build fails in `@zorv/engine`, run `npm run typecheck` and fix TypeScript errors before debugging the web build.
- If Playwright cannot start its servers, check whether ports `5173` and `3001` are already used by another process.
- If Playwright reports a missing browser executable, run `npx playwright install chromium` again.
- If tests pass locally but fail in CI, include your Node.js version, operating system and exact command in the pull request so maintainers can reproduce the difference.

### Pull request expectations

- Link the issue, for example `Fixes #29`.
- Keep the change scoped to one issue where practical.
- List the exact commands you ran and their results.
- For documentation changes, confirm commands and file paths against the current repository before submitting.
- Do not commit secrets, local environment files, build output or test artifacts.
| `packages/mcp/` | `@zorv/mcp` — Model Context Protocol server for conflict-free multi-agent AI editing. |
| `packages/adapters/` | SQLite and Redis persistence adapters. |
| `web/` | Browser-based collaborative studio (React, TypeScript, Vite, CodeMirror 6, Web Worker, IndexedDB, AES-256-GCM E2EE). |
| `signaling/` | Stateless WebSocket SDP/ICE signaling relay server (`ws`, Docker). |
| `bindings/` | Native Python (`ctypes`) and Go (`cgo`) bindings wrapping `libzorv.so`. |
| `benchmarks/` | Reproducible Node.js benchmark suite comparing Zorv WASM against Yjs. |
| `e2e/` | Playwright end-to-end browser tests. |

---

## Prerequisites & Local Setup

### Required Tools
- **Node.js** `>= 20` and **npm** `>= 10`
- **Git**

### Optional Tools (only needed if modifying `engine/` or `bindings/`)
- **C++20 compiler:** `g++` or `clang++`
- **Emscripten (`emcc`):** to rebuild `crdt_engine.wasm`
- **Python 3** (for `bindings/python`)
- **Go** (for `bindings/go`)

### Setup Steps

1. **Fork and clone the repository:**
   ```bash
   git clone https://github.com/<your-username>/zorv.git
   cd zorv
   ```

2. **Install all workspace dependencies from the repo root:**
   ```bash
   npm ci
   ```

3. **Build workspace packages and the web studio:**
   ```bash
   npm run build --workspaces
   ```

4. **Start the local web studio:**
   ```bash
   cd web
   npm run dev
   ```
   Open the local URL printed by Vite (defaults to `http://localhost:5173`). Open it in two browser tabs to test **Local Multi-Tab (`BroadcastChannel`)** syncing with zero server setup.

*(Optional)* To test cross-device WebRTC locally, run the signaling server in a separate terminal:
```bash
cd signaling
npm run dev
```

---

## Running Tests & Builds

Before opening a pull request, run the checks relevant to the areas you changed:

### TypeScript / JS Packages & Web App
```bash
# Typecheck and build all workspaces
npm run build --workspaces

# Run Node.js unit/integration tests
npm test --workspaces
```

### Browser End-to-End Tests (Playwright)
```bash
npx playwright test
```

### C++20 Engine (if touching `engine/`)
```bash
# Compile & run unit and property-based fuzz tests (GCC or Clang)
g++ -std=c++20 -O2 -Wall -Wextra -Werror -Iengine/include engine/src/*.cpp engine/tests/*.cpp -o /tmp/zorv_tests
/tmp/zorv_tests

# Rebuild the canonical WASM artifact (requires Emscripten)
./engine/build_wasm.sh
```

### Native Bindings (if touching `bindings/`)
```bash
# Python
python3 bindings/python/test_convergence.py

# Go
cd bindings/go && go test ./...
```

---

## Code Style & Project Conventions

- **C++20 (`engine/`):**
  - Must compile cleanly with `-std=c++20 -O2 -Wall -Wextra -Werror` on both **GCC** and **Clang**.
  - Avoid unnecessary comments inside `engine/include/`, `engine/src/`, `engine/tests/`, and `engine/wasm_bridge.cpp`. Keep code self-documenting.
  - Run `./engine/build_wasm.sh` if you modify the engine or C ABI so `packages/core/src/wasm/` stays in sync.
- **TypeScript / React (`web/`, `packages/`, `signaling/`):**
  - Strict TypeScript (`npx tsc --noEmit` must pass with zero errors).
  - Never commit secrets, `.env` files, or private keys.
  - Keep `yjs` strictly isolated inside `benchmarks/package.json`—do not add external CRDT dependencies to `@zorv/core` or `web/`.
- **Commits & Branches:**
  - Create a feature branch from `main`:
    ```bash
    git checkout -b feat/short-description
    ```
  - Use clear, concise commit messages (e.g., `feat(adapters): add PostgreSQL persistence adapter`, `fix(cli): preserve sender peerId on relayed presence`).

---

## Contribution Workflow (WOCS 2026)

1. **Find an issue:** Browse open GitHub Issues and look for `level 1`, `level 2`, or `level 3` labels.
2. **Claim the issue first:** Leave a comment explaining briefly how you plan to approach it, and wait to be assigned before starting major work so efforts aren't duplicated.
3. **Implement your changes:** Keep PRs focused on a single issue. Do not include unrelated formatting changes.
4. **Verify locally:** Run the relevant build and test commands listed above.
5. **Open a Pull Request:**
   - Reference the issue in your PR description (e.g., `Closes #42`).
   - Include a brief summary of what changed and how you tested it.
   - Make sure all **GitHub Actions CI checks** pass.
6. **Respond to review feedback:** Mentors or Project Admins will review your PR and may request updates. Once approved and labeled, it will be merged into `main`.

> **Stale claims:** If you are assigned to an issue and can no longer work on it, please leave a comment so we can free it up for another contributor.

---

## Labeling & Difficulty Levels

For **Winter of Code Social (WOCS) 2026**, every eligible merged PR must carry the **`WOCS`** label and **one** difficulty label **before merging**:

| Label | Scope | WOCS Points |
| :--- | :--- | :---: |
| `level 1` | Docs, README improvements, small bug fixes, beginner-friendly tasks | 2 points |
| `level 2` | Moderate features, new adapters, UI improvements, test suites | 5 points |
| `level 3` | Complex features, editor bindings, native bindings, core CRDT/engine work | 11 points |

*Note: Difficulty labels are assigned at the discretion of Project Admins and Mentors. Once a PR is merged, its assigned level is final.*

---

Happy building! 🚀
