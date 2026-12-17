/**
 * Phase 7 client code review (docs/generated/PHASE7_CODE_REVIEW_CLIENTS.md), mobile items — engine, store and pure rules:
 * - H2: an unplanned visit on a customer created on the phone waits for that customer's CREATE; "use existing" repoints
 *   the visit (payload + re-key + re-queue) and the visit is ACCEPTED against the existing customer (end to end, mock
 *   server); a visit already refused under its old id goes again under a new one.
 * - M1/M2: the answer runs under the sync lock and as one transaction; a missing dependsOn op is an issue, not satisfied;
 *   re-key is one SQL statement.
 * - M3: a left-scope op can be removed from the phone (DISCARDED, logged) and stops counting as unsynced.
 * - M4, M8, L1, L2, L6, H3: pure rules.
 */
import { createMockApi } from '../core/api/mockApi';
import { ApiError } from '../core/api/types';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { createPayload, customerFormRules, emptyCustomer, initialVerificationState, verificationTone, withOnePrimary } from '../core/customers/record';
import { DEPENDENCY_MISSING, DUPLICATE_SUSPECTED, SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { CUSTOMER_LEFT_SCOPE, type LocalApplier, type OutboxOperation, type PushResult, type SyncTransport } from '../core/sync/types';
import { demoCustomers } from '../core/api/mockData';
import { SqliteOutboxStore } from '../core/db/sqliteStores';
import { boundingBox, createRepositories } from '../core/db/repositories';
import { distanceM } from '../core/customers/duplicates';
import { beatsForDay, orderedMembers, parseBeat } from '../core/beats';
import { orgDayOf } from '../core/orgTime';

function kvMem() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
async function server() {
  const api = createMockApi({ kv: kvMem(), platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-16', latencyMs: 0 });
  await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
  return api;
}
type Api = Awaited<ReturnType<typeof server>>;
const toTransport = (api: Api, sent: string[][] = []): SyncTransport => ({
  push: async (ops) => {
    sent.push(ops.map((o) => `${o.entity}:${o.op}:${o.operationId}`));
    return (await api.syncPush(ops)).results;
  },
  pull: async (ds, c) => {
    try {
      return await api.syncPull(ds, c);
    } catch (e) {
      const err = e as ApiError;
      throw new TransportError(err.code, err.message, err.retryable, err.details as Record<string, unknown>);
    }
  },
});
const applier = (): LocalApplier => ({ async onAccepted() {}, async applyChanges() {}, async resetDataset() {}, async applyServerRecord() {} });
let n = 0;
const uuid = () => `op-${++n}`;
beforeEach(() => (n = 0));

const existing = demoCustomers()[0]!;
const dupInput = () => ({ ...emptyCustomer('local-1'), name: 'Ganesh Kirana New', category: 'A', phone: existing.phone });

async function setup(extra: { transaction?: <T>(fn: () => Promise<T>) => Promise<T> } = {}) {
  const api = await server();
  const sent: string[][] = [];
  const store = new MemoryOutboxStore();
  const engine = new SyncEngine({ store, transport: toTransport(api, sent), applier: applier(), cursors: new MemoryCursorStore(), uuid, jitter: () => 1, datasets: [], ...extra });
  return { api, store, engine, sent };
}

describe('H2: unplanned visit on a customer created on the phone', () => {
  it('waits for the customer CREATE; after "use existing" it is repointed, re-keyed and ACCEPTED against the existing id', async () => {
    const { engine, sent } = await setup();
    // Offline: customer (same phone as c-1) and an unplanned visit on it, the visit depending on the CREATE (app.ts).
    const create = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: createPayload(dupInput()), baseVersion: null });
    const visit = await engine.enqueue({
      entity: 'visit', entityId: 'v-new', op: 'CREATE', payload: { customerId: 'local-1', plannedDate: '2026-12-16', status: 'UNPLANNED' }, baseVersion: null, dependsOn: create.operationId,
    });
    const first = await engine.syncNow();
    expect(first.failed).toBe(1);
    // The visit was never sent: it waits behind the refused CREATE.
    expect(sent.flat().some((s) => s.startsWith('visit:'))).toBe(false);
    expect((await engine.listOperations()).find((o) => o.operationId === visit.operationId)).toMatchObject({ status: 'QUEUED', attempts: 0 });
    expect((await engine.listOperations()).find((o) => o.operationId === create.operationId)).toMatchObject({ status: 'FAILED', lastErrorCode: DUPLICATE_SUSPECTED });

    const local: [string, string][] = [];
    await engine.resolveDuplicate(create.operationId, { kind: 'USE_EXISTING', existingId: 'c-1' }, async (op, id) => void local.push([op.entityId, id]));
    expect(local).toEqual([['local-1', 'c-1']]);
    const moved = (await engine.listOperations()).find((o) => o.entityId === 'v-new')!;
    expect(moved.operationId).not.toBe(visit.operationId);
    expect(moved).toMatchObject({ status: 'QUEUED', dependsOn: null, payload: { customerId: 'c-1', status: 'UNPLANNED' } });

    const second = await engine.syncNow();
    expect(second.accepted).toBe(1);
    expect((await engine.listOperations()).find((o) => o.entityId === 'v-new')).toMatchObject({ status: 'SYNCED' });
    expect((await engine.counts()).failed).toBe(0);
  });

  it('a visit already refused under its old id (customer missing on the server) is re-keyed and re-queued; refused followers too', async () => {
    const { engine } = await setup();
    const create = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: createPayload(dupInput()), baseVersion: null });
    // Built by an older version: no dependsOn — the visit and its check-in went out and were refused.
    const visit = await engine.enqueue({ entity: 'visit', entityId: 'v-old', op: 'CREATE', payload: { customerId: 'local-1', plannedDate: '2026-12-16', status: 'UNPLANNED' }, baseVersion: null });
    await engine.syncNow();
    const refused = (await engine.listOperations()).find((o) => o.operationId === visit.operationId)!;
    expect(refused.status).toBe('FAILED');
    await engine.resolveDuplicate(create.operationId, { kind: 'USE_EXISTING', existingId: 'c-1' });
    const again = (await engine.listOperations()).find((o) => o.entityId === 'v-old')!;
    expect(again.operationId).not.toBe(visit.operationId);
    expect(again).toMatchObject({ status: 'QUEUED', lastErrorCode: null, payload: { customerId: 'c-1' } });
    expect((await engine.syncNow()).accepted).toBe(1);
  });
});

