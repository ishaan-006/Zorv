#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { ZorvDoc } from '@zorv/core';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const buffers = new Map<string, ZorvDoc>();

const TOOLS = [
  {
    name: 'zorv_open_buffer',
    description: 'Open or initialize a live CRDT buffer for a roomId',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: 'Unique buffer / room identifier' },
        initialText: { type: 'string', description: 'Optional initial text when creating a new buffer' },
      },
      required: ['roomId'],
    },
  },
  {
    name: 'zorv_read_buffer',
    description: 'Read the current converged text of a CRDT buffer',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: 'Unique buffer / room identifier' },
      },
      required: ['roomId'],
    },
  },
  {
    name: 'zorv_apply_patch',
    description: 'Apply an atomic delete and insert patch at a character index',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: 'Unique buffer / room identifier' },
        index: { type: 'number', description: 'Zero-based character offset' },
        deleteLen: { type: 'number', description: 'Number of characters to delete at index' },
        insertText: { type: 'string', description: 'Text to insert at index after deletion' },
      },
      required: ['roomId', 'index', 'deleteLen', 'insertText'],
    },
  },
  {
    name: 'zorv_get_stats',
    description: 'Get live CRDT statistics (activeChars, tombstoneChars, blockCount, rawBytes, compressedBytes)',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: 'Unique buffer / room identifier' },
      },
      required: ['roomId'],
    },
  },
];

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id: string | number | null | undefined, result: unknown): void {
  if (id === undefined) {
    return;
  }
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id: string | number | null | undefined, code: number, message: string): void {
  if (id === undefined) {
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function requireBuffer(roomId: string): ZorvDoc {
  const doc = buffers.get(roomId);
  if (!doc) {
    throw new Error(`Buffer not open for roomId: ${roomId}`);
  }
  return doc;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'zorv_open_buffer') {
    const roomId = String(args.roomId ?? '');
    if (!roomId) {
      throw new Error('roomId is required');
    }
    let doc = buffers.get(roomId);
    if (!doc) {
      doc = await ZorvDoc.create();
      if (typeof args.initialText === 'string' && args.initialText.length > 0) {
        doc.insert(0, args.initialText);
      }
      buffers.set(roomId, doc);
    }
    return {
      content: [{ type: 'text', text: doc.getText() }],
    };
  }

  if (name === 'zorv_read_buffer') {
    const doc = requireBuffer(String(args.roomId ?? ''));
    return {
      content: [{ type: 'text', text: doc.getText() }],
    };
  }

  if (name === 'zorv_apply_patch') {
    const roomId = String(args.roomId ?? '');
    const doc = requireBuffer(roomId);
    const index = Number(args.index ?? 0);
    const deleteLen = Number(args.deleteLen ?? 0);
    const insertText = String(args.insertText ?? '');
    if (!Number.isFinite(index) || index < 0 || !Number.isFinite(deleteLen) || deleteLen < 0) {
      throw new Error('index and deleteLen must be non-negative numbers');
    }
    if (deleteLen > 0) {
      doc.delete(index, deleteLen);
    }
    if (insertText.length > 0) {
      doc.insert(index, insertText);
    }
    return {
      content: [{ type: 'text', text: doc.getText() }],
    };
  }

  if (name === 'zorv_get_stats') {
    const doc = requireBuffer(String(args.roomId ?? ''));
    return {
      content: [{ type: 'text', text: JSON.stringify(doc.getStats()) }],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let requestQueue: Promise<void> = Promise.resolve();

async function handleLine(line: string): Promise<void> {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    sendError(null, -32700, 'Parse error');
    return;
  }

  try {
    if (req.method === 'initialize') {
      sendResult(req.id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: '@zorv/mcp', version: '0.1.0' },
      });
      return;
    }

    if (req.method === 'notifications/initialized') {
      return;
    }

    if (req.method === 'ping') {
      sendResult(req.id, {});
      return;
    }

    if (req.method === 'tools/list') {
      sendResult(req.id, { tools: TOOLS });
      return;
    }

    if (req.method === 'tools/call') {
      const params = req.params ?? {};
      const name = String(params.name ?? '');
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await callTool(name, args);
        sendResult(req.id, result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendResult(req.id, {
          content: [{ type: 'text', text: message }],
          isError: true,
        });
      }
      return;
    }

    sendError(req.id, -32601, `Method not found: ${req.method}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendError(req.id, -32603, message);
  }
}

rl.on('line', (line) => {
  requestQueue = requestQueue.then(() => handleLine(line));
});

rl.on('close', () => {
  void requestQueue.finally(() => {
    for (const doc of buffers.values()) {
      doc.destroy();
    }
    buffers.clear();
    process.exit(0);
  });
});
