/**
 * PHASE8_CONTRACT §3–§5 against the mock server (it mirrors the backend rules) and the local applier:
 * `plans` pull (full, empty delta, new day → tombstones), missed visit → exception event, my targets (Actual follows
 * completed visits; module / permission gates), plan change requests (validation, 404, idempotent replay), issues
 * (routed to the manager, idempotent create / reply, manager reply), and the read-only `plans` applier (server wins,
 * tombstones remove plan + items, reset clears both tables).
 */
import { createMockApi } from '../core/api/mockApi';
import { MOCK_AUTH_STATE_KEY, MOCK_DISABLED_MODULES_KEY, MOCK_REVOKED_PERMISSIONS_KEY } from '../core/api/mockAuth';
import { demoPlans } from '../core/api/mockData';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { createRepositories } from '../core/db/repositories';
import { parsePlan } from '../core/plans';
import { weekOf } from '../core/calendar';
import type { PushRequestItem } from '../core/sync/types';

function kvMem() {
  const m = new Map<string, string>();
  return { m, getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
async function mock(today = '2026-12-16', now = () => Date.parse('2026-12-16T06:00:00Z')) {
  const kv = kvMem();
  let day = today;
  let clock = now();
  const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => day, latencyMs: 0, now: () => clock });
  await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
  let n = 0;
  const push = async (item: Omit<PushRequestItem, 'operationId' | 'clientTime'>) =>
    (await api.syncPush([{ ...item, operationId: `op-${++n}`, clientTime: new Date().toISOString() }])).results[0]!;
  return { kv, api, push, setDay: (d: string) => (day = d), advance: (ms: number) => (clock += ms) };
}

describe('plans pull (mock = server contract)', () => {
  it('full pull sends my weekly + daily plan, an empty delta after, and tombstones on a new day', async () => {
    const { api, setDay } = await mock();
    const p0 = await api.syncPull('plans', null);
    expect(p0.changes.map((c) => c.id)).toEqual(['pl-week-2026-12-14', 'pl-day-2026-12-16']);
    expect(p0.changes.every((c) => c.entity === 'plan' && !c.deleted && parsePlan(c.record))).toBe(true);
    expect((await api.syncPull('plans', p0.nextCursor)).changes).toEqual([]);
    setDay('2026-12-21'); // next week
    const p1 = await api.syncPull('plans', p0.nextCursor);
    expect(p1.changes.filter((c) => c.deleted).map((c) => c.id).sort()).toEqual(['pl-day-2026-12-16', 'pl-week-2026-12-14']);
    expect(p1.changes.filter((c) => !c.deleted).map((c) => c.id)).toEqual(['pl-week-2026-12-21', 'pl-day-2026-12-21']);
  });
  it('module beat_planning off → 403 MODULE_NOT_ENABLED; without plan.record.view → 403 FORBIDDEN', async () => {
    const a = await mock();
    await a.kv.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify(['beat_planning']));
    await expect(a.api.syncPull('plans', null)).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    const b = await mock();
    await b.kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(['plan.record.view']));
    await expect(b.api.syncPull('plans', null)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { permission: 'plan.record.view' } });
  });
  it('daily plan items point at the visits the visits dataset sends', async () => {
    const { api } = await mock();
    const visits = await api.syncPull('visits', null);
    const day = parsePlan((await api.syncPull('plans', null)).changes[1]!.record)!;
    const ids = new Set(visits.changes.map((c) => c.id));
    expect(day.items.every((i) => i.visitId && ids.has(i.visitId))).toBe(true);
  });
});

describe('missed visit → exception (server side)', () => {
  it('the queued mark_missed transition is accepted with reason + remark', async () => {
    const { push } = await mock();
    const r = await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'mark_missed', payload: { status: 'MISSED', missedReason: 'OTHER', notes: 'Road blocked' }, baseVersion: 1 });
    expect(r.status).toBe('ACCEPTED');
    expect(r.serverRecord).toMatchObject({ status: 'MISSED', missedReason: 'OTHER', notes: 'Road blocked' });
  });
});

