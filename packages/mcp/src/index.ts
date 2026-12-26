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
  {
    name: 'zorv_close_buffer',
    description: 'Close an open CRDT buffer and release its WASM memory',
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

const MAX_UINT32 = 0xffffffff;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireRoomId(args: Record<string, unknown>): string {
  if (typeof args.roomId !== 'string' || args.roomId.length === 0) {
    throw new Error('roomId must be a non-empty string');
  }
  return args.roomId;
}

function requireUint32Int(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_UINT32) {
    throw new Error(`${field} must be an integer between 0 and ${MAX_UINT32}`);
  }
  return value;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'zorv_open_buffer') {
    const roomId = requireRoomId(args);
    let doc = buffers.get(roomId);
    if (!doc) {
      doc = await ZorvDoc.create();
      if (args.initialText !== undefined && typeof args.initialText !== 'string') {
        doc.destroy();
        throw new Error('initialText must be a string');
      }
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
    const doc = requireBuffer(requireRoomId(args));
    return {
      content: [{ type: 'text', text: doc.getText() }],
    };
  }

  if (name === 'zorv_apply_patch') {
    const roomId = requireRoomId(args);
    const doc = requireBuffer(roomId);
    const index = requireUint32Int(args.index, 'index');
    const deleteLen = requireUint32Int(args.deleteLen, 'deleteLen');
    if (typeof args.insertText !== 'string') {
      throw new Error('insertText must be a string');
    }
    const insertText = args.insertText;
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
    const doc = requireBuffer(requireRoomId(args));
    return {
      content: [{ type: 'text', text: JSON.stringify(doc.getStats()) }],
    };
  }

  if (name === 'zorv_close_buffer') {
    const roomId = requireRoomId(args);
    const doc = buffers.get(roomId);
    if (!doc) {
      throw new Error(`Buffer not open for roomId: ${roomId}`);
    }
    doc.destroy();
    buffers.delete(roomId);
    return {
      content: [{ type: 'text', text: `closed:${roomId}` }],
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    sendError(null, -32700, 'Parse error');
    return;
  }
  if (!isPlainObject(parsed) || typeof parsed.method !== 'string') {
    const id = isPlainObject(parsed) ? (parsed.id as string | number | null | undefined) : null;
    sendError(id ?? null, -32600, 'Invalid Request');
    return;
  }
  const req = parsed as unknown as JsonRpcRequest;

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
      const params = isPlainObject(req.params) ? req.params : {};
      if (typeof params.name !== 'string' || !params.name) {
        sendError(req.id, -32602, 'Invalid params: name must be a non-empty string');
        return;
      }
      const args = params.arguments === undefined ? {} : params.arguments;
      if (!isPlainObject(args)) {
        sendError(req.id, -32602, 'Invalid params: arguments must be an object');
        return;
      }
      try {
        const result = await callTool(params.name, args);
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

process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') {
    process.exit(0);
  }
});

rl.on('line', (line) => {
  requestQueue = requestQueue.then(() => handleLine(line));
});

rl.on('close', () => {
  void requestQueue.finally(() => {
    for (const doc of buffers.values()) {
      doc.destroy();
    }
    buffers.clear();
    if (process.stdout.writableLength > 0) {
      process.stdout.once('finish', () => process.exit(0));
      process.stdout.end();
    } else {
      process.exit(0);
    }
  });
});
