import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptFramePayload,
  encryptFramePayload,
  exportKeyBase64Url,
  generateRoomKey,
  importKeyBase64Url,
} from '../.test-dist/crypto.js';

test('AES-256-GCM roundtrip, wrong-key failure, and tampered ciphertext rejection', async () => {
  const key = await generateRoomKey();
  const wrongKey = await generateRoomKey();

  const b64 = await exportKeyBase64Url(key);
  const reimported = await importKeyBase64Url(b64);
  assert.ok(reimported !== null);
  assert.equal(await importKeyBase64Url('invalid-short-key'), null);

  const plaintext = new TextEncoder().encode('secret-crdt-delta-payload');
  const encrypted = await encryptFramePayload(key, plaintext);
  assert.ok(encrypted.byteLength >= 12 + 16 + plaintext.byteLength);

  const decrypted = await decryptFramePayload(reimported, encrypted);
  assert.deepEqual(decrypted, plaintext);

  const wrongResult = await decryptFramePayload(wrongKey, encrypted);
  assert.equal(wrongResult, null);

  const tampered = encrypted.slice();
  tampered[tampered.byteLength - 1] ^= 0xff;
  assert.equal(await decryptFramePayload(key, tampered), null);

  assert.equal(await decryptFramePayload(key, encrypted.subarray(0, 10)), null);

  assert.equal(await importKeyBase64Url('abc+def/ghi='), null);
  const tagA = new Uint8Array([0x02]);
  const tagB = new Uint8Array([0x01]);
  const tagged = await encryptFramePayload(key, plaintext, tagA);
  assert.deepEqual(await decryptFramePayload(key, tagged, tagA), plaintext);
  assert.equal(await decryptFramePayload(key, tagged, tagB), null);
  assert.equal(await decryptFramePayload(key, tagged), null);
});
