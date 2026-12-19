import { ZorvDoc, type ZorvStats } from '@zorv/core';

export type DocStats = ZorvStats;

export type WorkerRequest =
  | { id?: number | string; type: 'init'; clientId: number | bigint | string }
  | { id?: number | string; type: 'localInsert'; index: number; text: string }
  | { id?: number | string; type: 'localDelete'; index: number; len: number }
  | { id?: number | string; type: 'applyDelta'; delta: Uint8Array }
  | { id?: number | string; type: 'getDeltaForStateVector'; stateVector: Uint8Array }
  | { id?: number | string; type: 'getStateVector' }
  | { id?: number | string; type: 'getText' }
  | { id?: number | string; type: 'getStats' }
  | { id?: number | string; type: 'undo' }
  | { id?: number | string; type: 'redo' }
  | { id?: number | string; type: 'getUndoState' }
  | { id?: number | string; type: 'compactSnapshotAt'; stateVector: Uint8Array }
  | { id?: number | string; type: 'applyCompactSnapshot'; snapshot: Uint8Array }
  | { id?: number | string; type: 'serializeUndo' }
  | { id?: number | string; type: 'deserializeUndo'; data: Uint8Array }
  | { id?: number | string; type: 'destroy' };

export type WorkerResponse =
  | { id?: number | string; type: 'init'; ok: true }
  | { id?: number | string; type: 'localInsert'; delta: Uint8Array }
  | { id?: number | string; type: 'localDelete'; delta: Uint8Array }
  | { id?: number | string; type: 'applyDelta'; integrated: number }
  | { id?: number | string; type: 'getDeltaForStateVector'; delta: Uint8Array }
  | { id?: number | string; type: 'getStateVector'; stateVector: Uint8Array }
  | { id?: number | string; type: 'getText'; text: string }
  | { id?: number | string; type: 'getStats'; stats: DocStats }
  | { id?: number | string; type: 'undo'; delta: Uint8Array }
  | { id?: number | string; type: 'redo'; delta: Uint8Array }
  | { id?: number | string; type: 'getUndoState'; canUndo: boolean; canRedo: boolean }
  | { id?: number | string; type: 'compactSnapshotAt'; snapshot: Uint8Array }
  | { id?: number | string; type: 'applyCompactSnapshot'; ok: boolean }
  | { id?: number | string; type: 'serializeUndo'; data: Uint8Array }
  | { id?: number | string; type: 'deserializeUndo'; ok: boolean }
  | { id?: number | string; type: 'destroy'; ok: true }
  | { id?: number | string; type: 'error'; error: string };

let doc: ZorvDoc | null = null;

function requireDoc(): ZorvDoc {
  if (doc === null) {
    throw new Error('CRDT document not initialized');
  }
  return doc;
}

async function handleRequest(req: WorkerRequest): Promise<{ response: WorkerResponse; transfer?: Transferable[] }> {
  switch (req.type) {
    case 'init': {
      if (doc !== null) {
        doc.destroy();
        doc = null;
      }
      doc = await ZorvDoc.create(req.clientId);
      return { response: { id: req.id, type: 'init', ok: true } };
    }
    case 'localInsert': {
      const delta = requireDoc().insert(req.index, req.text);
      return { response: { id: req.id, type: 'localInsert', delta }, transfer: [delta.buffer] };
    }
    case 'localDelete': {
      const delta = requireDoc().delete(req.index, req.len);
      return { response: { id: req.id, type: 'localDelete', delta }, transfer: [delta.buffer] };
    }
    case 'applyDelta': {
      const integrated = requireDoc().applyDelta(req.delta);
      return { response: { id: req.id, type: 'applyDelta', integrated } };
    }
    case 'getDeltaForStateVector': {
      const delta = requireDoc().encodeDelta(req.stateVector);
      return { response: { id: req.id, type: 'getDeltaForStateVector', delta }, transfer: [delta.buffer] };
    }
    case 'getStateVector': {
      const stateVector = requireDoc().getStateVector();
      return { response: { id: req.id, type: 'getStateVector', stateVector }, transfer: [stateVector.buffer] };
    }
    case 'getText': {
      const text = requireDoc().getText();
      return { response: { id: req.id, type: 'getText', text } };
    }
    case 'getStats': {
      const stats = requireDoc().getStats();
      return { response: { id: req.id, type: 'getStats', stats } };
    }
    case 'undo': {
      const delta = requireDoc().undo();
      return { response: { id: req.id, type: 'undo', delta }, transfer: [delta.buffer] };
    }
    case 'redo': {
      const delta = requireDoc().redo();
      return { response: { id: req.id, type: 'redo', delta }, transfer: [delta.buffer] };
    }
    case 'getUndoState': {
      const d = requireDoc();
      return { response: { id: req.id, type: 'getUndoState', canUndo: d.canUndo(), canRedo: d.canRedo() } };
    }
    case 'compactSnapshotAt': {
      const snapshot = requireDoc().compactSnapshotAt(req.stateVector);
      return { response: { id: req.id, type: 'compactSnapshotAt', snapshot }, transfer: [snapshot.buffer] };
    }
    case 'applyCompactSnapshot': {
      const ok = requireDoc().applyCompactSnapshot(req.snapshot);
      return { response: { id: req.id, type: 'applyCompactSnapshot', ok } };
    }
    case 'serializeUndo': {
      const data = requireDoc().serializeUndo();
      return { response: { id: req.id, type: 'serializeUndo', data }, transfer: [data.buffer] };
    }
    case 'deserializeUndo': {
      const ok = requireDoc().deserializeUndo(req.data);
      return { response: { id: req.id, type: 'deserializeUndo', ok } };
    }
    case 'destroy': {
      if (doc !== null) {
        doc.destroy();
        doc = null;
      }
      return { response: { id: req.id, type: 'destroy', ok: true } };
    }
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    const { response, transfer } = await handleRequest(req);
    if (transfer && transfer.length > 0) {
      self.postMessage(response, transfer);
    } else {
      self.postMessage(response);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ id: req?.id, type: 'error', error: message } satisfies WorkerResponse);
  }
};
