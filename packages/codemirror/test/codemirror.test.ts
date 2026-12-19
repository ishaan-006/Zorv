import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import {
  computeMinimalDiff,
  remoteCursorsField,
  remoteSyncAnnotation,
  setRemoteCursorsEffect,
  type LocalTextChange,
} from '../dist/index.js';

test('computeMinimalDiff computes tight change ranges and preserves surrogate pairs', () => {
  assert.equal(computeMinimalDiff('abc', 'abc'), null);
  assert.deepEqual(computeMinimalDiff('hello world', 'hello zorv world'), {
    from: 6,
    to: 6,
    insert: 'zorv ',
  });
  assert.deepEqual(computeMinimalDiff('hello world', 'hello'), {
    from: 5,
    to: 11,
    insert: '',
  });
  assert.deepEqual(computeMinimalDiff('😀', '😁'), {
    from: 0,
    to: 2,
    insert: '😁',
  });
});

test('remoteCursorsField sanitizes NaN and applies the last effect', () => {
  const state = EditorState.create({ doc: 'hello', extensions: [remoteCursorsField] });
  const tr = state.update({
    effects: [
      setRemoteCursorsEffect.of([{ peerId: 'peer-1', cursor: Number.NaN, color: '#fff' }]),
      setRemoteCursorsEffect.of([{ peerId: 'peer-2', cursor: 3, color: '#000' }]),
    ],
  });
  assert.equal(tr.state.field(remoteCursorsField).size, 1);
});

test('remoteSyncAnnotation distinguishes remote sync from local edits', () => {
  const localChanges: LocalTextChange[] = [];
  let state = EditorState.create({ doc: 'hello' });

  const localTr = state.update({ changes: { from: 5, to: 5, insert: '!' } });
  state = localTr.state;
  if (localTr.docChanged && !localTr.annotation(remoteSyncAnnotation)) {
    localTr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      localChanges.push({ fromA, toA, inserted: inserted.toString() });
    });
  }
  assert.deepEqual(localChanges, [{ fromA: 5, toA: 5, inserted: '!' }]);

  const remoteTr = state.update({
    changes: { from: 0, to: 0, insert: '>> ' },
    annotations: remoteSyncAnnotation.of(true),
  });
  state = remoteTr.state;
  assert.equal(Boolean(remoteTr.annotation(remoteSyncAnnotation)), true);
  assert.equal(state.doc.toString(), '>> hello!');
});
