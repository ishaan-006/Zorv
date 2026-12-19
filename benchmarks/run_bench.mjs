import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const trackedWasmJs = resolve(__dirname, '../packages/core/src/wasm/crdt_engine.js');
const trackedWasmBin = resolve(__dirname, '../packages/core/src/wasm/crdt_engine.wasm');
const fallbackWasmJs = resolve(__dirname, '../web/src/worker/wasm/crdt_engine.js');
const fallbackWasmBin = resolve(__dirname, '../web/src/worker/wasm/crdt_engine.wasm');
const wasmJsPath = existsSync(trackedWasmBin) ? trackedWasmJs : fallbackWasmJs;
const wasmBinPath = existsSync(trackedWasmBin) ? trackedWasmBin : fallbackWasmBin;
const csvOutPath = resolve(__dirname, 'results.csv');

const { default: createCrdtModule } = await import(wasmJsPath);
const wasmBytes = readFileSync(wasmBinPath);

const wasmMod = await createCrdtModule({
  instantiateWasm(imports, successCallback) {
    WebAssembly.instantiate(wasmBytes, imports).then(({ instance, module }) => {
      successCallback(instance, module);
    });
    return {};
  },
});

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const CHARS = 'abcdefghijklmnopqrstuvwxyz';

function createRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sortedArr, p) {
  if (sortedArr.length === 0) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.floor(sortedArr.length * p));
  return sortedArr[idx];
}

class WasmCrdtWrapper {
  constructor(clientId) {
    this.handle = wasmMod._doc_create(BigInt(clientId));
    this.scratchCap = 256;
    this.scratchPtr = wasmMod._doc_alloc(this.scratchCap);
    this.statsPtr = wasmMod._doc_alloc(24);
    if (this.scratchPtr === 0 || this.statsPtr === 0) {
      throw new Error('WASM scratch allocation failed');
    }
  }

  ensureScratch(size) {
    if (size > this.scratchCap) {
      wasmMod._doc_free(this.scratchPtr);
      this.scratchCap = size;
      this.scratchPtr = wasmMod._doc_alloc(this.scratchCap);
      if (this.scratchPtr === 0) {
        throw new Error('WASM scratch reallocation failed');
      }
    }
  }

  localInsert(index, text) {
    const encoded = textEncoder.encode(text);
    this.ensureScratch(encoded.byteLength);
    wasmMod.HEAPU8.set(encoded, this.scratchPtr);
    const outLen = wasmMod._doc_local_insert(this.handle, index, this.scratchPtr, encoded.byteLength);
    return outLen;
  }

  localDelete(index, len) {
    return wasmMod._doc_local_delete(this.handle, index, len);
  }

  getStateVector() {
    const len = wasmMod._doc_get_state_vector(this.handle);
    if (len === 0) return new Uint8Array(0);
    const ptr = wasmMod._doc_get_out_ptr(this.handle);
    return wasmMod.HEAPU8.slice(ptr, ptr + len);
  }

  encodeDelta(remoteSv) {
    let outLen = 0;
    if (!remoteSv || remoteSv.byteLength === 0) {
      outLen = wasmMod._doc_encode_delta(this.handle, 0, 0);
    } else {
      this.ensureScratch(remoteSv.byteLength);
      wasmMod.HEAPU8.set(remoteSv, this.scratchPtr);
      outLen = wasmMod._doc_encode_delta(this.handle, this.scratchPtr, remoteSv.byteLength);
    }
    if (outLen === 0) return new Uint8Array(0);
    const ptr = wasmMod._doc_get_out_ptr(this.handle);
    return wasmMod.HEAPU8.slice(ptr, ptr + outLen);
  }

  applyDelta(delta) {
    if (!delta || delta.byteLength === 0) return 0;
    this.ensureScratch(delta.byteLength);
    wasmMod.HEAPU8.set(delta, this.scratchPtr);
    return wasmMod._doc_apply_delta(this.handle, this.scratchPtr, delta.byteLength);
  }

