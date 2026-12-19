#!/usr/bin/env node
import { webcrypto } from 'node:crypto';
import { existsSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { ZorvDoc } from '@zorv/core';
import { WebSocket, WebSocketServer } from 'ws';

type CryptoKey = webcrypto.CryptoKey;

const FRAME_STATE_VECTOR = 0x01;
const FRAME_DELTA = 0x02;
const FRAME_PRESENCE = 0x03;
const IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function computeMinimalDiff(
  prev: string,
  next: string,
): { from: number; to: number; insert: string } | null {
  if (prev === next) {
    return null;
  }
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start += 1;
  }
  if (
    start > 0 &&
    ((start < prev.length && isLowSurrogate(prev.charCodeAt(start))) ||
      (start < next.length && isLowSurrogate(next.charCodeAt(start)))) &&
    isHighSurrogate(prev.charCodeAt(start - 1))
  ) {
    start -= 1;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (prevEnd > start && nextEnd > start && prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  if (
    (prevEnd > start && prevEnd < prev.length && isHighSurrogate(prev.charCodeAt(prevEnd - 1)) && isLowSurrogate(prev.charCodeAt(prevEnd))) ||
    (nextEnd > start && nextEnd < next.length && isHighSurrogate(next.charCodeAt(nextEnd - 1)) && isLowSurrogate(next.charCodeAt(nextEnd)))
  ) {
    prevEnd += 1;
    nextEnd += 1;
  }
  return {
    from: start,
    to: prevEnd,
    insert: next.slice(start, nextEnd),
  };
}

async function encryptPayload(key: CryptoKey, plaintext: Uint8Array, tag: number): Promise<Uint8Array> {
  const iv = webcrypto.getRandomValues(new Uint8Array(IV_BYTES));
  const aad = new Uint8Array([tag]);
  const ciphertext = new Uint8Array(
    await webcrypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad.buffer },
      key,
      plaintext.slice().buffer,
    ),
  );
  const out = new Uint8Array(IV_BYTES + ciphertext.byteLength);
  out.set(iv, 0);
  out.set(ciphertext, IV_BYTES);
  return out;
}

async function decryptPayload(key: CryptoKey, encrypted: Uint8Array, tag: number): Promise<Uint8Array | null> {
  if (encrypted.byteLength < IV_BYTES + GCM_TAG_BYTES) {
    return null;
  }
  const iv = encrypted.slice(0, IV_BYTES);
  const ciphertext = encrypted.slice(IV_BYTES);
  const aad = new Uint8Array([tag]);
  try {
    const plain = await webcrypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad.buffer },
      key,
      ciphertext.buffer,
    );
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

function rawDataToUint8Array(raw: Buffer | ArrayBuffer | Buffer[]): Uint8Array {
  if (Array.isArray(raw)) {
    return new Uint8Array(Buffer.concat(raw));
  }
  if (raw instanceof Buffer) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return new Uint8Array(raw);
}

function atomicWriteFile(filePath: string, content: string): void {
  const tmpPath = `${filePath}.zorv-${process.pid}-${Date.now()}.tmp`;
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, filePath);
}

function encodeFrame(tag: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(1 + payload.byteLength);
  frame[0] = tag;
  frame.set(payload, 1);
  return frame;
}

function parseArgs(argv: string[]): {
  filePath: string;
  baseUrl: string;
  host: string;
  port: number;
  relayUrl?: string;
} {
  let filePath = '';
  let baseUrl = 'http://localhost:5173';
  let host = '127.0.0.1';
  let port = 8080;
  let relayUrl: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg === '--host' && argv[i + 1]) {
      host = argv[++i];
    } else if (arg === '--port' && argv[i + 1] !== undefined) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
        port = parsed;
      }
    } else if (arg === '--relay' && argv[i + 1]) {
      relayUrl = argv[++i];
    } else if (!arg.startsWith('-')) {
      filePath = arg;
    }
  }

  if (!filePath) {
    console.error('Usage: zorv <file> [--url <web-url>] [--host <addr>] [--port <num>] [--relay <wss-url>]');
    process.exit(1);
  }

  return { filePath: resolve(filePath), baseUrl: baseUrl.replace(/\/+$/, ''), host, port, relayUrl };
}

