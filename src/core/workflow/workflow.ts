import type { Labels, WorkflowDef, WorkflowState, WorkflowTransition } from '../api/contracts';

/** Workflow helpers: statuses and transitions come from tenant configuration, never from code. */
export function canTransition(wf: WorkflowDef, from: string, to: string, action?: string): boolean {
  return wf.transitions.some((t) => t.from === from && t.to === to && (action === undefined || action === '' || t.action === action));
}

export function nextStateFor(wf: WorkflowDef, from: string, action: string): string | null {
  return wf.transitions.find((t) => t.from === from && t.action === action)?.to ?? null;
}

export function availableActions(wf: WorkflowDef, from: string): string[] {
  return wf.transitions.filter((t) => t.from === from).map((t) => t.action);
}

export function stateOf(wf: WorkflowDef, code: string): WorkflowState | undefined {
  return wf.states.find((s) => s.code === code);
}

export function label(labels: Labels | undefined, lang: string, fallback = ''): string {
  if (!labels) return fallback;
  return labels[lang as keyof Labels] || labels.en || fallback;
}

/**
 * Simulator round 4 L4: a code shown when no tenant label is on the phone (a value retired from the master list, a
 * record kept from before the lists loaded) — as words ("CASUAL_LEAVE" → "Casual leave"), never the raw code.
 */
export function codeWords(code: string): string {
  return code.toLowerCase().replace(/_/g, ' ').replace(/^\p{L}/u, (c) => c.toUpperCase());
}
/** Labels that name something in `lang` (or en): an empty object or blank values do not count. */
export function hasLabel(labels: Labels | null | undefined, lang: string): labels is Labels {
  return !!labels && !!(labels[lang as keyof Labels] || labels.en);
}

/** The transition `action` leaves `from` by (null = not allowed from there). */
export function transitionFor(wf: WorkflowDef, from: string, action: string): WorkflowTransition | null {
  return wf.transitions.find((t) => t.from === from && t.action === action) ?? null;
}

/** PHASE7 §11.7.4: the transition needs a comment (`reasonRequired` or `evidence.comment`), sent as `payload.comment`. */
export function needsComment(t: Pick<WorkflowTransition, 'reasonRequired' | 'evidence'> | null | undefined): boolean {
  return !!t && (t.reasonRequired === true || t.evidence?.comment === true);
}

/** PHASE7 §11.7.4: the transition needs the check-in coordinates (`evidence.gps`). */
export function needsGps(t: Pick<WorkflowTransition, 'evidence'> | null | undefined): boolean {
  return !!t && t.evidence?.gps === true;
}

/** Name of an action: the transition's own labels (tenant data), else the label of the state it leads to. */
export function actionLabel(wf: WorkflowDef, action: string, lang: string, from?: string): string | null {
  const t = (from !== undefined ? transitionFor(wf, from, action) : null) ?? wf.transitions.find((x) => x.action === action && x.labels);
  if (t?.labels && Object.keys(t.labels).length) return label(t.labels, lang, action);
  return null;
}

/** First OPEN state: where a planned visit starts (the server's default when `payload.status` is absent). */
export function initialState(wf: WorkflowDef): WorkflowState | undefined {
  return wf.states.find((s) => s.category === 'OPEN');
}

/**
 * PHASE7 §11.7.4: the state an unplanned visit is created in — an OPEN state no transition leads to, other than the
 * initial state (seed: UNPLANNED). Several → the seeded code when present, else the first. None → the tenant's workflow
 * has no unplanned entry, and the phone does not offer one.
 */
export function unplannedEntryState(wf: WorkflowDef): WorkflowState | null {
  const targets = new Set(wf.transitions.map((t) => t.to));
  const first = initialState(wf);
  const entries = wf.states.filter((s) => s.category === 'OPEN' && s.code !== first?.code && !targets.has(s.code));
  return entries.find((s) => s.code === 'UNPLANNED') ?? entries[0] ?? null;
}
