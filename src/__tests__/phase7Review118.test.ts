/**
 * PHASE7_CONTRACT §11.8 (review fixes) on the phone: low-accuracy rule of the offline duplicate pre-check (§11.8.1),
 * server `active` (§11.8.4), beat assignment windows (§11.8.6), customer tombstones + visit create scope + check-out GPS
 * (§11.8.7), new error texts. The mock server mirrors the backend rules.
 */
import { createMockApi } from '../core/api/mockApi';
import { MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY } from '../core/api/mockAuth';
import { demoCustomers } from '../core/api/mockData';
import { ApiError } from '../core/api/types';
import { describeError } from '../core/api/errorText';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { isBeatAssignedOn, parseBeat, windowOn } from '../core/beats';
import { candidatesFromDetails, findDuplicates, tooCoarse, type DuplicateRow } from '../core/customers/duplicates';
import { isActiveCustomer } from '../core/customers/record';
import { createRepositories } from '../core/db/repositories';
import { CUSTOMER_LEFT_SCOPE, type PushRequestItem } from '../core/sync/types';
import { customerLeftScope } from '../ui/syncGroups';

const BASE = { lat: 19.9975, lng: 73.7898 };

describe('§11.8.1 duplicate pre-check: low-accuracy points skip the name-within-radius rule', () => {
  const rows: DuplicateRow[] = [
    { id: 'a', name: 'Shri Ganesh Kirana', phone: '9822012345', ...BASE, locationAccuracyM: 10 },
    { id: 'b', name: 'Om Sai Stores', ...BASE, locationAccuracyM: 900 },
  ];
  it('a probe whose accuracy is worse than the radius matches no name nearby', () => {
    expect(findDuplicates({ name: 'Shri Ganesh Kirana', ...BASE, locationAccuracyM: 50 }, rows).map((c) => c.id)).toEqual(['a']);
    expect(findDuplicates({ name: 'Shri Ganesh Kirana', ...BASE, locationAccuracyM: 250 }, rows)).toEqual([]);
  });
  it('a stored row whose accuracy is worse than the radius is not a name match; exact matches still count', () => {
    expect(findDuplicates({ name: 'Om Sai Stores', ...BASE }, rows)).toEqual([]);
    expect(findDuplicates({ name: 'Other', phone: '+91 98220 12345', ...BASE, locationAccuracyM: 5000 }, rows)).toEqual([
      expect.objectContaining({ id: 'a', matchedOn: ['phone'] }),
    ]);
  });
  it('accuracy equal to the radius still counts; unknown accuracy is precise', () => {
    expect(tooCoarse({ locationAccuracyM: 200 }, 200)).toBe(false);
    expect(tooCoarse({ locationAccuracyM: 200.5 }, 200)).toBe(true);
    expect(tooCoarse({ locationAccuracyM: null }, 200)).toBe(false);
    expect(tooCoarse({}, 200)).toBe(false);
  });
  it('the redacted server shape reads as one hidden candidate (no id is ever sent back)', () => {
    const list = candidatesFromDetails({
      candidates: [{ id: null, name: null, code: null, distanceM: null, score: null, matchedOn: ['phone'], outOfScope: true }],
      hiddenMatches: 1,
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ outOfScope: true, matchedOn: ['phone'], name: '', code: null });
  });
});

describe('§11.8.4 CustomerRow.active', () => {
  it("the server's active wins over the offline master list", () => {
    expect(isActiveCustomer({ status: 'ACTIVE', active: false })).toBe(false);
    expect(isActiveCustomer({ status: 'INACTIVE', active: true })).toBe(true);
    expect(isActiveCustomer({ status: 'INACTIVE' })).toBe(false);
    expect(isActiveCustomer({ status: 'ACTIVE', active: null })).toBe(true);
    const rows: DuplicateRow[] = [{ id: 'x', name: 'A', phone: '9822012345', status: 'ACTIVE', active: false }];
    expect(findDuplicates({ name: 'B', phone: '9822012345' }, rows)).toEqual([]);
  });
});

