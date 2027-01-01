/**
 * PHASE10 §11.9 — read models of the own-work and customer-page routes: photos, activity, task comments and my form
 * submissions. Tolerant parsing: an item this build cannot read is left out, never shown half-read.
 */
import { z } from 'zod';

const nStr = z.string().nullable().catch(null);
const rows = <T>(item: z.ZodType<T>) =>
  z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = item.safeParse(x); return r.success ? [r.data] : []; }));

// ---- Customer photos (`GET /mobile/customers/:id/photos`) --------------------------------------------------------
/** PHASE11 §4.2d: the position inside this photo could not be removed; closed to whoever may not see positions. */
export const PHOTO_CLOSED = 'POSITION_NOT_REMOVABLE';
/** `downloadUrl` lives a few minutes: kept in memory for the open screen only, never written to the phone. */
export const customerPhotoSchema = z.object({
  fileId: z.string().min(1), purpose: z.string().catch(''), contentType: z.string().catch(''), createdAt: nStr,
  /** null with `reason` PHOTO_CLOSED: shown as a closed photo. Any other entry without a link is skipped, as before. */
  downloadUrl: z.string().min(1).nullable(), expiresAt: nStr, reason: z.string().optional().catch(undefined),
}).refine((p) => p.downloadUrl !== null || p.reason === PHOTO_CLOSED);
export type CustomerPhoto = z.infer<typeof customerPhotoSchema>;
export const customerPhotosSchema = z.object({ items: rows(customerPhotoSchema) });

/** Have the links of a list run out (any of them)? An unreadable time counts as still valid: the picture decides. */
export function linksExpired(photos: readonly Pick<CustomerPhoto, 'expiresAt'>[], now: number): boolean {
  return photos.some((p) => { const at = p.expiresAt ? Date.parse(p.expiresAt) : NaN; return Number.isFinite(at) && at <= now; });
}

// ---- Customer activity (`GET /mobile/customers/:id/timeline`) ----------------------------------------------------
export const customerTimelineItemSchema = z.object({
  kind: z.string(), at: z.string(), title: z.string().catch(''), statusCode: nStr, actorName: nStr, refId: z.string().catch(''),
  /** Backend f7bdeee: only a day is known (a planned visit) — show `date`, never a time from `at` (it was 05:30). */
  dateOnly: z.boolean().catch(false).default(false),
  date: nStr.default(null),
});
export type CustomerTimelineItem = z.infer<typeof customerTimelineItemSchema>;
export const customerTimelineSchema = z.object({ items: rows(customerTimelineItemSchema), nextCursor: nStr });
export type CustomerTimelinePage = z.infer<typeof customerTimelineSchema>;

// ---- My form submissions (`GET /mobile/forms/submissions`) -------------------------------------------------------
const values = z.record(z.string(), z.unknown());
export const mySubmissionSchema = z.object({
  id: z.string().min(1), formKey: z.string().min(1), formVersion: z.number().nullable().catch(null), operationId: nStr,
  data: values.catch({}), createdAt: z.string().catch(''), clientTime: nStr,
  formLabels: z.record(z.string(), z.string()).nullable().catch(null),
  /** The {{customer}} it was filled for (server `customerId`; on the phone the form's context). */
  customerId: nStr.default(null),
  /** Backend c18625c: the {{customer}}'s name as the server has it (visit form submissions too); null on older servers. */
  customerName: nStr.default(null),
});
export type MySubmission = z.infer<typeof mySubmissionSchema>;
export type MySubmissionPage = { items: MySubmission[]; nextCursor: string | null };
export const mySubmissionsSchema = rows(mySubmissionSchema);
/** Kept page (offline copy) as this build wrote it. */
export const mySubmissionPageSchema = z.object({ items: mySubmissionsSchema, nextCursor: nStr });

/** The page as sent: `{ data: [], nextCursor, hasMore }`, or the rows with the cursor in the envelope's `pagination`. */
export function parseSubmissionPage(body: unknown, pagination: unknown): MySubmissionPage {
  const inner = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const page = (inner ?? pagination ?? {}) as Record<string, unknown>;
  const next = page.hasMore === false || typeof page.nextCursor !== 'string' ? null : page.nextCursor;
  return { items: mySubmissionsSchema.parse(inner ? inner.data : body), nextCursor: next };
}

