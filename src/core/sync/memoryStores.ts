import { SYNCED_HISTORY, type CursorStore, type OutboxOperation, type OutboxStore, type PullDataset } from './types';

/** A deep copy, as a row read back from SQLite is (a caller changing a payload never changes the stored op). */
const copy = (r: OutboxOperation): OutboxOperation => JSON.parse(JSON.stringify(r)) as OutboxOperation;

/**
 * In-memory outbox (tests, web preview) with the rules of SqliteOutboxStore (Sim run 2 part 2: a memory store that
 * ordered differently hid a bug the phone had): operation ids and queue places are unique, the next place is one after
 * the highest, every list has the SQLite order, and the history of SYNCED operations is capped the same way.
 * outboxStoreContract.test.ts runs the same cases against both.
 */
export class MemoryOutboxStore implements OutboxStore {
  private rows = new Map<string, OutboxOperation>();
  private seqTaken(seq: number, except?: string) {
    for (const r of this.rows.values()) if (r.seq === seq && r.operationId !== except) return true;
    return false;
  }
  async insert(op: OutboxOperation) {
    if (this.rows.has(op.operationId)) throw new Error('UNIQUE constraint failed: outbox.operation_id');
    if (this.seqTaken(op.seq)) throw new Error('UNIQUE constraint failed: outbox.seq');
    this.rows.set(op.operationId, copy(op));
  }
  async get(id: string) {
    const r = this.rows.get(id);
    return r ? copy(r) : null;
  }
  async update(id: string, patch: Partial<OutboxOperation>) {
    const r = this.rows.get(id);
    if (!r) return;
    const { operationId: _ignored, ...rest } = patch;
    void _ignored;
    if (rest.seq !== undefined && this.seqTaken(rest.seq, id)) throw new Error('UNIQUE constraint failed: outbox.seq');
    this.rows.set(id, { ...r, ...rest });
  }
  async remove(id: string) {
    this.rows.delete(id);
  }
  private sorted(desc = false) {
    return [...this.rows.values()].sort((a, b) => (desc ? b.seq - a.seq : a.seq - b.seq));
  }
  async listQueued() {
    return this.sorted().filter((r) => r.status === 'QUEUED').map(copy);
  }
  /** Every op not on the server yet, plus the newest SYNCED ones as history. Newest first. */
  async listAll() {
    const all = this.sorted(true);
    const synced = new Set(all.filter((r) => r.status === 'SYNCED').slice(0, SYNCED_HISTORY).map((r) => r.operationId));
    return all.filter((r) => r.status !== 'SYNCED' || synced.has(r.operationId)).map(copy);
  }
  async pruneSynced(before: number, keep = SYNCED_HISTORY) {
    const needed = new Set([...this.rows.values()].filter((r) => r.status !== 'SYNCED' && r.dependsOn).map((r) => r.dependsOn!));
    const newest = new Set(this.sorted(true).filter((r) => r.status === 'SYNCED').slice(0, keep).map((r) => r.operationId));
    let n = 0;
    for (const r of [...this.rows.values()]) {
      if (r.status === 'SYNCED' && r.updatedAt < before && !needed.has(r.operationId) && !newest.has(r.operationId)) {
        this.rows.delete(r.operationId);
        n++;
      }
    }
    return n;
  }
  async reorder(places: ReadonlyMap<string, number>) {
    const ids = new Set(places.keys());
    for (const seq of places.values()) {
      for (const r of this.rows.values()) if (r.seq === seq && !ids.has(r.operationId)) throw new Error('UNIQUE constraint failed: outbox.seq');
    }
    for (const [id, seq] of places) {
      const r = this.rows.get(id);
      if (r) r.seq = seq;
    }
  }
  async nextSeq() {
    let max = 0;
    for (const r of this.rows.values()) max = Math.max(max, r.seq);
    return max + 1;
  }
  async listUnsyncedFor(entityId: string) {
    return this.sorted().filter((r) => r.entityId === entityId && r.status !== 'SYNCED').map(copy);
  }
  async resetInFlight() {
    let n = 0;
    for (const r of this.rows.values()) if (r.status === 'SYNCING') { r.status = 'QUEUED'; n++; }
    return n;
  }
  async rekey(oldId: string, newId: string) {
    const r = this.rows.get(oldId);
    if (!r) return;
    if (oldId !== newId && this.rows.has(newId)) throw new Error('UNIQUE constraint failed: outbox.operation_id');
    this.rows.delete(oldId);
    this.rows.set(newId, { ...r, operationId: newId });
    for (const o of this.rows.values()) if (o.dependsOn === oldId) o.dependsOn = newId;
  }
  /** Simulates persisting across an app restart. */
  snapshot() {
    const c = new MemoryOutboxStore();
    c.rows = new Map([...this.rows].map(([k, v]) => [k, copy(v)]));
    return c;
  }
}

export class MemoryCursorStore implements CursorStore {
  private m = new Map<PullDataset, string | null>();
  async get(d: PullDataset) {
    return this.m.get(d) ?? null;
  }
  async set(d: PullDataset, c: string | null) {
    this.m.set(d, c);
  }
}
