import test from 'node:test';
import assert from 'node:assert/strict';
import { MarkSet, ZorvDoc, ZorvList, ZorvMap } from '../dist/index.js';

test('ZorvDoc insert, delete, delta sync, undo/redo, undo serialize, and compactSnapshotAt', async () => {
  const p1 = await ZorvDoc.create(1n);
  const p2 = await ZorvDoc.create(2n);

  const d1 = p1.insert(0, 'hello world');
  assert.equal(p1.getText(), 'hello world');
  assert.equal(p2.applyDelta(d1) > 0, true);
  assert.equal(p2.getText(), 'hello world');

  const d2 = p1.delete(5, 6);
  assert.equal(p1.getText(), 'hello');
  p2.applyDelta(d2);
  assert.equal(p2.getText(), 'hello');

  const stats = p1.getStats();
  assert.equal(stats.activeChars, 5);
  assert.equal(stats.tombstoneChars, 6);

  const undoBlob = p1.serializeUndo();
  const p1Reload = await ZorvDoc.create(1n);
  p1Reload.applyDelta(p1.encodeDelta());
  assert.equal(p1Reload.deserializeUndo(undoBlob), true);

  const u = p1Reload.undo();
  p2.applyDelta(u);
  assert.equal(p1Reload.getText(), 'hello world');
  assert.equal(p2.getText(), 'hello world');

  const r = p1Reload.redo();
  p2.applyDelta(r);
  assert.equal(p1Reload.getText(), 'hello');
  assert.equal(p2.getText(), 'hello');

  const snap = p1Reload.compactSnapshotAt(p1Reload.getStateVector());
  const p3 = await ZorvDoc.create(3n);
  assert.equal(p3.applyCompactSnapshot(snap), true);
  assert.equal(p3.getText(), 'hello');
  assert.equal(p3.getStats().tombstoneChars, 0);

  p1.destroy();
  p1Reload.destroy();
  p2.destroy();
  p3.destroy();
});

test('ZorvMap, ZorvList, and MarkSet WASM wrappers', async () => {
  const m1 = await ZorvMap.create(1n);
  const m2 = await ZorvMap.create(2n);
  m1.set('k', 'v1');
  m2.set('k', 'v2');
  assert.equal(m1.applyDelta(m2.encodeDelta()), true);
  assert.equal(m1.get('k'), 'v2');

  const l1 = await ZorvList.create(1n);
  const l2 = await ZorvList.create(2n);
  l1.insert(0, 'a');
  l1.insert(1, 'b');
  assert.equal(l2.applyDelta(l1.encodeDelta()), true);
  assert.equal(l2.size(), 2);
  assert.equal(l2.get(1), 'b');

  const doc = await ZorvDoc.create(1n);
  doc.insert(0, 'abcdef');
  const ms1 = await MarkSet.create(1n);
  ms1.addMark({ clientId: 1n, clock: 1 }, { clientId: 1n, clock: 4 }, 'bold', 'true');
  const marks = ms1.getMarksAt(doc, 2);
  assert.equal(marks.length, 1);
  assert.equal(marks[0].attr, 'bold');

  const ms2 = await MarkSet.create(2n);
  assert.equal(ms2.decode(ms1.encode()), true);
  assert.equal(ms2.getMarksAt(doc, 2).length, 1);

  ms1.destroy();
  ms2.destroy();
  doc.destroy();
  l1.destroy();
  l2.destroy();
  m1.destroy();
  m2.destroy();
});

test('ZorvDoc maps UTF-16 indices accurately for non-ASCII and emoji text', async () => {
  const d1 = await ZorvDoc.create(1n);
  const d2 = await ZorvDoc.create(2n);

  d2.applyDelta(d1.insert(0, 'café😀!'));
  assert.equal(d1.getText(), 'café😀!');

  d2.applyDelta(d1.insert(6, 'X'));
  assert.equal(d1.getText(), 'café😀X!');
  assert.equal(d2.getText(), 'café😀X!');

  d2.applyDelta(d1.delete(4, 2));
  assert.equal(d1.getText(), 'caféX!');
  assert.equal(d2.getText(), 'caféX!');

  d2.applyDelta(d1.delete(3, 1));
  assert.equal(d1.getText(), 'cafX!');
  assert.equal(d2.getText(), 'cafX!');

  d2.applyDelta(d1.insert(1, '中'));
  assert.equal(d1.getText(), 'c中afX!');
  d2.applyDelta(d1.insert(2, '—'));
  assert.equal(d1.getText(), 'c中—afX!');
  assert.equal(d2.getText(), 'c中—afX!');

  d1.destroy();
  d2.destroy();
});