  getText() {
    const len = wasmMod._doc_get_text(this.handle);
    if (len === 0) return '';
    const ptr = wasmMod._doc_get_text_ptr(this.handle);
    return textDecoder.decode(wasmMod.HEAPU8.subarray(ptr, ptr + len));
  }

  getStats() {
    wasmMod._doc_get_stats(this.handle, this.statsPtr);
    const base = this.statsPtr >>> 2;
    return {
      activeChars: wasmMod.HEAPU32[base],
      tombstoneChars: wasmMod.HEAPU32[base + 1],
      blockCount: wasmMod.HEAPU32[base + 2],
      pendingOps: wasmMod.HEAPU32[base + 3],
      rawBytes: wasmMod.HEAPU32[base + 4],
      compressedBytes: wasmMod.HEAPU32[base + 5],
    };
  }

  destroy() {
    wasmMod._doc_free(this.scratchPtr);
    wasmMod._doc_free(this.statsPtr);
    wasmMod._doc_destroy(this.handle);
  }
}

function measureMemBytes(fn) {
  if (typeof global.gc === 'function') global.gc();
  const before = process.memoryUsage();
  const res = fn();
  const after = process.memoryUsage();
  return {
    res,
    rssDelta: Math.max(0, after.rss - before.rss),
    heapDelta: Math.max(0, after.heapUsed - before.heapUsed),
  };
}

// Trace A: 50,000 sequential typing inserts
function runTraceAWasm() {
  const N = 50000;
  const doc = new WasmCrdtWrapper(1);
  const latencies = new Float64Array(N);
  const memBefore = wasmMod.HEAPU8.byteLength;
  const tStart = performance.now();
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    doc.localInsert(i, CHARS[i % 26]);
    latencies[i] = performance.now() - t0;
  }
  const elapsedMs = performance.now() - tStart;
  const memAfter = wasmMod.HEAPU8.byteLength;
  const text = doc.getText();
  if (text.length !== N) throw new Error(`WASM Trace A length mismatch: ${text.length}`);
  const fullDelta = doc.encodeDelta(new Uint8Array(0));
  const stats = doc.getStats();
  doc.destroy();

  latencies.sort();
  const structBytes = stats.blockCount * 128 + stats.rawBytes;
  const allocBytes = Math.max(0, memAfter - memBefore);
  return {
    opsPerSec: N / (elapsedMs / 1000),
    structBytesPerChar: structBytes / N,
    allocBytesPerChar: allocBytes / N,
    wasmInitialBytes: memBefore,
    wireBytes: fullDelta.byteLength,
    p99Ms: percentile(latencies, 0.99),
    elapsedMs,
    extra: `blocks=${stats.blockCount}`,
  };
}

function runTraceAYjs() {
  const N = 50000;
  const latencies = new Float64Array(N);
  let ydoc;
  let ytext;
  let elapsedMs = 0;
  let wireBytes = 0;

  const { heapDelta } = measureMemBytes(() => {
    ydoc = new Y.Doc();
    ytext = ydoc.getText('doc');
    const tStart = performance.now();
    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      ytext.insert(i, CHARS[i % 26]);
      latencies[i] = performance.now() - t0;
    }
    elapsedMs = performance.now() - tStart;
    if (ytext.length !== N) throw new Error(`Yjs Trace A length mismatch: ${ytext.length}`);
  });
  wireBytes = Y.encodeStateAsUpdate(ydoc).byteLength;

  ydoc.destroy();
  latencies.sort();
  return {
    opsPerSec: N / (elapsedMs / 1000),
    structBytesPerChar: wireBytes / N,
    allocBytesPerChar: heapDelta / N,
    wasmInitialBytes: 0,
    wireBytes,
    p99Ms: percentile(latencies, 0.99),
    elapsedMs,
  };
}

