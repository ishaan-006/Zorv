const IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64url: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) {
    return null;
  }
  try {
    const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export async function generateRoomKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function exportKeyBase64Url(key: CryptoKey): Promise<string> {
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  return toBase64Url(raw);
}

export async function importKeyBase64Url(b64url: string): Promise<CryptoKey | null> {
  const raw = fromBase64Url(b64url);
  if (!raw || raw.byteLength !== 32) {
    return null;
  }
  try {
    return await crypto.subtle.importKey('raw', raw.buffer as ArrayBuffer, { name: 'AES-GCM' }, true, [
      'encrypt',
      'decrypt',
    ]);
  } catch {
    return null;
  }
}

export type RoomKeyStatus = 'active' | 'insecure-context' | 'missing-or-invalid';

export async function getOrCreateRoomKeyStateFromHash(): Promise<{
  key: CryptoKey | null;
  status: RoomKeyStatus;
}> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return { key: null, status: 'insecure-context' };
  }
  const url = new URL(window.location.href);
  const hashRaw = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
  const hashParams = new URLSearchParams(hashRaw);
  if (hashParams.has('key')) {
    const existing = hashParams.get('key')?.trim() ?? '';
    if (!existing) {
      return { key: null, status: 'missing-or-invalid' };
    }
    const imported = await importKeyBase64Url(existing);
    return { key: imported, status: imported ? 'active' : 'missing-or-invalid' };
  }

  const key = await generateRoomKey();
  const encoded = await exportKeyBase64Url(key);
  hashParams.set('key', encoded);
  url.hash = `#${hashParams.toString()}`;
  window.history.replaceState(null, '', url.toString());
  return { key, status: 'active' };
}

export async function getOrCreateRoomKeyFromHash(): Promise<CryptoKey | null> {
  const { key } = await getOrCreateRoomKeyStateFromHash();
  return key;
}

export async function encryptFramePayload(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plainBuf = plaintext.slice().buffer;
  const params: AesGcmParams = aad ? { name: 'AES-GCM', iv, additionalData: aad.slice().buffer } : { name: 'AES-GCM', iv };
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(params, key, plainBuf));
  const out = new Uint8Array(IV_BYTES + ciphertext.byteLength);
  out.set(iv, 0);
  out.set(ciphertext, IV_BYTES);
  return out;
}

export async function decryptFramePayload(
  key: CryptoKey,
  encrypted: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array | null> {
  if (encrypted.byteLength < IV_BYTES + GCM_TAG_BYTES) {
    return null;
  }
  const iv = encrypted.slice(0, IV_BYTES);
  const ciphertext = encrypted.slice(IV_BYTES);
  const params: AesGcmParams = aad ? { name: 'AES-GCM', iv, additionalData: aad.slice().buffer } : { name: 'AES-GCM', iv };
  try {
    const plain = await crypto.subtle.decrypt(params, key, ciphertext.buffer);
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}
