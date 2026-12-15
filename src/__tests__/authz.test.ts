/**
 * PHASE4_CONTRACT on the phone: permission gating helpers, channel, effective policy, and sync ops refused with
 * FORBIDDEN (kept under Issues with a readable reason, released when allowed again).
 */
import {
  attendanceOfflineAllowed, can, CAPABILITIES, forbiddenInfo, hasAnyPermission, isScreenAllowed, mobileChannelAllowed,
  needsLocationDisclosure, permissionsKnown, releasableForbiddenOps,
} from '../core/authz';
import { SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { issueTotal, type LocalApplier, type OutboxOperation, type PushResult, type SyncTransport } from '../core/sync/types';
import { forbiddenText, groupOperations } from '../ui/syncGroups';
import { describeError } from '../core/api/errorText';
import { ApiError } from '../core/api/types';

const FIELD = ['customer.record.view', 'customer.record.create', 'bpl.plan.view', 'att.record.view', 'att.record.mark', 'visit.record.view', 'visit.record.create'];
const authz = (permissions: string[] | undefined, extra: Record<string, unknown> = {}) => ({ permissions, authzVersion: 3, ...extra });

describe('permission gating helpers', () => {
  it('known only with an authzVersion (pre-Phase-4 bootstraps carried legacy keys)', () => {
    expect(permissionsKnown(authz(FIELD))).toBe(true);
    expect(permissionsKnown({ permissions: ['attendance.self.mark'] })).toBe(false);
    expect(permissionsKnown(null)).toBe(false);
  });
  it('any-of; no keys needed → allowed; unknown set → allowed (the server enforces)', () => {
    expect(hasAnyPermission(authz(['a']), ['b', 'a'])).toBe(true);
    expect(hasAnyPermission(authz(['a']), ['b'])).toBe(false);
    expect(hasAnyPermission(authz([]), [])).toBe(true);
    expect(hasAnyPermission({ permissions: ['legacy.key'] }, ['customer.record.create'])).toBe(true);
    expect(hasAnyPermission(undefined, ['x'])).toBe(true);
  });
  it('no "Add customer" without customer.record.create', () => {
    expect(can(authz(FIELD), 'customers.create')).toBe(true);
    expect(can(authz(FIELD.filter((k) => k !== 'customer.record.create')), 'customers.create')).toBe(false);
    expect(can(authz(['customer.record.view']), 'customers.view')).toBe(true);
  });
  it('beat opens with either plan or visit view; attendance view with view or mark', () => {
    expect(can(authz(['visit.record.view']), 'beat.view')).toBe(true);
    expect(can(authz(['bpl.plan.view']), 'beat.view')).toBe(true);
    expect(can(authz(['att.record.mark']), 'attendance.view')).toBe(true);
    expect(can(authz(['att.record.view']), 'attendance.mark')).toBe(false);
  });
  it('screens map to capabilities; Home / Sync / Profile need none', () => {
    expect(isScreenAllowed(authz([]), 'customers')).toBe(false);
    expect(isScreenAllowed(authz([]), 'customer-new')).toBe(false);
    for (const s of ['index', 'sync', 'profile', 'language']) expect(isScreenAllowed(authz([]), s)).toBe(true);
  });
  it('every capability uses catalogue keys (module.entity.action)', () => {
    for (const keys of Object.values(CAPABILITIES)) for (const k of keys) expect(k).toMatch(/^[a-z]+\.[a-z]+\.[a-z]+$/);
  });
});

describe('login channel and location disclosure flags', () => {
  it('MOBILE needed; unknown channels (older server) → allowed', () => {
    expect(mobileChannelAllowed({ channels: ['WEB', 'MOBILE'] })).toBe(true);
    expect(mobileChannelAllowed({ channels: ['WEB'] })).toBe(false);
    expect(mobileChannelAllowed({})).toBe(true);
  });
  it('disclosure only when the bootstrap says so', () => {
    expect(needsLocationDisclosure({ mustAcceptLocationDisclosure: true })).toBe(true);
    expect(needsLocationDisclosure({ mustAcceptLocationDisclosure: false })).toBe(false);
    expect(needsLocationDisclosure({})).toBe(false);
  });
});

describe('effective policy', () => {
  it('attendance.offlineAllowed (effective, per user) wins over the Phase 1–3 tenant flag', () => {
    expect(attendanceOfflineAllowed({ policy: { attendance: { offlineAllowed: false } }, policies: { allowOfflineAttendance: true } })).toBe(false);
    expect(attendanceOfflineAllowed({ policy: { attendance: { offlineAllowed: true } }, policies: { allowOfflineAttendance: false } })).toBe(true);
  });
  it('falls back to the tenant flag, then to the default (off)', () => {
    expect(attendanceOfflineAllowed({ policy: { gps: {} }, policies: { allowOfflineAttendance: true } })).toBe(true);
    expect(attendanceOfflineAllowed({})).toBe(false);
    expect(attendanceOfflineAllowed(null)).toBe(false);
  });
});

describe('errors', () => {
  it('FORBIDDEN with a disclosure reason / permission gets a readable text', () => {
    expect(describeError(new ApiError('FORBIDDEN', '', false, { reason: 'LOCATION_DISCLOSURE' }))).toEqual({ key: 'errors.FORBIDDEN_LOCATION_DISCLOSURE' });
    expect(describeError(new ApiError('FORBIDDEN', '', false, { permission: 'customer.record.create' }))).toEqual({ key: 'errors.FORBIDDEN_permission' });
    expect(describeError(new ApiError('FORBIDDEN', '', false))).toEqual({ key: 'errors.FORBIDDEN' });
  });
});

// ---------------------------------------------------------------------------------------------------------------

const applier: LocalApplier = { onAccepted: async () => {}, applyChanges: async () => {}, resetDataset: async () => {}, applyServerRecord: async () => {} };

/** Server that refuses ops whose permission is missing / before the disclosure, like beatplan_back (PHASE4 §7). */
function authzServer() {
  const granted = new Set(FIELD);
  let disclosureAccepted = true;
  const recorded: string[] = [];
  const need: Record<string, string> = { customer: 'customer.record.create', visit: 'visit.record.create', attendance: 'att.record.mark' };
  const transport: SyncTransport = {
    async push(ops) {
      return ops.map((op): PushResult => {
        if (!granted.has(need[op.entity]!)) {
          return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'FORBIDDEN', message: 'Missing permission', details: { permission: need[op.entity]! } } };
        }
        if (!disclosureAccepted) {
          return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'FORBIDDEN', message: 'Disclosure', details: { reason: 'LOCATION_DISCLOSURE' } } };
        }
        recorded.push(op.operationId);
        return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: 1 };
      });
    },
    async pull() {
      if (!granted.has('customer.record.view')) throw new TransportError('FORBIDDEN', 'Missing permission', false);
      return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
    },
  };
  return { transport, granted, recorded, setDisclosure: (v: boolean) => (disclosureAccepted = v) };
}

