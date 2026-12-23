/**
 * PHASE8_CONTRACT §11 against the mock server (it mirrors the backend as shipped) and the local applier: `plans` pull
 * (WorkPlanDetail records; full, empty delta, new day → tombstones; gate `mobile.plans`), missed visit → remark rule
 * (REMARK_REQUIRED) and exception event, my targets (MobileTargets: published shares only, Actual follows completed
 * visits; module / gate), plan change requests (PlanChangeRequestCreate → PlanChangeRequestRow; policy, version,
 * pending, empty, past day, 404, idempotent replay), issues (IssueDetail; routed to the manager, idempotent create /
 * reply, simulated manager side, reopen / close), and the read-only `plans` applier.
 */
import { createMockApi } from '../core/api/mockApi';
import { MOCK_AUTH_STATE_KEY, MOCK_DISABLED_MODULES_KEY, MOCK_REVOKED_PERMISSIONS_KEY } from '../core/api/mockAuth';
import { demoPlans } from '../core/api/mockData';
import { ISSUE_PERMISSIONS, PLAN_CHANGE_PERMISSIONS, PLAN_VIEW_PERMISSIONS, SEED_LOCATION_DISCLOSURE_VERSION, TARGET_VIEW_PERMISSIONS } from '../core/authz';
import { createRepositories } from '../core/db/repositories';
import { changeRequestBody, parsePlan, type PlanChange } from '../core/plans';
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
  it('PHASE10 §11.9.1: a plan I made comes with the pull, again after each change, and only to me', async () => {
    const { api } = await mock();
    const customerId = (await api.syncPull('customers', null)).changes[0]!.id;
    const c0 = (await api.syncPull('plans', null)).nextCursor;
    const made = await api.createDayPlan({ date: '2026-12-22', items: [{ customerId }], submit: false }, 'own-1');
    const p1 = await api.syncPull('plans', c0);
    expect(p1.changes.find((c) => c.id === made.plan.id)).toMatchObject({ version: 1, record: { ownPlan: true, items: [{ customerId }] } });
    expect(p1.changes.some((c) => c.deleted)).toBe(false);
    await api.planTransition(made.plan.id, { action: 'submit', version: 1 }, 'own-2');
    const p2 = await api.syncPull('plans', p1.nextCursor);
    expect(p2.changes.find((c) => c.id === made.plan.id)).toMatchObject({ version: 2, record: { locked: true } });
    expect((await api.syncPull('plans', p2.nextCursor)).changes).toEqual([]);
  });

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
  it('module beat_planning off → 403 MODULE_NOT_ENABLED; without the mobile.plans gate → 403 FORBIDDEN', async () => {
    const a = await mock();
    await a.kv.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify(['beat_planning']));
    await expect(a.api.syncPull('plans', null)).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    // The field user opens the gate with visit.record.create (no BOTH manager keys, §11.0): only revoking every key closes it.
    const b = await mock();
    await b.kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(['plan.record.view']));
    expect((await b.api.syncPull('plans', null)).changes).toHaveLength(2);
    await b.kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify([...PLAN_VIEW_PERMISSIONS]));
    await expect(b.api.syncPull('plans', null)).rejects.toMatchObject({ code: 'FORBIDDEN' });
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
  it('a reason whose metadata says remarkRequired without notes → REJECTED REMARK_REQUIRED (§11.4); others need none', async () => {
    const { push } = await mock();
    const r = await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'mark_missed', payload: { status: 'MISSED', missedReason: 'OTHER', notes: ' ' }, baseVersion: 1 });
    expect(r).toMatchObject({ status: 'REJECTED', error: { code: 'VALIDATION_FAILED', details: { issues: [{ path: 'payload.notes', code: 'REMARK_REQUIRED', params: { reason: 'OTHER' } }] } } });
    const ok = await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'mark_missed', payload: { status: 'MISSED', missedReason: 'SHOP_CLOSED' }, baseVersion: 1 });
    expect(ok.status).toBe('ACCEPTED');
  });
});

