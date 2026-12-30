import { MOVED_AWAY_STATES, type Plan, type PlanItem } from './plans';
import { visitCategory, type VisitServerFacts, type VisitWorkflows } from './workflow/visitWorkflow';

/**
 * Where a visit stands on the day, from the tenant's visit workflow (state categories are data, never codes):
 * - `done`: a DONE-category state (completed) — the only one counted as done and shown with the green tick;
 * - `closed`: a CANCELLED-category state (missed, cancelled) — no longer open, but NOT done: it shows its own state;
 * - `open`: everything else (planned, in progress, unknown states) — still to do.
 * - `waiting` / `refused`: closed on the phone but not (yet) taken by the server — see below.
 */
export type VisitPhase = 'open' | 'done' | 'closed' | 'waiting' | 'refused';

/**
 * Phase 9 simulator run H3: a visit closed on the phone (completed / missed) is NOT done until the server took it.
 * `syncStatus` = state of the visit's latest outbox op: still to send → `waiting`; refused (FAILED, CONFLICT,
 * BLOCKED_BY_POLICY) → `refused` (action needed in the Sync centre). Server wins: only a synced close counts.
 */
const WAITING_SYNC: ReadonlySet<string> = new Set(['NOT_SYNCED', 'QUEUED', 'SYNCING']);
/** What these figures read of a visit; what the server did not say is left out. */
export type CountedVisit = { status: string; syncStatus?: string | null; source?: string | null; sequence?: number | null; joint?: boolean } & Partial<VisitServerFacts>;

/** An unplanned visit the organization rejected: whatever its state, it is in no figure (server P11-C78). */
export const isRejectedVisit = (v: { flags?: readonly string[] }): boolean => !!v.flags?.includes('UNPLANNED_REJECTED');

export function visitPhase(boot: VisitWorkflows, v: CountedVisit): VisitPhase {
  const c = visitCategory(boot, v);
  const base: VisitPhase = c === 'DONE' ? 'done' : c === 'CANCELLED' ? 'closed' : 'open';
  // rejected: over, but never "done" — the list under the figure must not show a tick the figure leaves out
  const settled = base === 'done' && isRejectedVisit(v) ? 'closed' : base;
  if (base === 'open' || !v.syncStatus || v.syncStatus === 'SYNCED') return settled;
  return WAITING_SYNC.has(v.syncStatus) ? 'waiting' : 'refused';
}

export function dayProgress(boot: VisitWorkflows, visits: readonly CountedVisit[]) {
  let done = 0;
  let closed = 0;
  let waiting = 0;
  let refused = 0;
  for (const v of visits) {
    const p = visitPhase(boot, v);
    if (p === 'done') done += 1;
    else if (p === 'closed') closed += 1;
    else if (p === 'waiting') waiting += 1;
    else if (p === 'refused') refused += 1;
  }
  return { done, closed, waiting, refused, open: visits.length - done - closed - waiting - refused, total: visits.length };
}

/**
 * Review B4 (Phase 8 simulator run): a manager's pull also brings the team's visits (`userId` = whose visit). Only the
 * signed-in user's own visits belong on Home / Today and may be worked on. A visit without an owner is a row created on
 * this phone or stored before the owner was kept: it is the user's own.
 */
export function isOwnVisit(v: { userId?: string | null }, meId: string | null | undefined): boolean {
  return !v.userId || !meId || v.userId === meId;
}

/**
 * "Visits done" with one definition everywhere (coordinator decision on sim run 2 "8 of 13"): planned visits done of
 * the planned ones, and unplanned visits done apart. `plannedDone` / `unplannedDone` null = an older server that sends
 * only `done` (unplanned included) and `planned`: the numbers are then shown without "of".
 */
export type VisitCounts = { planned: number; done: number; plannedDone: number | null; unplannedDone: number | null };

/**
 * A visit is planned when a plan item stands behind it (`planItemId`, as on the server). A record that does not say (an
 * older server, a visit made on this phone): `source`, else one made here has no stop number.
 */
export function isUnplannedVisit(v: { planItemId?: string | null; source?: string | null; sequence?: number | null }): boolean {
  if (v.planItemId !== undefined) return v.planItemId === null;
  return v.source ? v.source === 'UNPLANNED' : v.sequence == null;
}

/**
 * Where an item stands in the chain of its moves: 0 = the first one, n = made by the nth move. null = the phone cannot
 * tell (no history, or two moves to the same day).
 */
function placeInChain(i: PlanItem): number | null {
  if (!i.originItemId) return 0;
  const at = (i.origin?.moves ?? []).flatMap((m, n) => (m.toDate === i.date ? [n + 1] : []));
  return at.length === 1 ? at[0]! : null;
}
/** A later item of the same chain is in `plan`: there the work counts now. */
function goesOnIn(plan: Plan, i: PlanItem): boolean {
  const root = i.originItemId ?? i.id;
  const at = placeInChain(i);
  if (at === null) return false;
  return plan.items.some((f) => f.id !== i.id && !f.sourceItemId && f.originItemId === root && (at === 0 || (placeInChain(f) ?? 0) > at));
}
const inForce = (p: Plan) => p.statusCategory === 'IN_PROGRESS' || p.statusCategory === 'DONE';

/**
 * P11-M102 (3): the planned work of this visit does not count on the visit's day any more — it was cancelled, or moved
 * within the same week and counts on its new day (the server's `plannedOnceSql`). Asked of the weekly item, or of an own
 * daily plan's item, never of a daily copy. False whenever the plans on this phone do not say.
 */
export function plannedElsewhere(v: { id: string; planItemId?: string | null }, plans: readonly Plan[]): boolean {
  if (!v.planItemId) return false;
  const all = plans.flatMap((plan) => plan.items.map((item) => ({ plan, item })));
  const linked = all.filter(({ item }) => item.id === v.planItemId || item.visitId === v.id);
  const weekly = new Set(linked.flatMap(({ item }) => (item.sourceItemId ? [item.id, item.sourceItemId] : [item.id])));
  const counted = all.filter(({ plan, item }) => weekly.has(item.id) && !item.sourceItemId && (plan.kind === 'WEEK' || (plan.kind === 'DAY' && plan.ownPlan)));
  return counted.length > 0 && counted.every(({ plan, item }) => {
    if (!MOVED_AWAY_STATES.has(item.state)) return false;
    if (item.state === 'CANCELLED') return true;
    if (goesOnIn(plan, item)) return true;
    return plan.kind === 'DAY' && plans.some((w) => w.kind === 'WEEK' && inForce(w) && w.periodStart <= item.date && item.date <= w.periodEnd && goesOnIn(w, item));
  });
}

/**
 * My own day on this phone, by the server's rule (P11-M102): done = taken by the server in a DONE state; a rejected
 * unplanned visit, a visit I only joined (it counts for its owner) and planned work that counts on another day are in
 * neither number. `plans`: the plans of that day on the phone.
 */
export function ownDayCounts(boot: VisitWorkflows, visits: readonly (CountedVisit & { id: string })[], plans: readonly Plan[]): VisitCounts {
  let planned = 0;
  let plannedDone = 0;
  let unplannedDone = 0;
  for (const v of visits) {
    if (v.joint || isRejectedVisit(v)) continue;
    const done = visitPhase(boot, v) === 'done';
    if (isUnplannedVisit(v)) unplannedDone += done ? 1 : 0;
    else if (done || !plannedElsewhere(v, plans)) {
      planned += 1;
      plannedDone += done ? 1 : 0;
    }
  }
  return { planned, done: plannedDone + unplannedDone, plannedDone, unplannedDone };
}