describe('M1/M2: atomic duplicate answer under the sync lock', () => {
  it('runs inside ONE transaction and waits for a sync run in flight', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const store = new MemoryOutboxStore();
    const engine = new SyncEngine({
      store, applier: applier(), cursors: new MemoryCursorStore(), uuid, datasets: [],
      transaction: async (fn) => {
        order.push('tx-begin');
        const out = await fn();
        order.push('tx-commit');
        return out;
      },
      transport: {
        push: async (ops): Promise<PushResult[]> => {
          order.push('push');
          if (order.filter((x) => x === 'push').length > 1) await gate;
          return ops.map((o) => ({ operationId: o.operationId, status: 'REJECTED', error: { code: DUPLICATE_SUSPECTED, message: 'dup', details: { candidates: [] } } }));
        },
        pull: async () => ({ changes: [], nextCursor: '', hasMore: false, resetRequired: false }),
      },
    });
    const op = await engine.enqueue({ entity: 'customer', entityId: 'l', op: 'CREATE', payload: { name: 'n' }, baseVersion: null });
    await engine.syncNow();
    // A second op makes a new run push while the user answers.
    await engine.enqueue({ entity: 'customer', entityId: 'other', op: 'CREATE', payload: { name: 'o' }, baseVersion: null });
    const run = engine.syncNow();
    await new Promise((r) => setTimeout(r, 0));
    const answer = engine.resolveDuplicate(op.operationId, { kind: 'USE_EXISTING', existingId: 'c-1' });
    await new Promise((r) => setTimeout(r, 0));
    expect(order.filter((x) => x === 'tx-begin')).toHaveLength(0); // still waiting for the run
    release();
    await run;
    await answer;
    expect(order.slice(-2)).toEqual(['tx-begin', 'tx-commit']);
    expect(order.lastIndexOf('push')).toBeLessThan(order.indexOf('tx-begin'));
  });

  it('a dependsOn that names no op is an issue (DEPENDENCY_MISSING), never sent; Retry sends it on its own', async () => {
    const { engine, store, sent } = await setup();
    await store.insert({
      operationId: 'orphan', seq: await store.nextSeq(), entity: 'customer', entityId: 'c-2', op: 'UPDATE', payload: { address: 'Shop 9' }, baseVersion: 1,
      dependsOn: 'gone', status: 'QUEUED', attempts: 0, nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1, resolution: null,
    });
    const r = await engine.syncNow();
    expect(r.failed).toBe(1);
    expect(sent.flat()).toEqual([]);
    expect(await store.get('orphan')).toMatchObject({ status: 'FAILED', lastErrorCode: DEPENDENCY_MISSING });
    await engine.retry('orphan');
    expect(await store.get('orphan')).toMatchObject({ status: 'QUEUED', dependsOn: null });
    await engine.syncNow();
    expect(sent.flat()).toEqual(['customer:UPDATE:orphan']);
  });

  it('SQLite re-key is ONE statement (op and dependents change together)', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = { runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }) };
    await new SqliteOutboxStore(async () => fake as never).rekey('old', 'new');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toMatch(/operation_id = CASE WHEN operation_id = \? THEN \? ELSE operation_id END,\s+depends_on = CASE WHEN depends_on = \? THEN \? ELSE depends_on END/);
    expect(calls[0]!.params).toEqual(['old', 'new', 'old', 'new', 'old', 'old']);
  });
});