// Trace B: 50,000 random-position inserts & deletes
function runTraceBWasm() {
  const N = 50000;
  const rng = createRng(0x12345678);
  const doc = new WasmCrdtWrapper(1);
  const insertLatencies = [];
  let currentLen = 0;
  const memBefore = wasmMod.HEAPU8.byteLength;

  const tStart = performance.now();
  for (let i = 0; i < N; i++) {
    if (currentLen === 0 || rng() < 0.7) {
      const pos = Math.floor(rng() * (currentLen + 1));
      const t0 = performance.now();
      doc.localInsert(pos, CHARS[i % 26]);
      insertLatencies.push(performance.now() - t0);
      currentLen++;
    } else {
      const pos = Math.floor(rng() * currentLen);
      doc.localDelete(pos, 1);
      currentLen--;
    }
  }
  const elapsedMs = performance.now() - tStart;
  const memAfter = wasmMod.HEAPU8.byteLength;
  const text = doc.getText();
  if (text.length !== currentLen) throw new Error(`WASM Trace B length mismatch: ${text.length} vs ${currentLen}`);
  const fullDelta = doc.encodeDelta(new Uint8Array(0));
  const stats = doc.getStats();
  doc.destroy();

  insertLatencies.sort((a, b) => a - b);
  const structBytes = stats.blockCount * 128 + stats.rawBytes;
  const allocBytes = Math.max(0, memAfter - memBefore);
  return {
    opsPerSec: N / (elapsedMs / 1000),
    structBytesPerChar: structBytes / Math.max(1, currentLen),
    allocBytesPerChar: allocBytes / Math.max(1, currentLen),
    wasmInitialBytes: memBefore,
    wireBytes: fullDelta.byteLength,
    p99Ms: percentile(insertLatencies, 0.99),
    elapsedMs,
    extra: `active=${stats.activeChars},tombstones=${stats.tombstoneChars},blocks=${stats.blockCount}`,
  };
}

function runTraceBYjs() {
  const N = 50000;
  const rng = createRng(0x12345678);
  const insertLatencies = [];
  let currentLen = 0;
  let elapsedMs = 0;
  let wireBytes = 0;
  let ydoc;

  const { heapDelta } = measureMemBytes(() => {
    ydoc = new Y.Doc();
    const ytext = ydoc.getText('doc');
    const tStart = performance.now();
    for (let i = 0; i < N; i++) {
      if (currentLen === 0 || rng() < 0.7) {
        const pos = Math.floor(rng() * (currentLen + 1));
        const t0 = performance.now();
        ytext.insert(pos, CHARS[i % 26]);
        insertLatencies.push(performance.now() - t0);
        currentLen++;
      } else {
        const pos = Math.floor(rng() * currentLen);
        ytext.delete(pos, 1);
        currentLen--;
      }
    }
    elapsedMs = performance.now() - tStart;
    if (ytext.length !== currentLen) throw new Error(`Yjs Trace B length mismatch: ${ytext.length} vs ${currentLen}`);
  });
  wireBytes = Y.encodeStateAsUpdate(ydoc).byteLength;

  ydoc.destroy();
  insertLatencies.sort((a, b) => a - b);
  return {
    opsPerSec: N / (elapsedMs / 1000),
    structBytesPerChar: wireBytes / Math.max(1, currentLen),
    allocBytesPerChar: heapDelta / Math.max(1, currentLen),
    wasmInitialBytes: 0,
    wireBytes,
    p99Ms: percentile(insertLatencies, 0.99),
    elapsedMs,
  };
}

// Trace C: 2-peer offline divergence & full anti-entropy StateVector delta merge
function applyRandomOpsWasm(doc, count, seed, initialLen, insertLatencies) {
  const rng = createRng(seed);
  let len = initialLen;
  for (let i = 0; i < count; i++) {
    if (len === 0 || rng() < 0.75) {
      const pos = Math.floor(rng() * (len + 1));
      const t0 = performance.now();
      doc.localInsert(pos, CHARS[i % 26]);
      insertLatencies.push(performance.now() - t0);
      len++;
    } else {
      const pos = Math.floor(rng() * len);
      doc.localDelete(pos, 1);
      len--;
    }
  }
  return len;
}

