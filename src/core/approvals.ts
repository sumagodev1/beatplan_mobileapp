/**
 * Approvals inbox on the phone (PHASE6_CONTRACT §5/§8, BUILD_GUIDE F.3.4): list (mine + delegated to me), detail with
 * the record summary and history, approve / reject (reason mandatory) / return.
 *
 * Decisions are queued through the existing outbox (entity `approval`, op ACTION, action APPROVE / REJECT / RETURN,
 * entityId = request id, operationId = idempotency key, baseVersion = request version) and sent to
 * `POST /approvals/requests/:id/actions` — never twice (the server is idempotent on operationId), never lost (outbox
 * before network). The server wins: a request decided by someone else / re-routed comes back as a visible CONFLICT
 * whose only resolution is "keep the server decision".
 *
 * Wire shapes are parsed defensively (zod): unknown extra fields are kept, missing optional ones defaulted, so a newer
 * server never crashes the list. Pure module (no React Native imports): unit-tested.
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';
import { ApiError } from './api/types';
import type { OutboxOperation, PushRequestItem, PushResult } from './sync/types';

export const APPROVAL_ENTITY = 'approval' as const;

/** Actions the phone offers (delegate / comment / bulk are web-only in Phase 6). */
export const APPROVAL_ACTIONS = ['APPROVE', 'REJECT', 'RETURN'] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];
/** Actions whose comment (reason) is mandatory (contract: reject reason mandatory; return asks the requester to fix). */
export const REASON_REQUIRED: ReadonlySet<ApprovalAction> = new Set<ApprovalAction>(['REJECT', 'RETURN']);
export const REASON_MAX = 1000;

export type InboxBox = 'mine' | 'delegated';

const labelsSchema = z.record(z.string(), z.string()).catch({});
const personSchema = z
  .object({ id: z.string().catch(''), name: z.string().catch('') })
  .passthrough()
  .nullable()
  .catch(null);
const nullableString = z.string().nullable().optional().catch(null);

export const approvalSummarySchema = z
  .object({
    id: z.string(),
    version: z.number().int().catch(0),
    /** PENDING while a step waits; APPROVED / REJECTED / RETURNED / CANCELLED … are final (server data). */
    status: z.string().catch('PENDING'),
    entityKey: z.string().catch(''),
    entityLabels: labelsSchema.optional(),
    recordId: z.string().nullable().optional().catch(null),
    recordTitle: nullableString,
    transitionKey: nullableString,
    transitionLabels: labelsSchema.optional(),
    requester: personSchema.optional(),
    requestedAt: nullableString,
    dueAt: nullableString,
    stepOrder: z.number().nullable().optional().catch(null),
    stepCount: z.number().nullable().optional().catch(null),
    /** Delegated to me by `delegatedFrom` (inbox "delegated" box). */
    delegated: z.boolean().optional().catch(false),
    delegatedFrom: personSchema.optional(),
    amount: z.number().nullable().optional().catch(null),
    currency: nullableString,
    /** The caller may act now (approver of the current step, in scope, not self-approval). Missing = true while PENDING. */
    canAct: z.boolean().optional(),
  })
  .passthrough();
export type ApprovalSummary = z.infer<typeof approvalSummarySchema>;

const historySchema = z
  .object({
    id: z.string().catch(''),
    action: z.string().catch(''),
    actor: personSchema.optional(),
    comment: nullableString,
    at: nullableString,
    stepOrder: z.number().nullable().optional().catch(null),
    onBehalfOf: personSchema.optional(),
  })
  .passthrough();
export type ApprovalHistoryItem = z.infer<typeof historySchema>;

const stepSchema = z
  .object({
    order: z.number().catch(0),
    mode: z.string().nullable().optional().catch(null),
    status: z.string().catch('PENDING'),
    dueAt: nullableString,
    approvers: z.array(z.object({ id: z.string().catch(''), name: z.string().catch(''), decision: nullableString }).passthrough()).catch([]),
  })
  .passthrough();
export type ApprovalStep = z.infer<typeof stepSchema>;

