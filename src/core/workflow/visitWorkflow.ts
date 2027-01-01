import type { WorkflowDef, WorkflowState } from '../api/contracts';
import { flagsOf } from '../fieldwork/flags';
import { stateOf } from './workflow';

/**
 * P11-M103 (contract §13.B5-4): work under way stays on the version of the visit workflow it began with, so the state
 * codes of one visit are read in that visit's own version. Every place that reads the workflow for ONE visit asks here;
 * new visits always take the newest (`workflows.visit`). All the fields are optional: an older server sends none of
 * them, and everything is as before.
 */
export type VisitWorkflows = {
  workflows: { visit: WorkflowDef };
  workflowVersions?: { visit?: number | null } | null;
  olderWorkflows?: { visit?: { version: number; definition: WorkflowDef }[] | null } | null;
} | null | undefined;
type Versioned = { workflowVersion?: unknown } | null | undefined;

const versionOf = (v: Versioned): number | null => (typeof v?.workflowVersion === 'number' ? v.workflowVersion : null);

function lookUp(boot: VisitWorkflows, v: Versioned): { wf: WorkflowDef | null; missing: boolean } {
  const newest = boot?.workflows.visit ?? null;
  const mine = versionOf(v);
  const current = boot?.workflowVersions?.visit;
  if (!newest || mine === null || typeof current !== 'number' || mine === current) return { wf: newest, missing: false };
  const older = boot?.olderWorkflows?.visit;
  const found = Array.isArray(older) ? older.find((x) => x?.version === mine)?.definition : undefined;
  return found ? { wf: found, missing: false } : { wf: newest, missing: true };
}

/** The workflow of this visit. A version the phone does not have: the newest, whose actions the server maps. */
export function visitWorkflowOf(boot: VisitWorkflows, visit: Versioned): WorkflowDef | null {
  return lookUp(boot, visit).wf;
}
/** The visit names a version that is neither the newest nor among the older ones: the bootstrap has to be read again. */
export function visitWorkflowMissing(boot: VisitWorkflows, visit: Versioned): boolean {
  return lookUp(boot, visit).missing;
}

/**
 * The name of a state where the server sends only its code, without the version (a team member's day, a customer's
 * activity): the newest version, else an older one. null = a state nobody here knows; then it is left out, never its code.
 */
export function visitStateNamed(boot: VisitWorkflows, code: string): WorkflowState | null {
  if (!boot) return null;
  const older = boot.olderWorkflows?.visit;
  for (const wf of [boot.workflows.visit, ...(Array.isArray(older) ? older.map((x) => x?.definition) : [])]) {
    const s = wf && stateOf(wf, code);
    if (s) return s;
  }
  return null;
}

/** What the server said last about a visit, from its stored record; the visit's row may have changed here since. */
export type VisitServerFacts = {
  /** undefined = the record does not say (an older server, or a visit made on this phone and not sent yet) */
  planItemId?: string | null;
  flags: string[];
  workflowVersion: number | null;
  statusCategory: WorkflowState['category'] | null;
  /** The state `statusCategory` is about. */
  serverStatus: string | null;
};
const CATEGORIES: ReadonlySet<unknown> = new Set(['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED']);

/** `stored`: the record, or its JSON as the `data` column holds it. */
export function visitServerFacts(stored: unknown): VisitServerFacts {
  let r: Record<string, unknown> = {};
  try {
    const x: unknown = typeof stored === 'string' ? JSON.parse(stored) : stored;
    if (x && typeof x === 'object' && !Array.isArray(x)) r = x as Record<string, unknown>;
  } catch {
    // an unreadable record says nothing
  }
  return {
    ...(typeof r.planItemId === 'string' ? { planItemId: r.planItemId } : r.planItemId === null ? { planItemId: null } : {}),
    flags: flagsOf(r),
    workflowVersion: versionOf(r),
    statusCategory: CATEGORIES.has(r.statusCategory) ? (r.statusCategory as WorkflowState['category']) : null,
    serverStatus: typeof r.status === 'string' ? r.status : null,
  };
}

/**
 * What the visit's state means. The server's own word counts while the visit is in the state it was said about and no
 * change of this phone waits; otherwise the visit's workflow version answers. undefined = a state nobody here knows.
 */
export function visitCategory(
  boot: VisitWorkflows,
  v: { status: string; syncStatus?: string | null } & Partial<VisitServerFacts>,
): WorkflowState['category'] | undefined {
  const settled = !v.syncStatus || v.syncStatus === 'SYNCED';
  if (settled && v.statusCategory && v.serverStatus === v.status) return v.statusCategory;
  const wf = visitWorkflowOf(boot, v);
  return wf ? stateOf(wf, v.status)?.category : undefined;
}
