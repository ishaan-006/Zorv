import { decryptFramePayload, encryptFramePayload } from '../net/crypto';

const DB_NAME = 'crdt-studio-db';
const DB_VERSION = 1;
const STORE_OPS = 'ops';
const STORE_SNAPSHOTS = 'snapshots';
const INDEX_BY_ROOM = 'byRoom';

export const COMPACTION_INTERVAL_OPS = 500;

interface OpRecord {
  id?: number;
  roomId: string;
  bytes: Uint8Array;
  createdAt: number;
}

interface SnapshotRecord {
  roomId: string;
  bytes: Uint8Array;
  undoBytes?: Uint8Array;
  updatedAt: number;
}

export interface RoomPersistedState {
  snapshot: Uint8Array | null;
  undoState: Uint8Array | null;
  deltas: Uint8Array[];
  opIds: number[];
  decryptFailures: number;
}

export interface AppendDeltaResult {
  recordId: number;
  opCount: number;
  shouldCompact: boolean;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise !== null) {
    return dbPromise;
  }
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this environment'));
  }

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_OPS)) {
        const opsStore = db.createObjectStore(STORE_OPS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        opsStore.createIndex(INDEX_BY_ROOM, 'roomId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'roomId' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Failed to open IndexedDB'));
    };
  });

  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

function collectRoomOpKeysInTx(opsStore: IDBObjectStore, roomId: string): Promise<IDBValidKey[]> {
  return new Promise<IDBValidKey[]>((resolve, reject) => {
    const keys: IDBValidKey[] = [];
    const index = opsStore.index(INDEX_BY_ROOM);
    const cursorReq = index.openKeyCursor(IDBKeyRange.only(roomId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) {
        resolve(keys);
        return;
      }
      keys.push(cursor.primaryKey);
      cursor.continue();
    };
    cursorReq.onerror = () => {
      reject(cursorReq.error ?? new Error('Failed to iterate room ops'));
    };
  });
}

function deleteOpsForRoomInTx(opsStore: IDBObjectStore, roomId: string): Promise<void> {
  return collectRoomOpKeysInTx(opsStore, roomId).then((keys) => {
    for (const key of keys) {
      opsStore.delete(key);
    }
  });
}

export async function appendDelta(
  roomId: string,
  bytes: Uint8Array,
  cryptoKey?: CryptoKey | null,
): Promise<AppendDeltaResult> {
  if (bytes.byteLength === 0) {
    return { recordId: -1, opCount: 0, shouldCompact: false };
  }
  if (cryptoKey === null) {
    throw new Error('Refusing to persist unencrypted delta without an active room key');
  }
  const storedBytes = cryptoKey ? await encryptFramePayload(cryptoKey, bytes) : bytes.slice();
  const db = await openDatabase();
  const tx = db.transaction(STORE_OPS, 'readwrite');
  const opsStore = tx.objectStore(STORE_OPS);

  const record: OpRecord = {
    roomId,
    bytes: storedBytes,
    createdAt: Date.now(),
  };
  const addedKey = await requestToPromise(opsStore.add(record));
  const opCount = await requestToPromise(opsStore.index(INDEX_BY_ROOM).count(IDBKeyRange.only(roomId)));
  await transactionDone(tx);

  return {
    recordId: typeof addedKey === 'number' ? addedKey : -1,
    opCount,
    shouldCompact: opCount >= COMPACTION_INTERVAL_OPS,
  };
}

