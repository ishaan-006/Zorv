export interface PersistenceAdapter {
  loadSnapshot(roomId: string): Promise<Uint8Array | null>;
  saveSnapshot(roomId: string, snapshot: Uint8Array): Promise<void>;
  appendDelta(roomId: string, delta: Uint8Array): Promise<number>;
  getDeltasSince(roomId: string, seq?: number): Promise<Uint8Array[]>;
}

export { SqlitePersistenceAdapter, type SqliteDatabaseLike, type SqliteStatementLike } from './sqlite.js';
export { RedisPersistenceAdapter, type RedisClientLike } from './redis.js';