describe('M3: an edit of a customer that left the scope', () => {
  const leftScope = (status: OutboxOperation['status']): OutboxOperation => ({
    operationId: `ls-${status}`, seq: 1, entity: 'customer', entityId: 'c-3', op: 'UPDATE', payload: { address: 'Shop 5' }, baseVersion: 2,
    status, attempts: 1, lastErrorCode: CUSTOMER_LEFT_SCOPE.code, lastErrorDetails: { reason: CUSTOMER_LEFT_SCOPE.reason }, nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1, resolution: null,
  });
  it('is removed from the phone on request: DISCARDED, payload kept, logged in the same step, no longer unsynced', async () => {
    const { engine, store } = await setup();
    await store.insert(leftScope('FAILED'));
    expect((await engine.counts()).failed).toBe(1);
    const logged: OutboxOperation[] = [];
    const allowed = (o: OutboxOperation) => o.lastErrorCode === CUSTOMER_LEFT_SCOPE.code;
    const done = await engine.discard('ls-FAILED', allowed, async (o) => void logged.push(o));
    expect(done).toMatchObject({ status: 'SYNCED', resolution: 'DISCARDED', payload: { address: 'Shop 5' } });
    expect(logged.map((o) => o.operationId)).toEqual(['ls-FAILED']);
    expect(await engine.counts()).toMatchObject({ pending: 0, failed: 0, conflicts: 0, blocked: 0 });
    // Not for other ops.
    await store.insert({ ...leftScope('FAILED'), operationId: 'other', seq: 2, lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: null });
    expect(await engine.discard('other', allowed)).toBeNull();
  });

  it('the op log is written with the payload', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = { runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }) };
    await createRepositories(async () => fake as never).opLog.add('DISCARDED_LEFT_SCOPE', leftScope('FAILED'), { userId: 'u-1' });
    expect(calls[0]!.sql).toMatch(/INSERT INTO op_log/);
    expect(calls[0]!.params.slice(1, 5)).toEqual(['DISCARDED_LEFT_SCOPE', 'ls-FAILED', 'customer', 'c-3']);
    expect(JSON.parse(String(calls[0]!.params[5]))).toEqual({ address: 'Shop 5' });
  });
});

