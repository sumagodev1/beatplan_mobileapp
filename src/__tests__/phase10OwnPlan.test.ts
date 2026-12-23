/**
 * PHASE10 §11.9.1 own daily plan without a screen: request bodies, what may be done with a plan, the text of each
 * refusal, and the mock server's rules.
 */
import { ApiError } from '../core/api/types';
import { createMockPlanning, MOCK_NO_APPROVER_KEY } from '../core/api/mockPlanning';
import { demoPlans } from '../core/api/mockData';
import { canPlanOwnDay } from '../core/authz';
import { weekOf } from '../core/calendar';
import {
  createDayPlanBody, editDayPlanBody, knownDayConflict, linesOf, ownDayPlans, ownPlanPassed, ownPlanRefusal, ownPlanSteps, passedNotes, type DayPlanLine,
} from '../core/ownPlan';
import { parsePlan, type Plan } from '../core/plans';
import en from '../i18n/locales/en.json';

jest.mock('expo-sqlite', () => ({}));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));

const TODAY = '2026-12-23';
const NEXT = '2026-12-29'; // Tuesday of next week: no weekly plan
const line = (key: string, over: Partial<DayPlanLine> = {}): DayPlanLine => ({ key, id: null, itemType: 'VISIT', customerId: key, name: `Shop ${key}`, purpose: null, priority: null, ...over });

function server(over: { permissions?: string[]; at?: string; weekly?: boolean } = {}) {
  const kv = new Map<string, string>();
  let today = TODAY;
  const clock = { now: Date.parse(over.at ?? '2026-12-23T02:00:00Z') };
  const m = createMockPlanning({
    kv: { getItem: async (k: string) => kv.get(k) ?? null, setItem: async (k: string, v: string) => void kv.set(k, v), removeItem: async (k: string) => void kv.delete(k) } as never,
    now: () => clock.now, today: () => today, user: async () => ({ id: 'u-1', name: 'Rahul', permissions: over.permissions ?? ['plan.own.create'] }),
    modules: async () => ['beat_planning'], visits: async () => [],
  });
  const customer = async (id: string) => (id === 'gone' ? null : { name: `Shop ${id}`, code: null, active: id !== 'closed' });
  const seeded = over.weekly === false ? [] : demoPlans(TODAY, weekOf(TODAY, 'MON'));
  return {
    m, clock, kv,
    setToday: (d: string) => void (today = d),
    create: (date: string, lines: DayPlanLine[], key = 'k1', submit = false) => m.createDay(createDayPlanBody(date, lines, '', submit), key, seeded, customer),
    edit: (id: string, body: NonNullable<ReturnType<typeof editDayPlanBody>>, key: string) => m.editDay(id, body, key, customer),
    step: (id: string, action: string, version: number, key: string) => m.transition(id, { action, version }, key, seeded),
  };
}
const refusal = async (p: Promise<unknown>, sent?: Parameters<typeof ownPlanRefusal>[1]) => ownPlanRefusal(await p.then(() => null, (e: unknown) => e), sent);

describe('bodies', () => {
  it('create: customers and other work, only what was chosen', () => {
    expect(createDayPlanBody(NEXT, [line('a', { purpose: 'ORDER' }), line('x', { itemType: 'ACTIVITY', customerId: null, name: ' Stock count ' })], ' hello ', true)).toEqual({
      date: NEXT, notes: 'hello', submit: true, items: [{ itemType: 'VISIT', customerId: 'a', purposeCode: 'ORDER' }, { itemType: 'ACTIVITY', title: 'Stock count' }],
    });
  });
  it('edit: only the difference; the order only when it is not the natural one; nothing changed = null', async () => {
    const { plan } = await server().create(NEXT, [line('a'), line('b'), line('c')]);
    const [a, b, c] = linesOf(plan) as [DayPlanLine, DayPlanLine, DayPlanLine];
    expect(editDayPlanBody(plan, [a, b, c], 'r')).toBeNull();
    expect(editDayPlanBody(plan, [a, { ...c, purpose: 'ORDER' }, line('d')], 'r')).toEqual({
      version: 1, reason: 'r', add: [{ itemType: 'VISIT', customerId: 'd' }], remove: [b.id], update: [{ id: c.id, patch: { purposeCode: 'ORDER' } }], sequences: [],
    });
    expect(editDayPlanBody(plan, [line('d'), b, a, c], 'r')!.sequences).toEqual([{ date: NEXT, itemIds: ['add:0', b.id, a.id, c.id] }]);
  });
});