describe('my targets (MobileTargets, §11.3)', () => {
  it('my published month shares (DEMO: VISIT 350, SALES 800 000); Actual of VISIT counts completed visits; no week targets', async () => {
    const { api, push } = await mock();
    const before = await api.myTargets('MONTH');
    expect(before).toMatchObject({ periodKind: 'MONTH', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: '2026-12' });
    expect(before.items.map((r) => r.typeCode)).toEqual(['VISIT', 'SALES']);
    const visit = before.items.find((r) => r.typeCode === 'VISIT')!;
    expect(visit).toMatchObject({ target: 350, unit: 'COUNT', typeLabels: { en: 'Visit' } });
    expect(visit.gap).toBe(350 - visit.actual!);
    expect(before.items[1]).toMatchObject({ target: 800000, unit: 'CURRENCY', planned: null, actual: 0, gap: 800000, achievementPct: 0 });
    await push({ entity: 'attendance', entityId: 'att-open', op: 'CREATE', payload: { checkInAt: '2000-01-01T00:00:00.000Z' }, baseVersion: null }); // attendance first
    await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS', lat: 19.99, lng: 73.78 }, baseVersion: 1 });
    await push({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED', outcome: 'ORDER' }, baseVersion: 2 });
    const after = await api.myTargets('MONTH');
    expect(after.items.find((r) => r.typeCode === 'VISIT')).toMatchObject({ actual: visit.actual! + 1, gap: visit.gap! - 1 });
    const week = await api.myTargets('WEEK');
    expect(week).toMatchObject({ periodStart: '2026-12-14', periodLabel: '2026-W51', items: [] });
  });
  it('module targets off / gate closed → refused', async () => {
    const a = await mock();
    await a.kv.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify(['targets']));
    await expect(a.api.myTargets('MONTH')).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    const b = await mock();
    await b.kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify([...TARGET_VIEW_PERMISSIONS]));
    await expect(b.api.myTargets('MONTH')).rejects.toMatchObject({ code: 'FORBIDDEN', details: { anyOf: [...TARGET_VIEW_PERMISSIONS] } });
  });
});