describe('M8: duplicate pre-check pre-filtered in SQL', () => {
  it('asks only for rows with the same keys or inside the radius box (plus rows not keyed yet)', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = {
      getAllAsync: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return [
          { id: 'c-9', code: 'OUT-9', name: 'Shree Ganesh', phone: '98220 00001', tax_id: null, lat: 20, lng: 73.8, status: 'ACTIVE', location_accuracy_m: 12, active: 1, dup_keyed: 1, data: null },
          { id: 'c-old', code: null, name: 'Old row', phone: null, tax_id: null, lat: null, lng: null, status: 'ACTIVE', location_accuracy_m: null, active: null, dup_keyed: null, data: JSON.stringify({ locationAccuracyM: 300, active: false }) },
        ];
      },
    };
    const repos = createRepositories(async () => fake as never);
    const rows = await repos.customers.duplicateRows({ name: 'Ganesh', phone: '+91 98220-00001', taxId: '27abcde1234f1z5', code: ' out-9 ', lat: 20, lng: 73.8 }, 200);
    const { sql, params } = calls[0]!;
    expect(sql.split(' UNION ')).toHaveLength(5);
    expect(sql).toMatch(/WHERE dup_keyed IS NULL/);
    expect(sql).toMatch(/WHERE phone_key = \?/);
    expect(sql).toMatch(/WHERE tax_key = \?/);
    expect(sql).toMatch(/WHERE code_key = \?/);
    expect(sql).toMatch(/lat BETWEEN \? AND \? AND lng BETWEEN \? AND \?/);
    expect(params.slice(0, 3)).toEqual(['9822000001', '27ABCDE1234F1Z5', 'OUT-9']);
    expect(rows[0]).toMatchObject({ id: 'c-9', locationAccuracyM: 12, active: true });
    expect(rows[1]).toMatchObject({ id: 'c-old', locationAccuracyM: 300, active: false });
    // Without keys or a point: only the rows not keyed yet.
    calls.length = 0;
    await repos.customers.duplicateRows({ name: 'x' }, 200);
    expect(calls[0]!.sql.split(' UNION ')).toHaveLength(1);
  });

  it('the box holds every point within the radius (any direction, high latitude too)', () => {
    for (const lat of [0, 19.99, 60, -45]) {
      const box = boundingBox({ lat, lng: 73.8 }, 200)!;
      for (const [dLat, dLng] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7]] as const) {
        // A point ~199 m away in that direction.
        const p = { lat: lat + (dLat * 199) / 111_320, lng: 73.8 + (dLng * 199) / (111_320 * Math.cos((lat * Math.PI) / 180)) };
        expect(distanceM({ lat, lng: 73.8 }, p)).toBeLessThanOrEqual(200);
        expect(p.lat >= box.minLat && p.lat <= box.maxLat && p.lng >= box.minLng && p.lng <= box.maxLng).toBe(true);
      }
    }
    expect(boundingBox({ lat: null, lng: 1 }, 200)).toBeNull();
  });

  it('upsert writes the normalized keys, accuracy and active as columns', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = { runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }) };
    await createRepositories(async () => fake as never).customers.upsert({ ...emptyCustomer('c-1'), name: 'A', phone: '098220-00001', taxId: 'ab 12345', code: 'out-1 ', locationAccuracyM: 8, active: false });
    expect(calls[0]!.params.slice(-5)).toEqual(['9822000001', 'AB12345', 'OUT-1', 8, 0]);
  });
});

describe('M4: initial verification state from the published workflow states the phone has seen', () => {
  it('the OPEN state most customers are in; else IN_PROGRESS; none → waiting for the server (no code)', () => {
    expect(initialVerificationState([
      { code: 'VERIFIED', category: 'DONE', labels: null, count: 40 },
      { code: 'AWAITING_KYC', category: 'OPEN', labels: { en: 'Awaiting KYC' }, count: 3 },
      { code: 'NEW', category: 'OPEN', labels: null, count: 1 },
    ])).toEqual({ verificationStatus: 'AWAITING_KYC', verificationCategory: 'OPEN', verificationLabels: { en: 'Awaiting KYC' } });
    expect(initialVerificationState([{ code: 'CHECKING', category: 'IN_PROGRESS', labels: null, count: 2 }]).verificationStatus).toBe('CHECKING');
    expect(initialVerificationState([{ code: 'VERIFIED', category: 'DONE', labels: null, count: 2 }])).toEqual({ verificationStatus: null, verificationCategory: 'OPEN', verificationLabels: null });
  });
  it('no code + OPEN category is pending; no code and no category is no badge', () => {
    expect(verificationTone({ verificationStatus: null, verificationCategory: 'OPEN' })).toBe('pending');
    expect(verificationTone({ verificationStatus: null, verificationCategory: null })).toBeNull();
    expect(verificationTone({ verificationStatus: 'AWAITING_KYC', verificationCategory: 'OPEN' })).toBe('pending');
  });
});

