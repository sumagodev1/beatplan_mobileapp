/**
 * My plans on the phone (PHASE8_CONTRACT §11.1 / §11.4 / §11.7): pulled dataset `plans` (entity `plan`, module
 * beat_planning, gate `mobile.plans`), read-only. The server sends my own WEEK and DAY plans (period ending no earlier
 * than 35 days ago) as `WorkPlanDetail` records with their items (delta + tombstones); planned visits keep flowing
 * through the `visits` dataset and an item links to its visit by `visitId` once the daily plan is published.
 *
 * Every item says where it came from (`source`: GENERATED, MANUAL, CARRY_FORWARD, PENDING, REASSIGNED, RESCHEDULED,
 * RECURRENCE, TEMPLATE, COPY, DUE) and what happened to it (`state`); a follow-up item carries `origin` (first item of
 * the chain: original day, person, reason, carry-forward count and every move), so the phone can show "carried from
 * Tue 12 Dec · Shop closed". Reason labels come from the offline `missed_reason` master.
 *
 * Wire shapes mirror docs/openapi.json exactly (src/__tests__/contractDrift.test.ts compares every field); parsing is
 * defensive (zod `.catch` defaults): a newer server never breaks the list. Pure (unit-tested).
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';

/** Where a plan item came from (`PlanItem.source`, §11.1). */
export const PLAN_ITEM_SOURCES = ['GENERATED', 'MANUAL', 'CARRY_FORWARD', 'PENDING', 'REASSIGNED', 'RESCHEDULED', 'RECURRENCE', 'TEMPLATE', 'COPY', 'DUE', 'TASK', 'ISSUE', 'FOLLOW_UP'] as const;
export type PlanItemSource = (typeof PLAN_ITEM_SOURCES)[number];
/** What happened to the item (`PlanItem.state`, §11.4). */
export const PLAN_ITEM_STATES = ['PLANNED', 'EXECUTED', 'MISSED', 'PENDING', 'CARRIED_FORWARD', 'REASSIGNED', 'RESCHEDULED', 'CANCELLED'] as const;
export type PlanItemState = (typeof PLAN_ITEM_STATES)[number];
/**
 * A state this build does not know (a newer server). Review L7: it is NOT read as PLANNED (a new "moved-away" state
 * would then show the work twice): the item stays listed on its day with a neutral pill, but it is not counted as
 * planned work (stops, waiting visits) and not offered for a change.
 */
export const UNKNOWN_ITEM_STATE = 'UNKNOWN' as const;
export type ItemState = PlanItemState | typeof UNKNOWN_ITEM_STATE;
/** States of live work on the day (the server's LIVE_ITEM_STATES). */
export const LIVE_ITEM_STATES: ReadonlySet<string> = new Set<PlanItemState>(['PLANNED', 'EXECUTED', 'MISSED', 'PENDING']);
/** States of an item whose work moved elsewhere (a follow-up item holds it) or was dropped: not on the day any more. */
export const MOVED_AWAY_STATES: ReadonlySet<string> = new Set<PlanItemState>(['CARRIED_FORWARD', 'REASSIGNED', 'RESCHEDULED', 'CANCELLED']);
/** Sources that get a badge and a history line (the work has an earlier life). */
export const BADGED_SOURCES: ReadonlySet<string> = new Set<PlanItemSource>(['CARRY_FORWARD', 'PENDING', 'REASSIGNED', 'RESCHEDULED']);
export const PLAN_ITEM_TYPES = ['VISIT', 'COMMITMENT', 'ACTIVITY'] as const;
export type PlanItemType = (typeof PLAN_ITEM_TYPES)[number];

export const PLAN_KINDS = ['MONTH', 'WEEK', 'DAY'] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

