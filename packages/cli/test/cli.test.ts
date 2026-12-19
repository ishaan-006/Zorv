import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZorvDoc } from '@zorv/core';
import { WebSocket } from 'ws';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliEntry = resolve(__dirname, '../dist/bin.js');

async function encryptPayload(key: webcrypto.CryptoKey, plaintext: Uint8Array): Promise<Uint8Array> {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext.slice().buffer));
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv, 0);
  out.set(ct, 12);
  return out;
}

async function decryptPayload(key: webcrypto.CryptoKey, enc: Uint8Array): Promise<Uint8Array | null> {
  try {
    const plain = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: enc.subarray(0, 12) }, key, enc.subarray(12).slice().buffer);
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

test('cli loads file, syncs E2EE binary frames, writes back to disk, and watches local edits without echo loop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zorv-cli-test-'));
  const filePath = join(dir, 'notes.md');
  writeFileSync(filePath, 'hello', 'utf8');
  const port = 30000 + Math.floor(Math.random() * 10000);

  const child = spawn(process.execPath, [cliEntry, filePath, '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const shareUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
      let stdout = '';
      const timer = setTimeout(() => rejectUrl(new Error(`CLI timed out. Output: ${stdout}`)), 5000);
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        const match = stdout.match(/http:\/\/localhost:\d+\/\?room=[^\s]+#key=[^\s]+/);
        if (match) {
          clearTimeout(timer);
          resolveUrl(match[0]);
        }
      });
    });

    const parsed = new URL(shareUrl);
    const wsUrl = parsed.searchParams.get('ws')!;
    const keyB64 = new URLSearchParams(parsed.hash.slice(1)).get('key')!;
    const rawKey = Buffer.from(keyB64, 'base64url');
    const key = await webcrypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

    const remoteDoc = await ZorvDoc.create(2n);
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    const receivedTexts: string[] = [];
    ws.on('message', async (raw) => {
      const frame = new Uint8Array(raw as ArrayBuffer);
      const tag = frame[0];
      const plain = await decryptPayload(key, frame.subarray(1));
      if (!plain) return;
      if (tag === 0x01) {
        const svEnc = await encryptPayload(key, remoteDoc.getStateVector());
        const svFrame = new Uint8Array(1 + svEnc.byteLength);
        svFrame[0] = 0x01;
        svFrame.set(svEnc, 1);
        ws.send(svFrame);
      } else if (tag === 0x02) {
        remoteDoc.applyDelta(plain);
        receivedTexts.push(remoteDoc.getText());
      }
    });

    await new Promise<void>((r) => {
      const iv = setInterval(() => {
        if (remoteDoc.getText() === 'hello') {
          clearInterval(iv);
          r();
        }
      }, 20);
    });

    const delta = remoteDoc.insert(5, ' cli');
    const encDelta = await encryptPayload(key, delta);
    const deltaFrame = new Uint8Array(1 + encDelta.byteLength);
    deltaFrame[0] = 0x02;
    deltaFrame.set(encDelta, 1);
    ws.send(deltaFrame);

    await new Promise<void>((r) => {
      const iv = setInterval(() => {
        if (readFileSync(filePath, 'utf8') === 'hello cli') {
          clearInterval(iv);
          r();
        }
      }, 20);
    });

    await new Promise((r) => setTimeout(r, 250));
    writeFileSync(filePath, 'hello cli!', 'utf8');

    await new Promise<void>((r) => {
      const iv = setInterval(() => {
        if (remoteDoc.getText() === 'hello cli!') {
          clearInterval(iv);
          r();
        }
      }, 20);
    });

    await new Promise((r) => setTimeout(r, 150));
    assert.equal(readFileSync(filePath, 'utf8'), 'hello cli!');
    assert.ok(receivedTexts.includes('hello cli!'));

    ws.close();
    remoteDoc.destroy();
  } finally {
    child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});
