import type { WorkflowDef } from './api/contracts';
import { stateOf } from './workflow/workflow';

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
export function visitPhase(wf: WorkflowDef | null | undefined, status: string, syncStatus?: string | null): VisitPhase {
  const c = wf ? stateOf(wf, status)?.category : undefined;
  const base: VisitPhase = c === 'DONE' ? 'done' : c === 'CANCELLED' ? 'closed' : 'open';
  if (base === 'open' || !syncStatus || syncStatus === 'SYNCED') return base;
  return WAITING_SYNC.has(syncStatus) ? 'waiting' : 'refused';
}

export function dayProgress(wf: WorkflowDef | null | undefined, visits: readonly { status: string; syncStatus?: string | null }[]) {
  let done = 0;
  let closed = 0;
  let waiting = 0;
  let refused = 0;
  for (const v of visits) {
    const p = visitPhase(wf, v.status, v.syncStatus);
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