// ── Wire shapes = docs/openapi.json components (contractDrift.test.ts) ──
/** `PlanItemOrigin.moves[]`: one move of the chain (RESCHEDULE / REASSIGN / CARRY_FORWARD …). */
export type PlanItemMoveWire = {
  action: string; fromDate: string | null; toDate: string | null; fromUserId: string | null; toUserId: string | null;
  reasonCode: string | null; remark: string | null; at: string;
};
/** `PlanItemOrigin`: the first item of the chain. */
export type PlanItemOriginWire = {
  itemId: string; date: string | null; userId: string | null; userName: string | null; planId: string; reasonCode: string | null;
  carryForwardCount: number; moves: PlanItemMoveWire[];
};
/** `PlanItem`. */
export type PlanItemWire = {
  id: string; planId: string; itemType: PlanItemType; userId: string | null; userName: string | null;
  customerId: string | null; customerCode: string | null; customerName: string | null; customerLat: number | null; customerLng: number | null;
  beatId: string | null; beatCode: string | null; date: string | null; endDate: string | null; sequence: number | null;
  timeFrom: string | null; timeTo: string | null; purposeCode: string | null; priorityCode: string | null; expectedOutcome: string | null;
  taskRef: string | null; targetRef: string | null; metricCode: string | null; value: number | null; title: string | null;
  source: PlanItemSource; originItemId: string | null; originIssueId: string | null; sourceItemId: string | null; state: PlanItemState;
  visitId: string | null; visitStatus: string | null; origin: PlanItemOriginWire | null; version: number;
};
/** `PlanAction` (always [] on the phone's own plans). */
export type PlanActionWire = { action: string; to: string; labels: Labels; reasonRequired: boolean };
/** `PlanVersionEntry`. */
export type PlanVersionEntryWire = {
  version: number; action: string; status: string; reason: string | null; actorUserId: string | null; actorName: string | null; at: string; itemCount: number;
  /** Phase 11 P11-C50 (server 0cea94c): what this submission warned about. */
  warnings?: PlanLoadWarningWire[];
};
/** `PlanLoadWarning`. */
export type PlanLoadWarningWire = { code: 'CAPACITY_EXCEEDED' | 'DUPLICATE_VISIT' | 'EXCEEDS_PARENT'; date: string; planned: number | null; max: number | null; customers: { id: string; name: string | null }[] };
/** `PlanItemInput` (change request `add[]`). */
export type PlanItemInputWire = {
  itemType?: PlanItemType; customerId?: string | null; beatId?: string | null; date?: string | null; endDate?: string | null; sequence?: number | null;
  timeFrom?: string | null; timeTo?: string | null; purposeCode?: string | null; priorityCode?: string | null; expectedOutcome?: string | null;
  taskRef?: string | null; targetRef?: string | null; metricCode?: string | null; value?: number | null; title?: string | null;
};
/** `PlanItemPatch` (change request `update[].patch`). */
export type PlanItemPatchWire = Omit<PlanItemInputWire, 'itemType'>;
/** `PlanChangeRequestCreate` — body of `POST /mobile/plans/:id/change-requests` (Idempotency-Key = operationId). */
export type PlanChangeRequestCreate = {
  version: number; reason: string; add?: PlanItemInputWire[]; remove?: string[]; update?: { id: string; patch: PlanItemPatchWire }[];
};
export const CHANGE_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];
/** `PlanChangeRequestRow` — the answer. */
export type PlanChangeRequestRowWire = {
  id: string; planId: string; planKind: PlanKind; planTitle: string; ownerUserId: string | null; ownerName: string | null;
  status: ChangeRequestStatus; reason: string; diff: { add: Record<string, unknown>[]; remove: string[]; update: { id: string; patch: Record<string, unknown> }[] };
  requestedBy: string; requestedByName: string | null; approvalRequestId: string | null; decidedBy: string | null; decidedAt: string | null;
  decisionComment: string | null; planVersion: number; appliedVersion: number | null; version: number; createdAt: string;
};
/** `PlanPolicyView` (§11.9): the owner's effective planning policy. */
export type PlanPolicyViewWire = { maxVisitsPerDay: number; allowDuplicateVisits: boolean; carryForwardEscalateAfter: number; reapproveOnEdit: boolean };
/** `WorkPlanDetail` — the `plans` pull record (and `/mobile/plans` week / day). */
export type WorkPlanDetailWire = {
  id: string; kind: PlanKind; periodId: string; periodStart: string; periodEnd: string; nodeId: string | null; nodeName: string | null;
  ownerUserId: string | null; ownerName: string | null; parentPlanId: string | null; title: string; status: string; statusLabels: Labels;
  statusCategory: string; workflowVersion: number; locked: boolean; lockedReason: string | null; itemCount: number; visitCount: number;
  submittedAt: string | null; approvedAt: string | null; publishedAt: string | null; approvalRequestId: string | null; pendingApproval: boolean;
  version: number; createdAt: string; updatedAt: string; notes: string | null; customData: Record<string, unknown>;
  items: PlanItemWire[]; actions: PlanActionWire[]; editable: boolean; changeRequests: PlanChangeRequestRowWire[]; versions: PlanVersionEntryWire[];
  /** §11.9 */ policy: PlanPolicyViewWire;
  /** PHASE10 §11.9.7: made through `POST /mobile/plans/day` and I am its owner (not "a plan I created"). */ ownPlan?: boolean;
  /** §11.9.7: how it was made, the same for every caller ('OWN' = by its owner on the phone); "mine" is `ownPlan`. */ origin?: string | null;
  /** §11.9.7: I may approve or reject it now; true only in an answer to me (always false in the pull). */ canDecide?: boolean;
};

const isoDate = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 10) : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
const optDate = isoDate.nullish().catch(null).transform((v) => v ?? null);
const optStr = z.string().nullish().catch(null).transform((v) => v ?? null);
const optInt = z.number().int().nullish().catch(null).transform((v) => v ?? null);
const optNum = z.number().finite().nullish().catch(null).transform((v) => v ?? null);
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

const moveSchema = z.object({
  // A move without an action is unreadable → dropped (never an invented history).
  action: z.string().min(1),
  fromDate: optDate,
  toDate: optDate,
  fromUserId: optStr,
  toUserId: optStr,
  reasonCode: optStr,
  remark: optStr,
  at: z.string().catch(''),
});
export type PlanItemMove = z.output<typeof moveSchema>;

