import test from 'node:test';
import assert from 'node:assert/strict';
import { RedisPersistenceAdapter, SqlitePersistenceAdapter, type RedisClientLike } from '../dist/index.js';

test('SqlitePersistenceAdapter loadSnapshot, appendDelta, getDeltasSince, and saveSnapshot', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const adapter = new SqlitePersistenceAdapter(db);

  assert.equal(await adapter.loadSnapshot('room-a'), null);

  const d1 = new Uint8Array([1, 2, 3]);
  const d2 = new Uint8Array([4, 5, 6]);
  const seq1 = await adapter.appendDelta('room-a', d1);
  await adapter.appendDelta('room-a', d2);

  const all = await adapter.getDeltasSince('room-a', 0);
  assert.equal(all.length, 2);
  assert.deepEqual(all[0], d1);
  assert.deepEqual(all[1], d2);

  const since = await adapter.getDeltasSince('room-a', seq1);
  assert.equal(since.length, 1);
  assert.deepEqual(since[0], d2);

  const snap = new Uint8Array([9, 8, 7]);
  await adapter.saveSnapshot('room-a', snap);
  assert.deepEqual(await adapter.loadSnapshot('room-a'), snap);
  assert.equal((await adapter.getDeltasSince('room-a', 0)).length, 0);
});

test('RedisPersistenceAdapter roundtrip with in-memory Redis mock', async () => {
  const kv = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const mockRedis: RedisClientLike = {
    async get(k) {
      return kv.get(k) ?? null;
    },
    async set(k, v) {
      kv.set(k, v);
      return 'OK';
    },
    async del(...keys) {
      for (const k of keys) {
        kv.delete(k);
        lists.delete(k);
      }
      return 1;
    },
    async rpush(k, ...vals) {
      const arr = lists.get(k) ?? [];
      arr.push(...vals);
      lists.set(k, arr);
      return arr.length;
    },
    async lrange(k, start, stop) {
      const arr = lists.get(k) ?? [];
      const end = stop < 0 ? arr.length + stop + 1 : stop + 1;
      return arr.slice(start, end);
    },
  };

  const adapter = new RedisPersistenceAdapter(mockRedis);
  assert.equal(await adapter.loadSnapshot('r1'), null);

  const d1 = new Uint8Array([10, 20]);
  const seq1 = await adapter.appendDelta('r1', d1);
  assert.equal(seq1, 1);
  const deltas = await adapter.getDeltasSince('r1', 0);
  assert.equal(deltas.length, 1);
  assert.deepEqual(deltas[0], d1);

  const snap = new Uint8Array([99, 100]);
  await adapter.saveSnapshot('r1', snap);
  assert.deepEqual(await adapter.loadSnapshot('r1'), snap);
  assert.equal((await adapter.getDeltasSince('r1', 0)).length, 0);

  const d2 = new Uint8Array([30, 40]);
  const seq2 = await adapter.appendDelta('r1', d2);
  assert.equal(seq2, 2);
  assert.deepEqual(await adapter.getDeltasSince('r1', seq1), [d2]);
  assert.deepEqual(await adapter.getDeltasSince('r1', seq2), []);

  await adapter.saveSnapshot('r1', new Uint8Array(0));
  assert.deepEqual(await adapter.loadSnapshot('r1'), new Uint8Array(0));
});
