/**
 * PHASE10 §11.9.1 — a daily plan I make for myself (gate `mobile.plan.own`): what may be done with it, the bodies of
 * `POST /mobile/plans/day` and `/edit`, and the refusals in plain words. Online only; the typed plan is a local draft.
 */
import { validationIssues, type ErrorText } from './api/errorText';
import { ApiError, detailString } from './api/types';
import { isCode } from './codes';
import type { PullChange } from './sync/types';
import { isLiveItem, type Plan, type PlanItemInputWire, type PlanItemPatchWire } from './plans';

export const DAY_PLAN_MAX_ITEMS = 100;
export const DAY_PLAN_NOTES_MAX = 2000;
export const DAY_PLAN_TITLE_MAX = 200;
export const DAY_PLAN_REASON_MAX = 500;

/** `MobileDayPlanCreateRequest`. */
export type DayPlanCreateBody = { date: string; items: PlanItemInputWire[]; notes?: string; submit: boolean };
/** `PlanEditRequest`: `reason` is required by the server; `add:<n>` in a sequence names the n-th added item. */
export type PlanEditBody = {
  version: number; reason: string; add: PlanItemInputWire[]; update: { id: string; patch: PlanItemPatchWire }[]; remove: string[];
  sequences: { date: string; itemIds: string[] }[];
};

/** One line of the plan being written. `id` = the server's item (null = added on this phone). */
export type DayPlanLine = { key: string; id: string | null; itemType: 'VISIT' | 'ACTIVITY'; customerId: string | null; name: string; purpose: string | null; priority: string | null };

type OwnPlanFields = Pick<Plan, 'kind' | 'ownPlan' | 'statusCategory' | 'locked' | 'lockedReason' | 'pendingApproval' | 'periodEnd' | 'published' | 'actions' | 'cancelReason'>;
/** Locked by the clock, not by sending: a draft and a sent plan look alike then, and neither can be sent again. */
const TIME_LOCKS: readonly (string | null)[] = ['LOCK_TIME', 'PERIOD_ENDED'];
export const DAY_PASSED = 'DAY_PASSED';
/** Reason codes of the system when it cancels an own plan (§11.9.7); any other reason is what a person wrote. */
export const SYSTEM_CANCEL_REASONS: readonly string[] = ['WEEK_PLAN_COVERS', 'NON_WORKING_DAY', 'NO_VALID_ITEMS', DAY_PASSED];
/** State the seeded plan workflow gives a refused plan; any other state gets the neutral text. */
const REJECTED = 'REJECTED';

/** Why a plan is gone, in plain words. */
export function cancelText(reason: string | null, status: string | null = null): ErrorText {
  if (reason === DAY_PASSED) return { key: 'fieldScreens.plan.dayPassed' };
  if (reason && SYSTEM_CANCEL_REASONS.includes(reason)) return { key: `fieldScreens.plan.cancelled.${reason}` };
  const key = `fieldScreens.plan.cancelled.${status === REJECTED ? 'rejected' : 'other'}`;
  // A code this build does not know is not a reason a person can read (P10-I18N1).
  return reason?.trim() && !isCode(reason.trim()) ? { key: `${key}Because`, params: { reason: reason.trim() } } : { key };
}

/** Its day ended before it was approved: the server cancels it (every 30 min), the phone says so at once. */
export function ownPlanPassed(p: OwnPlanFields, today: string): boolean {
  if (!p.ownPlan || p.kind !== 'DAY') return false;
  return p.cancelReason === DAY_PASSED || (p.periodEnd < today && !p.published && (p.statusCategory === 'OPEN' || p.statusCategory === 'IN_PROGRESS'));
}

export type OwnPlanSteps = { edit: boolean; send: boolean; withdraw: boolean };
/**
 * What I may do with my plan. `answered` = `p` is the server's answer to me: its `actions` decide. A copy from the sync
 * pull (always `actions: []`) or an older server without them falls back to the state; the server still decides itself.
 */
export function ownPlanSteps(p: OwnPlanFields, today: string, answered: boolean): OwnPlanSteps {
  if (!p.ownPlan || p.kind !== 'DAY' || p.periodEnd < today) return { edit: false, send: false, withdraw: false };
  const draft = p.statusCategory === 'OPEN' && !p.locked && !p.pendingApproval;
  if (answered && p.actions) return { edit: draft, send: draft && p.actions.includes('submit'), withdraw: p.actions.includes('withdraw') };
  return { edit: draft, send: draft, withdraw: p.statusCategory === 'OPEN' && (p.pendingApproval || (p.locked && !TIME_LOCKS.includes(p.lockedReason))) };
}

/**
 * Review 2 #20: never editable again — nothing to edit now and no withdraw that could make it editable (closed, not my
 * open day plan, its day over, or locked by the clock).
 */
export function ownPlanClosedForGood(p: OwnPlanFields, today: string): boolean {
  const s = ownPlanSteps(p, today, false);
  return !s.edit && !s.withdraw;
}

/**
 * A plan leaves the phone as a tombstone. For an own daily plan and for my weekly plan this note stays (entity of `field_records`, wiped with
 * the session), so it does not vanish without a word: with the server's `cancellation` (§11.9.7), or — from a server
 * without it — only the day and when it went.
 */
