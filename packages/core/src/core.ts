import createCrdtModule from './wasm/crdt_engine.js';

export interface ZorvStats {
  activeChars: number;
  tombstoneChars: number;
  blockCount: number;
  pendingOps: number;
  rawBytes: number;
  compressedBytes: number;
}

export interface ZorvDocOptions {
  wasmBytes?: Uint8Array;
}

export interface CrdtWasmModule {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  _doc_alloc(bytes: number): number;
  _doc_free(ptr: number): void;
  _doc_create(clientId: bigint): number;
  _doc_destroy(handle: number): void;
  _doc_local_insert(handle: number, index: number, utf8Ptr: number, len: number): number;
  _doc_local_delete(handle: number, index: number, len: number): number;
  _doc_get_state_vector(handle: number): number;
  _doc_encode_delta(handle: number, remoteSvPtr: number, svLen: number): number;
  _doc_apply_delta(handle: number, dataPtr: number, len: number): number;
  _doc_get_out_ptr(handle: number): number;
  _doc_get_text(handle: number): number;
  _doc_get_text_ptr(handle: number): number;
  _doc_get_stats(handle: number, outStatsPtr: number): void;
  _doc_undo(handle: number): number;
  _doc_redo(handle: number): number;
  _doc_can_undo(handle: number): number;
  _doc_can_redo(handle: number): number;
  _doc_compact_snapshot(handle: number): number;
  _doc_apply_compact_snapshot(handle: number, dataPtr: number, len: number): number;
  _doc_compact_snapshot_at(handle: number, svPtr: number, svLen: number): number;
  _doc_undo_serialize(handle: number): number;
  _doc_undo_deserialize(handle: number, dataPtr: number, len: number): number;
  _map_create(clientId: bigint): number;
  _map_destroy(handle: number): void;
  _map_set(handle: number, keyPtr: number, keyLen: number, valPtr: number, valLen: number): void;
  _map_has(handle: number, keyPtr: number, keyLen: number): number;
  _map_get(handle: number, keyPtr: number, keyLen: number): number;
  _map_delete(handle: number, keyPtr: number, keyLen: number): void;
  _map_encode_delta(handle: number): number;
  _map_apply_delta(handle: number, dataPtr: number, len: number): number;
  _map_get_out_ptr(handle: number): number;
  _list_create(clientId: bigint): number;
  _list_destroy(handle: number): void;
  _list_insert(handle: number, index: number, valPtr: number, valLen: number): void;
  _list_delete(handle: number, index: number): number;
  _list_size(handle: number): number;
  _list_get(handle: number, index: number): number;
  _list_encode_delta(handle: number): number;
  _list_apply_delta(handle: number, dataPtr: number, len: number): number;
  _list_get_out_ptr(handle: number): number;
  _marks_create(clientId: bigint): number;
  _marks_destroy(handle: number): void;
  _marks_add_mark(
    handle: number,
    sCid: bigint,
    sClk: number,
    eCid: bigint,
    eClk: number,
    attrPtr: number,
    attrLen: number,
    valPtr: number,
    valLen: number,
  ): void;
  _marks_remove_mark(
    handle: number,
    sCid: bigint,
    sClk: number,
    eCid: bigint,
    eClk: number,
    attrPtr: number,
    attrLen: number,
  ): void;
  _marks_get_marks_at(handle: number, docHandle: number, index: number): number;
  _marks_encode(handle: number): number;
  _marks_decode(handle: number, dataPtr: number, len: number): number;
  _marks_get_out_ptr(handle: number): number;
}

export type WasmLoader = () => Promise<CrdtWasmModule>;

const createModule = createCrdtModule as unknown as (
  moduleArg?: Record<string, unknown>,
) => Promise<CrdtWasmModule>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let defaultLoader: WasmLoader = () => createModule();
let sharedModulePromise: Promise<CrdtWasmModule> | null = null;

export function setDefaultWasmLoader(loader: WasmLoader): void {
  defaultLoader = loader;
  sharedModulePromise = null;
}

