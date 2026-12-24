/**
 * PHASE8_CONTRACT §3 on the phone, pure parts: the `plans` record (defensive parse), the day's plan (published daily
 * plan first, else the weekly items), visit ↔ item links, source badges and history, change-request validation, my
 * targets (gap / achievement filled only when missing, formatting), issues, the missed-reason remark rule from master
 * metadata, and the authorization helpers (permission + policy, pull gate fallback).
 */
import { BADGED_SOURCES, changeable, changeRequestErrors, dayPlan, planApprovalRows, historyOf, isLiveItem, itemsByVisit, itemsWithoutVisit, onDay, parsePlan, sourceBadge, weekPlan, type Plan } from '../core/plans';
import { ACHIEVEMENT_THRESHOLDS, achievementTone, formatTargetValue, homeTargets, parseMyTargets, progressOf } from '../core/targets';
import { issueTone, newIssueErrors, parseIssueDetail, parseIssueList } from '../core/issues';
import { remarkRequired } from '../core/masterLists';
import { validate, visitMissedSchemaFor } from '../validation/schemas';
import { canPullDataset, canRequestPlanChange, canUseIssues, canViewPlans, canViewTargets, PLAN_VIEW_PERMISSIONS } from '../core/authz';
import { DATASET_MODULE, SCREEN_MODULE } from '../core/modules';
import { demoMasters, demoPlans, FIELD_EMPLOYEE_PERMISSIONS } from '../core/api/mockData';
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
  it('is defensive: unknown source → GENERATED, unknown state → UNKNOWN (not PLANNED, review L7), bad / dateless / COMMITMENT items dropped, kind case-insensitive', () => {
    const p = parsePlan({
      id: 'p', kind: 'day', periodStart: '2026-12-16T00:00:00Z', periodEnd: '2026-12-16', status: 'X', publishedAt: '2026-12-16T03:00:00Z',
      items: [
        { id: 'a', customerId: 'c', date: '2026-12-16', sequence: 2, source: 'SOMETHING_NEW', state: 'NEWER', purposeCode: 'ORDER', priorityCode: 'HIGH' },
        { id: 'b', customerId: 'c' }, // no day → dropped
        { id: 'm', itemType: 'COMMITMENT', date: '2026-12-16' }, // month commitment → not a day item
        { id: 'c', customerId: 'c2', date: '2026-12-16', sequence: 0, source: 'CARRY_FORWARD', timeFrom: '09:30:00', timeTo: 'bad',
          origin: { itemId: 'o', date: '2026-12-12', reasonCode: null, carryForwardCount: 2, moves: [{ action: 'CARRY_FORWARD', fromDate: '2026-12-12', toDate: '2026-12-16', reasonCode: 'SHOP_CLOSED', remark: 'Closed', at: 'x' }, { bad: 1 }] } },
        { id: 'act', itemType: 'ACTIVITY', customerId: null, title: 'Team meeting', date: '2026-12-16', sequence: 3 },
      ],
    })!;
    expect(p.kind).toBe('DAY');
    expect(p.periodStart).toBe('2026-12-16');
    expect(p.published).toBe(true); // from publishedAt
    expect(p.locked).toBe(false); // not sent → not locked
    expect(p.items.map((i) => i.id)).toEqual(['a', 'act', 'c']);
    expect(p.items[0]).toMatchObject({ source: 'GENERATED', state: 'UNKNOWN', itemType: 'VISIT', purpose: 'ORDER', priority: 'HIGH', planId: 'p' });
    expect(p.items[1]).toMatchObject({ itemType: 'ACTIVITY', customerId: null, title: 'Team meeting' });
    expect(p.items[2]).toMatchObject({ sequence: null, timeFrom: '09:30', timeTo: null, origin: { date: '2026-12-12', reasonCode: 'SHOP_CLOSED', remark: 'Closed', carryCount: 2 } });
    expect(p.items[2]!.origin!.moves).toHaveLength(1);
    // An unknown state stays listed on its day but is not live work: not a waiting visit, not counted.
    expect(onDay(p.items, '2026-12-16').map((i) => i.id)).toContain('a');
    expect(isLiveItem(p.items[0]!)).toBe(false);
    expect(itemsWithoutVisit(p.items, new Set()).map((i) => i.id)).toEqual(['c']);
    expect(parsePlan({ id: 'x' })).toBeNull();
    expect(parsePlan({ id: 'x', kind: 'YEAR', periodStart: '2026-01-01', periodEnd: '2026-12-31' })).toBeNull();
  });
  it('a plan takes a change request only when locked and not closed', () => {
    expect(changeable({ locked: true, lockedReason: 'APPROVED' })).toBe(true);
    expect(changeable({ locked: true, lockedReason: 'LOCK_TIME' })).toBe(true);
    expect(changeable({ locked: false, lockedReason: null })).toBe(false);
    for (const r of ['COMPLETED', 'CANCELLED', 'PERIOD_ENDED']) expect(changeable({ locked: true, lockedReason: r })).toBe(false);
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
  it('work moved away (carried forward / reassigned / rescheduled / cancelled) is not on its old day', () => {
    const moved = plans.map((p) => ({ ...p, items: p.items.map((i) => (i.id === `pi-${TODAY}-2` ? { ...i, state: 'CARRIED_FORWARD' as const } : i.id === `pi-${TODAY}-3` ? { ...i, state: 'EXECUTED' as const } : i)) }));
    expect(dayPlan(moved, TODAY)!.items.map((i) => i.id)).toEqual([`pi-${TODAY}-1`, `pi-${TODAY}-3`, `pi-${TODAY}-4`, `pi-${TODAY}-5`]);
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
    expect([...BADGED_SOURCES].sort()).toEqual(['CARRY_FORWARD', 'PENDING', 'REASSIGNED', 'RESCHEDULED']);
    expect(sourceBadge({ source: 'RESCHEDULED' })).toEqual({ key: 'plan.source.RESCHEDULED', tone: 'info' });
    // backend 1947570: the follow-up visit asked for at a completion
    expect(sourceBadge({ source: 'FOLLOW_UP' })).toEqual({ key: 'plan.source.FOLLOW_UP', tone: 'primary' });
    for (const s of ['RECURRENCE', 'TEMPLATE', 'COPY', 'DUE'] as const) expect(sourceBadge({ source: s })).toBeNull();
  });
  it('history keeps the original day, reason, person and the carry count', () => {
    expect(historyOf(day[1]!)).toMatchObject({ key: 'plan.history.carried', reasonCode: 'SHOP_CLOSED', count: 1 });
    expect(historyOf(day[2]!)).toMatchObject({ key: 'plan.history.pending' });
    expect(historyOf(day[3]!)).toMatchObject({ key: 'plan.history.reassignedFrom', person: 'Amit Deshmukh', remark: 'Absent today' });
    expect(historyOf(day[0]!)).toBeNull();
    const bare = { itemId: null, date: TODAY, userId: null, userName: null, reasonCode: null, remark: null, carryCount: 0, moves: [] };
    expect(historyOf({ source: 'REASSIGNED', origin: bare })!.key).toBe('plan.history.reassigned');
    expect(historyOf({ source: 'RESCHEDULED', origin: bare })!.key).toBe('plan.history.rescheduled');
    expect(historyOf({ source: 'CARRY_FORWARD', origin: { ...bare, date: null } })).toBeNull();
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
  it('parses MobileTargets items and keeps server numbers as sent: null gap / achievement stays null (review L9)', () => {
    const type = (code: string, unit: string) => ({ code, labels: { en: code }, unit, aggregation: 'SUM', kpiKey: null });
    const t = parseMyTargets({
      periodKind: 'MONTH', periodId: 'p', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: '2026-12', asOf: '2026-12-16T06:00:00Z',
      items: [
        { typeCode: 'SALES', type: type('SALES', 'currency'), target: 1000, planned: 900, actual: 250, gap: 750, achievementPct: 25 },
        { typeCode: 'VISIT', type: type('VISIT', 'COUNT'), target: 20, actual: 15 },
        { typeCode: 'NEW', type: type('NEW', 'WEIRD'), target: 0, actual: 3 },
        { typeCode: 'NOTARGET', type: type('X', 'COUNT'), target: null, actual: 4 }, // no target → nothing invented
        { type: type('Y', 'COUNT'), target: 5 }, // no type code → dropped
      ],
    })!;
    expect(t.items.map((r) => r.typeCode)).toEqual(['SALES', 'VISIT', 'NEW', 'NOTARGET']);
    expect(t.items[0]).toMatchObject({ unit: 'CURRENCY', typeLabels: { en: 'SALES' }, gap: 750, achievementPct: 25 });
    expect(t.items[1]).toMatchObject({ gap: null, achievementPct: null, planned: null });
    expect(t.items[2]).toMatchObject({ unit: 'COUNT', gap: null, achievementPct: null });
    expect(t.items[3]).toMatchObject({ target: null, gap: null, achievementPct: null });
    expect(t).toMatchObject({ periodLabel: '2026-12', asOf: '2026-12-16T06:00:00Z' });
    expect(parseMyTargets({ periodKind: 'YEAR' })).toBeNull();
  });
  it('tones use the thresholds shared with the web (100 / 75) and progress is clamped', () => {
    expect(ACHIEVEMENT_THRESHOLDS).toEqual({ success: 100, warning: 75 });
    expect([achievementTone(120), achievementTone(100), achievementTone(75), achievementTone(74.9), achievementTone(10), achievementTone(null)]).toEqual(['success', 'success', 'warning', 'danger', 'danger', 'neutral']);
    expect([progressOf(150), progressOf(-5), progressOf(null), progressOf(50)]).toEqual([1, 0, 0, 0.5]);
  });
  it('Home targets: per type rows of the current period; a copy of an ended period is stale, never current (review M10)', () => {
    const data = parseMyTargets({ periodKind: 'MONTH', periodId: 'p', periodStart: '2026-11-01', periodEnd: '2026-11-30', periodLabel: '2026-11', asOf: null,
      items: [{ typeCode: 'SALES', target: 10, actual: 5, achievementPct: 50 }, { typeCode: 'VISIT', target: 10, actual: 10, achievementPct: 100 }] })!;
    expect(homeTargets(null, '2026-12-01')).toEqual({ state: 'none' });
    expect(homeTargets({ data, fetchedAt: 1 }, '2026-12-01')).toEqual({ state: 'stale', periodEnd: '2026-11-30' });
    const cur = homeTargets({ data, fetchedAt: 1 }, '2026-11-30');
    expect(cur.state).toBe('current');
    expect(cur.state === 'current' && cur.rows.map((r) => [r.typeCode, r.achievementPct])).toEqual([['SALES', 50], ['VISIT', 100]]);
  });
  it('formats in the unit (currency of the organization, %)', () => {
    expect(formatTargetValue(150000, 'CURRENCY', 'en-IN', 'INR')).toMatch(/1,50,000/);
    expect(formatTargetValue(87.25, 'PERCENT', 'en-IN', 'INR')).toBe('87.3%');
    expect(formatTargetValue(12, 'COUNT', 'en-IN', null)).toBe('12');
    expect(formatTargetValue(null, 'COUNT', 'en-IN', null)).toBe('—');
  });
});

describe('issues', () => {
  it('parses lists (paged array data) and details defensively', () => {
    expect(parseIssueList([{ id: 'a', title: 'Stock', status: 'OPEN', commentCount: 2 }, { nope: 1 }])).toHaveLength(1);
    expect(parseIssueList([{ id: 'b' }])[0]).toMatchObject({ id: 'b', commentCount: 0, owner: null, overdue: false, version: 0 });
    expect(parseIssueList({ items: [{ id: 'b' }] })).toEqual([]);
    const d = parseIssueDetail({
      id: 'c', comments: [{ id: 'x', kind: 'COMMENT', body: 'hi', author: { id: 'u-2', name: 'S' } }, { id: 'y', kind: 'NEWKIND', author: null, body: '' }, { bad: true }],
      actions: [{ action: 'close', to: 'CLOSED', labels: { en: 'Close' }, reasonRequired: false }, { to: 'X' }],
    });
    expect(d.comments.map((c) => c.kind)).toEqual(['COMMENT', 'COMMENT']);
    expect(d.actions.map((a) => a.action)).toEqual(['close']);
  });
  it('validates the new-issue form and colours statuses by category', () => {
    expect(newIssueErrors({ title: ' ', description: '' })).toEqual({ title: 'validation.required' });
    expect(newIssueErrors({ title: 'x'.repeat(121), description: 'y'.repeat(2001) })).toEqual({ title: 'validation.tooLong', description: 'validation.tooLong' });
    expect([issueTone('OPEN'), issueTone('IN_PROGRESS'), issueTone('DONE'), issueTone(null)]).toEqual(['info', 'warning', 'success', 'neutral']);
  });
});

describe('missed visit remark rule = master metadata (zero hard-coding)', () => {
  it('reads the seed metadata key remarkRequired (§11.0); requiresRemark is not used', () => {
    expect(remarkRequired({ metadata: { remarkRequired: true } })).toBe(true);
    expect(remarkRequired({ metadata: { requiresRemark: true } })).toBe(false);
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

describe('plan approvals (core objects, §11.0)', () => {
  it('plan and plan_change snapshots read as rows; other entities → null', () => {
    expect(planApprovalRows('plan', { kind: 'WEEK', periodStart: '2026-12-14', periodEnd: '2026-12-20', ownerUserId: 'u-1', nodeId: null })).toEqual([
      { key: 'kind', labelKey: 'plan.approval.kind', type: 'kind', value: 'WEEK' },
      { key: 'period', labelKey: 'plan.approval.period', type: 'period', from: '2026-12-14', to: '2026-12-20' },
    ]);
    expect(planApprovalRows('plan_change', { planId: 'p', planKind: 'DAY', added: 1, removed: 2, updated: 0, reason: 'Road closed' })!.map((r) => r.key)).toEqual(['planKind', 'added', 'removed', 'updated', 'reason']);
    expect(planApprovalRows('asset', {})).toBeNull();
  });
});

describe('authorization and modules', () => {
  // The seeded field role (no planning keys): the mobile gates open with visit.record.create (§11.0).
  const field = { permissions: [...FIELD_EMPLOYEE_PERMISSIONS], authzVersion: 1 };
  it('field user: plans, targets, issues by gate; plan change by gate AND policy planning.fieldCanProposeChanges', () => {
    expect(FIELD_EMPLOYEE_PERMISSIONS.some((k) => k.startsWith('plan.') || k.startsWith('target.') || k.startsWith('issue.'))).toBe(false);
    expect(canViewPlans(field)).toBe(true);
    expect(canViewTargets(field)).toBe(true);
    expect(canUseIssues(field)).toBe(true);
    expect(canRequestPlanChange(field)).toBe(true);
    expect(canRequestPlanChange({ ...field, policy: { planning: { fieldCanProposeChanges: false } } } as never)).toBe(false);
    expect(canRequestPlanChange({ ...field, permissions: [] })).toBe(false);
    expect(canViewPlans({ permissions: [], authzVersion: 1 })).toBe(false);
  });
  it('the plans pull is gated by the seed gate mobile.plans and belongs to beat_planning', () => {
    expect(canPullDataset({ permissions: [...PLAN_VIEW_PERMISSIONS], authzVersion: 1 }, 'plans')).toBe(true);
    expect(canPullDataset({ permissions: ['visit.record.view'], authzVersion: 1 }, 'plans')).toBe(false);
    expect(DATASET_MODULE.plans).toBe('beat_planning');
    expect(SCREEN_MODULE.targets).toBe('targets');
    expect(SCREEN_MODULE.issues).toBe('beat_planning');
    expect(SCREEN_MODULE['plan-change']).toBe('beat_planning');
  });
});
