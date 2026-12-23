/**
 * PHASE10 §11.2 / N.10 — tolerant readers of the custom-record shapes the phone shows: published entities
 * (`GET /entities`: definition schema, permissions `can`, published workflow), records (`EntityRecord`, pulled via
 * `entity_records` or read online), a record's workflow (`GET /entities/:key/records/:id/workflow`) and published
 * forms. Unknown extra fields are ignored; a row this build cannot read is dropped from lists, never crashing a screen.
 */
import { z } from 'zod';

const labels = z.record(z.string(), z.string()).catch({});
const strOrNull = z.string().nullable().catch(null);
const num = z.number().catch(0);

export const workflowStateSchema = z.object({ code: z.string().min(1), labels, category: z.string().catch('OPEN'), color: strOrNull.optional().catch(null), initial: z.boolean().optional().catch(undefined) });
export const publishedTransitionSchema = z.object({ action: z.string().min(1), from: z.string(), to: z.string(), labels });
export const publishedWorkflowSchema = z.object({
  key: z.string(),
  version: num,
  states: z.array(workflowStateSchema).catch([]),
  transitions: z.array(publishedTransitionSchema).catch([]),
});
export type PublishedWorkflow = z.infer<typeof publishedWorkflowSchema>;

export const publishedEntitySchema = z.object({
  key: z.string().min(1),
  labels,
  pluralLabels: labels,
  icon: strOrNull,
  version: num,
  definition: z.object({
    schema: z.unknown(),
    titleTemplate: z.string().optional().catch(undefined),
    listColumns: z.array(z.string()).catch([]),
    mobileOffline: z.boolean().catch(false),
    autoNumber: z.object({ field: z.string() }).nullable().optional().catch(null),
  }),
  can: z.object({ view: z.boolean().catch(false), create: z.boolean().catch(false), update: z.boolean().catch(false) }).catch({ view: false, create: false, update: false }),
  workflow: publishedWorkflowSchema.nullable().catch(null),
});
export type PublishedEntity = z.infer<typeof publishedEntitySchema>;

function rows<T>(schema: z.ZodType<T>, raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const r of raw) {
    const p = schema.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out;
}
export const parsePublishedEntities = (raw: unknown) => (Array.isArray(raw) ? rows(publishedEntitySchema, raw) : null);

export const entityRecordSchema = z.object({
  id: z.string().min(1),
  entityKey: z.string().min(1),
  title: z.string().catch(''),
  data: z.record(z.string(), z.unknown()).catch({}),
  stateKey: strOrNull,
  pendingApprovalRequestId: strOrNull,
  lockedFields: z.array(z.string()).catch([]),
  ownerUserId: strOrNull,
  createdBy: strOrNull,
  version: num,
  createdAt: strOrNull,
  updatedAt: strOrNull,
});
export type EntityRecordView = z.infer<typeof entityRecordSchema>;
export const parseEntityRecords = (raw: unknown) => rows(entityRecordSchema, raw);

export const availableTransitionSchema = z.object({
  action: z.string().min(1),
  to: z.string(),
  labels,
  reasonRequired: z.boolean().catch(false),
  needsApproval: z.boolean().catch(false),
});
export const recordWorkflowSchema = z.object({
  state: z.object({ code: z.string(), labels, category: z.string().catch('OPEN') }).nullable().catch(null),
  pendingApprovalRequestId: strOrNull,
  available: z.array(availableTransitionSchema).catch([]),
});
export type RecordWorkflow = z.infer<typeof recordWorkflowSchema>;

/** `GET /forms/:key/published` (only what the phone needs). */
export const publishedFormSchema = z.object({
  key: z.string().min(1),
  version: num,
  labels,
  description: labels.optional().catch({}),
  purpose: z.string().catch('custom'),
  entityKey: strOrNull.optional().catch(null),
  schema: z.unknown(),
});
export type PublishedFormView = z.infer<typeof publishedFormSchema>;

/**
 * Simulator round 5 H3 audit: the state a new record starts in (the server's `initialStateOf`: the state marked initial,
 * else the first) — what form rules on `$ctx.state` see for a record not on the server yet. Null without a workflow.
 */
export function initialRecordState(wf: PublishedWorkflow | null | undefined): string | null {
  if (!wf?.states.length) return null;
  return (wf.states.find((s) => s.initial === true) ?? wf.states[0]!).code;
}

/** Transitions a record may take offline: the published workflow from its state (the server checks permission / guard). */
export function offlineTransitions(wf: PublishedWorkflow | null | undefined, stateKey: string | null): PublishedWorkflow['transitions'] {
  if (!wf || !stateKey) return [];
  return wf.transitions.filter((t) => t.from === stateKey);
}

/** Record title: server title, else the first text value of the list columns, else null (the screen says "Untitled"). */
export function recordTitle(r: Pick<EntityRecordView, 'title' | 'data'>, columns: readonly string[]): string | null {
  if (r.title?.trim()) return r.title.trim();
  for (const c of columns) {
    const v = r.data[c];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return null;
}
