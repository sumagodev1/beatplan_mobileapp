import type { CursorStore, OutboxOperation, OutboxStore, PullDataset } from './types';

/** In-memory implementations (tests, web preview). */
export class MemoryOutboxStore implements OutboxStore {
  private rows = new Map<string, OutboxOperation>();
  private seq = 0;
  async insert(op: OutboxOperation) {
    if (this.rows.has(op.operationId)) throw new Error('duplicate operationId');
    this.rows.set(op.operationId, { ...op });
  }
  async get(id: string) {
    const r = this.rows.get(id);
    return r ? { ...r } : null;
  }
  async update(id: string, patch: Partial<OutboxOperation>) {
    const r = this.rows.get(id);
    if (r) this.rows.set(id, { ...r, ...patch });
  }
  async remove(id: string) {
    this.rows.delete(id);
  }
  async listQueued() {
    return [...this.rows.values()].filter((r) => r.status === 'QUEUED').sort((a, b) => a.seq - b.seq).map((r) => ({ ...r }));
  }
  /** Newest first, like SqliteOutboxStore (code review 3 A: callers must not rely on an order they do not set). */
  async listAll() {
    return [...this.rows.values()].sort((a, b) => b.seq - a.seq).map((r) => ({ ...r }));
  }
  async reorder(places: ReadonlyMap<string, number>) {
    for (const [id, seq] of places) {
      const r = this.rows.get(id);
      if (r) r.seq = seq;
    }
  }
  async nextSeq() {
    return ++this.seq;
  }
  async listUnsyncedFor(entityId: string) {
    return [...this.rows.values()].filter((r) => r.entityId === entityId && r.status !== 'SYNCED').sort((a, b) => a.seq - b.seq).map((r) => ({ ...r }));
  }
  async resetInFlight() {
    let n = 0;
    for (const r of this.rows.values()) if (r.status === 'SYNCING') { r.status = 'QUEUED'; n++; }
    return n;
  }
  async rekey(oldId: string, newId: string) {
    const r = this.rows.get(oldId);
    if (!r) return;
    this.rows.delete(oldId);
    this.rows.set(newId, { ...r, operationId: newId });
    for (const o of this.rows.values()) if (o.dependsOn === oldId) o.dependsOn = newId;
  }
  /** Simulates persisting across an app restart. */
  snapshot() {
    const copy = new MemoryOutboxStore();
    copy.rows = new Map([...this.rows].map(([k, v]) => [k, { ...v }]));
    copy.seq = this.seq;
    return copy;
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