export const approvalDetailSchema = approvalSummarySchema.extend({
  record: z
    .object({
      data: z.record(z.string(), z.unknown()).catch({}),
      formKey: nullableString,
      formVersion: z.number().nullable().optional().catch(null),
      stateKey: nullableString,
      stateLabels: labelsSchema.optional(),
    })
    .passthrough()
    .nullable()
    .optional()
    .catch(null),
  steps: z.array(stepSchema).catch([]),
  history: z.array(historySchema).catch([]),
});
export type ApprovalDetail = z.infer<typeof approvalDetailSchema>;

export type InboxPage = { items: ApprovalSummary[]; nextCursor: string | null };

/** Parses an inbox page; malformed items are dropped (and counted) instead of failing the whole list. */
export function parseInboxPage(raw: unknown): InboxPage & { dropped: number } {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(raw) ? raw : Array.isArray(obj.items) ? obj.items : [];
  const items: ApprovalSummary[] = [];
  let dropped = 0;
  for (const it of list) {
    const r = approvalSummarySchema.safeParse(it);
    if (r.success) items.push(r.data);
    else dropped++;
  }
  const next = typeof obj.nextCursor === 'string' && obj.nextCursor ? obj.nextCursor : null;
  return { items, nextCursor: next, dropped };
}

export function parseApprovalDetail(raw: unknown): ApprovalDetail {
  return approvalDetailSchema.parse(raw);
}

export function isPending(a: Pick<ApprovalSummary, 'status'>): boolean {
  return a.status === 'PENDING';
}

/** May the caller act on this request now (server flag; while pending and the flag is missing → yes, server decides). */
export function canActOn(a: Pick<ApprovalSummary, 'status' | 'canAct'>): boolean {
  return isPending(a) && a.canAct !== false;
}

/** Local reason check before queueing (the server validates again: 400 VALIDATION_FAILED). */
export function reasonError(action: ApprovalAction, comment: string): 'REQUIRED' | 'TOO_LONG' | null {
  const c = comment.trim();
  if (REASON_REQUIRED.has(action) && !c) return 'REQUIRED';
  if (c.length > REASON_MAX) return 'TOO_LONG';
  return null;
}

export type ApprovalActionBody = { action: ApprovalAction; comment: string | null; operationId: string; version: number | null };

/** Outbox op of a decision (queued before any network call). */
/** `name` is the request title, kept on the phone for the Sync centre only (never sent: see pushApprovalOp). */
export function approvalOperation(a: Pick<ApprovalSummary, 'id' | 'version'> & { recordTitle?: string | null }, action: ApprovalAction, comment: string) {
  const c = comment.trim();
  return {
    entity: APPROVAL_ENTITY,
    entityId: a.id,
    op: 'ACTION' as const,
    action,
    payload: { action, ...(c ? { comment: c } : {}), ...(a.recordTitle ? { name: a.recordTitle } : {}) },
    baseVersion: typeof a.version === 'number' ? a.version : null,
  };
}

/** Codes / statuses meaning "this request is no longer what you decided on" → CONFLICT (server wins). */
const CONFLICT_CODES = new Set([
  'CONFLICT', 'VERSION_CONFLICT', 'APPROVAL_ALREADY_DECIDED', 'APPROVAL_NOT_PENDING', 'ALREADY_DECIDED', 'INVALID_TRANSITION', 'STEP_ALREADY_DECIDED',
]);
/** Kept on the phone until the organization turns the module / subscription back on (held, same operationId). */
const HELD_CODES = new Set(['MODULE_NOT_ENABLED', 'SUBSCRIPTION_EXPIRED']);
/** These stop the whole sync run (version gate, maintenance, device, session) — rethrown to the engine. */
const BLOCKING_CODES = new Set(['FORCE_UPDATE_REQUIRED', 'MAINTENANCE_BLOCKED', 'DEVICE_REVOKED', 'UNAUTHENTICATED']);

export type ApprovalTransportApi = {
  approvalAction(id: string, body: ApprovalActionBody): Promise<{ request: unknown; replayed?: boolean }>;
  approvalRequest(id: string): Promise<unknown>;
};

/** A request as stored for an outbox result (summary fields + version). */
function asRecord(raw: unknown): Record<string, unknown> | undefined {
  const r = approvalSummarySchema.safeParse(raw);
  return r.success ? (r.data as Record<string, unknown>) : undefined;
}