let n = 0;
function setup() {
  const server = authzServer();
  const store = new MemoryOutboxStore();
  const engine = new SyncEngine({ store, applier, cursors: new MemoryCursorStore(), transport: server.transport, uuid: () => `op-${++n}`, jitter: () => 1, datasets: [] });
  return { server, store, engine };
}

describe('sync op refused with FORBIDDEN', () => {
  it('stays visible under Issues with its permission (not "On hold") and is never dropped', async () => {
    const { engine, server, store } = setup();
    server.granted.delete('customer.record.create');
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: { name: 'A' }, baseVersion: null });
    await engine.syncNow();
    const stored = (await store.get(op.operationId))!;
    expect(stored).toMatchObject({ status: 'BLOCKED_BY_POLICY', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { permission: 'customer.record.create' } });
    const groups = groupOperations([stored]);
    expect(groups.failed).toHaveLength(1);
    expect(groups.hold).toHaveLength(0);
    expect(issueTotal(await engine.counts())).toBe(1);
    expect(forbiddenText(stored)).toEqual({ key: 'sync.forbiddenPermission', code: 'FORBIDDEN · customer.record.create', disclosure: false });
    expect(server.recorded).toHaveLength(0);
  });

  it('is released (same operationId) once the refreshed bootstrap grants the permission again', async () => {
    const { engine, server, store } = setup();
    server.granted.delete('customer.record.create');
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c2', op: 'CREATE', payload: { name: 'B' }, baseVersion: null });
    await engine.syncNow();
    const without = authz(FIELD.filter((k) => k !== 'customer.record.create'));
    expect(releasableForbiddenOps(await engine.listOperations(), without)).toHaveLength(0);
    server.granted.add('customer.record.create');
    const release = releasableForbiddenOps(await engine.listOperations(), authz(FIELD));
    expect(release.map((o) => o.operationId)).toEqual([op.operationId]);
    for (const o of release) await engine.retry(o.operationId);
    await engine.syncNow();
    expect(await store.get(op.operationId)).toMatchObject({ status: 'SYNCED', lastErrorDetails: null });
    expect(server.recorded).toEqual([op.operationId]);
  });

  it('LOCATION_DISCLOSURE: readable text + review button; released after the disclosure is accepted', async () => {
    const { engine, server, store } = setup();
    server.setDisclosure(false);
    const op = await engine.enqueue({ entity: 'attendance', entityId: 'a1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    const stored = (await store.get(op.operationId))!;
    expect(forbiddenInfo(stored)).toEqual({ permission: null, reason: 'LOCATION_DISCLOSURE' });
    expect(forbiddenText(stored)).toMatchObject({ key: 'sync.forbiddenDisclosure', disclosure: true });
    expect(releasableForbiddenOps([stored], authz(FIELD, { mustAcceptLocationDisclosure: true }))).toHaveLength(0);
    expect(releasableForbiddenOps([stored], authz(FIELD, { mustAcceptLocationDisclosure: false }))).toHaveLength(1);
  });

  it('a FORBIDDEN without a known permission waits for the manual Retry; other errors are not touched', () => {
    const base = { operationId: 'x', status: 'BLOCKED_BY_POLICY' as const, lastErrorCode: 'FORBIDDEN', lastErrorDetails: null };
    expect(releasableForbiddenOps([base], authz(FIELD))).toHaveLength(0);
    expect(forbiddenText(base)).toMatchObject({ key: 'errors.FORBIDDEN', code: 'FORBIDDEN' });
    const other: Pick<OutboxOperation, 'operationId' | 'status' | 'lastErrorCode' | 'lastErrorDetails'> = { operationId: 'y', status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { permission: 'customer.record.create' } };
    expect(releasableForbiddenOps([other], authz(FIELD))).toHaveLength(0);
    expect(forbiddenText(other)).toBeNull();
  });

  it('pull 403 FORBIDDEN skips that dataset only (no sync error, no session end)', async () => {
    const server = authzServer();
    server.granted.delete('customer.record.view');
    const engine = new SyncEngine({ store: new MemoryOutboxStore(), applier, cursors: new MemoryCursorStore(), transport: server.transport, uuid: () => `op-${++n}`, datasets: ['customers'] });
    const r = await engine.syncNow();
    expect(r.error).toBeUndefined();
    expect(r.skippedDatasets).toEqual(['customers']);
  });
});