const originSchema = z
  .object({
    itemId: optStr,
    date: optDate,
    userId: optStr,
    userName: optStr,
    planId: optStr,
    reasonCode: optStr,
    carryForwardCount: optInt,
    moves: z
      .array(z.unknown())
      .catch([])
      .transform((a) => a.map((x) => moveSchema.safeParse(x)).filter((r) => r.success).map((r) => r.data)),
  })
  .transform((o) => {
    const last = o.moves[o.moves.length - 1] ?? null;
    return {
      itemId: o.itemId,
      /** Original planned day (first item of the chain). */
      date: o.date,
      /** Original employee (reassigned work). */
      userId: o.userId,
      userName: o.userName,
      /** master `missed_reason` code: the origin's, else the last move's. */
      reasonCode: o.reasonCode ?? last?.reasonCode ?? null,
      /** Remark of the last move (why it moved to this item). */
      remark: last?.remark ?? null,
      /** CARRY_FORWARD moves of the chain so far. */
      carryCount: o.carryForwardCount ?? 0,
      moves: o.moves,
    };
  });
export type PlanItemOrigin = z.output<typeof originSchema>;

const itemSchema = z
  .object({
    id: z.string(),
    planId: optStr,
    /** Unknown newer item types read as VISIT. */
    itemType: z.enum(PLAN_ITEM_TYPES).catch('VISIT'),
    userId: optStr,
    userName: optStr,
    customerId: optStr,
    customerCode: optStr,
    customerName: optStr,
    customerLat: optNum,
    customerLng: optNum,
    beatId: optStr,
    beatCode: optStr,
    /** Day items need a day (WEEK / DAY plans): an item without one is dropped. */
    date: isoDate,
    sequence: optInt,
    timeFrom: clock,
    timeTo: clock,
    purposeCode: optStr,
    priorityCode: optStr,
    expectedOutcome: optStr,
    title: optStr,
    /** Unknown newer sources read as GENERATED (no badge) instead of dropping the item. */
    source: z.enum(PLAN_ITEM_SOURCES).catch('GENERATED'),
    /**
     * Unknown newer states read as UNKNOWN (listed with a neutral pill, not counted as work; review L7). A record without
     * a state (older answer) is still PLANNED work.
     */
    state: z.preprocess((v) => (v === undefined || v === null ? 'PLANNED' : v), z.enum([...PLAN_ITEM_STATES, UNKNOWN_ITEM_STATE]).catch(UNKNOWN_ITEM_STATE)),
    originItemId: optStr,
    /** PHASE10 §11.4: the plannable issue this visit item came from. */
    originIssueId: optStr,
    sourceItemId: optStr,
    origin: originSchema.nullish().catch(null),
    visitId: optStr,
    visitStatus: optStr,
    version: optInt,
  })
  .refine((i) => i.itemType !== 'COMMITMENT')
  .transform((i) => ({
    id: i.id,
    planId: i.planId,
    itemType: i.itemType as PlanItemType,
    customerId: i.customerId,
    customerCode: i.customerCode,
    customerName: i.customerName,
    beatId: i.beatId,
    beatCode: i.beatCode,
    date: i.date,
    sequence: i.sequence !== null && i.sequence >= 1 ? i.sequence : null,
    timeFrom: i.timeFrom,
    timeTo: i.timeTo,
    purpose: i.purposeCode,
    priority: i.priorityCode,
    expectedOutcome: i.expectedOutcome,
    title: i.title,
    source: i.source as PlanItemSource,
    state: i.state as ItemState,
    originItemId: i.originItemId,
    originIssueId: i.originIssueId,
    /** The weekly plan item a daily plan item was copied from (links a day item to the week's follow-ups). */
    sourceItemId: i.sourceItemId,
    origin: i.origin ?? null,
    visitId: i.visitId,
    visitStatus: i.visitStatus,
    version: i.version,
  }));
export type PlanItem = z.output<typeof itemSchema>;

/** One item of a plan (stored per row on the phone, read back with its plan id). null = unreadable / not a day item. */
export function parsePlanItem(v: unknown, planId?: string): PlanItem | null {
  const r = itemSchema.safeParse(v);
  return r.success ? { ...r.data, planId: r.data.planId ?? planId ?? null } : null;
}

/** The plan's change requests as the `plans` pull sends them (only what the phone shows: status + the manager's note). */
const planChangeSchema = z.object({
  id: z.string(),
  status: z.enum(CHANGE_REQUEST_STATUSES).catch('PENDING'),
  reason: z.string().catch(''),
  decisionComment: z.string().nullish().catch(null).transform((v) => v ?? null),
  decidedAt: z.string().nullish().catch(null).transform((v) => v ?? null),
  createdAt: z.string().catch(''),
});
export type PlanChangeSummary = z.output<typeof planChangeSchema>;

/**
 * Phase 11 P11-C50 (`PlanLoadWarning`): what a submission noted — more visits on a day than the limit because others put
 * work into the plan (hand-over, reassignment), a customer planned twice that day, or a month beyond its approved
 * commitment. Never a refusal.
 */