/** A submission stored on this phone: as filled in (`values`) or, once accepted, the server's record (`data`). */
export function localSubmission(record: Record<string, unknown>, id: string): MySubmission | null {
  const r = mySubmissionSchema.safeParse({ ...record, id: typeof record.id === 'string' && record.id ? record.id : id, data: record.data ?? record.values ?? {} });
  return r.success ? r.data : null;
}

export type SubmissionRow<S> = { item: MySubmission; sync: S | null };
/**
 * One list, newest first, no doubles: a submission has the same id on the phone and on the server. What the server
 * has wins; a copy on the phone is added while it waits / failed, or when the server's pages do not reach it.
 */
export function mergeSubmissions<S>(server: readonly MySubmission[], local: readonly SubmissionRow<S>[]): SubmissionRow<S>[] {
  const seen = new Set(server.flatMap((s) => [s.id, ...(s.operationId ? [s.operationId] : [])]));
  const extra = local.filter((l) => !seen.has(l.item.id));
  return [...server.map((item) => ({ item, sync: null })), ...extra].sort((a, b) => timeOf(b.item) - timeOf(a.item));
}
const timeOf = (s: MySubmission) => Date.parse(s.createdAt) || 0;

// ---- Task comments -----------------------------------------------------------------------------------------------
export type TaskComment = { id: string; body: string; actorName: string | null; at: string };
/** A comment written on this phone. `id` is its idempotency key: every resend carries the same one. */
export const queuedCommentSchema = z.object({
  taskId: z.string().min(1), body: z.string().min(1), createdAt: z.string(),
  state: z.enum(['WAITING', 'FAILED', 'SENT', 'UNCONFIRMED']), errorCode: nStr, errorDetails: values.nullable().catch(null),
  /** When the server took it (phone clock). Shown until the thread is read again after this. */
  sentAt: z.number().nullable().catch(null),
  /**
   * Third review of 12f7f38 (9), round 5 (4): the first try whose result is unclear (RESULT_UNKNOWN, a timeout, a lost
   * connection), phone clock.
   * After RESULT_UNKNOWN_ASK_AFTER_MS the comment becomes UNCONFIRMED and waits for the person's decision.
   */
  unknownSince: z.number().nullable().optional().catch(null),
  /**
   * Review of e7b22d3 (4): the server's history entry this comment was found as (looked up after unclear answers).
   * One entry stands for one comment only.
   */
  serverEntryId: z.string().nullable().optional().catch(null),
  /** Its place in the queue, given when it is written and never changed (comments of older builds have none: before all). */
  no: z.number().nullable().optional().catch(null),
});
export type QueuedComment = z.infer<typeof queuedCommentSchema> & { id: string };
/** The order in which comments were written: by their number, so that neither the same millisecond nor a clock set back swaps two. */
export const inOrderWritten = (a: Pick<QueuedComment, 'no' | 'createdAt'>, b: Pick<QueuedComment, 'no' | 'createdAt'>): number =>
  (a.no ?? 0) - (b.no ?? 0) || a.createdAt.localeCompare(b.createdAt);

/**
 * Round 5 (5): a waiting comment that is held because an earlier comment of its task could not be confirmed and waits
 * for the person's decision (the queue sends a task's comments in order).
 */
export function waitsBehindUnconfirmed(queue: readonly QueuedComment[], c: QueuedComment): boolean {
  return c.state === 'WAITING' && queue.some((x) => x.taskId === c.taskId && x.state === 'UNCONFIRMED' && x.id !== c.id && inOrderWritten(x, c) <= 0);
}

/** What the thread adds from this phone: waiting, refused, and sent since the thread was read. */
export function phoneComments(queue: readonly QueuedComment[], threadReadAt: number | null): QueuedComment[] {
  return queue.filter((c) => c.state !== 'SENT' || threadReadAt === null || threadReadAt < (c.sentAt ?? 0));
}

/** Comments of a task's history, oldest first. */
export function commentsOf(history: readonly { id: string; kind: string; comment: string | null; actorName: string | null; at: string }[]): TaskComment[] {
  return history.filter((h) => h.kind === 'COMMENT' && !!h.comment?.trim())
    .map((h) => ({ id: h.id || h.at, body: h.comment!, actorName: h.actorName, at: h.at }))
    .sort((a, b) => a.at.localeCompare(b.at));
}
