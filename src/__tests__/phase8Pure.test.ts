/**
 * PHASE8_CONTRACT §3 on the phone, pure parts: the `plans` record (defensive parse), the day's plan (published daily
 * plan first, else the weekly items), visit ↔ item links, source badges and history, change-request validation, my
 * targets (gap / achievement filled only when missing, formatting), issues, the missed-reason remark rule from master
 * metadata, and the authorization helpers (permission + policy, pull gate fallback).
 */
import { BADGED_SOURCES, changeRequestErrors, dayPlan, historyOf, itemsByVisit, itemsWithoutVisit, parsePlan, sourceBadge, weekPlan, type Plan } from '../core/plans';
import { achievementTone, formatTargetValue, overallAchievement, parseMyTargets, progressOf } from '../core/targets';
import { issueTone, newIssueErrors, parseIssueDetail, parseIssueList } from '../core/issues';
import { remarkRequired } from '../core/masterLists';
import { validate, visitMissedSchemaFor } from '../validation/schemas';
import { canPullDataset, canRequestPlanChange, canViewPlans, canViewTargets, PLAN_VIEW_PERMISSIONS } from '../core/authz';
import { DATASET_MODULE, SCREEN_MODULE } from '../core/modules';
import { demoMasters, demoPlans, FIELD_EMPLOYEE_PERMISSIONS, withPhase8Interim } from '../core/api/mockData';
import { weekOf } from '../core/calendar';

const TODAY = '2026-12-16';
const WEEK = weekOf(TODAY, 'MON');
const plans = demoPlans(TODAY, WEEK).map((p) => parsePlan(p)!) as Plan[];