const loadWarningSchema = z.object({
  code: z.enum(['CAPACITY_EXCEEDED', 'DUPLICATE_VISIT', 'EXCEEDS_PARENT']),
  /** EXCEEDS_PARENT: the first day of the month; `planned` = the visits of everyone under the commitment. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  planned: z.number().int().nullish().catch(null).transform((v) => v ?? null),
  max: z.number().int().nullish().catch(null).transform((v) => v ?? null),
  customers: z
    .array(z.object({ id: z.string(), name: z.string().nullish().catch(null).transform((v) => v ?? null) }))
    .catch([]),
});
export type PlanLoadWarning = z.output<typeof loadWarningSchema>;
/**
 * The warnings of the plan's latest submission (history newest first, like the server sends it): the newest entry with
 * warnings, unless a later entry of the same action (a submission again, without them) replaced it. Unreadable rows go.
 */
/** History actions that change the plan's items (system codes, PlanVersionEntry.action): the old numbers no longer hold. */
const PLAN_EDIT_ACTIONS = new Set(['CREATED', 'EDITED', 'ITEMS_ADDED', 'ITEMS_UPDATED', 'ITEMS_REMOVED', 'SEQUENCED', 'GENERATED', 'CHANGE_APPLIED']);
export function latestLoadWarnings(versions: readonly unknown[] | null | undefined, statusCategory?: string | null): PlanLoadWarning[] {
  // Review of 86b1d3c (3): a plan sent back (open again) or cancelled no longer stands as it was sent.
  if (statusCategory === 'OPEN' || statusCategory === 'CANCELLED') return [];
  const list = versions ?? [];
  const i = list.findIndex((v) => Array.isArray((v as { warnings?: unknown } | null)?.warnings) && ((v as { warnings: unknown[] }).warnings.length > 0));
  if (i < 0) return [];
  const action = (list[i] as { action?: unknown }).action;
  // a later submission without them, a later edit, or a step whose status is open again replaces them
  const newer = list.slice(0, i) as ({ action?: unknown; status?: unknown } | null)[];
  if (newer.some((v) => v?.action === action || PLAN_EDIT_ACTIONS.has(String(v?.action ?? '')) || /^(reject|return|send_back|cancel)/i.test(String(v?.action ?? '')))) return [];
  return (list[i] as { warnings: unknown[] }).warnings.map((w) => loadWarningSchema.safeParse(w)).filter((r) => r.success).map((r) => r.data);
}

const reasonOf = (v: unknown): string | null => { const r = (v as { reason?: unknown } | null | undefined)?.reason; return typeof r === 'string' ? r : null; };
const planSchema = z
  .object({
    id: z.string(),
    kind: z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v), z.enum(PLAN_KINDS)),
    periodId: optStr,
    periodStart: isoDate,
    periodEnd: isoDate,
    ownerUserId: optStr,
    title: optStr,
    status: z.string().catch(''),
    statusLabels: labels,
    statusCategory: optStr,
    publishedAt: optStr,
    locked: z.boolean().nullish().catch(null),
    lockedReason: optStr,
    pendingApproval: z.boolean().nullish().catch(null),
    ownPlan: z.boolean().nullish().catch(null),
    approvalRequestId: optStr,
    canDecide: z.boolean().nullish().catch(null),
    actions: z.array(z.unknown()).nullish().catch(null),
    versions: z.array(z.unknown()).nullish().catch(null),
    version: optInt,
    changeRequests: z
      .array(z.unknown())
      .nullish()
      .catch([])
      .transform((a) => (a ?? []).map((x) => planChangeSchema.safeParse(x)).filter((r) => r.success).map((r) => r.data)),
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
    title: p.title,
    status: p.status,
    statusLabels: p.statusLabels,
    statusCategory: p.statusCategory,
    /** A daily plan the manager published (its visits exist). */
    published: !!p.publishedAt,
    publishedAt: p.publishedAt,
    /** Locked (submitted / approved / published / past the lock time): changes go through a change request. */
    locked: p.locked ?? false,
    lockedReason: p.lockedReason,
    pendingApproval: p.pendingApproval ?? false,
    approvalRequestId: p.approvalRequestId,
    /** I may decide the waiting request (§11.9.7): only true in an answer to me. */
    canDecide: p.canDecide ?? false,
    /** Made on the phone by its owner (PHASE10 §11.9.7: the server records it). */
    ownPlan: p.ownPlan ?? false,
    /** What I may do now (§11.9.6): only true in an answer to me; the `plans` pull always sends []. null = not sent. */
    actions: p.actions?.flatMap((a) => { const k = (a as { action?: unknown } | null)?.action; return typeof k === 'string' ? [k] : []; }) ?? null,
    /** Reason of the latest history entry of a cancelled plan: a system code (ownPlan.ts) or a person's comment. */
    cancelReason: p.statusCategory === 'CANCELLED' ? reasonOf(p.versions?.[0]) : null,
    /** §11.9.7: it went into force without the customers that were no longer available (their items are CANCELLED). */
    leftOut: p.versions?.some((v) => reasonOf(v) === 'ITEMS_LEFT_OUT') ?? false,
    /** P11-C50: what the latest submission noted about the plan's load (shown to the person; never a refusal). */
    loadWarnings: latestLoadWarnings(p.versions, p.statusCategory),
    version: p.version,
    /** My change requests of this plan (pending / decided, with the manager's note) — the phone shows the latest. */
    changeRequests: p.changeRequests,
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

/** Items still on their day (work moved to a follow-up item or cancelled is shown at its new place only). */
export function onDay(items: readonly PlanItem[], date: string): PlanItem[] {
  return items.filter((i) => i.date === date && !MOVED_AWAY_STATES.has(i.state));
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
    return { plan, kind: 'DAY', published: true, items: day.flatMap((p) => onDay(p.items, date)).sort(byDayAndSequence) };
  }
  const week = plans.find((p) => p.kind === 'WEEK' && covers(p, date));
  if (week) {
    const items = onDay(week.items, date);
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

/** Is the item live work (a known state the server counts)? Unknown states are not. */
export function isLiveItem(i: Pick<PlanItem, 'state'>): boolean {
  return LIVE_ITEM_STATES.has(i.state);
}

/** VISIT items of today's plan whose visit is not on the phone yet (published moments ago, visits not pulled). */
export function itemsWithoutVisit(items: readonly PlanItem[], visitIds: ReadonlySet<string>): PlanItem[] {
  return items.filter((i) => i.itemType === 'VISIT' && isLiveItem(i) && (!i.visitId || !visitIds.has(i.visitId)));
}

/** Badge of an item with an earlier life (carried forward / pending / reassigned / rescheduled); null otherwise. */
export function sourceBadge(i: Pick<PlanItem, 'source'>): { key: string; tone: 'warning' | 'info' | 'primary' } | null {
  if (i.source === 'CARRY_FORWARD') return { key: 'plan.source.CARRY_FORWARD', tone: 'warning' };
  if (i.source === 'PENDING') return { key: 'plan.source.PENDING', tone: 'info' };
  if (i.source === 'REASSIGNED') return { key: 'plan.source.REASSIGNED', tone: 'primary' };
  if (i.source === 'RESCHEDULED') return { key: 'plan.source.RESCHEDULED', tone: 'info' };
  // PHASE10 §11.4: visits planned for an open task / plannable issue.
  if (i.source === 'TASK') return { key: 'plan.source.TASK', tone: 'primary' };
  if (i.source === 'ISSUE') return { key: 'plan.source.ISSUE', tone: 'warning' };
  // Backend 1947570: a visit planned as the follow-up the person asked for at a visit's completion (P10-B2).
  if (i.source === 'FOLLOW_UP') return { key: 'plan.source.FOLLOW_UP', tone: 'primary' };
  return null;
}

/**
 * The history line of an item, as i18n key + params (the screen formats the day and the reason label):
 * CARRY_FORWARD → "Carried from {{day}} · {{reason}}" (+ "· carried {{count}} times" from the 2nd time),
 * PENDING → "Pending since {{day}}", REASSIGNED → "Reassigned from {{person}} ({{day}})", RESCHEDULED → "Moved from
 * {{day}}". null without an origin (or without its day).
 */
export function historyOf(i: Pick<PlanItem, 'source' | 'origin'>): { key: string; date: string; reasonCode: string | null; person: string | null; remark: string | null; count: number } | null {
  const o = i.origin;
  if (!o || !o.date || !BADGED_SOURCES.has(i.source)) return null;
  const base = { date: o.date, reasonCode: o.reasonCode, person: o.userName, remark: o.remark, count: o.carryCount };
  if (i.source === 'CARRY_FORWARD') return { ...base, key: 'plan.history.carried' };
  if (i.source === 'PENDING') return { ...base, key: 'plan.history.pending' };
  if (i.source === 'RESCHEDULED') return { ...base, key: 'plan.history.rescheduled' };
  return { ...base, key: o.userName ? 'plan.history.reassignedFrom' : 'plan.history.reassigned' };
}

/**
 * Where the work of a moved-away item went (Phase 8 simulator run): a missed visit whose item was carried forward,
 * rescheduled or reassigned says "Carried forward to Tue 22 Dec" / "Moved to …". The follow-up is the item (in the
 * plans on the phone) whose `originItemId` or chain origin (`origin.itemId`) is this item or the weekly item it was
 * copied from; the live one (not moved again) on the latest day wins, so a chain shows where the work is now. null when
 * the item did not move or the follow-up is not on the phone (another person's plan, older than the pull window).
 */
export function followUpOf(item: Pick<PlanItem, 'id' | 'sourceItemId' | 'state'>, items: readonly PlanItem[]): { key: string; date: string; item: PlanItem } | null {
  const key =
    item.state === 'CARRIED_FORWARD' ? 'plan.history.carriedTo'
    : item.state === 'RESCHEDULED' ? 'plan.history.movedTo'
    : item.state === 'REASSIGNED' ? 'plan.history.reassignedTo'
    : null;
  if (!key) return null;
  const roots = new Set([item.id, item.sourceItemId].filter((x): x is string => !!x));
  const candidates = items.filter(
    (i) => i.id !== item.id && !roots.has(i.id) && BADGED_SOURCES.has(i.source) && ((i.originItemId && roots.has(i.originItemId)) || (i.origin?.itemId && roots.has(i.origin.itemId))),
  );
  if (!candidates.length) return null;
  const live = candidates.filter((i) => !MOVED_AWAY_STATES.has(i.state));
  const pool = live.length ? live : candidates;
  const best = pool.reduce((a, b) => (b.date > a.date ? b : a));
  return { key, date: best.date, item: best };
}

/**
 * Days a stop of `plan` may be moved to / added on in a change request (Phase 8 simulator run): from today, inside the
 * plan, a working day of the user's calendar (no weekly off / mandatory holiday), and — for a weekly plan — not a day
 * whose daily plan is already published (that day is changed through its own daily plan). The server checks again; a
 * refusal is shown on the form.
 */
export function changeableDays(plan: Pick<Plan, 'kind' | 'periodStart' | 'periodEnd'>, days: readonly string[], today: string, plans: readonly Pick<Plan, 'kind' | 'periodStart' | 'periodEnd' | 'published'>[], workingDay: (date: string) => boolean): string[] {
  return days.filter(
    (d) =>
      d >= today &&
      covers(plan, d) &&
      workingDay(d) &&
      (plan.kind !== 'WEEK' || !plans.some((p) => p.kind === 'DAY' && p.published && covers(p, d))),
  );
}

/** Lock reasons of a plan that can no longer change (§11.1: 409 PLAN_CLOSED). */
export const CLOSED_LOCK_REASONS: ReadonlySet<string> = new Set(['COMPLETED', 'CANCELLED', 'PERIOD_ENDED']);
/** Does the plan take a change request (locked, not closed)? A draft (not locked) answers 409 PLAN_EDITABLE. */
export function changeable(p: Pick<Plan, 'locked' | 'lockedReason'>): boolean {
  return p.locked && !CLOSED_LOCK_REASONS.has(p.lockedReason ?? '');
}

/** Change-request reason length limit (same as the approval reason). */
export const CHANGE_REASON_MAX = 500;

/** One requested change of a plan item / day (the screen's draft; sent as the server's add / remove / update diff). */
export type PlanChange =
  | { action: 'REMOVE'; itemId: string }
  | { action: 'RESCHEDULE'; itemId: string; date: string }
  | { action: 'ADD'; customerId: string; date: string };

/**
 * The plan copy on the phone has no version (an older / partial record): a change request is refused instead of
 * sending `version: 0`, which the server would always answer with 409 (review L8). The phone syncs and the user retries.
 */
export class PlanVersionUnknownError extends Error {
  readonly code = 'PLAN_VERSION_UNKNOWN';
  constructor() {
    super('The plan on this phone has no version; sync first');
    this.name = 'PlanVersionUnknownError';
  }
}

/** The draft → `PlanChangeRequestCreate` (plan version = the copy on the phone; a stale one → 409 VERSION_CONFLICT). */
export function changeRequestBody(plan: Pick<Plan, 'version'>, reason: string, changes: readonly PlanChange[]): PlanChangeRequestCreate {
  if (plan.version === null || plan.version === undefined) throw new PlanVersionUnknownError();
  const add: PlanItemInputWire[] = [];
  const remove: string[] = [];
  const update: { id: string; patch: PlanItemPatchWire }[] = [];
  for (const c of changes) {
    if (c.action === 'REMOVE') remove.push(c.itemId);
    else if (c.action === 'RESCHEDULE') update.push({ id: c.itemId, patch: { date: c.date } });
    else add.push({ itemType: 'VISIT', customerId: c.customerId, date: c.date });
  }
  return { version: plan.version, reason: reason.trim(), add, remove, update };
}

const changeRowSchema = z.object({
  id: z.string(),
  planId: z.string().catch(''),
  status: z.enum(CHANGE_REQUEST_STATUSES).catch('PENDING'),
  reason: z.string().catch(''),
  approvalRequestId: optStr,
  appliedVersion: optInt,
  createdAt: z.string().catch(''),
});
export type PlanChangeRequestResult = z.output<typeof changeRowSchema>;
export function parseChangeRequestRow(v: unknown): PlanChangeRequestResult {
  return changeRowSchema.parse(v);
}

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

/**
 * Core-object approvals (PHASE8 §11.0): the engine routes `plan` (submit) and `plan_change` (request) requests; their
 * detail carries no form, only `record.data` as a SNAPSHOT. Review M11: the approver needs the person, the stops and the
 * day changes to decide on the phone. Read (§11.9 final shapes; all optional — older snapshots lack the new keys):
 *  - plan: `{ kind, periodStart, periodEnd, ownerUserId, ownerName?, itemCount?, visitCount?, days?: [{ date, count }] }`
 *  - plan_change: `{ planId, planKind, ownerName?, added, removed, updated, reason, lines?: [{ action: ADD|REMOVE|UPDATE,
 *    customerName, customerCode, fromDate, toDate }] (first 50), lineCount? }`.
 * Rows: i18n label key + a typed value the screen formats (counts with the locale, days as dates). null = another entity.
 */
export const PLAN_APPROVAL_ENTITIES = ['plan', 'plan_change'] as const;
/** At most this many diff lines / days are shown (the rest is summarised as "+N more"). */
export const PLAN_APPROVAL_MAX_LINES = 8;
export type PlanApprovalLine = { action: 'ADD' | 'REMOVE' | 'MOVE' | 'CHANGE'; customer: string | null; from: string | null; to: string | null };
export type PlanApprovalRow = { key: string; labelKey: string } & (
  | { type: 'kind'; value: PlanKind }
  | { type: 'period'; from: string; to: string }
  | { type: 'count'; value: number }
  | { type: 'text'; value: string }
  | { type: 'days'; days: { date: string; count: number }[]; more: number }
  | { type: 'lines'; lines: PlanApprovalLine[]; more: number }
);
const DAY_RE = /^\d{4}-\d{2}-\d{2}/;
const dayOf = (v: unknown) => (typeof v === 'string' && DAY_RE.test(v) ? v.slice(0, 10) : null);
function approvalLine(v: unknown): PlanApprovalLine | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string) : null);
  const raw = (s('action') ?? '').toUpperCase();
  const from = dayOf(o.fromDate);
  const to = dayOf(o.toDate ?? o.date);
  const action: PlanApprovalLine['action'] =
    raw === 'ADD' || raw === 'REMOVE' ? raw : raw === 'MOVE' || raw === 'RESCHEDULE' || (from && to && from !== to) ? 'MOVE' : 'CHANGE';
  return { action, customer: s('customerName') ?? s('customerCode') ?? s('title'), from, to };
}
/**
 * §11.10 (B5) The structured period of a `plan` / `plan_change` request snapshot (`record.data`: periodStart, periodEnd,
 * periodLabel; owner name) so the phone writes the period in the organization's date format instead of the title's
 * label. null for other entities or without a readable period (older requests keep their stored title).
 */