describe('§11.8.6 beats: assignment windows decide "mine on day D"', () => {
  const base = { id: 'b', code: 'B', name: 'B', active: true, customers: [], customerIds: [], preferredDays: [], version: 1 };
  it('every window counts; gaps between windows do not', () => {
    const b = parseBeat({
      ...base,
      assignment: { effectiveFrom: '2026-12-01', effectiveTo: '2026-12-10', via: 'EMPLOYEE' },
      assignments: [
        { effectiveFrom: '2026-12-20', effectiveTo: null, via: 'TEAM' },
        { effectiveFrom: '2026-12-01', effectiveTo: '2026-12-10', via: 'EMPLOYEE' },
      ],
    })!;
    expect(b.windows.map((w) => w.effectiveFrom)).toEqual(['2026-12-01', '2026-12-20']);
    expect(isBeatAssignedOn(b, '2026-11-30')).toBe(false);
    expect(isBeatAssignedOn(b, '2026-12-01')).toBe(true);
    expect(isBeatAssignedOn(b, '2026-12-10')).toBe(true);
    expect(isBeatAssignedOn(b, '2026-12-15')).toBe(false);
    expect(windowOn(b, '2027-03-01')).toMatchObject({ via: 'TEAM', effectiveTo: null });
  });
  it('an empty list means no window; an older server (no `assignments`) falls back to `assignment`', () => {
    expect(isBeatAssignedOn(parseBeat({ ...base, assignment: null, assignments: [] })!, '2026-12-16')).toBe(false);
    const old = parseBeat({ ...base, assignment: { effectiveFrom: '2026-12-01', effectiveTo: '2026-12-31', via: 'EMPLOYEE' } })!;
    expect(isBeatAssignedOn(old, '2026-12-16')).toBe(true);
    expect(isBeatAssignedOn(old, '2027-01-01')).toBe(false);
    expect(isBeatAssignedOn(parseBeat(base)!, '2030-01-01')).toBe(true);
  });
  it('unreadable windows are dropped; an inactive beat is never mine', () => {
    const b = parseBeat({ ...base, assignments: [{ effectiveFrom: 42 }, { effectiveFrom: '2026-12-01', effectiveTo: null, via: 'EMPLOYEE' }] })!;
    expect(b.windows).toHaveLength(1);
    expect(isBeatAssignedOn({ ...b, active: false }, '2026-12-16')).toBe(false);
  });
});

describe('error texts (§11.8.4 CONFIG_MISSING, §11.8.3 MODULE_DISABLED) and the left-scope issue', () => {
  it('maps the reasons to their own keys', () => {
    expect(describeError(new ApiError('CONFLICT', '', false, { reason: 'CONFIG_MISSING', list: 'customer_status' }))).toEqual({ key: 'errors.CONFIG_MISSING' });
    expect(describeError(new ApiError('CONFLICT', '', false, {}))).toEqual({ key: 'errors.CONFLICT' });
    expect(describeError(new ApiError('VALIDATION_FAILED', '', false, [{ path: 'customerId', code: 'MODULE_DISABLED' }]))).toEqual({ key: 'errors.MODULE_DISABLED' });
  });
  it('customerLeftScope recognises only the local tombstone marker', () => {
    expect(customerLeftScope({ lastErrorCode: CUSTOMER_LEFT_SCOPE.code, lastErrorDetails: { reason: CUSTOMER_LEFT_SCOPE.reason } })).toBe(true);
    expect(customerLeftScope({ lastErrorCode: 'SCOPE_VIOLATION', lastErrorDetails: null })).toBe(false);
  });
});

function kvMem() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
async function mock() {
  const kv = kvMem();
  const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-16', latencyMs: 0 });
  await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
  let n = 0;
  const push = async (item: Omit<PushRequestItem, 'operationId' | 'clientTime'>) =>
    (await api.syncPush([{ ...item, operationId: `op-${++n}`, clientTime: new Date().toISOString() }])).results[0]!;
  return { kv, api, push };
}

