import type { Labels, WorkflowDef, WorkflowState } from '../api/contracts';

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
  return labels[lang as keyof Labels] ?? labels.en ?? fallback;
}