export const DROPPED_OWN_PLAN = 'own_plan_dropped';
export const DROPPED_KEEP_DAYS = 7;
/** `date` … `end` = the plan's period (one day for a daily plan). */
export type DroppedPlan = { id: string; kind: 'DAY' | 'WEEK'; date: string; end: string; reason: string | null; status: string | null; weekPlanId: string | null };

/**
 * The note for a tombstone, null = none. `was` = the plan the phone had. The system cancels only own daily plans; a
 * weekly plan is noted when this phone showed it and the server says why it went.
 */
export function dropNote(was: Plan | null, c: PullChange['cancellation'], at: number): Record<string, unknown> | null {
  const own = !!was?.ownPlan && was.kind === 'DAY';
  if (c?.kind === 'WEEK') return was?.kind === 'WEEK' ? { kind: 'WEEK', date: c.date, end: was.periodEnd, at, status: c.status, reason: c.reason, weekPlanId: null } : null;
  if (c) return c.kind === 'DAY' && (own || (!!c.reason && SYSTEM_CANCEL_REASONS.includes(c.reason))) ? { date: c.date, at, status: c.status, reason: c.reason, weekPlanId: c.weekPlanId } : null;
  return own && !was.published ? { date: was.periodEnd, at } : null;
}

const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
/** Notes to show. Without the server's reason only a plan whose day was over when it went is explained (day passed). */
export function droppedNotes(rows: readonly { id: string; record: Record<string, unknown> }[], since: string, dayOf: (at: number) => string): DroppedPlan[] {
  return rows.flatMap(({ id, record: r }) => {
    if (typeof r.date !== 'string' || typeof r.at !== 'number') return [];
    const base = { id, kind: r.kind === 'WEEK' ? ('WEEK' as const) : ('DAY' as const), date: r.date, end: text(r.end) ?? r.date };
    if (base.end < since) return [];
    if (text(r.status)) return [{ ...base, reason: text(r.reason), status: text(r.status), weekPlanId: text(r.weekPlanId) }];
    return r.date < dayOf(r.at) ? [{ ...base, reason: DAY_PASSED, status: null, weekPlanId: null }] : [];
  });
}

/** Weekly plans that went and have no successor: a new weekly plan for those days makes the note pointless. */
export function droppedWeeks(notes: readonly DroppedPlan[], plans: readonly Plan[]): DroppedPlan[] {
  return notes.filter((n) => n.kind === 'WEEK' && !plans.some((p) => p.kind === 'WEEK' && p.id !== n.id && p.statusCategory !== 'CANCELLED' && p.periodStart <= n.end && p.periodEnd >= n.date));
}

/** An own plan still on the phone (or in the server's answer) that is over: cancelled, or its day passed. */
export function droppedOf(p: Plan, today: string): DroppedPlan | null {
  if (!p.ownPlan || p.kind !== 'DAY') return null;
  const base = { id: p.id, kind: 'DAY' as const, date: p.periodStart, end: p.periodEnd, status: p.status, weekPlanId: null };
  if (p.statusCategory === 'CANCELLED') return { ...base, reason: p.cancelReason };
  return ownPlanPassed(p, today) ? { ...base, reason: DAY_PASSED } : null;
}

/** My own daily plans from `today` on, soonest first. */
export function ownDayPlans(plans: readonly Plan[], today: string): Plan[] {
  return plans.filter((p) => p.ownPlan && p.kind === 'DAY' && p.periodEnd >= today && !droppedOf(p, today)).sort((a, b) => (a.periodStart < b.periodStart ? -1 : a.periodStart > b.periodStart ? 1 : a.id.localeCompare(b.id)));
}

export function linesOf(p: Pick<Plan, 'items'>): DayPlanLine[] {
  return p.items.filter(isLiveItem).map((i) => ({
    key: i.id, id: i.id, itemType: i.itemType === 'ACTIVITY' ? 'ACTIVITY' : 'VISIT', customerId: i.customerId, name: i.customerName ?? i.title ?? '', purpose: i.purpose, priority: i.priority,
  }));
}

const inputOf = (l: DayPlanLine): PlanItemInputWire => ({
  itemType: l.itemType,
  ...(l.itemType === 'VISIT' ? { customerId: l.customerId } : { title: l.name.trim() }),
  ...(l.purpose ? { purposeCode: l.purpose } : {}),
  ...(l.priority ? { priorityCode: l.priority } : {}),
});

export function createDayPlanBody(date: string, lines: readonly DayPlanLine[], notes: string, submit: boolean): DayPlanCreateBody {
  return { date, items: lines.map(inputOf), ...(notes.trim() ? { notes: notes.trim() } : {}), submit };
}