export function planApprovalPeriod(entityKey: string, data: Record<string, unknown> | null | undefined): { owner: string | null; from: string; to: string; label: string | null } | null {
  if ((entityKey !== 'plan' && entityKey !== 'plan_change') || !data) return null;
  const from = dayOf(data.periodStart);
  const to = dayOf(data.periodEnd);
  if (!from || !to) return null;
  const str = (k: string) => (typeof data[k] === 'string' && (data[k] as string).trim() ? (data[k] as string).trim() : null);
  return { owner: str('ownerName'), from, to, label: str('periodLabel') };
}

export function planApprovalRows(entityKey: string, data: Record<string, unknown>): PlanApprovalRow[] | null {
  const str = (k: string) => (typeof data[k] === 'string' && (data[k] as string).trim() ? (data[k] as string) : null);
  const num = (k: string) => (typeof data[k] === 'number' && Number.isFinite(data[k]) ? (data[k] as number) : null);
  const kind = (k: string) => {
    const v = str(k);
    return v && (PLAN_KINDS as readonly string[]).includes(v) ? (v as PlanKind) : null;
  };
  const rows: PlanApprovalRow[] = [];
  const owner = str('ownerName');
  if (entityKey === 'plan') {
    if (owner) rows.push({ key: 'owner', labelKey: 'plan.approval.owner', type: 'text', value: owner });
    const k = kind('kind');
    if (k) rows.push({ key: 'kind', labelKey: 'plan.approval.kind', type: 'kind', value: k });
    const from = dayOf(data.periodStart);
    const to = dayOf(data.periodEnd);
    if (from && to) rows.push({ key: 'period', labelKey: 'plan.approval.period', type: 'period', from, to });
    const stops = num('visitCount') ?? num('itemCount');
    if (stops !== null) rows.push({ key: 'stops', labelKey: 'plan.approval.stops', type: 'count', value: stops });
    const days = (Array.isArray(data.days) ? data.days : [])
      .map((d) => (d && typeof d === 'object' ? { date: dayOf((d as Record<string, unknown>).date), count: (d as Record<string, unknown>).count } : null))
      .filter((d): d is { date: string; count: number } => !!d?.date && typeof d.count === 'number' && Number.isFinite(d.count));
    if (days.length) rows.push({ key: 'days', labelKey: 'plan.approval.days', type: 'days', days: days.slice(0, PLAN_APPROVAL_MAX_LINES), more: Math.max(0, days.length - PLAN_APPROVAL_MAX_LINES) });
    return rows;
  }
  if (entityKey === 'plan_change') {
    if (owner) rows.push({ key: 'owner', labelKey: 'plan.approval.owner', type: 'text', value: owner });
    const k = kind('planKind');
    if (k) rows.push({ key: 'planKind', labelKey: 'plan.approval.kind', type: 'kind', value: k });
    // §11.10 (B5): the plan's period travels in the snapshot (the title has only the period label).
    const from = dayOf(data.periodStart);
    const to = dayOf(data.periodEnd);
    if (from && to) rows.push({ key: 'period', labelKey: 'plan.approval.period', type: 'period', from, to });
    for (const c of ['added', 'removed', 'updated'] as const) {
      const n = num(c);
      if (n !== null) rows.push({ key: c, labelKey: `plan.approval.${c}`, type: 'count', value: n });
    }
    const lines = (Array.isArray(data.lines) ? data.lines : []).map(approvalLine).filter((l): l is PlanApprovalLine => !!l);
    if (lines.length) {
      const total = num('lineCount') ?? lines.length;
      rows.push({ key: 'lines', labelKey: 'plan.approval.lines', type: 'lines', lines: lines.slice(0, PLAN_APPROVAL_MAX_LINES), more: Math.max(0, total - Math.min(lines.length, PLAN_APPROVAL_MAX_LINES)) });
    }
    const reason = str('reason');
    if (reason) rows.push({ key: 'reason', labelKey: 'plan.approval.reason', type: 'text', value: reason });
    return rows;
  }
  return null;
}