function applyRandomOpsYjs(ytext, count, seed, initialLen, insertLatencies) {
  const rng = createRng(seed);
  let len = initialLen;
  for (let i = 0; i < count; i++) {
    if (len === 0 || rng() < 0.75) {
      const pos = Math.floor(rng() * (len + 1));
      const t0 = performance.now();
      ytext.insert(pos, CHARS[i % 26]);
      insertLatencies.push(performance.now() - t0);
      len++;
    } else {
      const pos = Math.floor(rng() * len);
      ytext.delete(pos, 1);
      len--;
    }
  }
  return len;
}

function runTraceCWasm() {
  const BASE = 1000;
  const OPS_PER_PEER = 5000;
  const p1 = new WasmCrdtWrapper(1);
  const p2 = new WasmCrdtWrapper(2);

  for (let i = 0; i < BASE; i++) {
    p1.localInsert(i, CHARS[i % 26]);
  }
  const baseDelta = p1.encodeDelta(new Uint8Array(0));
  p2.applyDelta(baseDelta);

  const insertLatencies = [];
  applyRandomOpsWasm(p1, OPS_PER_PEER, 0xaaaa1111, BASE, insertLatencies);
  applyRandomOpsWasm(p2, OPS_PER_PEER, 0xbbbb2222, BASE, insertLatencies);

  const memBefore = wasmMod.HEAPU8.byteLength;
  const tStart = performance.now();
  const sv1 = p1.getStateVector();
  const sv2 = p2.getStateVector();
  const delta1to2 = p1.encodeDelta(sv2);
  const delta2to1 = p2.encodeDelta(sv1);
  p2.applyDelta(delta1to2);
  p1.applyDelta(delta2to1);
  const elapsedMs = performance.now() - tStart;
  const memAfter = wasmMod.HEAPU8.byteLength;

  const t1 = p1.getText();
  const t2 = p2.getText();
  if (t1 !== t2) throw new Error(`WASM Trace C divergence: len ${t1.length} vs ${t2.length}`);
  const stats = p1.getStats();
  p1.destroy();
  p2.destroy();

  insertLatencies.sort((a, b) => a - b);
  const structBytes = stats.blockCount * 128 + stats.rawBytes;
  const allocBytes = Math.max(0, memAfter - memBefore);
  return {
    opsPerSec: (OPS_PER_PEER * 2) / (elapsedMs / 1000),
    structBytesPerChar: structBytes / Math.max(1, t1.length),
    allocBytesPerChar: allocBytes / Math.max(1, t1.length),
    wasmInitialBytes: memBefore,
    wireBytes: delta1to2.byteLength + delta2to1.byteLength,
    p99Ms: percentile(insertLatencies, 0.99),
    elapsedMs,
  };
}

function runTraceCYjs() {
  const BASE = 1000;
  const OPS_PER_PEER = 5000;
  const insertLatencies = [];
  const p1 = new Y.Doc();
  const p2 = new Y.Doc();
  const yt1 = p1.getText('doc');
  const yt2 = p2.getText('doc');

  for (let i = 0; i < BASE; i++) {
    yt1.insert(i, CHARS[i % 26]);
  }
  Y.applyUpdate(p2, Y.encodeStateAsUpdate(p1));

  applyRandomOpsYjs(yt1, OPS_PER_PEER, 0xaaaa1111, BASE, insertLatencies);
  applyRandomOpsYjs(yt2, OPS_PER_PEER, 0xbbbb2222, BASE, insertLatencies);

  let elapsedMs = 0;
  let wireBytes = 0;
  let fullStateBytes = 0;
  let finalLen = 1;

  const { heapDelta } = measureMemBytes(() => {
    const tStart = performance.now();
    const sv1 = Y.encodeStateVector(p1);
    const sv2 = Y.encodeStateVector(p2);
    const delta1to2 = Y.encodeStateAsUpdate(p1, sv2);
    const delta2to1 = Y.encodeStateAsUpdate(p2, sv1);
    Y.applyUpdate(p2, delta1to2);
    Y.applyUpdate(p1, delta2to1);
    elapsedMs = performance.now() - tStart;

    const s1 = yt1.toString();
    const s2 = yt2.toString();
    if (s1 !== s2) throw new Error(`Yjs Trace C divergence: len ${s1.length} vs ${s2.length}`);
    finalLen = s1.length;
    wireBytes = delta1to2.byteLength + delta2to1.byteLength;
    fullStateBytes = Y.encodeStateAsUpdate(p1).byteLength;
  });

  p1.destroy();
  p2.destroy();
  insertLatencies.sort((a, b) => a - b);
  return {
    opsPerSec: (OPS_PER_PEER * 2) / (elapsedMs / 1000),
    structBytesPerChar: fullStateBytes / Math.max(1, finalLen),
    allocBytesPerChar: heapDelta / Math.max(1, finalLen),
    wasmInitialBytes: 0,
    wireBytes,
    p99Ms: percentile(insertLatencies, 0.99),
    elapsedMs,
  };
}