/** The difference between the plan the edit started from and the lines now; null = nothing changed. */
export function editDayPlanBody(base: Pick<Plan, 'version' | 'periodStart' | 'items'>, lines: readonly DayPlanLine[], reason: string): PlanEditBody | null {
  const before = linesOf(base);
  const now = new Map(lines.filter((l) => l.id).map((l) => [l.id!, l]));
  const added = lines.filter((l) => !l.id);
  const update = before.flatMap((b) => {
    const n = now.get(b.id!);
    const patch: PlanItemPatchWire = {};
    if (n && n.purpose !== b.purpose) patch.purposeCode = n.purpose;
    if (n && n.priority !== b.priority) patch.priorityCode = n.priority;
    return Object.keys(patch).length ? [{ id: b.id!, patch }] : [];
  });
  const remove = before.filter((b) => !now.has(b.id!)).map((b) => b.id!);
  // Only visits have an order; the server appends new ones at the end by itself.
  const order = lines.filter((l) => l.itemType === 'VISIT').map((l) => l.id ?? `add:${added.indexOf(l)}`);
  const natural = [
    ...before.filter((b) => b.itemType === 'VISIT' && now.has(b.id!)).map((b) => b.id!),
    ...added.flatMap((l, n) => (l.itemType === 'VISIT' ? [`add:${n}`] : [])),
  ];
  const sequences = order.length && order.join() !== natural.join() ? [{ date: base.periodStart, itemIds: order }] : [];
  if (!added.length && !update.length && !remove.length && !sequences.length) return null;
  return { version: base.version ?? 0, reason, add: added.map(inputOf), update, remove, sequences };
}

/** Why the server will refuse this day, as far as the phone knows (it still decides itself). */
export function knownDayConflict(plans: readonly Plan[], date: string): ApiError | null {
  const live = plans.filter((p) => p.statusCategory !== 'CANCELLED' && p.periodStart <= date && date <= p.periodEnd);
  const week = live.find((p) => p.kind === 'WEEK');
  if (week) return new ApiError('CONFLICT', '', false, { reason: 'WEEK_PLAN_COVERS', weekPlanId: week.id });
  const day = live.find((p) => p.kind === 'DAY');
  return day ? new ApiError('DUPLICATE', '', false, { reason: 'PLAN_EXISTS', existingId: day.id }) : null;
}

const NON_WORKING = ['LEAVE', 'ABSENCE', 'HOLIDAY', 'WEEKLY_OFF', 'NOT_WORKING_DAY'];
export type OwnPlanRefusal = { text: ErrorText; existingId?: string; weekPlan?: boolean; stale?: boolean; /** by line key: what is wrong with that stop */ lines?: Record<string, ErrorText> };

/** Refusals of own-plan calls with their own text; null = the app's general error text. `sent` = the lines of the body. */
export function ownPlanRefusal(e: unknown, sent: { items: readonly DayPlanLine[]; add: readonly DayPlanLine[] } = { items: [], add: [] }): OwnPlanRefusal | null {
  if (!(e instanceof ApiError)) return null;
  const k = (key: string, params?: Record<string, unknown>): ErrorText => ({ key: `fieldScreens.plan.refused.${key}`, ...(params ? { params } : {}) });
  switch (detailString(e, 'reason')) {
    case 'WEEK_PLAN_COVERS':
      return { text: k('WEEK_PLAN_COVERS'), weekPlan: true };
    case 'PLAN_EXISTS': {
      const existingId = detailString(e, 'existingId');
      return { text: k('PLAN_EXISTS'), ...(existingId ? { existingId } : {}) };
    }
    case 'PLAN_LOCKED': {
      const time = detailString(e, 'lockTime');
      if (detailString(e, 'lockedReason') !== 'LOCK_TIME') return { text: k('PLAN_LOCKED') };
      return { text: time ? k('LOCK_TIME_at', { time }) : k('LOCK_TIME') };
    }
    case 'APPROVAL_REQUIRED':
      return { text: k('APPROVAL_REQUIRED') };
    case 'NO_APPROVER':
      return { text: k('NO_APPROVER') };
    case 'PERIOD_CLOSED':
      return { text: k('PERIOD_CLOSED') };
    case 'VERSION_CONFLICT':
      return { text: k('VERSION_CONFLICT'), stale: true };
  }
  if (e.code !== 'VALIDATION_FAILED') return null;
  const lines: Record<string, ErrorText> = {};
  for (const i of validationIssues(e)) {
    if (i.code === 'NON_WORKING_DAY') {
      const reason = String(i.params?.reason ?? '');
      return { text: k(`NON_WORKING_${NON_WORKING.includes(reason) ? reason : 'NOT_WORKING_DAY'}`) };
    }
    if (i.code === 'PAST_PERIOD') return { text: k('PAST_PERIOD') };
    // Create / edit name the place in the body; submit names the item's id (§11.9.7).
    const m = /^(items|add)\.([^.]+)\.customerId$/.exec(i.path);
    const list = m ? sent[m[1] as 'items' | 'add'] : [];
    const line = m ? (list.find((l) => l.id === m[2]) ?? list[Number(m[2])]) : undefined;
    if (line && (i.code === 'NOT_FOUND' || i.code === 'INACTIVE')) lines[line.key] ??= k(`CUSTOMER_${i.code}`, { name: line.name });
  }
  const [first] = Object.values(lines);
  return first ? { text: first, lines } : null;
}
