/**
 * Phase 8 close-out (backend 1f152a2, PHASE8_CONTRACT §11.10) on the phone: sending my own weekly plan for approval
 * (`POST /mobile/plans/:id/transitions`), my next plans with status and stops per day, the latest change request and the
 * manager's note from the `plans` pull, the new planning error codes and the organization's plans pull window.
 */
import { ApiError } from '../core/api/types';
import { describeError } from '../core/api/errorText';
import { createMockPlanning } from '../core/api/mockPlanning';
import { demoPlans } from '../core/api/mockData';
import { canSubmitOwnPlan, PLAN_SUBMIT_PERMISSION } from '../core/authz';
import { weekOf } from '../core/calendar';
import { plansWindow, PLANS_WINDOW_DAYS } from '../core/db/repositories';
import { canSendForApproval, latestChangeRequest, parsePlan, planApprovalPeriod, planApprovalRows, stopsPerDay, upcomingWeekPlans, type Plan, type WorkPlanDetailWire } from '../core/plans';

jest.mock('expo-sqlite', () => ({}));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));

const TODAY = '2026-12-21';
const WEEK = weekOf(TODAY, 'MON');

function wire(over: Record<string, unknown> = {}): WorkPlanDetailWire {
  const base = demoPlans(TODAY, WEEK).find((p) => p.kind === 'WEEK')! as unknown as WorkPlanDetailWire;
  return { ...base, ...over } as WorkPlanDetailWire;
}
const plan = (over: Record<string, unknown> = {}) => parsePlan(wire(over))!;
const item = (id: string, date: string, state = 'PLANNED') => ({ ...wire().items[0]!, id, date, state, visitId: null });

describe('my next weekly plans (§11.10 B1)', () => {
  const week = { start: WEEK[0]!, end: WEEK[6]! };
  const current = plan({ id: 'w52', periodStart: WEEK[0], periodEnd: WEEK[6], status: 'IN_PROGRESS', statusCategory: 'IN_PROGRESS' });
  const currentDraft = plan({ id: 'w52d', periodStart: WEEK[0], periodEnd: WEEK[6], status: 'DRAFT', statusCategory: 'OPEN', ownerUserId: 'u-1' });
  const next = plan({ id: 'w53', periodStart: '2026-12-28', periodEnd: '2027-01-03', status: 'APPROVED', statusCategory: 'IN_PROGRESS' });
  const later = plan({ id: 'w01', periodStart: '2027-01-04', periodEnd: '2027-01-10', status: 'DRAFT', statusCategory: 'OPEN', locked: false, pendingApproval: false });
  const other = plan({ id: 'x', periodStart: '2027-01-04', periodEnd: '2027-01-10', ownerUserId: 'u-9' });
  const day = plan({ id: 'd', kind: 'DAY', periodStart: '2027-01-04', periodEnd: '2027-01-04' });
  it('lists later WEEK plans of mine, earliest first, plus a draft-side plan of this week; not the running week, others or DAY plans', () => {
    expect(upcomingWeekPlans([later, other, current, day, next], week, 'u-1').map((p) => p.id)).toEqual(['w53', 'w01']);
    expect(upcomingWeekPlans([later, currentDraft], week, 'u-1').map((p) => p.id)).toEqual(['w52d', 'w01']);
  });
  it('stops per day count live items only, in date order', () => {
    const p = plan({ items: [item('a', '2027-01-05'), item('b', '2027-01-04'), item('c', '2027-01-05'), item('d', '2027-01-06', 'RESCHEDULED')] });
    expect(stopsPerDay(p)).toEqual([{ date: '2027-01-04', count: 1 }, { date: '2027-01-05', count: 2 }]);
  });
  it('only an unlocked WEEK draft (category OPEN) that is not waiting and has a version may be sent', () => {
    expect(canSendForApproval(later)).toBe(true);
    expect(canSendForApproval({ ...later, pendingApproval: true })).toBe(false);
    expect(canSendForApproval({ ...later, locked: true })).toBe(false);
    expect(canSendForApproval({ ...later, statusCategory: 'IN_PROGRESS' })).toBe(false);
    expect(canSendForApproval({ ...later, version: null })).toBe(false);
    expect(canSendForApproval({ ...later, kind: 'DAY' })).toBe(false);
  });
  it('the send button needs the plans gate and plan.record.submit', () => {
    expect(canSubmitOwnPlan({ permissions: ['visit.record.create', PLAN_SUBMIT_PERMISSION], authzVersion: 1 })).toBe(true);
    expect(canSubmitOwnPlan({ permissions: ['visit.record.create'], authzVersion: 1 })).toBe(false);
    expect(canSubmitOwnPlan({ permissions: [PLAN_SUBMIT_PERMISSION], authzVersion: 1 })).toBe(false);
  });
});