describe('plan change request (§11.1)', () => {
  const plan = 'pl-day-2026-12-16';
  const body = (changes: PlanChange[], reason = 'Closed', version = 2) => changeRequestBody({ version }, reason, changes);
  it('validates, refuses a plan that is not mine, a stale version, a past day, and replays the same Idempotency-Key', async () => {
    const { api } = await mock();
    await expect(api.planChangeRequest(plan, body([{ action: 'REMOVE', itemId: 'x' }], ' '), 'o1')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: [{ path: 'reason', code: 'REQUIRED' }] });
    await expect(api.planChangeRequest(plan, body([]), 'o2')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: [{ path: 'add', code: 'EMPTY_CHANGE' }] });
    await expect(api.planChangeRequest('pl-other', body([{ action: 'REMOVE', itemId: 'x' }]), 'o3')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(api.planChangeRequest(plan, body([{ action: 'REMOVE', itemId: 'pi-2026-12-16-1' }], 'Closed', 1), 'o4')).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'VERSION_CONFLICT', currentVersion: 2 } });
    await expect(api.planChangeRequest(plan, body([{ action: 'ADD', customerId: 'c-6', date: '2026-12-15' }]), 'o5')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: [{ path: 'add.0.date', code: 'PAST_DAY' }] });
    const a = await api.planChangeRequest(plan, body([{ action: 'REMOVE', itemId: 'pi-2026-12-16-1' }]), 'o6');
    expect(a).toMatchObject({ id: 'pcr-1', planId: plan, status: 'PENDING', reason: 'Closed', appliedVersion: null });
    expect(await api.planChangeRequest(plan, body([{ action: 'REMOVE', itemId: 'pi-2026-12-16-1' }]), 'o6')).toEqual(a);
    // One pending request per plan.
    await expect(api.planChangeRequest(plan, body([{ action: 'REMOVE', itemId: 'pi-2026-12-16-2' }]), 'o7')).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'CHANGE_PENDING', changeRequestId: 'pcr-1' } });
  });
  it('the diff is sent as add / remove / update', () => {
    expect(changeRequestBody({ version: 3 }, ' Road closed ', [
      { action: 'REMOVE', itemId: 'a' }, { action: 'RESCHEDULE', itemId: 'b', date: '2026-12-18' }, { action: 'ADD', customerId: 'c-1', date: '2026-12-19' },
    ])).toEqual({ version: 3, reason: 'Road closed', remove: ['a'], update: [{ id: 'b', patch: { date: '2026-12-18' } }], add: [{ itemType: 'VISIT', customerId: 'c-1', date: '2026-12-19' }] });
  });
  it('gate closed → FORBIDDEN', async () => {
    const { api, kv } = await mock();
    await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify([...PLAN_CHANGE_PERMISSIONS]));
    await expect(api.planChangeRequest(plan, body([{ action: 'REMOVE', itemId: 'i' }]), 'o')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('issues (§11.5)', () => {
  it('raise → routed to my manager; same Idempotency-Key never makes a second issue; replies, manager side, reopen / close', async () => {
    const { api, advance } = await mock();
    const a = await api.createIssue({ operationId: 'i1', title: ' Stock not delivered ', description: 'Since Monday', typeCode: 'STOCK_ISSUE' });
    expect(a).toMatchObject({ id: 'iss-1', typeCode: 'STOCK_ISSUE', title: 'Stock not delivered', status: 'OPEN', statusCategory: 'OPEN', owner: { id: 'u-2' }, raisedBy: { id: 'u-1' }, version: 1, actions: [] });
    expect(a.slaDueAt).toBe('2026-12-17T06:00:00.000Z');
    expect(await api.createIssue({ operationId: 'i1', title: 'Stock not delivered', description: null })).toMatchObject({ id: 'iss-1' });
    expect((await api.myIssues('all', 1)).items).toHaveLength(1);
    expect((await api.issue('iss-1')).comments).toEqual([]);
    advance(61_000); // the manager starts work and answers
    const d = await api.issue('iss-1');
    expect(d.comments.map((c) => [c.kind, c.author?.id])).toEqual([['TRANSITION', 'u-2'], ['COMMENT', 'u-2']]);
    expect(d.status).toBe('IN_PROGRESS');
    const c = await api.commentIssue('iss-1', { operationId: 'c1', body: 'Thanks' });
    expect(await api.commentIssue('iss-1', { operationId: 'c1', body: 'Thanks' })).toEqual(c);
    expect(c.comments.filter((x) => x.kind === 'COMMENT').map((x) => x.body)).toEqual(['Noted — I will look into it today.', 'Thanks']);
    advance(60_000); // resolved by the manager → the raiser may reopen (reason) or close
    const r = await api.issue('iss-1');
    expect(r.status).toBe('RESOLVED');
    expect(r.actions.map((x) => [x.action, x.reasonRequired])).toEqual([['reopen', true], ['close', false]]);
    await expect(api.issueTransition('iss-1', { action: 'reopen', version: r.version })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: [{ path: 'comment', code: 'REQUIRED' }] });
    await expect(api.issueTransition('iss-1', { action: 'close', version: r.version - 1 })).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'VERSION_CONFLICT' } });
    await expect(api.issueTransition('iss-1', { action: 'start', version: r.version })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const closed = await api.issueTransition('iss-1', { action: 'close', version: r.version });
    expect(closed).toMatchObject({ status: 'CLOSED', version: r.version + 1, actions: [] });
    await expect(api.issue('iss-404')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(api.createIssue({ operationId: 'i2', title: '', description: null })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(api.createIssue({ operationId: 'i3', title: 'x', description: null, typeCode: 'NOPE' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: [{ path: 'typeCode', code: 'NOT_IN_LIST' }] });
  });
  it('another user does not see my issue; the gate closes every route', async () => {
    const { api, kv } = await mock();
    await api.createIssue({ operationId: 'i1', title: 'Mine', description: null });
    await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify([...ISSUE_PERMISSIONS]));
    await expect(api.myIssues('all', 1)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify([]));
    const raw = JSON.parse((await kv.getItem(MOCK_AUTH_STATE_KEY)) ?? '{}') as Record<string, unknown>;
    await kv.setItem(MOCK_AUTH_STATE_KEY, JSON.stringify({ ...raw, currentUserId: 'u-3' }));
    // A fresh mock instance reads the stored state (u-3 is not the raiser nor the owner).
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
    // Item rows keep the server's item as sent (wire names), read back through parsePlan.
    expect(JSON.parse(String(items[1]!.params[6]))).toEqual(day!.items[1]);
    expect(parsePlan({ ...JSON.parse(String(plan.params[4])), items: items.map((c) => JSON.parse(String(c.params[6]))) })!.items[1]).toMatchObject({ source: 'CARRY_FORWARD', origin: { reasonCode: 'SHOP_CLOSED', carryCount: 1 } });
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
    // code review 3 D: a reset under way ends with it (its notes go first)
    expect(calls.map((c) => c.sql)).toEqual(['DELETE FROM pull_seen WHERE dataset = ?', 'DELETE FROM sync_cursors WHERE dataset = ?', 'DELETE FROM plan_items', 'DELETE FROM plans']);
  });
});
