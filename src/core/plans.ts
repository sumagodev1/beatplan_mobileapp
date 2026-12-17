/**
 * My plans on the phone (PHASE8_CONTRACT §2/§3): pulled dataset `plans` (entity `plan`, module beat_planning),
 * read-only. The server sends my weekly and daily plans with their items (delta + tombstones); planned visits keep
 * flowing through the `visits` dataset and an item links to its visit by `visitId` once the daily plan is published.
 *
 * Every item says where it came from (`source`): generated from beats / frequency, added by hand, carried forward from
 * an earlier day, still pending from an earlier day, or reassigned from a teammate — with the original day, person and
 * reason (`origin`), so the phone can show "carried from Tue 12 Dec · Shop closed". Reason labels come from the
 * `missed_reason` master (offline) when the record only carries the code.
 *
 * Wire shapes are parsed defensively (zod `.catch` defaults): a newer server never breaks the list. Pure (unit-tested).
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';

/** Where a plan item came from (PHASE8 §2 `plan_items.source`). */
export const PLAN_ITEM_SOURCES = ['GENERATED', 'MANUAL', 'CARRY_FORWARD', 'PENDING', 'REASSIGNED'] as const;
export type PlanItemSource = (typeof PLAN_ITEM_SOURCES)[number];
/** Sources that get a badge and a history line (the item has an earlier life). */
export const BADGED_SOURCES: ReadonlySet<string> = new Set<PlanItemSource>(['CARRY_FORWARD', 'PENDING', 'REASSIGNED']);

export const PLAN_KINDS = ['MONTH', 'WEEK', 'DAY'] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

// ── Wire shapes (src/__tests__/contractDrift.test.ts compares them with docs/openapi.json once the backend ships them) ──
/** The original life of an item that was carried forward / left pending / reassigned. */
export type PlanItemOriginWire = {
  /** Original planned day (YYYY-MM-DD). */
  date: string;
  /** Original employee (reassigned items). */
  userId: string | null;
  userName: string | null;
  /** master `missed_reason` (or the exception reason) code; labels when the server resolves them. */
  reasonCode: string | null;
  reasonLabels: Labels | null;
  remark: string | null;
  /** How many times this work was carried forward so far (1 = first time). */
  carryCount: number;
};
export type PlanItemWire = {
  id: string;
  planId: string;
  customerId: string;
  customerName: string | null;
  beatId: string | null;
  date: string;
  sequence: number;
  timeFrom: string | null;
  timeTo: string | null;
  /** master visit_purpose */ purposeCode: string | null;
  /** master priority */ priorityCode: string | null;
  expectedOutcome: string | null;
  source: PlanItemSource;
  originItemId: string | null;
  origin: PlanItemOriginWire | null;
  visitId: string | null;
  version: number;
};
export type PlanRecordWire = {
  id: string;
  kind: PlanKind;
  periodId: string | null;
  periodStart: string;
  periodEnd: string;
  ownerUserId: string | null;
  /** Plan workflow state code (tenant workflow `plan`). */
  status: string;
  statusLabels: Labels | null;
  /** Workflow category of the state (OPEN | IN_PROGRESS | DONE | CANCELLED). */
  statusCategory: string | null;
  /** A daily plan the team lead / manager published (visits exist); weekly plans: approved. */
  published: boolean;
  publishedAt: string | null;
  /** Locked (approved or past the lock time): changes go through a change request. */
  locked: boolean;
  version: number;
  items: PlanItemWire[];
};

const isoDate = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 10) : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
const optStr = z.string().nullish().catch(null).transform((v) => v ?? null);
const optInt = z.number().int().nullish().catch(null).transform((v) => v ?? null);
const labels = z
  .record(z.string(), z.unknown())
  .nullish()
  .catch(null)
  .transform((v) => (v ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Labels) : null));
const clock = z
  .string()
  .nullish()
  .catch(null)
  .transform((v) => (v && /^\d{1,2}:\d{2}/.test(v) ? v.slice(0, 5) : null));

const originSchema = z
  .object({
    date: isoDate,
    userId: optStr,
    userName: optStr,
    reasonCode: optStr,
    reason: optStr,
    reasonLabels: labels,
    remark: optStr,
    carryCount: optInt,
  })
  .transform((o) => ({
    date: o.date,
    userId: o.userId,
    userName: o.userName,
    reasonCode: o.reasonCode ?? o.reason,
    reasonLabels: o.reasonLabels,
    remark: o.remark,
    carryCount: o.carryCount ?? 1,
  }));