describe('change request result on the phone', () => {
  const cr = (id: string, status: string, createdAt: string, decisionComment: string | null = null) => ({ id, status, reason: 'r', decisionComment, decidedAt: null, createdAt, diff: {} });
  it('keeps the plan change requests of the pull (unreadable rows dropped, unknown status → PENDING) and picks the latest', () => {
    const p = plan({ changeRequests: [cr('a', 'APPROVED', '2026-12-21T05:00:00Z'), cr('b', 'REJECTED', '2026-12-21T06:00:00Z', 'Keep Navkar'), { bad: 1 }, cr('c', 'WHAT', '2026-12-20T00:00:00Z')] });
    expect(p.changeRequests.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(p.changeRequests[2]!.status).toBe('PENDING');
    expect(latestChangeRequest([p])).toMatchObject({ id: 'b', status: 'REJECTED', decisionComment: 'Keep Navkar' });
    expect(latestChangeRequest([plan({ changeRequests: undefined })])).toBeNull();
    expect(plan({ changeRequests: 'x' }).changeRequests).toEqual([]);
  });
});

describe('planning error codes of §11.10', () => {
  const invalid = (code: string, params?: Record<string, unknown>) => new ApiError('VALIDATION_FAILED', 'x', false, [{ path: 'periodId', code, params }], 400);
  it('BEYOND_HORIZON carries daysAhead; LEVEL_NOT_RESPONSIBLE; CONFLICT APPROVAL_PENDING', () => {
    expect(describeError(invalid('BEYOND_HORIZON', { daysAhead: 7, lastStartDate: '2026-12-28' }))).toEqual({ key: 'errors.planning.BEYOND_HORIZON', params: { daysAhead: 7 } });
    expect(describeError(invalid('BEYOND_HORIZON'))).toEqual({ key: 'errors.planning.BEYOND_HORIZON' });
    expect(describeError(invalid('LEVEL_NOT_RESPONSIBLE', { responsibility: 'planning' }))).toEqual({ key: 'errors.planning.LEVEL_NOT_RESPONSIBLE' });
    expect(describeError(new ApiError('CONFLICT', 'x', false, { reason: 'APPROVAL_PENDING' }, 409))).toEqual({ key: 'errors.planning.APPROVAL_PENDING' });
  });
  it('every new key exists in en / hi / mr', () => {
    for (const lng of ['en', 'hi', 'mr']) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const d = require(`../i18n/locales/${lng}.json`) as { errors: { planning: Record<string, string> }; plan: { upcoming: Record<string, string>; change: { last: Record<string, string> } } };
      for (const k of ['BEYOND_HORIZON', 'LEVEL_NOT_RESPONSIBLE', 'APPROVAL_PENDING']) expect(d.errors.planning[k]).toBeTruthy();
      expect(d.errors.planning.BEYOND_HORIZON).toContain('{{daysAhead}}');
      for (const k of ['title', 'range', 'waiting', 'noStops', 'send', 'sent', 'needsOnline']) expect(d.plan.upcoming[k]).toBeTruthy();
      for (const k of ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'note']) expect(d.plan.change.last[k]).toBeTruthy();
    }
  });
});

describe('plans pull window = policy planning.syncPullWindowDays (§11.10 P8-S4)', () => {
  it('a sane day count is used; anything else falls back to 35', () => {
    expect(plansWindow(42)).toBe(42);
    expect(plansWindow(undefined)).toBe(PLANS_WINDOW_DAYS);
    expect(plansWindow(0)).toBe(PLANS_WINDOW_DAYS);
    expect(plansWindow(3.5)).toBe(PLANS_WINDOW_DAYS);
    expect(plansWindow('35')).toBe(PLANS_WINDOW_DAYS);
    expect(plansWindow(1000)).toBe(PLANS_WINDOW_DAYS);
  });
});