/**
 * §11.10 (B1) "My plans to come": my own WEEK plans after the shown week, plus a plan of the shown week that is still
 * on the draft side (status category OPEN), earliest first — so a field user can see a draft prepared for him, send it
 * for approval (when the role allows) and later see the manager's decision (status label) on the phone.
 */
export function upcomingWeekPlans(plans: readonly Plan[], week: { start: string; end: string }, meId: string | null | undefined): Plan[] {
  return plans
    .filter((p) => p.kind === 'WEEK' && (!meId || !p.ownerUserId || p.ownerUserId === meId))
    .filter((p) => p.periodStart > week.end || (p.statusCategory === 'OPEN' && p.periodEnd >= week.start))
    .sort((a, b) => (a.periodStart === b.periodStart ? a.id.localeCompare(b.id) : a.periodStart < b.periodStart ? -1 : 1));
}

/** Live stops per day of a plan (days without a stop are left out), in date order. */
export function stopsPerDay(p: Pick<Plan, 'items'>): { date: string; count: number }[] {
  const by = new Map<string, number>();
  for (const i of p.items) if (i.date && isLiveItem(i)) by.set(i.date, (by.get(i.date) ?? 0) + 1);
  return [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, count]) => ({ date, count }));
}

/**
 * Backend e1311b2 (PLAN_EMPTY): does the plan hold any live item — a visit OR an activity (the server accepts a plan
 * with only an activity)? An empty weekly plan is not sent for approval.
 */
