import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { instantiateWithBytes, setDefaultWasmLoader } from './core.js';

setDefaultWasmLoader(async () => {
  const wasmPath = fileURLToPath(new URL('./wasm/crdt_engine.wasm', import.meta.url));
  const bytes = readFileSync(wasmPath);
  return instantiateWithBytes(bytes);
});

export {
  MarkSet,
  ZorvDoc,
  ZorvList,
  ZorvMap,
  createZorvWorkerClient,
  type ItemIdLike,
  type ResolvedMark,
  type ZorvDocOptions,
  type ZorvStats,
  type ZorvWorkerClient,
} from './core.js';