describe('mock POST /mobile/plans/:id/transitions mirrors the server', () => {
  const store = new Map<string, string>();
  const kv = { getItem: async (k: string) => store.get(k) ?? null, setItem: async (k: string, v: string) => void store.set(k, v), removeItem: async (k: string) => void store.delete(k) };
  const make = (permissions: string[]) =>
    createMockPlanning({ kv, now: () => Date.parse('2026-12-21T06:00:00Z'), today: () => TODAY, user: async () => ({ id: 'u-1', name: 'Rahul', permissions }), modules: async () => ['beat_planning'], visits: async () => [] });
  const draft = wire({ id: 'w01', status: 'DRAFT', statusCategory: 'OPEN', locked: false, pendingApproval: false, version: 2 });
  beforeEach(() => store.clear());
  it('submit → SUBMITTED, waiting, version + 1; the same operation id is replayed', async () => {
    const m = make(['visit.record.create', PLAN_SUBMIT_PERMISSION]);
    const a = await m.transition('w01', { action: 'submit', version: 2 }, 'op-1', [draft]);
    expect(a.plan).toMatchObject({ status: 'SUBMITTED', pendingApproval: true, locked: true, version: 3 });
    expect(a.record.id).toBe('w01');
    const b = await m.transition('w01', { action: 'submit', version: 2 }, 'op-1', [draft]);
    expect(b.plan.version).toBe(3);
  });
  it('403 without plan.record.submit, 404 for a plan that is not mine, 409 version / not on the draft side', async () => {
    await expect(make(['visit.record.create']).transition('w01', { action: 'submit', version: 2 }, 'op-2', [draft])).rejects.toMatchObject({ code: 'FORBIDDEN', details: { permission: PLAN_SUBMIT_PERMISSION } });
    const m = make(['visit.record.create', PLAN_SUBMIT_PERMISSION]);
    await expect(m.transition('w01', { action: 'submit', version: 2 }, 'op-3', [{ ...draft, ownerUserId: 'u-9' }])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(m.transition('w01', { action: 'submit', version: 1 }, 'op-4', [draft])).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'VERSION_CONFLICT' } });
    await expect(m.transition('w01', { action: 'submit', version: 2 }, 'op-5', [{ ...draft, statusCategory: 'IN_PROGRESS' }])).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(m.transition('w01', { action: 'approve', version: 2 }, 'op-6', [draft])).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });
});

describe('plan approval period from the snapshot (§11.10 B5)', () => {
  it('plan and plan_change give owner + period; other entities, missing or bad dates give null', () => {
    expect(planApprovalPeriod('plan', { ownerName: 'Rahul', periodStart: '2027-01-11', periodEnd: '2027-01-17', periodLabel: '2027-W02' })).toEqual({ owner: 'Rahul', from: '2027-01-11', to: '2027-01-17', label: '2027-W02' });
    expect(planApprovalPeriod('plan_change', { periodStart: '2027-01-04T00:00:00Z', periodEnd: '2027-01-10' })).toEqual({ owner: null, from: '2027-01-04', to: '2027-01-10', label: null });
    expect(planApprovalPeriod('asset', { periodStart: '2027-01-04', periodEnd: '2027-01-10' })).toBeNull();
    expect(planApprovalPeriod('plan', { periodStart: 'W01', periodEnd: '2027-01-10' })).toBeNull();
    expect(planApprovalPeriod('plan', null)).toBeNull();
  });
  it('a plan change snapshot now lists its period row', () => {
    const rows = planApprovalRows('plan_change', { planKind: 'WEEK', periodStart: '2027-01-04', periodEnd: '2027-01-10' })!;
    expect(rows.find((r) => r.key === 'period')).toEqual({ key: 'period', labelKey: 'plan.approval.period', type: 'period', from: '2027-01-04', to: '2027-01-10' });
  });
});

export type { Plan };