describe('what may be done', () => {
  it('needs plan.own.create', () => {
    expect(canPlanOwnDay({ permissions: ['plan.own.create'], authzVersion: 1 })).toBe(true);
    expect(canPlanOwnDay({ permissions: ['plan.record.view'], authzVersion: 1 })).toBe(false);
  });
  const steps = (p: Plan, answered: boolean, today = TODAY) => { const c = ownPlanSteps(p, today, answered); return [c.edit, c.send, c.withdraw]; };
  it('the actions of the answer decide; a synced copy (always []) or an older server falls back to the state', async () => {
    const s = server();
    const draft = (await s.create(NEXT, [line('a')])).plan;
    const sent = (await s.step(draft.id, 'submit', 1, 's1')).plan;
    expect(steps(draft, true)).toEqual([true, true, false]);
    expect(steps(sent, true)).toEqual([false, false, true]);
    expect(steps({ ...draft, actions: [] }, true)).toEqual([true, false, false]);
    expect(steps({ ...sent, actions: [] }, true)).toEqual([false, false, false]);
    for (const actions of [[], null]) {
      expect(steps({ ...draft, actions }, false)).toEqual([true, true, false]);
      expect(steps({ ...sent, actions }, false)).toEqual([false, false, true]);
    }
    expect(steps({ ...draft, actions: null }, true)).toEqual([true, true, false]);
    expect(steps({ ...draft, ownPlan: false }, true)).toEqual([false, false, false]);
    expect(steps({ ...draft, locked: true, lockedReason: 'LOCK_TIME', actions: null }, false)).toEqual([false, false, false]);
    expect(steps(draft, false, '2026-12-30')).toEqual([false, false, false]);
    expect(ownDayPlans([sent, { ...sent, id: 'old', periodEnd: '2026-12-01' }, { ...sent, id: 'mgr', ownPlan: false }], TODAY).map((x) => x.id)).toEqual([sent.id]);
  });
  it('§11.9.6 after the lock time: sent = take back, not send; taken back = nothing', async () => {
    const s = server({ weekly: false });
    const { plan } = await s.create(TODAY, [line('a')], 'k1', true);
    s.clock.now = Date.parse('2026-12-23T04:00:00Z');
    const late = (await s.m.myDay(TODAY))!;
    expect(late).toMatchObject({ status: 'SUBMITTED', pendingApproval: true, lockedReason: 'LOCK_TIME', actions: ['withdraw'] });
    expect(steps(late, true)).toEqual([false, false, true]);
    const back = (await s.step(plan.id, 'withdraw', plan.version!, 'w')).plan;
    expect(back).toMatchObject({ status: 'DRAFT', actions: [] });
    expect(steps(back, true)).toEqual([false, false, false]);
    expect(await refusal(s.step(plan.id, 'submit', back.version!, 's'))).toMatchObject({ text: { key: 'fieldScreens.plan.refused.LOCK_TIME_at' } });
    expect((await s.m.ownPlans())[0]!.actions).toEqual([]); // the pull never says what I may do
  });
  it('§11.9.6 a day that passed: cancelled by the server, gone from the pull and from my day', async () => {
    const s = server({ weekly: false });
    const { plan } = await s.create(TODAY, [line('a')], 'k1', true);
    expect(ownPlanPassed(plan, TODAY)).toBe(false);
    expect(ownPlanPassed(plan, NEXT)).toBe(true);
    expect(ownPlanPassed({ ...plan, published: true }, NEXT)).toBe(false);
    s.setToday(NEXT);
    expect(await s.m.ownPlans()).toEqual([]);
    expect(await s.m.myDay(TODAY)).toBeNull();
    const cancelled = parsePlan({ ...plan, statusCategory: 'CANCELLED', versions: [{ action: 'CANCEL', reason: 'DAY_PASSED' }] })!;
    expect(ownPlanPassed(cancelled, TODAY)).toBe(true);
    expect(ownPlanPassed(parsePlan({ ...plan, statusCategory: 'CANCELLED', versions: [{ reason: 'Other' }] })!, NEXT)).toBe(false);
  });
  it('notes of removed plans: only those whose day was over when they went, for a week', () => {
    const at = Date.parse('2026-12-24T05:00:00Z');
    const rows = [['over', '2026-12-23'], ['cancelledBefore', '2026-12-24'], ['old', '2026-12-01']].map(([id, date]) => ({ id: id!, record: { date, at } }));
    expect(passedNotes([...rows, { id: 'bad', record: {} }], '2026-12-17', (x) => new Date(x).toISOString().slice(0, 10))).toEqual([{ id: 'over', date: '2026-12-23' }]);
  });
  it('§11.9.6 NO_APPROVER: said in words; the plan stays a draft and a new one is not made', async () => {
    const s = server();
    const { plan } = await s.create(NEXT, [line('a')]);
    s.kv.set(MOCK_NO_APPROVER_KEY, '1');
    const text = { text: { key: 'fieldScreens.plan.refused.NO_APPROVER' } };
    expect(await refusal(s.step(plan.id, 'submit', 1, 's'))).toEqual(text);
    expect(await refusal(s.create('2026-12-30', [line('a')], 'k2', true))).toEqual(text);
    expect((await s.m.ownPlans()).map((p) => p.status)).toEqual(['DRAFT']);
    expect(en.fieldScreens.plan.refused.NO_APPROVER).toBeTruthy();
  });
});

