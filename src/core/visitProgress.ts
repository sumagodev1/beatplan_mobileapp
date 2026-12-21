import type { WorkflowDef } from './api/contracts';
import { stateOf } from './workflow/workflow';

/**
 * Where a visit stands on the day, from the tenant's visit workflow (state categories are data, never codes):
 * - `done`: a DONE-category state (completed) — the only one counted as done and shown with the green tick;
 * - `closed`: a CANCELLED-category state (missed, cancelled) — no longer open, but NOT done: it shows its own state;
 * - `open`: everything else (planned, in progress, unknown states) — still to do.
 */
export type VisitPhase = 'open' | 'done' | 'closed';

export function visitPhase(wf: WorkflowDef | null | undefined, status: string): VisitPhase {
  const c = wf ? stateOf(wf, status)?.category : undefined;
  if (c === 'DONE') return 'done';
  if (c === 'CANCELLED') return 'closed';
  return 'open';
}

export function dayProgress(wf: WorkflowDef | null | undefined, visits: readonly { status: string }[]) {
  let done = 0;
  let closed = 0;
  for (const v of visits) {
    const p = visitPhase(wf, v.status);
    if (p === 'done') done += 1;
    else if (p === 'closed') closed += 1;
  }
  return { done, closed, open: visits.length - done - closed, total: visits.length };
}

/**
 * Review B4 (Phase 8 simulator run): a manager's pull also brings the team's visits (`userId` = whose visit). Only the
 * signed-in user's own visits belong on Home / Today and may be worked on. A visit without an owner is a row created on
 * this phone or stored before the owner was kept: it is the user's own.
 */
export function isOwnVisit(v: { userId?: string | null }, meId: string | null | undefined): boolean {
  return !v.userId || !meId || v.userId === meId;
}