describe('plans record (PHASE8 §3)', () => {
  it('parses every demo plan with its items, in day + sequence order', () => {
    expect(plans.map((p) => p.kind)).toEqual(['WEEK', 'DAY']);
    const day = plans[1]!;
    expect(day.items.map((i) => i.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(day.published).toBe(true);
    expect(day.locked).toBe(true);
    const w = plans[0]!.items;
    expect(w.every((x, i) => i === 0 || w[i - 1]!.date <= x.date)).toBe(true);
  });
  it('is defensive: unknown source → GENERATED, bad items dropped, aliases read, kind case-insensitive', () => {
    const p = parsePlan({
      id: 'p', kind: 'day', periodStart: '2026-12-16T00:00:00Z', periodEnd: '2026-12-16', status: 'X', publishedAt: '2026-12-16T03:00:00Z',
      items: [
        { id: 'a', customerId: 'c', date: '2026-12-16', sequence: 2, source: 'SOMETHING_NEW', purpose: 'ORDER', priority: 'HIGH' },
        { id: 'b', date: '2026-12-16' }, // no customer → dropped
        { id: 'c', customerId: 'c2', date: '2026-12-16', sequence: 0, source: 'CARRY_FORWARD', origin: { date: '2026-12-12', reason: 'SHOP_CLOSED' }, timeFrom: '09:30:00', timeTo: 'bad' },
      ],
    })!;
    expect(p.kind).toBe('DAY');
    expect(p.periodStart).toBe('2026-12-16');
    expect(p.published).toBe(true); // from publishedAt
    expect(p.items.map((i) => i.id)).toEqual(['a', 'c']);
    expect(p.items[0]).toMatchObject({ source: 'GENERATED', purpose: 'ORDER', priority: 'HIGH', planId: 'p' });
    expect(p.items[1]).toMatchObject({ sequence: null, timeFrom: '09:30', timeTo: null, origin: { date: '2026-12-12', reasonCode: 'SHOP_CLOSED', carryCount: 1 } });
    expect(parsePlan({ id: 'x' })).toBeNull();
    expect(parsePlan({ id: 'x', kind: 'YEAR', periodStart: '2026-01-01', periodEnd: '2026-12-31' })).toBeNull();
  });
});

describe('day / week plan', () => {
  it('today = the published daily plan; other days = the weekly items (not published)', () => {
    const today = dayPlan(plans, TODAY)!;
    expect(today).toMatchObject({ kind: 'DAY', published: true });
    expect(today.items).toHaveLength(5);
    const other = WEEK.find((d) => d !== TODAY)!;
    expect(dayPlan(plans, other)).toMatchObject({ kind: 'WEEK', published: false });
    expect(dayPlan(plans, '2027-03-01')).toBeNull();
  });
  it('an unpublished daily plan does not replace the weekly items', () => {
    const unpublished = plans.map((p) => (p.kind === 'DAY' ? { ...p, published: false } : p));
    expect(dayPlan(unpublished, TODAY)).toMatchObject({ kind: 'WEEK', published: false });
  });
  it('week = every day, empty days included', () => {
    const w = weekPlan(plans, WEEK);
    expect(w.map((d) => d.date)).toEqual(WEEK);
    expect(weekPlan([], WEEK).every((d) => d.plan === null)).toBe(true);
  });
  it('links visits to their plan items (daily plan first) and finds items whose visit is not on the phone', () => {
    const map = itemsByVisit(plans);
    expect(map.get(`v-${TODAY}-2`)).toMatchObject({ source: 'CARRY_FORWARD', planId: `pl-day-${TODAY}` });
    const items = dayPlan(plans, TODAY)!.items;
    expect(itemsWithoutVisit(items, new Set([`v-${TODAY}-1`, `v-${TODAY}-2`]))).toHaveLength(3);
  });
});

describe('source badges and history', () => {
  const day = dayPlan(plans, TODAY)!.items;
  it('only items with an earlier life get a badge', () => {
    expect(day.map((i) => sourceBadge(i)?.key ?? null)).toEqual([null, 'plan.source.CARRY_FORWARD', 'plan.source.PENDING', 'plan.source.REASSIGNED', null]);
    expect([...BADGED_SOURCES].sort()).toEqual(['CARRY_FORWARD', 'PENDING', 'REASSIGNED']);
  });
  it('history keeps the original day, reason, person and the carry count', () => {
    expect(historyOf(day[1]!)).toMatchObject({ key: 'plan.history.carried', reasonCode: 'SHOP_CLOSED', count: 1 });
    expect(historyOf(day[2]!)).toMatchObject({ key: 'plan.history.pending' });
    expect(historyOf(day[3]!)).toMatchObject({ key: 'plan.history.reassignedFrom', person: 'Amit Deshmukh', remark: 'Absent today' });
    expect(historyOf(day[0]!)).toBeNull();
    expect(historyOf({ source: 'REASSIGNED', origin: { date: TODAY, userId: null, userName: null, reasonCode: null, reasonLabels: null, remark: null, carryCount: 1 } })!.key).toBe('plan.history.reassigned');
    // A carry-forward without an origin has nothing to show (never an invented history).
    expect(historyOf({ source: 'CARRY_FORWARD', origin: null })).toBeNull();
  });
});

describe('plan change request validation', () => {
  const week = plans[0]!;
  it('needs a reason and at least one change, days inside the plan and not in the past', () => {
    expect(changeRequestErrors({ reason: '', changes: [] }, week, TODAY)).toEqual({ reason: 'validation.required', changes: 'plan.change.noChanges' });
    expect(changeRequestErrors({ reason: 'x'.repeat(501), changes: [{ action: 'REMOVE', itemId: 'i' }] }, week, TODAY)).toEqual({ reason: 'validation.tooLong' });
    expect(changeRequestErrors({ reason: 'Road closed', changes: [{ action: 'RESCHEDULE', itemId: 'i', date: '2026-12-01' }] }, week, TODAY)).toEqual({ changes: 'plan.change.pastDate' });
    expect(changeRequestErrors({ reason: 'Road closed', changes: [{ action: 'ADD', customerId: 'c', date: '2027-01-30' }] }, week, TODAY)).toEqual({ changes: 'plan.change.outsidePlan' });
    expect(changeRequestErrors({ reason: 'Road closed', changes: [{ action: 'ADD', customerId: 'c', date: WEEK[6]! }] }, week, TODAY)).toEqual({});
  });
});

describe('my targets (PHASE8 §4)', () => {
  it('parses rows, keeps server numbers and fills gap / achievement only when missing', () => {
    const t = parseMyTargets({
      periodKind: 'MONTH', periodStart: '2026-12-01', periodEnd: '2026-12-31', computedAt: null,
      rows: [
        { typeCode: 'SALES', unit: 'currency', target: 1000, planned: 900, actual: 250, gap: 750, achievementPct: 25 },
        { type: 'VISIT', unit: 'COUNT', target: 20, actual: 15 },
        { typeCode: 'NEW', unit: 'WEIRD', target: 0, actual: 3 },
        { typeCode: 'NOTARGET', unit: 'COUNT' }, // no target → dropped (never invented)
        { unit: 'COUNT', target: 5 }, // no type → dropped
      ],
    })!;
    expect(t.rows.map((r) => r.typeCode)).toEqual(['SALES', 'VISIT', 'NEW']);
    expect(t.rows[0]).toMatchObject({ unit: 'CURRENCY', gap: 750, achievementPct: 25 });
    expect(t.rows[1]).toMatchObject({ gap: 5, achievementPct: 75, planned: null });
    expect(t.rows[2]).toMatchObject({ unit: 'COUNT', gap: 0, achievementPct: null });
    expect(parseMyTargets({ periodKind: 'YEAR' })).toBeNull();
  });
  it('tones, progress and the overall headline', () => {
    expect([achievementTone(120), achievementTone(75), achievementTone(10), achievementTone(null)]).toEqual(['success', 'warning', 'danger', 'neutral']);
    expect([progressOf(150), progressOf(-5), progressOf(null), progressOf(50)]).toEqual([1, 0, 0, 0.5]);
    expect(overallAchievement([{ achievementPct: 50 }, { achievementPct: null }, { achievementPct: 100 }])).toBe(75);
    expect(overallAchievement([])).toBeNull();
  });
  it('formats in the unit (currency of the organization, %)', () => {
    expect(formatTargetValue(150000, 'CURRENCY', 'en-IN', 'INR')).toMatch(/1,50,000/);
    expect(formatTargetValue(87.25, 'PERCENT', 'en-IN', 'INR')).toBe('87.3%');
    expect(formatTargetValue(12, 'COUNT', 'en-IN', null)).toBe('12');
    expect(formatTargetValue(null, 'COUNT', 'en-IN', null)).toBe('—');
  });
});

describe('issues', () => {
  it('parses lists (array or { items }) and details defensively', () => {
    expect(parseIssueList([{ id: 'a', title: 'Stock', status: 'OPEN', commentCount: 2 }, { nope: 1 }])).toHaveLength(1);
    expect(parseIssueList({ items: [{ id: 'b' }] })[0]).toMatchObject({ id: 'b', status: 'OPEN', commentCount: 0, owner: null });
    expect(parseIssueDetail({ id: 'c', comments: [{ id: 'x', body: 'hi', author: { id: 'u-2', name: 'S' } }, { bad: true }] }).comments).toHaveLength(1);
  });
  it('validates the new-issue form and colours statuses by category', () => {
    expect(newIssueErrors({ title: ' ', description: '' })).toEqual({ title: 'validation.required' });
    expect(newIssueErrors({ title: 'x'.repeat(121), description: 'y'.repeat(2001) })).toEqual({ title: 'validation.tooLong', description: 'validation.tooLong' });
    expect([issueTone('OPEN'), issueTone('IN_PROGRESS'), issueTone('DONE'), issueTone(null)]).toEqual(['info', 'warning', 'success', 'neutral']);
  });
});

describe('missed visit remark rule = master metadata (zero hard-coding)', () => {
  it('reads requiresRemark and the seed spelling remarkRequired', () => {
    expect(remarkRequired({ metadata: { requiresRemark: true } })).toBe(true);
    expect(remarkRequired({ metadata: { remarkRequired: true } })).toBe(true);
    expect(remarkRequired({ metadata: { remarkRequired: 'yes' } })).toBe(false);
    expect(remarkRequired({ metadata: null })).toBe(false);
    expect(remarkRequired(undefined)).toBe(false);
    const other = demoMasters.find((m) => m.listKey === 'missed_reason' && m.code === 'OTHER');
    expect(remarkRequired(other)).toBe(true);
  });
  it('the schema asks for a remark only when the chosen reason needs one (any code)', () => {
    const needs = (code: string) => code === 'ROAD_BLOCKED';
    const schema = visitMissedSchemaFor(needs);
    expect(validate(schema, { reason: 'ROAD_BLOCKED', notes: '' })).toMatchObject({ ok: false, errors: { notes: { key: 'validation.remarkRequired' } } });
    expect(validate(schema, { reason: 'ROAD_BLOCKED', notes: 'Flooded' }).ok).toBe(true);
    expect(validate(schema, { reason: 'OTHER', notes: '' }).ok).toBe(true); // OTHER is not special without metadata
    expect(validate(schema, { reason: '', notes: '' })).toMatchObject({ ok: false, errors: { reason: { key: 'validation.required' } } });
  });
});

describe('authorization and modules', () => {
  const field = { permissions: withPhase8Interim('FIELD_EMPLOYEE', FIELD_EMPLOYEE_PERMISSIONS), authzVersion: 1 };
  it('field user: plans, targets; plan change by permission AND policy', () => {
    expect(canViewPlans(field)).toBe(true);
    expect(canViewTargets(field)).toBe(true);
    expect(canRequestPlanChange(field)).toBe(true);
    expect(canRequestPlanChange({ ...field, policy: { planning: { fieldChangeRequestAllowed: false } } } as never)).toBe(false);
    expect(canRequestPlanChange({ ...field, permissions: [] })).toBe(false);
    expect(canViewPlans({ permissions: [], authzVersion: 1 })).toBe(false);
  });
  it('the plans pull is gated (seed gate, else plan.record.view) and belongs to beat_planning', () => {
    expect(canPullDataset({ permissions: [...PLAN_VIEW_PERMISSIONS], authzVersion: 1 }, 'plans')).toBe(true);
    expect(canPullDataset({ permissions: ['visit.record.view'], authzVersion: 1 }, 'plans')).toBe(false);
    expect(DATASET_MODULE.plans).toBe('beat_planning');
    expect(SCREEN_MODULE.targets).toBe('targets');
    expect(SCREEN_MODULE.issues).toBe('beat_planning');
    expect(SCREEN_MODULE['plan-change']).toBe('beat_planning');
  });
});