// Warmup
{
  const w = new WasmCrdtWrapper(99);
  for (let i = 0; i < 500; i++) w.localInsert(i, 'x');
  w.destroy();
  const yw = new Y.Doc();
  const ywt = yw.getText('doc');
  for (let i = 0; i < 500; i++) ywt.insert(i, 'x');
  yw.destroy();
}

const rows = [
  { trace: 'Trace A: 50k Sequential Inserts', engine: 'Zorv C++20 WASM', ...runTraceAWasm() },
  { trace: 'Trace A: 50k Sequential Inserts', engine: 'Yjs (JS)', ...runTraceAYjs() },
  { trace: 'Trace B: 50k Random Inserts/Deletes', engine: 'Zorv C++20 WASM', ...runTraceBWasm() },
  { trace: 'Trace B: 50k Random Inserts/Deletes', engine: 'Yjs (JS)', ...runTraceBYjs() },
  { trace: 'Trace C: 2-Peer Anti-Entropy Merge (10k ops)', engine: 'Zorv C++20 WASM', ...runTraceCWasm() },
  { trace: 'Trace C: 2-Peer Anti-Entropy Merge (10k ops)', engine: 'Yjs (JS)', ...runTraceCYjs() },
];

const mdLines = [
  '| Trace | Engine | Ops/sec | Structural Est. (B/char) | Allocated Mem Growth (B/char) | Binary Delta Wire Size (bytes) | p99 Local Insert Latency (ms) |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
];

const csvLines = [
  'trace,engine,ops_per_sec,struct_bytes_per_char,alloc_bytes_per_char,wasm_initial_bytes,wire_bytes,p99_insert_ms,elapsed_ms',
];

for (const r of rows) {
  const ops = Math.round(r.opsPerSec).toLocaleString('en-US');
  const sbpc = r.structBytesPerChar.toFixed(2);
  const abpc =
    r.wasmInitialBytes > 0
      ? `${r.allocBytesPerChar.toFixed(2)} (+${(r.wasmInitialBytes / (1024 * 1024)).toFixed(0)} MiB base)`
      : r.allocBytesPerChar.toFixed(2);
  const wire = r.wireBytes.toLocaleString('en-US');
  const p99 = r.p99Ms.toFixed(4);
  mdLines.push(`| ${r.trace} | ${r.engine} | ${ops} | ${sbpc} | ${abpc} | ${wire} | ${p99} |`);
  csvLines.push(
    `"${r.trace}","${r.engine}",${r.opsPerSec.toFixed(2)},${r.structBytesPerChar.toFixed(4)},${r.allocBytesPerChar.toFixed(4)},${r.wasmInitialBytes},${r.wireBytes},${r.p99Ms.toFixed(6)},${r.elapsedMs.toFixed(3)}`
  );
}

writeFileSync(csvOutPath, csvLines.join('\n') + '\n', 'utf8');

console.log('\n### Benchmark Results\n');
console.log(mdLines.join('\n'));
console.log(`\nSaved raw CSV to ${csvOutPath}`);