async function main(): Promise<void> {
  const { filePath, baseUrl, host, port, relayUrl } = parseArgs(process.argv.slice(2));

  if (!existsSync(filePath)) {
    writeFileSync(filePath, '', 'utf8');
  }

  const initialText = readFileSync(filePath, 'utf8');
  const doc = await ZorvDoc.create();
  if (initialText.length > 0) {
    doc.insert(0, initialText);
  }

  const roomBytes = webcrypto.getRandomValues(new Uint8Array(4));
  const roomId = `studio-${Buffer.from(roomBytes).toString('hex')}`;
  const roomKey = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const rawKey = new Uint8Array(await webcrypto.subtle.exportKey('raw', roomKey));
  const keyB64 = toBase64Url(rawKey);

  const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
  const wss = new WebSocketServer({ host, port, maxPayload: MAX_PAYLOAD_BYTES });
  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => rejectListen(err);
    wss.once('error', onError);
    wss.once('listening', () => {
      wss.off('error', onError);
      resolveListen();
    });
  });
  wss.on('error', (err) => {
    console.error('WebSocket server error:', err);
  });
  const actualPort = (wss.address() as { port: number }).port;
  const rawDisplayHost = host === '0.0.0.0' || host === '127.0.0.1' ? 'localhost' : host;
  const displayHost = rawDisplayHost.includes(':') ? `[${rawDisplayHost}]` : rawDisplayHost;
  const localWsUrl = `ws://${displayHost}:${actualPort}`;
  const effectiveWsUrl = relayUrl ?? localWsUrl;
  const wsParam = encodeURIComponent(effectiveWsUrl);
  const shareUrl = `${baseUrl}/?room=${roomId}&mode=ws-relay&ws=${wsParam}#key=${keyB64}`;

  let lastWrittenText = initialText;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  function broadcastFrame(frame: Uint8Array, exclude?: WebSocket): void {
    for (const client of wss.clients) {
      if (client !== exclude && client.readyState === WebSocket.OPEN) {
        client.send(frame);
      }
    }
  }

  async function syncFromDisk(): Promise<void> {
    let diskText: string;
    try {
      diskText = readFileSync(filePath, 'utf8');
    } catch {
      return;
    }
    if (diskText === lastWrittenText) {
      return;
    }
    const currentDocText = doc.getText();
    const diff = computeMinimalDiff(currentDocText, diskText);
    if (!diff) {
      lastWrittenText = diskText;
      return;
    }

    const deltas: Uint8Array[] = [];
    if (diff.to > diff.from) {
      const delDelta = doc.delete(diff.from, diff.to - diff.from);
      if (delDelta.byteLength > 0) {
        deltas.push(delDelta);
      }
    }
    if (diff.insert.length > 0) {
      const insDelta = doc.insert(diff.from, diff.insert);
      if (insDelta.byteLength > 0) {
        deltas.push(insDelta);
      }
    }

    lastWrittenText = doc.getText();
    for (const delta of deltas) {
      const encrypted = await encryptPayload(roomKey, delta, FRAME_DELTA);
      broadcastFrame(encodeFrame(FRAME_DELTA, encrypted));
    }
  }

  wss.on('connection', (ws) => {
    void (async () => {
      try {
        const sv = doc.getStateVector();
        const encSv = await encryptPayload(roomKey, sv, FRAME_STATE_VECTOR);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encodeFrame(FRAME_STATE_VECTOR, encSv));
        }
      } catch (err) {
        console.error('Failed to send initial state vector:', err);
      }
    })();

    ws.on('message', (raw, isBinary) => {
      if (!isBinary) {
        return;
      }
      void (async () => {
        try {
          const data = rawDataToUint8Array(raw);
          if (data.byteLength === 0) {
            return;
          }
          const tag = data[0];
          const body = data.subarray(1);

          if (tag === FRAME_STATE_VECTOR) {
            const plainSv = await decryptPayload(roomKey, body, FRAME_STATE_VECTOR);
            if (!plainSv) {
              return;
            }
            const delta = doc.encodeDelta(plainSv);
            if (delta.byteLength > 0) {
              const encrypted = await encryptPayload(roomKey, delta, FRAME_DELTA);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(encodeFrame(FRAME_DELTA, encrypted));
              }
            }
            return;
          }

          if (tag === FRAME_PRESENCE) {
            const plainPresence = await decryptPayload(roomKey, body, FRAME_PRESENCE);
            if (!plainPresence) {
              return;
            }
            broadcastFrame(data, ws);
            return;
          }

          if (tag === FRAME_DELTA) {
            const plain = await decryptPayload(roomKey, body, FRAME_DELTA);
            if (!plain) {
              return;
            }
            await syncFromDisk();
            const integrated = doc.applyDelta(plain);
            if (integrated > 0) {
              const nextText = doc.getText();
              if (nextText !== lastWrittenText) {
                lastWrittenText = nextText;
                atomicWriteFile(filePath, nextText);
              }
              broadcastFrame(data, ws);
            }
          }
        } catch (err) {
          console.error('Error handling WebSocket message:', err);
        }
      })();
    });
  });

  const targetName = basename(filePath);
  const watcher = watch(dirname(filePath), (_eventType, filename) => {
    if (filename && filename.toString() !== targetName) {
      return;
    }
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void syncFromDisk().catch((err) => {
        console.error('Failed to sync file changes:', err);
      });
    }, 80);
  });
  watcher.on('error', (err) => {
    console.error('File watcher error:', err);
  });

  console.log('');
  console.log(`Zorv E2EE live sync active for ${basename(filePath)} (${filePath})`);
  console.log(`WebSocket sync server listening on ws://${host}:${actualPort}`);
  if (relayUrl) {
    console.log(`Remote relay URL: ${relayUrl}`);
  } else {
    console.log('For remote teammates, expose this port via Cloudflare Tunnel:');
    console.log(`  cloudflared tunnel --url http://localhost:${actualPort}`);
  }
  console.log('');
  console.log('Shareable E2EE Room URL (copy & open in any browser):');
  console.log(`  ${shareUrl}`);
  console.log('');
  console.log('Press Ctrl+C to stop.');

  const shutdown = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    watcher.close();
    wss.close();
    doc.destroy();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