const itemSchema = z
  .object({
    id: z.string(),
    planId: optStr,
    customerId: z.string(),
    customerName: optStr,
    beatId: optStr,
    date: isoDate,
    sequence: optInt,
    timeFrom: clock,
    timeTo: clock,
    purposeCode: optStr,
    purpose: optStr,
    priorityCode: optStr,
    priority: optStr,
    expectedOutcome: optStr,
    /** Unknown newer sources read as GENERATED (no badge) instead of dropping the item. */
    source: z.enum(PLAN_ITEM_SOURCES).catch('GENERATED'),
    originItemId: optStr,
    origin: originSchema.nullish().catch(null),
    visitId: optStr,
    version: optInt,
  })
  .transform((i) => ({
    id: i.id,
    planId: i.planId,
    customerId: i.customerId,
    customerName: i.customerName,
    beatId: i.beatId,
    date: i.date,
    sequence: i.sequence !== null && i.sequence >= 1 ? i.sequence : null,
    timeFrom: i.timeFrom,
    timeTo: i.timeTo,
    purpose: i.purposeCode ?? i.purpose,
    priority: i.priorityCode ?? i.priority,
    expectedOutcome: i.expectedOutcome,
    source: i.source as PlanItemSource,
    originItemId: i.originItemId,
    origin: i.origin ?? null,
    visitId: i.visitId,
    version: i.version,
  }));
export type PlanItem = z.output<typeof itemSchema>;

const planSchema = z
  .object({
    id: z.string(),
    kind: z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v), z.enum(PLAN_KINDS)),
    periodId: optStr,
    periodStart: isoDate,
    periodEnd: isoDate,
    ownerUserId: optStr,
    status: z.string().catch(''),
    statusLabels: labels,
    statusCategory: optStr,
    published: z.boolean().nullish().catch(null),
    publishedAt: optStr,
    locked: z.boolean().nullish().catch(null),
    lockedAt: optStr,
    version: optInt,
    /** Unreadable items are dropped one by one (the rest of the plan stays). */
    items: z
      .array(z.unknown())
      .catch([])
      .transform((a) => a.map((x) => itemSchema.safeParse(x)).filter((r) => r.success).map((r) => r.data)),
  })
  .transform((p) => ({
    id: p.id,
    kind: p.kind as PlanKind,
    periodId: p.periodId,
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    ownerUserId: p.ownerUserId,
    status: p.status,
    statusLabels: p.statusLabels,
    statusCategory: p.statusCategory,
    published: p.published ?? !!p.publishedAt,
    publishedAt: p.publishedAt,
    locked: p.locked ?? !!p.lockedAt,
    version: p.version,
    items: p.items.map((i) => ({ ...i, planId: i.planId ?? p.id })).sort(byDayAndSequence),
  }));
export type Plan = z.output<typeof planSchema>;

export function parsePlan(v: unknown): Plan | null {
  const r = planSchema.safeParse(v);
  return r.success ? r.data : null;
}

function byDayAndSequence(a: Pick<PlanItem, 'date' | 'sequence' | 'id'>, b: Pick<PlanItem, 'date' | 'sequence' | 'id'>): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const sa = a.sequence ?? Number.MAX_SAFE_INTEGER;
  const sb = b.sequence ?? Number.MAX_SAFE_INTEGER;
  return sa !== sb ? sa - sb : a.id.localeCompare(b.id);
}

/** Does the plan cover `date` (period start ≤ date ≤ period end)? */
export function covers(p: Pick<Plan, 'periodStart' | 'periodEnd'>, date: string): boolean {
  return p.periodStart <= date && date <= p.periodEnd;
}

/**
 * The plan for one day (PHASE8 §3: "Today shows the published daily plan in sequence"):
 *  - the PUBLISHED daily plan of that day when there is one (`kind: 'DAY'`, the visits exist);
 *  - else the weekly plan's items for that day, marked `published: false` (what is planned, not yet published);
 *  - else nothing.
 */
export type DayPlan = { plan: Plan; kind: PlanKind; published: boolean; items: PlanItem[] } | null;
export function dayPlan(plans: readonly Plan[], date: string): DayPlan {
  const day = plans.filter((p) => p.kind === 'DAY' && covers(p, date) && p.published);
  if (day.length) {
    const plan = day[0]!;
    return { plan, kind: 'DAY', published: true, items: day.flatMap((p) => p.items.filter((i) => i.date === date)).sort(byDayAndSequence) };
  }
  const week = plans.find((p) => p.kind === 'WEEK' && covers(p, date));
  if (week) {
    const items = week.items.filter((i) => i.date === date);
    return items.length ? { plan: week, kind: 'WEEK', published: false, items } : null;
  }
  return null;
}