export async function loadRoomState(
  roomId: string,
  cryptoKey?: CryptoKey | null,
): Promise<RoomPersistedState> {
  const db = await openDatabase();
  const tx = db.transaction([STORE_SNAPSHOTS, STORE_OPS], 'readonly');
  const snapshotsStore = tx.objectStore(STORE_SNAPSHOTS);
  const opsStore = tx.objectStore(STORE_OPS);

  const [snapshotRec, opRecords] = await Promise.all([
    requestToPromise(snapshotsStore.get(roomId) as IDBRequest<SnapshotRecord | undefined>),
    requestToPromise(
      opsStore.index(INDEX_BY_ROOM).getAll(IDBKeyRange.only(roomId)) as IDBRequest<OpRecord[]>,
    ),
  ]);
  await transactionDone(tx);

  let decryptFailures = 0;
  if (cryptoKey === null) {
    const failedCount = (snapshotRec ? 1 : 0) + (snapshotRec?.undoBytes ? 1 : 0) + opRecords.length;
    return { snapshot: null, undoState: null, deltas: [], opIds: [], decryptFailures: failedCount };
  }
  let snapshot: Uint8Array | null = snapshotRec ? new Uint8Array(snapshotRec.bytes) : null;
  if (snapshot && cryptoKey) {
    const decSnap = await decryptFramePayload(cryptoKey, snapshot);
    if (!decSnap) {
      decryptFailures += 1;
    }
    snapshot = decSnap;
  }

  let undoState: Uint8Array | null = snapshotRec?.undoBytes ? new Uint8Array(snapshotRec.undoBytes) : null;
  if (undoState && cryptoKey) {
    const decUndo = await decryptFramePayload(cryptoKey, undoState);
    if (!decUndo) {
      decryptFailures += 1;
    }
    undoState = decUndo;
  }

  const deltas: Uint8Array[] = [];
  const opIds: number[] = [];
  for (const rec of opRecords) {
    if (typeof rec.id === 'number') {
      opIds.push(rec.id);
    }
    const raw = new Uint8Array(rec.bytes);
    if (cryptoKey) {
      const dec = await decryptFramePayload(cryptoKey, raw);
      if (dec) {
        deltas.push(dec);
      } else {
        decryptFailures += 1;
      }
    } else {
      deltas.push(raw);
    }
  }
  return { snapshot, undoState, deltas, opIds, decryptFailures };
}

export async function saveSnapshot(
  roomId: string,
  snapshotBytes: Uint8Array,
  cryptoKey?: CryptoKey | null,
  undoBytes?: Uint8Array,
  compactedOpIds?: ReadonlySet<number>,
): Promise<boolean> {
  if (cryptoKey === null) {
    throw new Error('Refusing to persist unencrypted snapshot without an active room key');
  }
  const storedBytes = cryptoKey ? await encryptFramePayload(cryptoKey, snapshotBytes) : snapshotBytes.slice();
  const storedUndo =
    undoBytes && undoBytes.byteLength > 0
      ? cryptoKey
        ? await encryptFramePayload(cryptoKey, undoBytes)
        : undoBytes.slice()
      : undefined;
  const db = await openDatabase();
  const tx = db.transaction([STORE_SNAPSHOTS, STORE_OPS], 'readwrite');
  const snapshotsStore = tx.objectStore(STORE_SNAPSHOTS);
  const opsStore = tx.objectStore(STORE_OPS);

  const existingKeys = await collectRoomOpKeysInTx(opsStore, roomId);
  if (compactedOpIds) {
    for (const key of existingKeys) {
      if (typeof key !== 'number' || !compactedOpIds.has(key)) {
        await transactionDone(tx);
        return false;
      }
    }
  }

  const record: SnapshotRecord = {
    roomId,
    bytes: storedBytes,
    undoBytes: storedUndo,
    updatedAt: Date.now(),
  };
  snapshotsStore.put(record);
  for (const key of existingKeys) {
    opsStore.delete(key);
  }
  await transactionDone(tx);
  return true;
}

export async function clearRoom(roomId: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction([STORE_SNAPSHOTS, STORE_OPS], 'readwrite');
  const snapshotsStore = tx.objectStore(STORE_SNAPSHOTS);
  const opsStore = tx.objectStore(STORE_OPS);

  snapshotsStore.delete(roomId);
  await deleteOpsForRoomInTx(opsStore, roomId);
  await transactionDone(tx);
}