/**
 * Sends one queued decision and maps the HTTP outcome to a push result (same statuses as /mobile/sync/push):
 *  2xx → ACCEPTED (replayed → DUPLICATE_ALREADY_PROCESSED) with the server request as serverRecord;
 *  409 / already decided / not pending → CONFLICT with the current request (fetched when the error has none);
 *  403 FORBIDDEN … / 404 / 400 → REJECTED (FAILED, visible with its code); module / subscription off → BLOCKED_BY_POLICY;
 *  network / timeout / 5xx / 429 → RETRYABLE_FAILURE (backoff, same operationId). Blocking codes are rethrown.
 */
export async function pushApprovalOp(api: ApprovalTransportApi, op: PushRequestItem): Promise<PushResult> {
  const action = String(op.action ?? (op.payload as { action?: unknown }).action ?? '') as ApprovalAction;
  const comment = typeof op.payload.comment === 'string' ? op.payload.comment : null;
  try {
    const res = await api.approvalAction(op.entityId, { action, comment, operationId: op.operationId, version: op.baseVersion });
    const record = asRecord(res.request);
    return {
      operationId: op.operationId,
      status: res.replayed ? 'DUPLICATE_ALREADY_PROCESSED' : 'ACCEPTED',
      ...(record ? { serverRecord: record, serverVersion: Number(record.version) } : {}),
    };
  } catch (e) {
    if (!(e instanceof ApiError)) return { operationId: op.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'NETWORK_ERROR', message: String(e) } };
    if (BLOCKING_CODES.has(e.code)) throw e;
    const details = (e.details && typeof e.details === 'object' ? e.details : undefined) as Record<string, unknown> | undefined;
    const error = { code: e.code, message: e.message, ...(details ? { details } : {}) };
    if (CONFLICT_CODES.has(e.code) || e.status === 409) {
      let current = asRecord(details?.request ?? details?.current);
      if (!current) current = await api.approvalRequest(op.entityId).then(asRecord, () => undefined);
      return {
        operationId: op.operationId,
        status: 'CONFLICT',
        ...(current ? { serverRecord: current, serverVersion: Number(current.version) } : {}),
        error: { ...error, code: 'CONFLICT' },
      };
    }
    if (HELD_CODES.has(e.code)) return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error };
    if (e.retryable || (e.status ?? 0) >= 500 || e.code === 'NETWORK_ERROR' || e.code === 'TIMEOUT' || e.code === 'RATE_LIMITED') {
      return { operationId: op.operationId, status: 'RETRYABLE_FAILURE', error };
    }
    return { operationId: op.operationId, status: 'REJECTED', error };
  }
}

/** Splits a push batch: approval decisions go to the approvals API one by one, the rest to /mobile/sync/push. */
export async function pushMixed(
  ops: PushRequestItem[],
  syncPush: (ops: PushRequestItem[]) => Promise<PushResult[]>,
  api: ApprovalTransportApi,
): Promise<PushResult[]> {
  const approvals = ops.filter((o) => o.entity === APPROVAL_ENTITY);
  const rest = ops.filter((o) => o.entity !== APPROVAL_ENTITY);
  const results: PushResult[] = rest.length ? await syncPush(rest) : [];
  for (const op of approvals) results.push(await pushApprovalOp(api, op));
  return results;
}

/** The decision the phone holds for a request (latest outbox op not yet resolved), if any. */
export function localDecision(ops: readonly OutboxOperation[], requestId: string): OutboxOperation | null {
  const mine = ops.filter((o) => o.entity === APPROVAL_ENTITY && o.entityId === requestId && o.resolution == null);
  return mine.length ? mine.reduce((a, b) => (b.seq > a.seq ? b : a)) : null;
}

/** Title of a request: record title, else entity label + short id. */
export function approvalTitle(a: Pick<ApprovalSummary, 'recordTitle' | 'entityLabels' | 'entityKey' | 'recordId' | 'id'>, lang: string): string {
  if (a.recordTitle) return a.recordTitle;
  const l = (a.entityLabels ?? {}) as Labels & Record<string, string>;
  const entity = l[lang] || l.en || a.entityKey;
  return `${entity} ${(a.recordId ?? a.id).slice(0, 8)}`;
}