/** Each day of `days` with its plan (empty days included, so the week reads as a calendar). */
export function weekPlan(plans: readonly Plan[], days: readonly string[]): { date: string; plan: DayPlan }[] {
  return days.map((date) => ({ date, plan: dayPlan(plans, date) }));
}

/** visitId → the plan item that created the visit (published daily plans win over weekly items). */
export function itemsByVisit(plans: readonly Plan[]): Map<string, PlanItem> {
  const out = new Map<string, PlanItem>();
  const ordered = [...plans].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'DAY' ? -1 : 1));
  for (const p of ordered) for (const i of p.items) if (i.visitId && !out.has(i.visitId)) out.set(i.visitId, i);
  return out;
}

/** Item of today's plan whose visit is not on the phone yet (published moments ago, visits not pulled). */
export function itemsWithoutVisit(items: readonly PlanItem[], visitIds: ReadonlySet<string>): PlanItem[] {
  return items.filter((i) => !i.visitId || !visitIds.has(i.visitId));
}

/** Badge of an item with an earlier life (carried forward / pending / reassigned); null for generated / manual items. */
export function sourceBadge(i: Pick<PlanItem, 'source'>): { key: string; tone: 'warning' | 'info' | 'primary' } | null {
  if (i.source === 'CARRY_FORWARD') return { key: 'plan.source.CARRY_FORWARD', tone: 'warning' };
  if (i.source === 'PENDING') return { key: 'plan.source.PENDING', tone: 'info' };
  if (i.source === 'REASSIGNED') return { key: 'plan.source.REASSIGNED', tone: 'primary' };
  return null;
}

/**
 * The history line of an item, as i18n key + params (the screen formats the day and the reason label):
 * CARRY_FORWARD → "Carried from {{day}} · {{reason}}" (+ "· carried {{count}} times" from the 2nd time),
 * PENDING → "Pending since {{day}}", REASSIGNED → "Reassigned from {{person}} ({{day}})". null without an origin.
 */
export function historyOf(i: Pick<PlanItem, 'source' | 'origin'>): { key: string; date: string; reasonCode: string | null; reasonLabels: Labels | null; person: string | null; remark: string | null; count: number } | null {
  const o = i.origin;
  if (!o || !BADGED_SOURCES.has(i.source)) return null;
  const base = { date: o.date, reasonCode: o.reasonCode, reasonLabels: o.reasonLabels, person: o.userName, remark: o.remark, count: o.carryCount };
  if (i.source === 'CARRY_FORWARD') return { ...base, key: 'plan.history.carried' };
  if (i.source === 'PENDING') return { ...base, key: 'plan.history.pending' };
  return { ...base, key: o.userName ? 'plan.history.reassignedFrom' : 'plan.history.reassigned' };
}

/** Effective policy `planning.*` of a field user: may they propose plan changes (PHASE8 §3)? */
export const CHANGE_REQUEST_POLICY = 'planning.fieldChangeRequestAllowed' as const;
/** Change-request reason length limit (same as the approval reason). */
export const CHANGE_REASON_MAX = 500;

/** One requested change of a plan item / day (PHASE8 §2 plan_change_requests diff). */
export type PlanChange =
  | { action: 'REMOVE'; itemId: string }
  | { action: 'RESCHEDULE'; itemId: string; date: string }
  | { action: 'ADD'; customerId: string; date: string };
export type PlanChangeRequestInput = { operationId: string; reason: string; changes: PlanChange[] };

/** Validation of a change request before it is sent (the server checks again). Returns i18n keys per field. */
export function changeRequestErrors(input: { reason: string; changes: readonly PlanChange[] }, plan: Pick<Plan, 'periodStart' | 'periodEnd'> | null, today: string): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!input.reason.trim()) errors.reason = 'validation.required';
  else if (input.reason.trim().length > CHANGE_REASON_MAX) errors.reason = 'validation.tooLong';
  if (!input.changes.length) errors.changes = 'plan.change.noChanges';
  for (const c of input.changes) {
    if (c.action === 'REMOVE') continue;
    if (c.date < today) errors.changes = 'plan.change.pastDate';
    else if (plan && !covers(plan, c.date)) errors.changes = 'plan.change.outsidePlan';
  }
  return errors;
}
