import type { PersistenceAdapter } from './index.js';

export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  rpush(key: string, ...values: string[]): Promise<number>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
}

export class RedisPersistenceAdapter implements PersistenceAdapter {
  private readonly client: RedisClientLike;
  private readonly prefix: string;

  constructor(client: RedisClientLike, prefix = 'zorv') {
    this.client = client;
    this.prefix = prefix;
  }

  private snapKey(roomId: string): string {
    return `${this.prefix}:snap:${roomId}`;
  }

  private deltasKey(roomId: string): string {
    return `${this.prefix}:deltas:${roomId}`;
  }

  async loadSnapshot(roomId: string): Promise<Uint8Array | null> {
    const b64 = await this.client.get(this.snapKey(roomId));
    if (!b64) {
      return null;
    }
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }

  async saveSnapshot(roomId: string, snapshot: Uint8Array): Promise<void> {
    const b64 = Buffer.from(snapshot).toString('base64');
    await this.client.set(this.snapKey(roomId), b64);
    await this.client.del(this.deltasKey(roomId));
  }

  async appendDelta(roomId: string, delta: Uint8Array): Promise<number> {
    const b64 = Buffer.from(delta).toString('base64');
    return this.client.rpush(this.deltasKey(roomId), b64);
  }

  async getDeltasSince(roomId: string, seq = 0): Promise<Uint8Array[]> {
    const items = await this.client.lrange(this.deltasKey(roomId), Math.max(0, seq), -1);
    return items.map((b64) => new Uint8Array(Buffer.from(b64, 'base64')));
  }
}