describe('my targets', () => {
  it('Target / Planned / Actual / Gap / Achievement; Actual of VISIT counts completed visits', async () => {
    const { api, push } = await mock();
    const before = await api.myTargets('MONTH');
    expect(before).toMatchObject({ periodKind: 'MONTH', periodStart: '2026-12-01', periodEnd: '2026-12-31' });
    const visit = () => before.rows.find((r) => r.typeCode === 'VISIT')!;
    expect(visit()).toMatchObject({ target: 400, actual: 168, gap: 232 });
    await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS', lat: 19.99, lng: 73.78 }, baseVersion: 1 });
    await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED', outcome: 'ORDER' }, baseVersion: 2 });
    const after = await api.myTargets('MONTH');
    expect(after.rows.find((r) => r.typeCode === 'VISIT')).toMatchObject({ actual: 169, gap: 231 });
    expect((await api.myTargets('WEEK')).periodStart).toBe('2026-12-14');
  });
  it('module targets off / no permission → refused', async () => {
    const a = await mock();
    await a.kv.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify(['targets']));
    await expect(a.api.myTargets('MONTH')).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    const b = await mock();
    await b.kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(['target.record.view']));
    await expect(b.api.myTargets('MONTH')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('plan change request', () => {
  it('validates, refuses a plan that is not mine, and replays the same operationId', async () => {
    const { api } = await mock();
    const plan = 'pl-day-2026-12-16';
    await expect(api.planChangeRequest(plan, { operationId: 'o1', reason: ' ', changes: [{ action: 'REMOVE', itemId: 'x' }] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(api.planChangeRequest(plan, { operationId: 'o2', reason: 'Closed', changes: [] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(api.planChangeRequest('pl-other', { operationId: 'o3', reason: 'Closed', changes: [{ action: 'REMOVE', itemId: 'x' }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const a = await api.planChangeRequest(plan, { operationId: 'o4', reason: 'Closed', changes: [{ action: 'REMOVE', itemId: 'pi-2026-12-16-1' }] });
    expect(a).toEqual({ id: 'pcr-1', status: 'PENDING', replayed: false });
    expect(await api.planChangeRequest(plan, { operationId: 'o4', reason: 'Closed', changes: [{ action: 'REMOVE', itemId: 'pi-2026-12-16-1' }] })).toEqual({ id: 'pcr-1', status: 'PENDING', replayed: true });
  });
  it('without plan.change.request → FORBIDDEN', async () => {
    const { api, kv } = await mock();
    await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(['plan.change.request']));
    await expect(api.planChangeRequest('pl-day-2026-12-16', { operationId: 'o', reason: 'x', changes: [{ action: 'REMOVE', itemId: 'i' }] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('issues', () => {
  it('raise → routed to my manager; same operationId never makes a second issue; replies are read and sent', async () => {
    const { api, advance } = await mock();
    const a = await api.createIssue({ operationId: 'i1', title: ' Stock not delivered ', description: 'Since Monday' });
    expect(a).toMatchObject({ id: 'iss-1', title: 'Stock not delivered', status: 'OPEN', owner: { id: 'u-2' }, raisedBy: { id: 'u-1' } });
    expect(await api.createIssue({ operationId: 'i1', title: 'Stock not delivered', description: null })).toMatchObject({ id: 'iss-1' });
    expect(await api.myIssues()).toHaveLength(1);
    expect((await api.issue('iss-1')).comments).toEqual([]);
    advance(61_000); // the manager answers
    const d = await api.issue('iss-1');
    expect(d.comments.map((c) => c.author?.id)).toEqual(['u-2']);
    expect(d.status).toBe('IN_PROGRESS');
    const c = await api.commentIssue('iss-1', { operationId: 'c1', body: 'Thanks' });
    expect(await api.commentIssue('iss-1', { operationId: 'c1', body: 'Thanks' })).toEqual(c);
    expect((await api.issue('iss-1')).comments.map((x) => x.body)).toEqual(['Noted — I will look into it today.', 'Thanks']);
    await expect(api.issue('iss-404')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(api.createIssue({ operationId: 'i2', title: '', description: null })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
  it('another user does not see my issue', async () => {
    const { api, kv } = await mock();
    await api.createIssue({ operationId: 'i1', title: 'Mine', description: null });
    const raw = JSON.parse((await kv.getItem(MOCK_AUTH_STATE_KEY)) ?? '{}') as Record<string, unknown>;
    await kv.setItem(MOCK_AUTH_STATE_KEY, JSON.stringify({ ...raw, currentUserId: 'u-3' }));
    // A fresh mock instance reads the stored state (u-3 has no manager in the demo tree and is not the owner).
    const other = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-16', latencyMs: 0 });
    await expect(other.issue('iss-1')).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
  });
});

describe('local applier: plans dataset (read-only, server wins)', () => {
  function fakeDb() {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = {
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
      runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }),
      getFirstAsync: async () => null,
      getAllAsync: async () => [],
    };
    return { calls, repos: createRepositories(async () => fake as never) };
  }
  const [week, day] = demoPlans('2026-12-16', weekOf('2026-12-16', 'MON'));

  it('a record replaces the plan and all its items; items carry the visit link', async () => {
    const { calls, repos } = fakeDb();
    await repos.applier.applyChanges('plans', [{ entity: 'plan', id: day!.id, version: 1, deleted: false, record: day as never }]);
    expect(calls[0]!.sql).toMatch(/^DELETE FROM plan_items WHERE plan_id/);
    expect(calls[1]!.sql).toMatch(/^DELETE FROM plans WHERE id/);
    const plan = calls.find((c) => c.sql.startsWith('INSERT INTO plans'))!;
    expect(plan.params.slice(0, 4)).toEqual([day!.id, 'DAY', '2026-12-16', '2026-12-16']);
    expect(JSON.parse(String(plan.params[4]))).not.toHaveProperty('items');
    const items = calls.filter((c) => c.sql.startsWith('INSERT OR REPLACE INTO plan_items'));
    expect(items.map((c) => c.params[4])).toEqual(['v-2026-12-16-1', 'v-2026-12-16-2', 'v-2026-12-16-3', 'v-2026-12-16-4', 'v-2026-12-16-5']);
    expect(parsePlan({ ...JSON.parse(String(plan.params[4])), items: items.map((c) => JSON.parse(String(c.params[6]))) })!.items[1]).toMatchObject({ source: 'CARRY_FORWARD', origin: { reasonCode: 'SHOP_CLOSED' } });
  });
  it('a tombstone (or an unreadable record) removes the plan and its items only', async () => {
    const { calls, repos } = fakeDb();
    await repos.applier.applyChanges('plans', [
      { entity: 'plan', id: week!.id, version: 3, deleted: true },
      { entity: 'plan', id: 'bad', version: 1, deleted: false, record: { id: 'bad', kind: 'YEAR' } },
    ]);
    expect(calls.map((c) => c.sql.split(' ').slice(0, 3).join(' '))).toEqual(['DELETE FROM plan_items', 'DELETE FROM plans', 'DELETE FROM plan_items', 'DELETE FROM plans']);
  });
  it('reset clears both plan tables', async () => {
    const { calls, repos } = fakeDb();
    await repos.applier.resetDataset('plans');
    expect(calls.map((c) => c.sql)).toEqual(['DELETE FROM plan_items', 'DELETE FROM plans']);
  });
});