export function planHasWork(p: Pick<Plan, 'items'>): boolean {
  return p.items.some(isLiveItem);
}

/**
 * May this plan be sent for approval from the phone? Draft side (status category OPEN), not already waiting for an
 * approval and not locked (a SUBMITTED plan is OPEN too but locked / pending). The workflow is not on the phone: the
 * server still decides (409 INVALID_TRANSITION).
 */
export function canSendForApproval(p: Pick<Plan, 'kind' | 'statusCategory' | 'pendingApproval' | 'locked' | 'version'>): boolean {
  return p.kind === 'WEEK' && p.statusCategory === 'OPEN' && !p.pendingApproval && !p.locked && p.version !== null;
}

/** The latest change request of these plans (by request time) — how the field user learns the manager's decision. */
export function latestChangeRequest(plans: readonly Pick<Plan, 'changeRequests'>[]): PlanChangeSummary | null {
  let best: PlanChangeSummary | null = null;
  for (const p of plans) for (const c of p.changeRequests ?? []) if (!best || c.createdAt > best.createdAt) best = c;
  return best;
}

/**
 * Backend f7bdeee (simulator part 2 N6): a plan of mine that closed (rejected / cancelled) on a day where no live plan of
 * that kind is left — shown with its reason when a notification opens the plans for that date.
 */
