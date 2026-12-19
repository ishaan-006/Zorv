import type { PersistenceAdapter } from './index.js';

export interface SqliteStatementLike {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqliteDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatementLike;
}

export class SqlitePersistenceAdapter implements PersistenceAdapter {
  private readonly db: SqliteDatabaseLike;

  constructor(db: SqliteDatabaseLike) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS zorv_snapshots (
        room_id TEXT PRIMARY KEY,
        data BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS zorv_deltas (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        data BLOB NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_zorv_deltas_room ON zorv_deltas (room_id, seq);
    `);
  }

  async loadSnapshot(roomId: string): Promise<Uint8Array | null> {
    const row = this.db
      .prepare('SELECT data FROM zorv_snapshots WHERE room_id = ?')
      .get(roomId) as { data?: Uint8Array | Buffer } | undefined;
    if (!row?.data) {
      return null;
    }
    return new Uint8Array(row.data);
  }

  async saveSnapshot(roomId: string, snapshot: Uint8Array): Promise<void> {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          'INSERT INTO zorv_snapshots (room_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(room_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
        )
        .run(roomId, Buffer.from(snapshot), now);
      this.db.prepare('DELETE FROM zorv_deltas WHERE room_id = ?').run(roomId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  async appendDelta(roomId: string, delta: Uint8Array): Promise<number> {
    const now = Date.now();
    const res = this.db
      .prepare('INSERT INTO zorv_deltas (room_id, data, created_at) VALUES (?, ?, ?)')
      .run(roomId, Buffer.from(delta), now) as { lastInsertRowid?: number | bigint } | undefined;
    return Number(res?.lastInsertRowid ?? 0);
  }

  async getDeltasSince(roomId: string, seq = 0): Promise<Uint8Array[]> {
    const rows = this.db
      .prepare('SELECT data FROM zorv_deltas WHERE room_id = ? AND seq > ? ORDER BY seq ASC')
      .all(roomId, seq) as Array<{ data: Uint8Array | Buffer }>;
    return rows.map((r) => new Uint8Array(r.data));
  }
}
