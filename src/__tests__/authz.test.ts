/**
 * PHASE4_CONTRACT on the phone: permission gating helpers, channel, effective policy, and sync ops refused with
 * FORBIDDEN (kept under Issues with a readable reason, released when allowed again).
 */
import {
  attendanceOfflineAllowed, can, canPullDataset, CAPABILITIES, gateAllows, forbiddenInfo, hasAnyPermission, isMobileAccessForbidden, isScreenAllowed, MOBILE_ACCESS_PERMISSION,
  mobileAccessAllowed, mobileChannelAllowed,
  needsLocationDisclosure, permissionsKnown, pushPermissionsFor, releasableForbiddenOps,
} from '../core/authz';
import { FIELD_EMPLOYEE_PERMISSIONS, MANAGER_PERMISSIONS } from '../core/api/mockData';
import { SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { issueTotal, type LocalApplier, type OutboxOperation, type PullResponse, type PushResult, type SyncTransport } from '../core/sync/types';
import { forbiddenText, groupOperations } from '../ui/syncGroups';
import { describeError } from '../core/api/errorText';
import { ApiError } from '../core/api/types';

/** The backend Field Employee role (Mobile only, PHASE4_CONTRACT §11): MOBILE keys only, no BOTH view keys. */
const FIELD = FIELD_EMPLOYEE_PERMISSIONS;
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
  it('the Mobile-only Field Employee (MOBILE keys only) can use every field screen and action', () => {
    for (const cap of ['visits.view', 'customers.view', 'customers.create', 'visit.execute', 'attendance.view', 'attendance.mark'] as const) {
      expect([cap, can(authz(FIELD), cap)]).toEqual([cap, true]);
    }
    for (const s of ['beat', 'visit', 'customers', 'customer-new', 'attendance']) expect(isScreenAllowed(authz(FIELD), s)).toBe(true);
  });
  it('the Manager (Web + Mobile) can too', () => {
    for (const cap of Object.keys(CAPABILITIES) as (keyof typeof CAPABILITIES)[]) expect(can(authz(MANAGER_PERMISSIONS), cap)).toBe(true);
  });
  it('§11 any-of sets', () => {
    // Today / visits → visit.record.create | visit.record.view
    expect(can(authz(['visit.record.view']), 'visits.view')).toBe(true);
    expect(can(authz(['visit.record.create']), 'visits.view')).toBe(true);
    expect(can(authz(['bpl.plan.view']), 'visits.view')).toBe(false);
    // Outlets list → customer.record.view | customer.field.create | visit.record.create
    for (const k of ['customer.record.view', 'customer.field.create', 'visit.record.create']) expect(can(authz([k]), 'customers.view')).toBe(true);
    expect(can(authz(['customer.record.create']), 'customers.view')).toBe(false);
    // Add outlet → customer.field.create | customer.record.create
    expect(can(authz(['customer.field.create']), 'customers.create')).toBe(true);
    expect(can(authz(['customer.record.create']), 'customers.create')).toBe(true);
    expect(can(authz(FIELD.filter((k) => k !== 'customer.field.create')), 'customers.create')).toBe(false);
    // Attendance → att.record.mark | att.record.view; marking needs mark
    expect(can(authz(['att.record.mark']), 'attendance.view')).toBe(true);
    expect(can(authz(['att.record.view']), 'attendance.view')).toBe(true);
    expect(can(authz(['att.record.view']), 'attendance.mark')).toBe(false);
    // Visit detail (review H4) uses the visits gate: a visit.record.view-only role may open it, bpl.plan.view may not.
    expect(isScreenAllowed(authz(['visit.record.view']), 'visit')).toBe(true);
    expect(isScreenAllowed(authz(['bpl.plan.view']), 'visit')).toBe(false);
  });
  it('gated checks fail closed: an empty any-of set allows nobody (unless the permission set is unknown)', () => {
    expect(gateAllows(authz(FIELD), [])).toBe(false);
    expect(gateAllows({ permissions: ['legacy'] }, [])).toBe(true);
    expect(canPullDataset(authz([]), 'masters')).toBe(true);
    expect(canPullDataset(authz(['portal.mobile.access']), 'customers')).toBe(false);
  });
  it('mobile access: the MOBILE channel without portal.mobile.access is not enough (review M5)', () => {
    expect(mobileAccessAllowed(authz(FIELD, { channels: ['MOBILE'] }))).toBe(true);
    expect(mobileAccessAllowed(authz(['att.record.mark'], { channels: ['MOBILE'] }))).toBe(false);
    expect(mobileAccessAllowed(authz(FIELD, { channels: ['WEB'] }))).toBe(false);
    expect(mobileAccessAllowed({ permissions: ['legacy'] })).toBe(true); // unknown set (older server): server decides
    expect(MOBILE_ACCESS_PERMISSION).toBe('portal.mobile.access');
    expect(isMobileAccessForbidden('FORBIDDEN', { permission: 'portal.mobile.access' })).toBe(true);
    expect(isMobileAccessForbidden('FORBIDDEN', { permission: 'customer.record.view' })).toBe(false);
    expect(isMobileAccessForbidden('CHANNEL_NOT_ALLOWED', { permission: 'portal.mobile.access' })).toBe(false);
  });
  it('screens map to capabilities; Home / Sync / Profile need none', () => {
    expect(isScreenAllowed(authz([]), 'customers')).toBe(false);
    expect(isScreenAllowed(authz([]), 'customer-new')).toBe(false);
    expect(isScreenAllowed(authz(['portal.mobile.access']), 'beat')).toBe(false);
    for (const s of ['index', 'sync', 'profile', 'language']) expect(isScreenAllowed(authz([]), s)).toBe(true);
  });
  it('push permissions per entity + op mirror the server any-of sets', () => {
    expect(pushPermissionsFor({ entity: 'customer', op: 'CREATE' })).toEqual(['customer.field.create', 'customer.record.create']);
    expect(pushPermissionsFor({ entity: 'visit', op: 'CREATE' })).toEqual(['visit.record.create', 'visit.unplanned.create']);
    expect(pushPermissionsFor({ entity: 'attendance', op: 'ACTION' })).toEqual(['att.record.mark']);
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
  const transport: SyncTransport = {
    async push(ops) {
      return ops.map((op): PushResult => {
        // beatplan_back SyncPushService.deniedBy: any-of set per entity + op, details.permission = its first key.
        const anyOf = pushPermissionsFor(op);
        if (!anyOf.some((k) => granted.has(k))) {
          return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'FORBIDDEN', message: 'You do not have access to this function', details: { permission: anyOf[0]! } } };
        }
        if (!disclosureAccepted) {
          return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'FORBIDDEN', message: 'Disclosure', details: { reason: 'LOCATION_DISCLOSURE' } } };
        }
        recorded.push(op.operationId);
        return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: 1 };
      });
    },
    async pull() {
      if (!['customer.record.view', 'customer.field.create', 'visit.record.create'].some((k) => granted.has(k))) {
        throw new TransportError('FORBIDDEN', 'You do not have access to this function', false);
      }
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
  it('BLOCKED_BY_POLICY { permission } stays visible under Issues with its permission (not "On hold"), never dropped', async () => {
    const { engine, server, store } = setup();
    server.granted.delete('customer.field.create');
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: { name: 'A' }, baseVersion: null });
    await engine.syncNow();
    const stored = (await store.get(op.operationId))!;
    expect(stored).toMatchObject({ status: 'BLOCKED_BY_POLICY', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { permission: 'customer.field.create' } });
    const groups = groupOperations([stored]);
    expect(groups.failed).toHaveLength(1);
    expect(groups.hold).toHaveLength(0);
    expect(issueTotal(await engine.counts())).toBe(1);
    expect(forbiddenText(stored)).toEqual({ key: 'sync.forbiddenPermission', code: 'FORBIDDEN · customer.field.create', disclosure: false });
    expect(server.recorded).toHaveLength(0);
  });

  it('is released (same operationId) once the refreshed bootstrap grants the permission again', async () => {
    const { engine, server, store } = setup();
    server.granted.delete('customer.field.create');
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c2', op: 'CREATE', payload: { name: 'B' }, baseVersion: null });
    await engine.syncNow();
    const without = authz(FIELD.filter((k) => k !== 'customer.field.create'));
    expect(releasableForbiddenOps(await engine.listOperations(), without)).toHaveLength(0);
    // The Org Admin gives the web key of the same any-of set (customer.record.create): that is enough too.
    server.granted.add('customer.record.create');
    const release = releasableForbiddenOps(await engine.listOperations(), authz([...without.permissions!, 'customer.record.create']));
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
    expect(forbiddenInfo(stored)).toEqual({ permission: null, reason: 'LOCATION_DISCLOSURE', anyOf: [] });
    expect(forbiddenText(stored)).toMatchObject({ key: 'sync.forbiddenDisclosure', disclosure: true });
    expect(releasableForbiddenOps([stored], authz(FIELD, { mustAcceptLocationDisclosure: true }))).toHaveLength(0);
    expect(releasableForbiddenOps([stored], authz(FIELD, { mustAcceptLocationDisclosure: false }))).toHaveLength(1);
  });

  it('a FORBIDDEN without a known permission waits for the manual Retry; other errors are not touched', () => {
    const base = { operationId: 'x', entity: 'customer' as const, op: 'CREATE' as const, status: 'BLOCKED_BY_POLICY' as const, lastErrorCode: 'FORBIDDEN', lastErrorDetails: null };
    expect(releasableForbiddenOps([base], authz(FIELD))).toHaveLength(0);
    expect(forbiddenText(base)).toMatchObject({ key: 'errors.FORBIDDEN', code: 'FORBIDDEN' });
    const other: Pick<OutboxOperation, 'operationId' | 'entity' | 'op' | 'status' | 'lastErrorCode' | 'lastErrorDetails'> = { operationId: 'y', entity: 'customer', op: 'CREATE', status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { permission: 'customer.record.create' } };
    expect(releasableForbiddenOps([other], authz(FIELD))).toHaveLength(0);
    expect(forbiddenText(other)).toBeNull();
  });

  it('pull 403 FORBIDDEN skips that dataset only (no sync error, no session end)', async () => {
    const server = authzServer();
    for (const k of ['customer.record.view', 'customer.field.create', 'visit.record.create']) server.granted.delete(k);
    const engine = new SyncEngine({ store: new MemoryOutboxStore(), applier, cursors: new MemoryCursorStore(), transport: server.transport, uuid: () => `op-${++n}`, datasets: ['customers'] });
    const r = await engine.syncNow();
    expect(r.error).toBeUndefined();
    expect(r.skippedDatasets).toEqual(['customers']);
  });
});