describe('mock server mirrors §11.8.1 / §11.8.7', () => {
  it('a customer moved out of scope: tombstone on the delta pull, absent from a full pull; pushes on it are refused', async () => {
    const { kv, api, push } = await mock();
    const first = await api.syncPull('customers', null);
    expect(first.changes.some((c) => c.id === 'c-3')).toBe(true);
    await kv.setItem(MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY, JSON.stringify(['c-3']));
    const delta = await api.syncPull('customers', first.nextCursor);
    expect(delta.changes).toEqual([expect.objectContaining({ entity: 'customer', id: 'c-3', deleted: true, record: undefined })]);
    const full = await api.syncPull('customers', null);
    expect(full.changes.some((c) => c.id === 'c-3')).toBe(false);
    const r = await push({ entity: 'customer', entityId: 'c-3', op: 'UPDATE', payload: { notes: 'x' }, baseVersion: 1 });
    expect(r).toMatchObject({ status: 'REJECTED', error: { code: 'SCOPE_VIOLATION' } });
  });
  it('visit CREATE is accepted for a customer still on one of my beats, even when outside my customer scope', async () => {
    const { kv, push } = await mock();
    await kv.setItem(MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY, JSON.stringify(['c-3']));
    const r = await push({ entity: 'visit', entityId: 'v-new-1', op: 'CREATE', payload: { customerId: 'c-3', plannedDate: '2026-12-16', status: 'UNPLANNED' }, baseVersion: null });
    expect(r.status).toBe('ACCEPTED');
    const off = await push({ entity: 'visit', entityId: 'v-new-2', op: 'CREATE', payload: { customerId: 'c-unknown', plannedDate: '2026-12-16', status: 'UNPLANNED' }, baseVersion: null });
    expect(off).toMatchObject({ status: 'REJECTED', error: { code: 'SCOPE_VIOLATION' } });
  });
  it('a duplicate of an out-of-scope customer is redacted (only matchedOn) and counted in hiddenMatches', async () => {
    const { kv, api, push } = await mock();
    await api.syncPull('customers', null);
    await kv.setItem(MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY, JSON.stringify(['c-3']));
    const c3 = demoCustomers().find((c) => c.id === 'c-3')!;
    const r = await push({ entity: 'customer', entityId: 'c-new', op: 'CREATE', payload: { name: 'Totally different', phone: c3.phone }, baseVersion: null });
    expect(r.status).toBe('REJECTED');
    expect(r.error).toMatchObject({ code: 'DUPLICATE_SUSPECTED', details: { hiddenMatches: 1 } });
    expect((r.error!.details as { candidates: unknown[] }).candidates).toEqual([
      { id: null, name: null, code: null, distanceM: null, score: null, matchedOn: ['phone'], outOfScope: true },
    ]);
  });
  it('visit actions: lat / lng are check-in GPS when entering IN_PROGRESS, check-out GPS otherwise (server time)', async () => {
    const { push } = await mock();
    expect((await push({ entity: 'attendance', entityId: 'att-open', op: 'CREATE', payload: { checkInAt: '2000-01-01T00:00:00.000Z' }, baseVersion: null })).status).toBe('ACCEPTED'); // attendance first
    const a = await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS', lat: 20.01, lng: 73.79 }, baseVersion: 1 });
    expect(a.status).toBe('ACCEPTED');
    expect(a.serverRecord).toMatchObject({ checkInLat: 20.01, checkInLng: 73.79, checkOutLat: null });
    expect(a.serverRecord).not.toHaveProperty('lat');
    const b = await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED', outcome: 'ORDER', lat: 20.02, lng: 73.8 }, baseVersion: 2 });
    expect(b.status).toBe('ACCEPTED');
    expect(b.serverRecord).toMatchObject({ status: 'COMPLETED', checkInLat: 20.01, checkOutLat: 20.02, checkOutLng: 73.8 });
    expect(typeof (b.serverRecord as { checkOutAt: unknown }).checkOutAt).toBe('string');
    expect(typeof (b.serverRecord as { completedAt: unknown }).completedAt).toBe('string');
  });
});

describe('§11.8.7 local applier: a customer tombstone', () => {
  it('removes the customer even with unsent edits, and turns its queued ops into Sync issues (nothing dropped)', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = {
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
      runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }),
      // no reset under way (code review 3 D: no marker row in sync_cursors)
      getFirstAsync: async (sql: string) => (sql.includes('sync_cursors') ? null : { n: 1 }),
      getAllAsync: async () => [],
    };
    const repos = createRepositories(async () => fake as never);
    await repos.applier.applyChanges('customers', [{ entity: 'customer', id: 'c-3', version: 4, deleted: true }]);
    expect(calls[0]).toEqual({ sql: 'DELETE FROM customers WHERE id = ?', params: ['c-3'] });
    // P7 client review M3: every unsynced op of that customer (queued, held, in conflict, refused) becomes the issue.
    expect(calls[1]!.sql).toMatch(/UPDATE outbox SET status = 'FAILED'.*WHERE entity = 'customer' AND entity_id = \? AND status NOT IN \('SYNCED', 'SYNCING'\)/s);
    expect(calls[1]!.params[0]).toBe(CUSTOMER_LEFT_SCOPE.code);
    expect(JSON.parse(String(calls[1]!.params[2]))).toEqual({ reason: CUSTOMER_LEFT_SCOPE.reason });
    expect(calls[1]!.params.at(-1)).toBe('c-3');
    // A visit tombstone with pending ops still waits for the push (unchanged rule).
    calls.length = 0;
    await repos.applier.applyChanges('visits', [{ entity: 'visit', id: 'v-1', version: 2, deleted: true }]);
    expect(calls).toEqual([]);
  });
});
