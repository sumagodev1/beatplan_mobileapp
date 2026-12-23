/**
 * PHASE10 §11.9.1 own daily plan without a screen: request bodies, what may be done with a plan, the text of each
 * refusal, and the mock server's rules.
 */
import { ApiError } from '../core/api/types';
import { createMockPlanning } from '../core/api/mockPlanning';
import { demoPlans } from '../core/api/mockData';
import { canPlanOwnDay } from '../core/authz';
import { weekOf } from '../core/calendar';
import {
  canEditOwnPlan, canWithdrawOwnPlan, createDayPlanBody, editDayPlanBody, knownDayConflict, linesOf, ownDayPlans, ownPlanRefusal, type DayPlanLine,
} from '../core/ownPlan';
import { parsePlan } from '../core/plans';
import en from '../i18n/locales/en.json';

jest.mock('expo-sqlite', () => ({}));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));

const TODAY = '2026-12-23';
const NEXT = '2026-12-29'; // Tuesday of next week: no weekly plan
const line = (key: string, over: Partial<DayPlanLine> = {}): DayPlanLine => ({ key, id: null, itemType: 'VISIT', customerId: key, name: `Shop ${key}`, purpose: null, priority: null, ...over });

function server(over: { permissions?: string[]; at?: string } = {}) {
  const kv = new Map<string, string>();
  const clock = { now: Date.parse(over.at ?? '2026-12-23T02:00:00Z') };
  const m = createMockPlanning({
    kv: { getItem: async (k: string) => kv.get(k) ?? null, setItem: async (k: string, v: string) => void kv.set(k, v), removeItem: async (k: string) => void kv.delete(k) } as never,
    now: () => clock.now, today: () => TODAY, user: async () => ({ id: 'u-1', name: 'Rahul', permissions: over.permissions ?? ['plan.own.create'] }),
    modules: async () => ['beat_planning'], visits: async () => [],
  });
  const customer = async (id: string) => (id === 'gone' ? null : { name: `Shop ${id}`, code: null, active: id !== 'closed' });
  const seeded = demoPlans(TODAY, weekOf(TODAY, 'MON'));
  return {
    m, clock,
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
  it('edit a draft, take back a sent one; neither for a plan someone else made or after the lock time', async () => {
    const s = server();
    const draft = (await s.create(NEXT, [line('a')])).plan;
    const sent = (await s.step(draft.id, 'submit', 1, 's1')).plan;
    const can = (p: typeof draft) => [canEditOwnPlan(p), canWithdrawOwnPlan(p)];
    expect(can(draft)).toEqual([true, false]);
    expect(can(sent)).toEqual([false, true]);
    expect(can({ ...draft, ownPlan: false })).toEqual([false, false]);
    expect(can({ ...draft, locked: true, lockedReason: 'LOCK_TIME' })).toEqual([false, false]);
    expect(can({ ...sent, statusCategory: 'IN_PROGRESS' })).toEqual([false, false]);
    expect(ownDayPlans([sent, { ...sent, id: 'old', periodEnd: '2026-12-01' }, { ...sent, id: 'mgr', ownPlan: false }], TODAY).map((p) => p.id)).toEqual([sent.id]);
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
    expect(canEditOwnPlan((await s.step(plan.id, 'withdraw', sent.version!, 'w1')).plan)).toBe(true);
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