describe('L1 / L2 / L6', () => {
  it('L1: weak accuracy and contact cap from policy, current values as the fallback, cap never above the contract', () => {
    expect(customerFormRules(undefined)).toEqual({ weakAccuracyM: 100, maxContacts: 5 });
    expect(customerFormRules({ weakAccuracyM: 50, maxContacts: 8 })).toEqual({ weakAccuracyM: 50, maxContacts: 8 });
    expect(customerFormRules({ weakAccuracyM: -1, maxContacts: 99 })).toEqual({ weakAccuracyM: 100, maxContacts: 5 });
    // Same as the server: an integer 1..20, otherwise the default (0 and fractions are not accepted).
    expect(customerFormRules({ maxContacts: 0 }).maxContacts).toBe(5);
    expect(customerFormRules({ maxContacts: 2.5 }).maxContacts).toBe(5);
    expect(customerFormRules({ maxContacts: 1 }).maxContacts).toBe(1);
    expect(customerFormRules({ maxContacts: 20 }).maxContacts).toBe(20);
    expect(customerFormRules({ maxContacts: 21 }).maxContacts).toBe(5);
  });
  it('L2: the stored / chosen main contact is kept; the first one only when none is marked', () => {
    const c = (k: string, isPrimary: boolean) => ({ k, isPrimary });
    expect(withOnePrimary([c('a', false), c('b', true)]).map((x) => x.isPrimary)).toEqual([false, true]);
    expect(withOnePrimary([c('a', false), c('b', false)]).map((x) => x.isPrimary)).toEqual([true, false]);
    expect(withOnePrimary([c('a', true), c('b', true)]).map((x) => x.isPrimary)).toEqual([true, false]);
    expect(withOnePrimary([])).toEqual([]);
  });
  it('L6: beat members in customerIds order with their sequence (Map lookup), missing ones numbered by position', () => {
    expect(orderedMembers(['c-2', 'c-1', 'c-9'], [{ customerId: 'c-1', sequence: 7 }, { customerId: 'c-2', sequence: 3 }])).toEqual([
      { customerId: 'c-2', sequence: 3 }, { customerId: 'c-1', sequence: 7 }, { customerId: 'c-9', sequence: 3 },
    ]);
    const ids = Array.from({ length: 5000 }, (_, i) => `c-${i}`);
    const t0 = Date.now();
    orderedMembers(ids, ids.map((customerId, i) => ({ customerId, sequence: i + 1 })));
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe('H3: beat windows by the organization day (fake clock across the time-zone boundary)', () => {
  const beat = (from: string, to: string | null) =>
    parseBeat({ id: 'b-x', code: 'B-X', name: 'Beat X', active: true, preferredDays: [], customerIds: ['c-1'], customers: [], assignments: [{ effectiveFrom: from, effectiveTo: to }] })!;
  it('20:00 UTC for an IST organization is already tomorrow: the window starting tomorrow is shown', () => {
    const at = new Date('2026-12-16T20:00:00Z');
    const day = orgDayOf('Asia/Kolkata', at);
    expect(day).toBe('2026-12-17');
    expect(beatsForDay([beat('2026-12-17', null)], day)).toHaveLength(1);
    // The UTC calendar day (what a phone set to UTC would use) would have missed it.
    expect(beatsForDay([beat('2026-12-17', null)], at.toISOString().slice(0, 10))).toHaveLength(0);
  });
  it('a New York organization at 03:00 UTC is still yesterday: the window ending yesterday is shown', () => {
    const at = new Date('2026-12-17T03:00:00Z');
    const day = orgDayOf('America/New_York', at);
    expect(day).toBe('2026-12-16');
    expect(beatsForDay([beat('2026-12-01', '2026-12-16')], day)).toHaveLength(1);
  });
});
