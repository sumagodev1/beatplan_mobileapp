/**
 * Review M11 / PHASE10 §11.8: a visit recorded before the server knows field work started is refused
 * FIELD_WORK_NOT_STARTED (not permanent). The phone holds it and, once the day's "Start field work" is accepted,
 * sends the SAME operation (same id, same recorded time) again — never in the same batch as the start.
 */
import { SyncEngine } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PushRequestItem, PushResult, SyncTransport } from '../core/sync/types';
import { releasableForbiddenOps } from '../core/authz';
import { attendanceGate } from '../core/fieldwork/visitRequirements';
import { forbiddenText } from '../ui/syncGroups';
import { demoBootstrap } from '../core/api/mockData';

const applier: LocalApplier = { async onAccepted() {}, async applyChanges() {}, async resetDataset() {}, async applyServerRecord() {} };

function server() {
  let fieldWorkStarted = false;
  let startFails = true;
  const batches: PushRequestItem[][] = [];
  const transport: SyncTransport = {
    async push(ops) {
      batches.push(ops);
      return ops.map((o): PushResult => {
        if (o.entity === 'attendance' && o.action === 'start_field_work') {
          if (startFails) return { operationId: o.operationId, status: 'RETRYABLE_FAILURE' };
          fieldWorkStarted = true;
          return { operationId: o.operationId, status: 'ACCEPTED', serverVersion: 2, serverRecord: { id: o.entityId, version: 2 } };
        }
        if (o.entity === 'visit' && !fieldWorkStarted) {
          return { operationId: o.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'FORBIDDEN', message: 'field work', details: { reason: 'FIELD_WORK_NOT_STARTED', dayId: 'day-1', permanent: false } } };
        }
        return { operationId: o.operationId, status: 'ACCEPTED', serverVersion: 1, serverRecord: { id: o.entityId, version: 1 } };
      });
    },
    async pull() {
      return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
    },
  };
  return { transport, batches, setStartFails: (v: boolean) => (startFails = v) };
}

let n = 0;
const setup = () => {
  const srv = server();
  const store = new MemoryOutboxStore();
  let t = Date.parse('2026-12-23T04:00:00Z');
  const engine = new SyncEngine({ store, transport: srv.transport, applier, cursors: new MemoryCursorStore(), uuid: () => `op-${++n}`, jitter: () => 1, datasets: [], now: () => (t += 1000) });
  return { srv, store, engine };
};
const confirmedDays = (ops: { entity: string; op: string; action?: string | null; status: string; entityId: string }[]) =>
  new Set(ops.filter((o) => o.entity === 'attendance' && o.op === 'ACTION' && o.action === 'start_field_work' && o.status === 'SYNCED').map((o) => o.entityId));

describe('review M11: FIELD_WORK_NOT_STARTED is held, then the same op is released', () => {
  it('a visit recorded before the start reaches the server is held and sent again as the same operation', async () => {
    const { srv, store, engine } = setup();
    // A visit queued without a dependency (e.g. recorded before an older phone queued the start): the server refuses it.
    const visit = await engine.enqueue({ entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: 1 });
    await engine.syncNow({ force: true });
    const held = (await store.get(visit.operationId))!;
    expect(held).toMatchObject({ status: 'BLOCKED_BY_POLICY', lastErrorDetails: { reason: 'FIELD_WORK_NOT_STARTED' } });
    expect(forbiddenText(held)).toMatchObject({ key: 'errors.field.FIELD_WORK_NOT_STARTED' }); // visible, with its own text
    // Not released while the start is unconfirmed.
    expect(releasableForbiddenOps(await store.listAll(), demoBootstrap, { fieldWorkConfirmedOn: confirmedDays(await store.listAll()) })).toEqual([]);

    await engine.enqueue({ entity: 'attendance', entityId: 'day-1', op: 'ACTION', action: 'start_field_work', payload: {}, baseVersion: 1 });
    await engine.syncNow(); // start fails retryably: still held
    expect(releasableForbiddenOps(await store.listAll(), demoBootstrap, { fieldWorkConfirmedOn: confirmedDays(await store.listAll()) })).toEqual([]);

    srv.setStartFails(false);
    await engine.syncNow({ force: true }); // start accepted
    const all = await store.listAll();
    const release = releasableForbiddenOps(all, demoBootstrap, { fieldWorkConfirmedOn: confirmedDays(all) });
    expect(release.map((o) => o.operationId)).toEqual([visit.operationId]);
    for (const o of release) await engine.retry(o.operationId);
    const before = srv.batches.length;
    await engine.syncNow({ force: true });
    const resent = srv.batches.slice(before).flat().find((o) => o.entityId === 'v-1')!;
    expect(resent.operationId).toBe(visit.operationId); // the SAME op …
    expect(resent.clientTime).toBe(held.clientTime); // … with the same recorded time
    expect((await store.get(visit.operationId))?.status).toBe('SYNCED');
  });

  it('a visit queued after a local start depends on it and is never in the same batch', async () => {
    const { srv, engine } = setup();
    const start = await engine.enqueue({ entity: 'attendance', entityId: 'day-1', op: 'ACTION', action: 'start_field_work', payload: {}, baseVersion: 1 });
    await engine.enqueue({ entity: 'visit', entityId: 'v-2', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1, dependsOn: start.operationId });
    await engine.syncNow();
    // The start failed retryably: the visit was never sent.
    expect(srv.batches.flat().some((o) => o.entityId === 'v-2')).toBe(false);
    srv.setStartFails(false);
    await engine.syncNow({ force: true });
    const ids = srv.batches.map((b) => b.map((o) => o.entityId));
    const visitBatch = ids.findIndex((b) => b.includes('v-2'));
    expect(visitBatch).toBeGreaterThan(0);
    expect(ids[visitBatch]).toEqual(['v-2']); // alone, after the batch where the start was accepted
    expect(ids[visitBatch - 1]).toEqual(['day-1']);
  });

  it('checked locally before queueing: step on and no start → FIELD_WORK_NOT_STARTED; off or started → allowed', () => {
    const day = { checkInAt: '2026-12-23T03:00:00Z', checkOutAt: null };
    expect(attendanceGate({ requireAttendance: true } as never, day, { step: true, startedAt: null })).toBe('FIELD_WORK_NOT_STARTED');
    expect(attendanceGate({ requireAttendance: true } as never, day, { step: true, startedAt: '2026-12-23T03:10:00Z' })).toBeNull();
    expect(attendanceGate({ requireAttendance: true } as never, day, { step: false, startedAt: null })).toBeNull();
    expect(attendanceGate({ requireAttendance: false } as never, day, { step: true, startedAt: null })).toBeNull();
  });
});
