# @zorv/cli

Zero-database local file E2EE live sync CLI powered by `@zorv/core`.

## Usage

```bash
npx zorv README.md
```

### Options

- `--url <web-url>` — Base URL of the Zorv web app (default: `http://localhost:5173`).
- `--host <addr>` — Interface address to bind (default: `127.0.0.1`; pass `0.0.0.0` or your LAN IP for local network access).
- `--port <num>` — WebSocket port to bind (default: `8080`).
- `--relay <wss-url>` — External WebSocket relay URL to embed in the shareable room link.

### Remote Teammates (Cloudflare Tunnel)

To share a local file with remote teammates without deploying a relay:

```bash
cloudflared tunnel --url http://localhost:8080
```