export function instantiateWithBytes(bytes: Uint8Array): Promise<CrdtWasmModule> {
  const exactBuffer: ArrayBuffer =
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
      ? bytes.buffer
      : bytes.slice().buffer;
  return new Promise<CrdtWasmModule>((resolve, reject) => {
    let settled = false;
    createModule({
      instantiateWasm(
        imports: WebAssembly.Imports,
        successCallback: (inst: WebAssembly.Instance, mod: WebAssembly.Module) => void,
      ) {
        WebAssembly.instantiate(exactBuffer, imports).then(
          ({ instance, module }) => {
            successCallback(instance, module);
          },
          (err: unknown) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
        return {};
      },
    }).then(
      (mod) => {
        if (!settled) {
          settled = true;
          resolve(mod);
        }
      },
      (err: unknown) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      },
    );
  });
}

async function loadWasmModule(options?: ZorvDocOptions): Promise<CrdtWasmModule> {
  if (options?.wasmBytes) {
    return instantiateWithBytes(options.wasmBytes);
  }
  if (sharedModulePromise === null) {
    sharedModulePromise = defaultLoader();
  }
  return sharedModulePromise;
}

function randomClientId(): bigint {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let id = 0n;
  for (const b of bytes) {
    id = (id << 8n) | BigInt(b);
  }
  return id === 0n ? 1n : id;
}

function utf16ToUtf8OffsetInBytes(buf: Uint8Array, utf16Index: number): number {
  if (utf16Index <= 0) {
    return 0;
  }
  let u16 = 0;
  let bytePos = 0;
  while (bytePos < buf.byteLength && u16 < utf16Index) {
    const b = buf[bytePos];
    if (b < 0x80) {
      bytePos += 1;
      u16 += 1;
    } else if ((b & 0xe0) === 0xc0) {
      bytePos += 2;
      u16 += 1;
    } else if ((b & 0xf0) === 0xe0) {
      bytePos += 3;
      u16 += 1;
    } else if ((b & 0xf8) === 0xf0) {
      bytePos += 4;
      u16 += 2;
    } else {
      bytePos += 1;
    }
  }
  return Math.min(bytePos, buf.byteLength);
}

export class ZorvDoc {
  private readonly mod: CrdtWasmModule;
  private handle: number;

  private constructor(mod: CrdtWasmModule, handle: number) {
    this.mod = mod;
    this.handle = handle;
  }

  static async create(
    clientId?: number | bigint | string,
    options?: ZorvDocOptions,
  ): Promise<ZorvDoc> {
    const mod = await loadWasmModule(options);
    const id = clientId !== undefined ? BigInt(clientId) : randomClientId();
    const handle = mod._doc_create(id);
    if (handle === 0) {
      throw new Error('Failed to create ZorvDoc instance');
    }
    return new ZorvDoc(mod, handle);
  }

  private ensureHandle(): number {
    if (this.handle === 0) {
      throw new Error('ZorvDoc has been destroyed');
    }
    return this.handle;
  }

  private readOutBuffer(len: number): Uint8Array {
    if (len === 0) {
      return new Uint8Array(0);
    }
    const ptr = this.mod._doc_get_out_ptr(this.handle);
    if (ptr === 0) {
      return new Uint8Array(0);
    }
    return this.mod.HEAPU8.slice(ptr, ptr + len);
  }

  private getUtf8BytesView(): Uint8Array {
    const len = this.mod._doc_get_text(this.handle);
    if (len === 0) {
      return new Uint8Array(0);
    }
    const ptr = this.mod._doc_get_text_ptr(this.handle);
    if (ptr === 0) {
      return new Uint8Array(0);
    }
    return this.mod.HEAPU8.subarray(ptr, ptr + len);
  }

