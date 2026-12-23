/**
 * Tests: a small sync server that keeps versions (code review 3 queue tests). Versions and conflicts like the real one,
 * idempotent by operation id, and a log of the changes in the order they arrived.
 */
import type { PushRequestItem, PushResult } from '../core/sync/types';

export type SRec = Record<string, unknown> & { id: string; version: number };

export class FakeServer {
  recs = new Map<string, SRec>();
  processed = new Map<string, PushResult>();
  log: string[] = [];
  push(ops: PushRequestItem[]): PushResult[] {
    return ops.map((op) => {
      const prior = this.processed.get(op.operationId);
      if (prior) return { ...prior, status: 'DUPLICATE_ALREADY_PROCESSED' };
      const r = this.apply(op);
      this.processed.set(op.operationId, r);
      return r;
    });
  }
  private apply(op: PushRequestItem): PushResult {
    const id = op.operationId;
    let rec = this.recs.get(op.entityId);
    if (op.op === 'CREATE') {
      if (rec) return { operationId: id, status: 'CONFLICT', serverVersion: rec.version, serverRecord: { ...rec }, error: { code: 'CONFLICT', message: 'exists' } };
      if (op.entity === 'attendance') {
        const open = [...this.recs.values()].find((r) => r.date && !r.checkOutAt && r.checkInAt);
        if (open) return { operationId: id, status: 'REJECTED', error: { code: 'CONFLICT', message: 'open day', details: { reason: 'OPEN_DAY_EXISTS' } } };
      }
      rec = { ...op.payload, id: op.entityId, version: 1 } as SRec;
      this.recs.set(op.entityId, rec);
      this.log.push(`${op.entityId}:CREATE`);
      return { operationId: id, status: 'ACCEPTED', serverVersion: 1, serverRecord: { ...rec } };
    }
    if (!rec) return { operationId: id, status: 'REJECTED', error: { code: 'NOT_FOUND', message: 'no record' } };
    if (op.baseVersion !== rec.version) return { operationId: id, status: 'CONFLICT', serverVersion: rec.version, serverRecord: { ...rec }, error: { code: 'CONFLICT', message: 'changed' } };
    // Like the server: a break action must fit the day as it is (INVALID_TRANSITION, a refusal that never succeeds).
    if (op.action === 'break_start' || op.action === 'break_end') {
      const reason = rec.checkOutAt ? 'BREAK_DAY_NOT_OPEN' : op.action === 'break_start' ? (rec.onBreakSince ? 'ALREADY_ON_BREAK' : null) : rec.onBreakSince ? null : 'NOT_ON_BREAK';
      if (reason) return { operationId: id, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: reason, details: { reason } } };
    }
    if (op.op === 'UPDATE') {
      // a check-out during a break ends it
      if (op.entity === 'attendance' && op.payload.checkOut) Object.assign(rec, { checkOutAt: op.clientTime, checkOutLat: op.payload.checkOutLat ?? null, onBreakSince: null });
      else {
        // Like the server: a record's `data` is merged per field (null clears a field).
        const { data, ...rest } = op.payload as Record<string, unknown>;
        Object.assign(rec, rest);
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          const merged: Record<string, unknown> = { ...((rec.data as Record<string, unknown> | undefined) ?? {}) };
          for (const [k, v] of Object.entries(data)) {
            if (v === null) delete merged[k];
            else merged[k] = v;
          }
          rec.data = merged;
        } else if (data !== undefined) rec.data = data;
      }
    } else if (op.action === 'break_start') rec.onBreakSince = op.clientTime;
    else if (op.action === 'break_end') rec.onBreakSince = null;
    else if (op.action === 'check_in') Object.assign(rec, { status: 'IN_PROGRESS', checkInAt: op.clientTime });
    else if (op.action === 'complete') Object.assign(rec, { status: 'DONE', outcome: op.payload.outcome, completedAt: op.clientTime });
    rec.version += 1;
    this.log.push(`${op.entityId}:${op.action ?? JSON.stringify(op.payload)}`);
    return { operationId: id, status: 'ACCEPTED', serverVersion: rec.version, serverRecord: { ...rec } };
  }
  /** Someone else changes the record (a manager on the web). */
  touch(id: string, patch: Record<string, unknown> = {}) {
    const r = this.recs.get(id)!;
    Object.assign(r, patch, { version: r.version + 1 });
  }
}