describe('server rules and the text for each refusal', () => {
  it('weekly plan covers the day; the phone already knows it', async () => {
    const r = { text: { key: 'fieldScreens.plan.refused.WEEK_PLAN_COVERS' }, weekPlan: true };
    expect(await refusal(server().create('2026-12-24', [line('a')]))).toEqual(r);
    const plans = demoPlans(TODAY, weekOf(TODAY, 'MON')).map((p) => parsePlan(p)!);
    expect(ownPlanRefusal(knownDayConflict(plans, '2026-12-24'))).toEqual(r);
    expect(knownDayConflict(plans, NEXT)).toBeNull();
    expect(knownDayConflict(plans.map((p) => ({ ...p, statusCategory: 'CANCELLED' })), '2026-12-24')).toBeNull();
  });
  it('a second plan for the day names the first; the same request again gives the same plan', async () => {
    const s = server();
    const { plan } = await s.create(NEXT, [line('a')], 'k1');
    expect((await s.create(NEXT, [line('a')], 'k1')).plan.id).toBe(plan.id);
    expect(await refusal(s.create(NEXT, [line('b')], 'k2'))).toEqual({ text: { key: 'fieldScreens.plan.refused.PLAN_EXISTS' }, existingId: plan.id });
  });
  it('lock time, weekly off, inactive and foreign customers, conflict', async () => {
    expect(await refusal(server({ at: '2026-12-23T04:00:00Z' }).create(TODAY, [line('a')]))).toEqual({ text: { key: 'fieldScreens.plan.refused.LOCK_TIME_at', params: { time: '09:00' } } });
    expect((await refusal(server().create('2027-01-03', [line('a')])))?.text.key).toBe('fieldScreens.plan.refused.NON_WORKING_WEEKLY_OFF');
    const lines = [line('a'), line('closed', { name: 'Navkar' })];
    expect((await refusal(server().create(NEXT, lines), { items: lines, add: [] }))?.text).toEqual({ key: 'fieldScreens.plan.refused.CUSTOMER_INACTIVE', params: { name: 'Navkar' } });
    const s = server();
    const { plan } = await s.create(NEXT, [line('a')]);
    const add = [line('gone')];
    expect((await refusal(s.edit(plan.id, editDayPlanBody(plan, [...linesOf(plan), ...add], 'r')!, 'e1'), { items: [], add }))?.text.key).toBe('fieldScreens.plan.refused.CUSTOMER_NOT_FOUND');
    expect(await refusal(s.edit(plan.id, { ...editDayPlanBody(plan, [line('b')], 'r')!, version: 9 }, 'e2'))).toMatchObject({ stale: true });
  });
  it('create, edit with a new order, send, take back', async () => {
    const s = server();
    const { plan } = await s.create(NEXT, [line('a'), line('b')]);
    const [a, b] = linesOf(plan) as [DayPlanLine, DayPlanLine];
    const edited = (await s.edit(plan.id, editDayPlanBody(plan, [b, line('c'), a], 'r')!, 'e1')).plan;
    expect(linesOf(edited).map((l) => l.customerId)).toEqual(['b', 'c', 'a']);
    const sent = (await s.step(plan.id, 'submit', edited.version!, 's1')).plan;
    expect(await refusal(s.edit(plan.id, editDayPlanBody(sent, [a], 'r')!, 'e2'))).toEqual({ text: { key: 'fieldScreens.plan.refused.PLAN_LOCKED' } });
    expect(ownPlanSteps((await s.step(plan.id, 'withdraw', sent.version!, 'w1')).plan, TODAY, true).edit).toBe(true);
    expect((await s.m.ownPlans()).map((p) => p.version)).toEqual([4]);
    await expect(server({ permissions: ['plan.record.view'] }).create(NEXT, [line('a')])).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('every reason of a day that is not a working day has a text; others keep the general one', () => {
    const texts = en.fieldScreens.plan.refused as Record<string, string>;
    for (const reason of ['LEAVE', 'ABSENCE', 'HOLIDAY', 'WEEKLY_OFF', 'NOT_WORKING_DAY', 'NEWER']) {
      const r = ownPlanRefusal(new ApiError('VALIDATION_FAILED', '', false, [{ path: 'date', code: 'NON_WORKING_DAY', params: { reason } }]))!;
      expect(texts[r.text.key.split('.').pop()!]).toBeTruthy();
    }
    expect(ownPlanRefusal(new ApiError('VALIDATION_FAILED', '', false, [{ path: 'items', code: 'CAPACITY_EXCEEDED' }]))).toBeNull();
    expect(ownPlanRefusal(new ApiError('NETWORK_ERROR', '', true))).toBeNull();
  });
});