export const closedPlanSchema = z.object({
  id: z.string(),
  kind: z.enum(['WEEK', 'DAY']),
  status: z.string(),
  workflowVersion: z.number().int().catch(0),
  action: z.string().catch(''),
  periodStart: z.string(),
  periodEnd: z.string(),
  reason: z.string().nullable().catch(null),
  decidedBy: z.object({ id: z.string(), name: z.string() }).nullable().catch(null),
  decidedAt: z.string().nullable().catch(null),
});
export type ClosedPlan = z.infer<typeof closedPlanSchema>;
/**
 * Backend f7bdeee "Plan my day": the first day I may plan (not past, not today after the lock time, a working day,
 * no live plan of mine, within the horizon); null without plan.own.create.
 */
export const ownDayStartSchema = z.object({
  firstDay: z.string().nullable().catch(null),
  lockTime: z.string().catch(''),
  todayLocked: z.boolean().catch(false),
  horizonEnd: z.string().nullable().catch(null),
});
export type OwnDayStart = z.infer<typeof ownDayStartSchema>;
export type PlansOnDay = { closedWeek: ClosedPlan | null; closedDay: ClosedPlan | null; ownDay: OwnDayStart | null };
const orNull = <T,>(schema: z.ZodType<T>, v: unknown): T | null => {
  const r = schema.safeParse(v);
  return r.success ? r.data : null;
};
/** `GET /mobile/plans?date=` beyond the plans themselves (older server: all null). */
export function parsePlansOnDay(raw: unknown): PlansOnDay {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { closedWeek: orNull(closedPlanSchema, r.closedWeek), closedDay: orNull(closedPlanSchema, r.closedDay), ownDay: orNull(ownDayStartSchema, r.ownDay) };
}
