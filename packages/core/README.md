# @zorv/core

Zero-dependency TypeScript ESM wrapper around Zorv's C++20 WebAssembly CRDT engine (`crdt_engine.wasm`).

## Quickstart

```ts
import { ZorvDoc } from '@zorv/core';

const doc = await ZorvDoc.create(1n);
const delta = doc.insert(0, 'Hello, Zorv!');
console.log(doc.getText()); // "Hello, Zorv!"

const peer = await ZorvDoc.create(2n);
peer.applyDelta(delta);
console.log(peer.getText()); // "Hello, Zorv!"

doc.destroy();
peer.destroy();
```