  insert(index: number, text: string): Uint8Array {
    const handle = this.ensureHandle();
    const encoded = textEncoder.encode(text);
    if (encoded.byteLength === 0) {
      return new Uint8Array(0);
    }
    const byteIndex =
      index <= 0 ? 0 : utf16ToUtf8OffsetInBytes(this.getUtf8BytesView(), index);
    const ptr = this.mod._doc_alloc(encoded.byteLength);
    if (ptr === 0) {
      throw new Error('WASM allocation failed');
    }
    try {
      this.mod.HEAPU8.set(encoded, ptr);
      const outLen = this.mod._doc_local_insert(handle, byteIndex, ptr, encoded.byteLength);
      return this.readOutBuffer(outLen);
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  delete(index: number, len: number): Uint8Array {
    const handle = this.ensureHandle();
    if (len <= 0) {
      return new Uint8Array(0);
    }
    const startUtf16 = index < 0 ? 0 : index;
    const endUtf16 = index + len;
    if (endUtf16 <= startUtf16) {
      return new Uint8Array(0);
    }
    const view = this.getUtf8BytesView();
    const byteStart = utf16ToUtf8OffsetInBytes(view, startUtf16);
    const byteEnd = utf16ToUtf8OffsetInBytes(view, endUtf16);
    const byteLen = byteEnd - byteStart;
    if (byteLen <= 0) {
      return new Uint8Array(0);
    }
    const outLen = this.mod._doc_local_delete(handle, byteStart, byteLen);
    return this.readOutBuffer(outLen);
  }

  getText(): string {
    const handle = this.ensureHandle();
    const len = this.mod._doc_get_text(handle);
    if (len === 0) {
      return '';
    }
    const ptr = this.mod._doc_get_text_ptr(handle);
    if (ptr === 0) {
      return '';
    }
    return textDecoder.decode(this.mod.HEAPU8.subarray(ptr, ptr + len));
  }

  getStateVector(): Uint8Array {
    const handle = this.ensureHandle();
    const outLen = this.mod._doc_get_state_vector(handle);
    return this.readOutBuffer(outLen);
  }

  encodeDelta(remoteSv?: Uint8Array): Uint8Array {
    const handle = this.ensureHandle();
    if (!remoteSv || remoteSv.byteLength === 0) {
      const outLen = this.mod._doc_encode_delta(handle, 0, 0);
      return this.readOutBuffer(outLen);
    }
    const ptr = this.mod._doc_alloc(remoteSv.byteLength);
    if (ptr === 0) {
      throw new Error('WASM allocation failed');
    }
    try {
      this.mod.HEAPU8.set(remoteSv, ptr);
      const outLen = this.mod._doc_encode_delta(handle, ptr, remoteSv.byteLength);
      return this.readOutBuffer(outLen);
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  applyDelta(delta: Uint8Array): number {
    const handle = this.ensureHandle();
    if (delta.byteLength === 0) {
      return 0;
    }
    const ptr = this.mod._doc_alloc(delta.byteLength);
    if (ptr === 0) {
      throw new Error('WASM allocation failed');
    }
    try {
      this.mod.HEAPU8.set(delta, ptr);
      return this.mod._doc_apply_delta(handle, ptr, delta.byteLength);
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  getStats(): ZorvStats {
    const handle = this.ensureHandle();
    const ptr = this.mod._doc_alloc(24);
    if (ptr === 0) {
      throw new Error('WASM allocation failed');
    }
    try {
      this.mod._doc_get_stats(handle, ptr);
      const base = ptr >>> 2;
      return {
        activeChars: this.mod.HEAPU32[base],
        tombstoneChars: this.mod.HEAPU32[base + 1],
        blockCount: this.mod.HEAPU32[base + 2],
        pendingOps: this.mod.HEAPU32[base + 3],
        rawBytes: this.mod.HEAPU32[base + 4],
        compressedBytes: this.mod.HEAPU32[base + 5],
      };
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  undo(): Uint8Array {
    const handle = this.ensureHandle();
    const outLen = this.mod._doc_undo(handle);
    return this.readOutBuffer(outLen);
  }

  redo(): Uint8Array {
    const handle = this.ensureHandle();
    const outLen = this.mod._doc_redo(handle);
    return this.readOutBuffer(outLen);
  }

  canUndo(): boolean {
    const handle = this.ensureHandle();
    return this.mod._doc_can_undo(handle) !== 0;
  }

  canRedo(): boolean {
    const handle = this.ensureHandle();
    return this.mod._doc_can_redo(handle) !== 0;
  }

  compactSnapshot(): Uint8Array {
    const handle = this.ensureHandle();
    const outLen = this.mod._doc_compact_snapshot(handle);
    return this.readOutBuffer(outLen);
  }

  applyCompactSnapshot(snapshot: Uint8Array): boolean {
    const handle = this.ensureHandle();
    if (snapshot.byteLength === 0) {
      return false;
    }
    const ptr = this.mod._doc_alloc(snapshot.byteLength);
    if (ptr === 0) {
      throw new Error('WASM allocation failed');
    }
    try {
      this.mod.HEAPU8.set(snapshot, ptr);
      return this.mod._doc_apply_compact_snapshot(handle, ptr, snapshot.byteLength) !== 0;
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  compactSnapshotAt(safeFrontier: Uint8Array): Uint8Array {
    const handle = this.ensureHandle();
    if (safeFrontier.byteLength === 0) {
      const outLen = this.mod._doc_compact_snapshot_at(handle, 0, 0);
      return this.readOutBuffer(outLen);
    }
    const ptr = this.mod._doc_alloc(safeFrontier.byteLength);
    if (ptr === 0) {
      throw new Error('WASM allocation failed');
    }
    try {
      this.mod.HEAPU8.set(safeFrontier, ptr);
      const outLen = this.mod._doc_compact_snapshot_at(handle, ptr, safeFrontier.byteLength);
      return this.readOutBuffer(outLen);
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  serializeUndo(): Uint8Array {
    const handle = this.ensureHandle();
    const outLen = this.mod._doc_undo_serialize(handle);
    return this.readOutBuffer(outLen);
  }

  deserializeUndo(data: Uint8Array): boolean {
    const handle = this.ensureHandle();
    if (data.byteLength === 0) {
      return false;
    }
    const ptr = this.mod._doc_alloc(data.byteLength);
    if (ptr === 0) {
      throw new Error('WASM allocation failed');
    }
    try {
      this.mod.HEAPU8.set(data, ptr);
      return this.mod._doc_undo_deserialize(handle, ptr, data.byteLength) !== 0;
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  getRawHandle(): number {
    return this.ensureHandle();
  }

  hasSameModule(mod: CrdtWasmModule): boolean {
    return this.mod === mod;
  }

  destroy(): void {
    if (this.handle !== 0) {
      this.mod._doc_destroy(this.handle);
      this.handle = 0;
    }
  }
}

export interface ZorvWorkerClient {
  init(clientId: number | bigint | string): Promise<void>;
  insert(index: number, text: string): Promise<Uint8Array>;
  delete(index: number, len: number): Promise<Uint8Array>;
  getText(): Promise<string>;
  getStateVector(): Promise<Uint8Array>;
  encodeDelta(remoteSv?: Uint8Array): Promise<Uint8Array>;
  applyDelta(delta: Uint8Array): Promise<number>;
  getStats(): Promise<ZorvStats>;
  undo(): Promise<Uint8Array>;
  redo(): Promise<Uint8Array>;
  destroy(): Promise<void>;
  terminate(): void;
}

export function createZorvWorkerClient(worker: Worker): ZorvWorkerClient {
  let reqId = 0;
  const pending = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();

  const onMessage = (event: MessageEvent<{ id?: number; type: string; error?: string; [k: string]: unknown }>) => {
    const res = event.data;
    if (typeof res?.id !== 'number') {
      return;
    }
    const entry = pending.get(res.id);
    if (!entry) {
      return;
    }
    pending.delete(res.id);
    if (res.type === 'error') {
      entry.reject(new Error(res.error ?? 'Worker error'));
    } else {
      entry.resolve(res);
    }
  };
  const rejectAll = (err: Error) => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };
  const onError = (event: ErrorEvent) => {
    rejectAll(new Error(event.message || 'Worker error'));
  };
  const onMessageError = () => {
    rejectAll(new Error('Worker message deserialization error'));
  };

  worker.addEventListener('message', onMessage);
  worker.addEventListener('error', onError);
  worker.addEventListener('messageerror', onMessageError);

  function call<T>(req: Record<string, unknown>, transfer?: Transferable[]): Promise<T> {
    const id = ++reqId;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: (v) => resolve(v as T), reject });
      worker.postMessage({ ...req, id }, transfer ?? []);
    });
  }

  return {
    async init(clientId) {
      await call({ type: 'init', clientId });
    },
    async insert(index, text) {
      const res = await call<{ delta: Uint8Array }>({ type: 'localInsert', index, text });
      return res.delta;
    },
    async delete(index, len) {
      const res = await call<{ delta: Uint8Array }>({ type: 'localDelete', index, len });
      return res.delta;
    },
    async getText() {
      const res = await call<{ text: string }>({ type: 'getText' });
      return res.text;
    },
    async getStateVector() {
      const res = await call<{ stateVector: Uint8Array }>({ type: 'getStateVector' });
      return res.stateVector;
    },
    async encodeDelta(remoteSv = new Uint8Array(0)) {
      const res = await call<{ delta: Uint8Array }>({ type: 'getDeltaForStateVector', stateVector: remoteSv });
      return res.delta;
    },
    async applyDelta(delta) {
      const res = await call<{ integrated: number }>({ type: 'applyDelta', delta });
      return res.integrated;
    },
    async getStats() {
      const res = await call<{ stats: ZorvStats }>({ type: 'getStats' });
      return res.stats;
    },
    async undo() {
      const res = await call<{ delta: Uint8Array }>({ type: 'undo' });
      return res.delta;
    },
    async redo() {
      const res = await call<{ delta: Uint8Array }>({ type: 'redo' });
      return res.delta;
    },
    async destroy() {
      await call({ type: 'destroy' });
    },
    terminate() {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onMessageError);
      rejectAll(new Error('Worker terminated'));
      worker.terminate();
    },
  };
}

function allocBytes(mod: CrdtWasmModule, bytes: Uint8Array): number {
  const ptr = mod._doc_alloc(bytes.byteLength || 1);
  if (ptr === 0) {
    throw new Error('WASM allocation failed');
  }
  if (bytes.byteLength > 0) {
    mod.HEAPU8.set(bytes, ptr);
  }
  return ptr;
}

function readVarintU64(buf: Uint8Array, state: { pos: number }): number {
  let result = 0n;
  let shift = 0n;
  for (let i = 0; i < 10; i += 1) {
    if (state.pos >= buf.byteLength) {
      throw new Error('Unexpected EOF reading varint');
    }
    const byte = buf[state.pos++];
    if (i === 9 && (byte & 0xfe) !== 0) {
      throw new Error('Invalid varint overflow');
    }
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('Varint exceeds safe JS integer range');
      }
      return Number(result);
    }
    shift += 7n;
  }
  throw new Error('Varint exceeds maximum length');
}

export interface ItemIdLike {
  clientId: number | bigint;
  clock: number;
}

export interface ResolvedMark {
  startIndex: number;
  endIndex: number;
  attr: string;
  value: string;
}

export class ZorvMap {
  private readonly mod: CrdtWasmModule;
  private handle: number;

  private constructor(mod: CrdtWasmModule, handle: number) {
    this.mod = mod;
    this.handle = handle;
  }

  static async create(clientId?: number | bigint | string, options?: ZorvDocOptions): Promise<ZorvMap> {
    const mod = await loadWasmModule(options);
    const id = clientId !== undefined ? BigInt(clientId) : randomClientId();
    const handle = mod._map_create(id);
    if (handle === 0) {
      throw new Error('Failed to create ZorvMap instance');
    }
    return new ZorvMap(mod, handle);
  }

  private ensureHandle(): number {
    if (this.handle === 0) {
      throw new Error('ZorvMap has been destroyed');
    }
    return this.handle;
  }

  set(key: string, value: string): void {
    const h = this.ensureHandle();
    const kb = textEncoder.encode(key);
    const vb = textEncoder.encode(value);
    const kp = allocBytes(this.mod, kb);
    let vp = 0;
    try {
      vp = allocBytes(this.mod, vb);
      this.mod._map_set(h, kp, kb.byteLength, vp, vb.byteLength);
    } finally {
      if (vp !== 0) {
        this.mod._doc_free(vp);
      }
      this.mod._doc_free(kp);
    }
  }

  has(key: string): boolean {
    const h = this.ensureHandle();
    const kb = textEncoder.encode(key);
    const kp = allocBytes(this.mod, kb);
    try {
      return this.mod._map_has(h, kp, kb.byteLength) !== 0;
    } finally {
      this.mod._doc_free(kp);
    }
  }

  get(key: string): string | null {
    const h = this.ensureHandle();
    const kb = textEncoder.encode(key);
    const kp = allocBytes(this.mod, kb);
    try {
      if (this.mod._map_has(h, kp, kb.byteLength) === 0) {
        return null;
      }
      const len = this.mod._map_get(h, kp, kb.byteLength);
      if (len === 0) {
        return '';
      }
      const ptr = this.mod._map_get_out_ptr(h);
      if (ptr === 0) {
        return '';
      }
      return textDecoder.decode(this.mod.HEAPU8.subarray(ptr, ptr + len));
    } finally {
      this.mod._doc_free(kp);
    }
  }

  delete(key: string): void {
    const h = this.ensureHandle();
    const kb = textEncoder.encode(key);
    const kp = allocBytes(this.mod, kb);
    try {
      this.mod._map_delete(h, kp, kb.byteLength);
    } finally {
      this.mod._doc_free(kp);
    }
  }

  encodeDelta(): Uint8Array {
    const h = this.ensureHandle();
    const len = this.mod._map_encode_delta(h);
    if (len === 0) {
      return new Uint8Array(0);
    }
    const ptr = this.mod._map_get_out_ptr(h);
    if (ptr === 0) {
      return new Uint8Array(0);
    }
    return this.mod.HEAPU8.slice(ptr, ptr + len);
  }

  applyDelta(delta: Uint8Array): boolean {
    const h = this.ensureHandle();
    if (delta.byteLength === 0) {
      return false;
    }
    const ptr = allocBytes(this.mod, delta);
    try {
      return this.mod._map_apply_delta(h, ptr, delta.byteLength) !== 0;
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  destroy(): void {
    if (this.handle !== 0) {
      this.mod._map_destroy(this.handle);
      this.handle = 0;
    }
  }
}

export class ZorvList {
  private readonly mod: CrdtWasmModule;
  private handle: number;

  private constructor(mod: CrdtWasmModule, handle: number) {
    this.mod = mod;
    this.handle = handle;
  }

  static async create(clientId?: number | bigint | string, options?: ZorvDocOptions): Promise<ZorvList> {
    const mod = await loadWasmModule(options);
    const id = clientId !== undefined ? BigInt(clientId) : randomClientId();
    const handle = mod._list_create(id);
    if (handle === 0) {
      throw new Error('Failed to create ZorvList instance');
    }
    return new ZorvList(mod, handle);
  }

  private ensureHandle(): number {
    if (this.handle === 0) {
      throw new Error('ZorvList has been destroyed');
    }
    return this.handle;
  }

  insert(index: number, value: string): void {
    const h = this.ensureHandle();
    const vb = textEncoder.encode(value);
    const vp = allocBytes(this.mod, vb);
    try {
      this.mod._list_insert(h, index, vp, vb.byteLength);
    } finally {
      this.mod._doc_free(vp);
    }
  }

  delete(index: number): boolean {
    return this.mod._list_delete(this.ensureHandle(), index) !== 0;
  }

  size(): number {
    return this.mod._list_size(this.ensureHandle());
  }

  get(index: number): string | null {
    const h = this.ensureHandle();
    if (index < 0 || index >= this.mod._list_size(h)) {
      return null;
    }
    const len = this.mod._list_get(h, index);
    if (len === 0) {
      return '';
    }
    const ptr = this.mod._list_get_out_ptr(h);
    if (ptr === 0) {
      return '';
    }
    return textDecoder.decode(this.mod.HEAPU8.subarray(ptr, ptr + len));
  }

  encodeDelta(): Uint8Array {
    const h = this.ensureHandle();
    const len = this.mod._list_encode_delta(h);
    if (len === 0) {
      return new Uint8Array(0);
    }
    const ptr = this.mod._list_get_out_ptr(h);
    if (ptr === 0) {
      return new Uint8Array(0);
    }
    return this.mod.HEAPU8.slice(ptr, ptr + len);
  }

  applyDelta(delta: Uint8Array): boolean {
    const h = this.ensureHandle();
    if (delta.byteLength === 0) {
      return false;
    }
    const ptr = allocBytes(this.mod, delta);
    try {
      return this.mod._list_apply_delta(h, ptr, delta.byteLength) !== 0;
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  destroy(): void {
    if (this.handle !== 0) {
      this.mod._list_destroy(this.handle);
      this.handle = 0;
    }
  }
}

export class MarkSet {
  private readonly mod: CrdtWasmModule;
  private handle: number;

  private constructor(mod: CrdtWasmModule, handle: number) {
    this.mod = mod;
    this.handle = handle;
  }

  static async create(clientId?: number | bigint | string, options?: ZorvDocOptions): Promise<MarkSet> {
    const mod = await loadWasmModule(options);
    const id = clientId !== undefined ? BigInt(clientId) : randomClientId();
    const handle = mod._marks_create(id);
    if (handle === 0) {
      throw new Error('Failed to create MarkSet instance');
    }
    return new MarkSet(mod, handle);
  }

  private ensureHandle(): number {
    if (this.handle === 0) {
      throw new Error('MarkSet has been destroyed');
    }
    return this.handle;
  }

  addMark(start: ItemIdLike, end: ItemIdLike, attr: string, value: string): void {
    const h = this.ensureHandle();
    const ab = textEncoder.encode(attr);
    const vb = textEncoder.encode(value);
    const ap = allocBytes(this.mod, ab);
    let vp = 0;
    try {
      vp = allocBytes(this.mod, vb);
      this.mod._marks_add_mark(
        h,
        BigInt(start.clientId),
        start.clock,
        BigInt(end.clientId),
        end.clock,
        ap,
        ab.byteLength,
        vp,
        vb.byteLength,
      );
    } finally {
      if (vp !== 0) {
        this.mod._doc_free(vp);
      }
      this.mod._doc_free(ap);
    }
  }

  removeMark(start: ItemIdLike, end: ItemIdLike, attr: string): void {
    const h = this.ensureHandle();
    const ab = textEncoder.encode(attr);
    const ap = allocBytes(this.mod, ab);
    try {
      this.mod._marks_remove_mark(
        h,
        BigInt(start.clientId),
        start.clock,
        BigInt(end.clientId),
        end.clock,
        ap,
        ab.byteLength,
      );
    } finally {
      this.mod._doc_free(ap);
    }
  }

  getMarksAt(doc: ZorvDoc, index: number): ResolvedMark[] {
    const h = this.ensureHandle();
    if (!doc.hasSameModule(this.mod)) {
      throw new Error('MarkSet and ZorvDoc belong to different WASM module instances');
    }
    const len = this.mod._marks_get_marks_at(h, doc.getRawHandle(), index);
    if (len === 0) {
      return [];
    }
    const ptr = this.mod._marks_get_out_ptr(h);
    if (ptr === 0) {
      return [];
    }
    const buf = this.mod.HEAPU8.subarray(ptr, ptr + len);
    const state = { pos: 0 };
    const count = readVarintU64(buf, state);
    const out: ResolvedMark[] = [];
    for (let i = 0; i < count; i += 1) {
      const startIndex = readVarintU64(buf, state);
      const endIndex = readVarintU64(buf, state);
      const attrLen = readVarintU64(buf, state);
      if (attrLen > buf.byteLength - state.pos) {
        throw new Error('Truncated mark attribute');
      }
      const attr = textDecoder.decode(buf.subarray(state.pos, state.pos + attrLen));
      state.pos += attrLen;
      const valLen = readVarintU64(buf, state);
      if (valLen > buf.byteLength - state.pos) {
        throw new Error('Truncated mark value');
      }
      const value = textDecoder.decode(buf.subarray(state.pos, state.pos + valLen));
      state.pos += valLen;
      out.push({ startIndex, endIndex, attr, value });
    }
    return out;
  }

  encode(): Uint8Array {
    const h = this.ensureHandle();
    const len = this.mod._marks_encode(h);
    if (len === 0) {
      return new Uint8Array(0);
    }
    const ptr = this.mod._marks_get_out_ptr(h);
    if (ptr === 0) {
      return new Uint8Array(0);
    }
    return this.mod.HEAPU8.slice(ptr, ptr + len);
  }

  decode(data: Uint8Array): boolean {
    const h = this.ensureHandle();
    if (data.byteLength === 0) {
      return false;
    }
    const ptr = allocBytes(this.mod, data);
    try {
      return this.mod._marks_decode(h, ptr, data.byteLength) !== 0;
    } finally {
      this.mod._doc_free(ptr);
    }
  }

  destroy(): void {
    if (this.handle !== 0) {
      this.mod._marks_destroy(this.handle);
      this.handle = 0;
    }
  }
}
