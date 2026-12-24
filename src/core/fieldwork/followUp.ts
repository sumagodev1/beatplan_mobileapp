/**
 * P10-B2 — the optional follow-up of a completion (`VisitActionPayload.followUp`, beatplan_back visit-execution
 * `followUp`): VISIT = a follow-up visit placed in the person's plan on that day (purpose = the chosen one, else the
 * visit's); TASK = a task for the visit owner due at the end of that day (category = the chosen one, else the server's
 * first category). The server never refuses a completion for the date: a day before the organization-local day of the
 * completion is moved to that day (event FOLLOW_UP_DATE_ADJUSTED).
 *
 * The phone keeps what the person asked for next to the visit (`_followUpRequested`, phone-only, kept across pulls) and,
 * once the completion is on the server, looks for the record the server made among the pulled data: the task whose
 * `visitId` is this visit, or the plan item that follows this visit's plan item (else the next FOLLOW_UP item for the
 * same customer on / after the asked day). A new completion replaces the request; a completion the server's copy
 * replaced (keep server / removed) takes it away. The visit's event trail is a web read, so an adjusted date is told by comparing
 * the record's day with the asked day.
 */
import type { VisitFollowUpWire } from './visitWire';

export const FOLLOW_UP_REQUESTED_KEY = '_followUpRequested';
export type FollowUpKind = VisitFollowUpWire['kind'];
export type FollowUpRequest = VisitFollowUpWire & { at: string };

export type FollowUpDraft = { kind: FollowUpKind | null; date: string | null; note: string; purposeCode: string | null; taskCategoryCode: string | null };
export const EMPTY_FOLLOW_UP: FollowUpDraft = { kind: null, date: null, note: '', purposeCode: null, taskCategoryCode: null };

/** Kinds this person may ask for: TASK only with the tasks module on (the server creates the task for the visit owner). */
export function followUpKinds(modules: { visits: boolean; tasks: boolean }): FollowUpKind[] {
  return [...(modules.visits ? (['VISIT'] as const) : []), ...(modules.tasks ? (['TASK'] as const) : [])];
}

/** Field errors of the draft (i18n keys) and the wire value; null wire = no follow-up asked. */
export function followUpWire(d: FollowUpDraft, today: string): { wire: VisitFollowUpWire | null; errors: Record<string, string> } {
  if (!d.kind) return { wire: null, errors: {} };
  const errors: Record<string, string> = {};
  if (!d.date || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) errors.date = 'followUp.err.date';
  else if (d.date < today) errors.date = 'followUp.err.past';
  if (d.note.length > 1000) errors.note = 'followUp.err.note';
  if (Object.keys(errors).length) return { wire: null, errors };
  const note = d.note.trim();
  return {
    wire: {
      kind: d.kind,
      date: d.date!,
      ...(note ? { note } : {}),
      ...(d.kind === 'VISIT' && d.purposeCode ? { purposeCode: d.purposeCode } : {}),
      ...(d.kind === 'TASK' && d.taskCategoryCode ? { taskCategoryCode: d.taskCategoryCode } : {}),
    },
    errors,
  };
}

export function requestedFollowUp(extras: Record<string, unknown> | null | undefined): FollowUpRequest | null {
  const r = extras?.[FOLLOW_UP_REQUESTED_KEY] as Partial<FollowUpRequest> | undefined;
  if (!r || (r.kind !== 'VISIT' && r.kind !== 'TASK') || typeof r.date !== 'string') return null;
  return { kind: r.kind, date: r.date, note: r.note ?? null, purposeCode: r.purposeCode ?? null, taskCategoryCode: r.taskCategoryCode ?? null, at: typeof r.at === 'string' ? r.at : '' };
}

type TaskLike = { id: string; visitId: string | null; dueAt: string | null };
type ItemLike = { id: string; date: string | null; customerId: string | null; originItemId: string | null; sourceItemId: string | null; origin: { itemId?: string | null } | null; visitId: string | null; source?: string | null };

export type FollowUpResult =
  | { state: 'WAITING'; kind: FollowUpKind; date: string }
  | { state: 'CREATED'; kind: FollowUpKind; date: string; requested: string; adjusted: boolean; recordId: string }
  | { state: 'NOT_ON_PHONE'; kind: FollowUpKind; date: string };

/**
 * What became of the follow-up. `synced` = the completion op is no longer waiting / refused (the visit is as the server
 * has it). `dayOf` turns an instant into the organization-local day.
 */
export function followUpResult(
  req: FollowUpRequest,
  ctx: { synced: boolean; visitId: string; customerId: string; planItemIds: readonly string[]; tasks: readonly TaskLike[]; items: readonly ItemLike[]; dayOf: (iso: string) => string },
): FollowUpResult {
  if (!ctx.synced) return { state: 'WAITING', kind: req.kind, date: req.date };
  const done = (recordId: string, date: string): FollowUpResult => ({ state: 'CREATED', kind: req.kind, date, requested: req.date, adjusted: date !== req.date, recordId });
  if (req.kind === 'TASK') {
    const t = ctx.tasks.filter((x) => x.visitId === ctx.visitId && x.dueAt).sort((a, b) => (b.dueAt! > a.dueAt! ? 1 : -1))[0];
    return t ? done(t.id, ctx.dayOf(t.dueAt!)) : { state: 'NOT_ON_PHONE', kind: req.kind, date: req.date };
  }
  const roots = new Set(ctx.planItemIds.filter(Boolean));
  // The server only moves the day later, so earlier items of the same chain are not this follow-up.
  const others = ctx.items.filter((i) => i.date && i.date >= req.date && i.visitId !== ctx.visitId && !roots.has(i.id));
  const chained = roots.size ? others.filter((i) => (i.originItemId && roots.has(i.originItemId)) || (i.origin?.itemId && roots.has(i.origin.itemId))) : [];
  // Review 2 #5: never an ordinary (recurring) visit of the same customer — only the chained item, or one the server
  // marks as a follow-up (source FOLLOW_UP, backend 1947570).
  const pool = chained.length ? chained : others.filter((i) => i.customerId === ctx.customerId && i.source === 'FOLLOW_UP');
  const best = [...pool].sort((a, b) => a.date!.localeCompare(b.date!))[0];
  return best ? done(best.id, best.date!) : { state: 'NOT_ON_PHONE', kind: req.kind, date: req.date };
}