describe('dataset permission removed (review M4: least privilege offline)', () => {
  it('pull 403 FORBIDDEN empties the dataset (rows with unsynced work stay) and resets its cursor', async () => {
    const server = authzServer();
    for (const k of ['customer.record.view', 'customer.field.create', 'visit.record.create']) server.granted.delete(k);
    const cursors = new MemoryCursorStore();
    await cursors.set('customers', 'c-42');
    const resets: string[] = [];
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), cursors, transport: server.transport, uuid: () => `op-${++n}`, datasets: ['customers'],
      applier: { ...applier, resetDataset: async (ds) => void resets.push(ds) },
    });
    const r = await engine.syncNow();
    expect(r.error).toBeUndefined();
    expect(r.skippedDatasets).toEqual(['customers']);
    expect(resets).toEqual(['customers']);
    expect(await cursors.get('customers')).toBeNull();
  });

  it('the bootstrap no longer allows the dataset → forgotten without asking the server; nothing pulled', async () => {
    const cursors = new MemoryCursorStore();
    await cursors.set('visits', 'v-7');
    const resets: string[] = [];
    const pull = jest.fn(async () => ({ changes: [], nextCursor: 'x', hasMore: false, resetRequired: false }));
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), cursors, uuid: () => `op-${++n}`, datasets: ['visits'],
      transport: { push: async () => [], pull },
      applier: { ...applier, resetDataset: async (ds) => void resets.push(ds) },
      datasetAllowed: () => false,
    });
    await engine.syncNow();
    expect(pull).not.toHaveBeenCalled();
    expect(resets).toEqual(['visits']);
    expect(await cursors.get('visits')).toBeNull();
    // Already forgotten (cursor null): later runs do not reset again.
    await engine.syncNow();
    expect(resets).toEqual(['visits']);
  });

  it('a FORBIDDEN about the app itself (portal.mobile.access) stops the run and keeps every dataset', async () => {
    const cursors = new MemoryCursorStore();
    await cursors.set('customers', 'c-1');
    const resets: string[] = [];
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), cursors, uuid: () => `op-${++n}`, datasets: ['customers'],
      transport: {
        push: async () => [],
        pull: async () => { throw new TransportError('FORBIDDEN', 'no', false, { permission: 'portal.mobile.access' }); },
      },
      applier: { ...applier, resetDataset: async (ds) => void resets.push(ds) },
      isSessionForbidden: (d) => d?.permission === 'portal.mobile.access',
    });
    const r = await engine.syncNow();
    expect(r.error).toBe('FORBIDDEN');
    expect(resets).toEqual([]);
    expect(await cursors.get('customers')).toBe('c-1');
  });
});

