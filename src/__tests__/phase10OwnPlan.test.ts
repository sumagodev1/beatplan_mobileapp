/**
 * PHASE10 §11.9.1 own daily plan without a screen: request bodies, what may be done with a plan, the text of each
 * refusal, and the mock server's rules.
 */
import { ApiError } from '../core/api/types';
import { createMockPlanning, MOCK_NO_APPROVER_KEY, MOCK_OWN_PLAN_CANCEL_KEY } from '../core/api/mockPlanning';
import { demoPlans } from '../core/api/mockData';
import { canPlanOwnDay } from '../core/authz';
import { weekOf, weekParam } from '../core/calendar';
import {
  cancelText, createDayPlanBody, droppedNotes, droppedOf, droppedWeeks, dropNote, editDayPlanBody, knownDayConflict, linesOf, ownDayPlans, ownPlanPassed, ownPlanRefusal, ownPlanSteps, SYSTEM_CANCEL_REASONS, type DayPlanLine,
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
    modules: async () => ['beat_planning'], visits: async () => [], notify: async (...a) => void told.push(a),
  });
  const lost = new Set(['gone']);
  const told: unknown[][] = [];
  const customer = async (id: string) => (lost.has(id) ? null : { name: `Shop ${id}`, code: null, active: id !== 'closed' });
  const seeded = over.weekly === false ? [] : demoPlans(TODAY, weekOf(TODAY, 'MON'));
  return {
    m, clock, kv, lost, told, seeded,
    setToday: (d: string) => void (today = d),
    create: (date: string, lines: DayPlanLine[], key = 'k1', submit = false) => m.createDay(createDayPlanBody(date, lines, '', submit), key, seeded, customer),
    edit: (id: string, body: NonNullable<ReturnType<typeof editDayPlanBody>>, key: string) => m.editDay(id, body, key, customer),
    step: (id: string, action: string, version: number, key: string) => m.transition(id, { action, version }, key, seeded, customer),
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
  it('notes without a reason (older server): only plans whose day was over when they went, for a week', () => {
    const at = Date.parse('2026-12-24T05:00:00Z');
    const rows = [['over', '2026-12-23'], ['cancelledBefore', '2026-12-24'], ['old', '2026-12-01']].map(([id, date]) => ({ id: id!, record: { date, at } }));
    const dayOf = (x: number) => new Date(x).toISOString().slice(0, 10);
    expect(droppedNotes([...rows, { id: 'bad', record: {} }], '2026-12-17', dayOf)).toEqual([{ id: 'over', kind: 'DAY', date: '2026-12-23', end: '2026-12-23', reason: 'DAY_PASSED', status: null, weekPlanId: null }]);
  });
  it('§11.9.7 the reason of the tombstone wins over the guess, whatever the day', async () => {
    const { plan } = await server().create(NEXT, [line('a')]);
    const c = { status: 'CANCELLED', reason: 'WEEK_PLAN_COVERS', kind: 'DAY', date: NEXT, weekPlanId: 'w1' };
    const show = (record: Record<string, unknown> | null) => droppedNotes(record ? [{ id: 'p', record }] : [], TODAY, () => TODAY);
    expect(show(dropNote(plan, c, 1))).toEqual([{ id: 'p', kind: 'DAY', date: NEXT, end: NEXT, reason: 'WEEK_PLAN_COVERS', status: 'CANCELLED', weekPlanId: 'w1' }]);
    expect(show(dropNote(plan, { ...c, status: 'REJECTED', reason: null, weekPlanId: null }, 1))).toEqual([{ id: 'p', kind: 'DAY', date: NEXT, end: NEXT, reason: null, status: 'REJECTED', weekPlanId: null }]);
    expect(dropNote({ ...plan, published: true }, c, 1)).not.toBeNull();
    // Not seen on this phone: a system reason still means it was an own plan; a person's comment could be on any plan.
    expect(dropNote(null, c, 1)).not.toBeNull();
    expect(dropNote(null, { ...c, reason: 'Changed my mind' }, 1)).toBeNull();
    expect(dropNote({ ...plan, ownPlan: false }, { ...c, reason: 'By the manager' }, 1)).toBeNull();
    expect(dropNote(plan, { ...c, kind: 'WEEK' }, 1)).toBeNull();
    expect(dropNote(plan, undefined, 1)).toEqual({ date: NEXT, at: 1 });
    expect(dropNote({ ...plan, published: true }, undefined, 1)).toBeNull();
  });
  it('§11.9.7 a weekly plan: noted with the reason when the phone had it, until a week after its last day, unless replaced', () => {
    const week = parsePlan({ id: 'w1', kind: 'WEEK', periodStart: '2026-12-21', periodEnd: '2026-12-27', statusCategory: 'OPEN', version: 1, items: [] })!;
    const c = { status: 'REJECTED', reason: 'Too few stops', kind: 'WEEK', date: '2026-12-21', weekPlanId: null };
    const record = dropNote(week, c, 1)!;
    const gone = { id: 'w1', kind: 'WEEK', date: '2026-12-21', end: '2026-12-27', reason: 'Too few stops', status: 'REJECTED', weekPlanId: null };
    const show = (since: string) => droppedNotes([{ id: 'w1', record }], since, () => TODAY);
    expect(show('2026-12-27')).toEqual([gone]);
    expect(show('2026-12-28')).toEqual([]);
    expect(dropNote(null, c, 1)).toBeNull();
    expect(dropNote(week, undefined, 1)).toBeNull(); // no reason from the server: nothing is guessed
    const notes = show(TODAY);
    expect(droppedWeeks(notes, [{ ...week, id: 'w0', periodStart: '2026-12-14', periodEnd: '2026-12-20' }])).toEqual(notes);
    expect(droppedWeeks(notes, [{ ...week, id: 'w2' }])).toEqual([]);
  });
  it('week parameter: a real day near today, else null', () => {
    expect(weekParam('2026-12-29', TODAY)).toBe('2026-12-29');
    for (const bad of [undefined, null, '', 'w1', '2026-13-01', '2026-02-30', '2026-12-29T00:00', '1999-01-01', '9999-01-01', ['2026-12-29']]) expect([bad, weekParam(bad, TODAY)]).toEqual([bad, null]);
  });
  it('§11.9.7 every system reason has its own text; a person\'s words are quoted; a refusal is not "cancelled"', () => {
    const texts = new Set(SYSTEM_CANCEL_REASONS.map((r) => cancelText(r).key));
    expect(texts.size).toBe(SYSTEM_CANCEL_REASONS.length);
    for (const key of [...texts, cancelText(null).key, cancelText('x').key, cancelText(null, 'REJECTED').key, cancelText('x', 'REJECTED').key]) {
      expect([key, typeof key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en)]).toEqual([key, 'string']);
    }
    expect(cancelText(' Too many stops ', 'REJECTED')).toEqual({ key: 'fieldScreens.plan.cancelled.rejectedBecause', params: { reason: 'Too many stops' } });
    // P10-I18N1: a system code this build does not know is left out, never shown.
    expect(cancelText('SOME_NEW_REASON')).toEqual({ key: 'fieldScreens.plan.cancelled.other' });
  });
  it.each(['WEEK_PLAN_COVERS', 'NON_WORKING_DAY', 'NO_VALID_ITEMS'])('§11.9.7 the system cancels a draft (%s): out of the pull with the reason, and the owner is told', async (reason) => {
    const s = server();
    const { plan } = await s.create(NEXT, [line('a')]);
    s.kv.set(MOCK_OWN_PLAN_CANCEL_KEY, reason);
    expect(await s.m.ownPlans()).toEqual([]);
    expect(await s.m.cancellationOf(plan.id, [{ ...s.seeded.find((p) => p.kind === 'WEEK')!, periodStart: NEXT, periodEnd: NEXT, id: 'w9' }])).toEqual({ status: 'CANCELLED', reason, kind: 'DAY', date: NEXT, weekPlanId: reason === 'WEEK_PLAN_COVERS' ? 'w9' : null });
    expect(s.told).toEqual([['plan.cancelled', 'WORKFLOW_UPDATE', NEXT, { route: 'plans', params: { id: plan.id } }]]);
    expect((await s.create(NEXT, [line('b')], 'k2')).plan.status).toBe('DRAFT'); // the day is free again
  });
  it('§11.9.7 cancelled in the answer itself (approved at once): over, with the reason; canDecide only when sent', async () => {
    const { plan } = await server().create(NEXT, [line('a')]);
    const over = parsePlan({ ...plan, status: 'CANCELLED', statusCategory: 'CANCELLED', versions: [{ reason: 'NO_VALID_ITEMS' }] })!;
    expect(droppedOf(over, TODAY)).toMatchObject({ reason: 'NO_VALID_ITEMS', status: 'CANCELLED' });
    expect(ownDayPlans([over], TODAY)).toEqual([]);
    expect(droppedOf(plan, TODAY)).toBeNull();
    expect(droppedOf({ ...over, ownPlan: false }, TODAY)).toBeNull();
    expect([plan.canDecide, parsePlan({ ...plan, canDecide: true })!.canDecide]).toEqual([false, true]);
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
  it('§11.9.7 submit checks the create rules again and names the stop by its item id', async () => {
    const s = server();
    const { plan } = await s.create(NEXT, [line('a'), line('b'), line('c')]);
    const lines = linesOf(plan);
    s.lost.add('b');
    s.lost.add('c');
    const r = (await refusal(s.step(plan.id, 'submit', 1, 's1'), { items: lines, add: [] }))!;
    expect(r.text).toEqual({ key: 'fieldScreens.plan.refused.CUSTOMER_NOT_FOUND', params: { name: 'Shop b' } });
    expect(Object.keys(r.lines!)).toEqual([lines[1]!.key, lines[2]!.key]);
    const week = { ...s.seeded.find((p) => p.kind === 'WEEK')!, periodStart: NEXT, periodEnd: NEXT };
    expect(await refusal(s.m.transition(plan.id, { action: 'submit', version: 1 }, 's2', [week]))).toMatchObject({ text: { key: 'fieldScreens.plan.refused.WEEK_PLAN_COVERS' }, weekPlan: true });
    expect((await s.m.ownPlans()).map((p) => p.status)).toEqual(['DRAFT']);
  });
  it('§11.9.7 a past day is "over", not "locked"; force before approval is refused in words', async () => {
    const s = server({ at: '2026-12-23T04:00:00Z' });
    expect((await refusal(s.create('2026-12-22', [line('a')])))?.text.key).toBe('fieldScreens.plan.refused.PAST_PERIOD');
    const { plan } = await s.create(NEXT, [line('a')], 'k1', true);
    expect(await refusal(s.step(plan.id, 'publish', 1, 'p1'))).toEqual({ text: { key: 'fieldScreens.plan.refused.APPROVAL_REQUIRED' } });
    expect(en.fieldScreens.plan.refused.APPROVAL_REQUIRED).toBeTruthy();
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
