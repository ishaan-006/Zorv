# @zorv/mcp

Model Context Protocol (MCP) stdio server enabling multiple AI coding agents and humans to edit the same live CRDT buffer concurrently via `@zorv/core`.

## Client Registration

Add `@zorv/mcp` to your MCP client configuration (`claude_desktop_config.json`, `.mcp.json`, or IDE settings):

```json
{
  "mcpServers": {
    "zorv": {
      "command": "npx",
      "args": ["-y", "@zorv/mcp"]
    }
  }
}
```

## Exposed Tools

- `zorv_open_buffer(roomId, initialText?)` — Open or initialize a CRDT buffer for `roomId`.
- `zorv_read_buffer(roomId)` — Read the current converged buffer text.
- `zorv_apply_patch(roomId, index, deleteLen, insertText)` — Apply an atomic delete + insert patch.
- `zorv_get_stats(roomId)` — Inspect active characters, tombstones, RLE block count, and binary wire size.