describe('resetRequired in the middle of paging (review L5)', () => {
  it('starts once more from a null cursor instead of leaving the dataset empty until the next run', async () => {
    const cursors = new MemoryCursorStore();
    const seen: (string | null)[] = [];
    const pages: PullResponse[] = [
      { changes: [{ entity: 'customer', id: 'a', version: 1, deleted: false, record: { id: 'a' } }], nextCursor: 'p1', hasMore: true, resetRequired: false },
      { changes: [], nextCursor: '', hasMore: false, resetRequired: true },
      { changes: [{ entity: 'customer', id: 'b', version: 1, deleted: false, record: { id: 'b' } }], nextCursor: 'fresh', hasMore: false, resetRequired: false },
    ];
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), cursors, applier, uuid: () => `op-${++n}`, datasets: ['customers'],
      transport: { push: async () => [], pull: async (_ds, c) => (seen.push(c), pages.shift()!) },
    });
    const r = await engine.syncNow();
    expect(seen).toEqual([null, 'p1', null]);
    expect(r.pulled).toBe(2);
    expect(await cursors.get('customers')).toBe('fresh');
  });

  it('a second reset in the same run stops (no reset loop)', async () => {
    const pull = jest.fn(async () => ({ changes: [], nextCursor: '', hasMore: false, resetRequired: true }));
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), cursors: new MemoryCursorStore(), applier, uuid: () => `op-${++n}`, datasets: ['customers'],
      transport: { push: async () => [], pull },
    });
    await engine.syncNow();
    expect(pull).toHaveBeenCalledTimes(2);
  });
});

describe('data scope change (PHASE4_CONTRACT §11)', () => {
  it('pull answers resetRequired:true once → the dataset is reset and pulled again from the start', async () => {
    const cursors = new MemoryCursorStore();
    await cursors.set('customers', 'old-cursor');
    const resets: string[] = [];
    const seen: (string | null)[] = [];
    let answered = false;
    const transport: SyncTransport = {
      push: async () => [],
      async pull(_ds, cursor) {
        seen.push(cursor);
        if (!answered) {
          answered = true;
          return { changes: [], nextCursor: '', hasMore: false, resetRequired: true };
        }
        return { changes: [{ entity: 'customer', id: 'c9', version: 1, deleted: false, record: { id: 'c9' } }], nextCursor: 'new', hasMore: false, resetRequired: false };
      },
    };
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), cursors, transport, uuid: () => `op-${++n}`, datasets: ['customers'],
      applier: { ...applier, resetDataset: async (ds) => void resets.push(ds) },
    });
    const r = await engine.syncNow();
    expect(r.error).toBeUndefined();
    expect(resets).toEqual(['customers']);
    expect(seen).toEqual(['old-cursor', null]);
    expect(r.pulled).toBe(1);
    expect(await cursors.get('customers')).toBe('new');
  });
});
