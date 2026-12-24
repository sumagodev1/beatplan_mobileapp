/**
 * PHASE9_CONTRACT §3.4 / §4 / §7 / §8 — offline operations of the new push entities, built and checked on the phone
 * (the server checks everything again). Phase 10 screens call these through app actions; Phase 9 ships them tested so
 * the screens only add UI. Each builder returns the outbox op + the local record written in the same transaction.
 *
 * Only shape checks here (required fields, dates in order, limits of the contract). Business rules — balances, windows,
 * evidence per category, caps — are tenant data the server applies (REJECTED / EVIDENCE_REQUIRED come back visible).
 */
import type { NewOperation } from '../sync/types';
import { LOCAL_CORRECTIONS } from './records';

type R = Record<string, unknown>;
export type FieldOp = { op: NewOperation; local: { entity: string; id: string; dataset: string; record: R } | null };

export class FieldOpError extends Error {
  constructor(public readonly path: string, public readonly code: 'REQUIRED' | 'INVALID' | 'TOO_MANY' | 'ORDER' | 'EMPTY') {
    super(`${path}: ${code}`);
    this.name = 'FieldOpError';
  }
}

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const need = (cond: unknown, path: string, code: FieldOpError['code'] = 'REQUIRED') => {
  if (!cond) throw new FieldOpError(path, code);
};

// §4 Leave request (CREATE / ACTION cancel) ---------------------------------------------------------------------
export type LeaveInput = { typeCode: string; fromDate: string; toDate: string; fromHalf?: 'FIRST' | 'SECOND' | null; toHalf?: 'FIRST' | 'SECOND' | null; reason: string; documentFileId?: string | null };
export function leaveRequestOp(id: string, input: LeaveInput): FieldOp {
  need(text(input.typeCode), 'typeCode');
  need(isDate(input.fromDate), 'fromDate', 'INVALID');
  need(isDate(input.toDate), 'toDate', 'INVALID');
  need(input.fromDate <= input.toDate, 'toDate', 'ORDER');
  need(text(input.reason), 'reason');
  const payload: R = {
    typeCode: input.typeCode, fromDate: input.fromDate, toDate: input.toDate, reason: text(input.reason),
    ...(input.fromHalf ? { fromHalf: input.fromHalf } : {}), ...(input.toHalf ? { toHalf: input.toHalf } : {}),
    ...(input.documentFileId ? { documentFileId: input.documentFileId } : {}),
  };
  return {
    op: { entity: 'leave_request', entityId: id, op: 'CREATE', payload, baseVersion: null },
    // Local copy until the server's arrives: no status of its own (the screen shows "waiting to sync").
    local: { entity: 'leave_request', id, dataset: 'leave', record: { id, ...payload } },
  };
}
export function cancelOp(entity: 'leave_request' | 'attendance_correction', id: string, version: number | null, comment?: string | null): FieldOp {
  const c = text(comment);
  return { op: { entity, entityId: id, op: 'ACTION', action: 'cancel', payload: c ? { comment: c } : {}, baseVersion: version }, local: null };
}

// §3.4 Attendance correction (CREATE) ---------------------------------------------------------------------------
export const CORRECTION_KINDS = ['MISSED_CHECK_IN', 'MISSED_CHECK_OUT', 'WRONG_TIME', 'MARK_PRESENT', 'WORK_TYPE'] as const;
export type CorrectionInput = {
  date: string; kind: (typeof CORRECTION_KINDS)[number]; requestedCheckInAt?: string | null; requestedCheckOutAt?: string | null;
  workTypeCode?: string | null; reasonCode: string; remark?: string | null; evidenceFileIds?: string[];
};
export function correctionOp(id: string, input: CorrectionInput, today: string): FieldOp {
  need(isDate(input.date), 'date', 'INVALID');
  need(input.date <= today, 'date', 'INVALID');
  need((CORRECTION_KINDS as readonly string[]).includes(input.kind), 'kind', 'INVALID');
  need(text(input.reasonCode), 'reasonCode');
  if (input.kind === 'MISSED_CHECK_IN' || input.kind === 'WRONG_TIME') need(input.requestedCheckInAt || input.requestedCheckOutAt, 'requestedCheckInAt');
  if (input.kind === 'MISSED_CHECK_OUT') need(input.requestedCheckOutAt, 'requestedCheckOutAt');
  if (input.kind === 'WORK_TYPE') need(text(input.workTypeCode), 'workTypeCode');
  need((input.evidenceFileIds ?? []).length <= 5, 'evidenceFileIds', 'TOO_MANY');
  const payload: R = { date: input.date, kind: input.kind, reasonCode: input.reasonCode };
  for (const k of ['requestedCheckInAt', 'requestedCheckOutAt', 'workTypeCode'] as const) if (input[k]) payload[k] = input[k];
  if (text(input.remark)) payload.remark = text(input.remark);
  if (input.evidenceFileIds?.length) payload.evidenceFileIds = [...input.evidenceFileIds];
  return { op: { entity: 'attendance_correction', entityId: id, op: 'CREATE', payload, baseVersion: null }, local: { entity: 'attendance_correction', id, dataset: LOCAL_CORRECTIONS, record: { id, ...payload } } };
}

// §7 Task (ACTION accept / start / submit; UPDATE progressNote) ---------------------------------------------------
export type TaskEvidence = { comment?: string | null; evidenceFileIds?: string[]; lat?: number | null; lng?: number | null; accuracyM?: number | null };
/**
 * `next` (simulator M10): the local copy moves to the transition's target state at once, so the next action of the
 * workflow can be chained offline (accept → start → submit). The ops go in order; the server's answers replace the copy.
 */
export function taskActionOp(
  id: string, action: string, version: number | null, evidence: TaskEvidence = {},
  next: { current: R; status: string; statusCategory: string | null; statusLabels?: Record<string, unknown> | null } | null = null,
): FieldOp {
  need(/^[a-z_]{1,64}$/.test(action), 'action', 'INVALID');
  const payload: R = {};
  if (text(evidence.comment)) payload.comment = text(evidence.comment);
  if (evidence.evidenceFileIds?.length) payload.evidenceFileIds = [...evidence.evidenceFileIds];
  if (typeof evidence.lat === 'number' && typeof evidence.lng === 'number') Object.assign(payload, { lat: evidence.lat, lng: evidence.lng });
  if (typeof evidence.accuracyM === 'number') payload.accuracyM = evidence.accuracyM;
  return {
    op: { entity: 'task', entityId: id, op: 'ACTION', action, payload, baseVersion: version },
    local: next ? { entity: 'task', id, dataset: 'tasks', record: { ...next.current, status: next.status, statusCategory: next.statusCategory, statusLabels: next.statusLabels ?? null } } : null,
  };
}
export function taskProgressOp(id: string, version: number | null, progressNote: string): FieldOp {
  need(text(progressNote), 'progressNote');
  return { op: { entity: 'task', entityId: id, op: 'UPDATE', payload: { progressNote: text(progressNote) }, baseVersion: version }, local: null };
}

// §8 Expense claim (CREATE / UPDATE whole draft, ACTION submit | withdraw) ----------------------------------------
/** §11.8 `ExpenseItemInput` (the phone always sends its own item id, kept across saves). */
export type ExpenseItemInput = {
  id: string; typeCode: string; date: string; amount: number; description?: string | null; distanceKm?: number | null; customerId?: string | null;
  visitId?: string | null; receiptFileIds?: string[]; customData?: Record<string, unknown>;
};
/** §11.8 `ExpenseClaimDraft` without `id` (the claim id is the op's entityId). */
export type ExpenseDraftInput = { title?: string | null; periodFrom: string; periodTo: string; items: ExpenseItemInput[]; customData?: Record<string, unknown> };
/** §11.8 limits (the server checks again). */
export const EXPENSE_LIMITS = { items: 100, receiptsPerItem: 5, maxAmount: 10_000_000, maxDistanceKm: 5000 } as const;
/** `existing` null = a new claim (CREATE); else UPDATE on top of `existing.version` (null while the CREATE is queued). */
export function expenseDraftOp(id: string, draft: ExpenseDraftInput, existing: { version: number | null } | null): FieldOp {
  need(isDate(draft.periodFrom), 'periodFrom', 'INVALID');
  need(isDate(draft.periodTo), 'periodTo', 'INVALID');
  need(draft.periodFrom <= draft.periodTo, 'periodTo', 'ORDER');
  need(draft.items.length <= EXPENSE_LIMITS.items, 'items', 'TOO_MANY');
  const items = draft.items.map((i, n) => {
    need(text(i.typeCode), `items.${n}.typeCode`);
    need(isDate(i.date), `items.${n}.date`, 'INVALID');
    need(typeof i.amount === 'number' && Number.isFinite(i.amount) && i.amount >= 0 && i.amount <= EXPENSE_LIMITS.maxAmount, `items.${n}.amount`, 'INVALID');
    need(i.distanceKm == null || (i.distanceKm >= 0 && i.distanceKm <= EXPENSE_LIMITS.maxDistanceKm), `items.${n}.distanceKm`, 'INVALID');
    need((i.receiptFileIds ?? []).length <= EXPENSE_LIMITS.receiptsPerItem, `items.${n}.receiptFileIds`, 'TOO_MANY');
    const o: R = { id: i.id, typeCode: i.typeCode, date: i.date, amount: i.amount };
    if (text(i.description)) o.description = text(i.description);
    for (const k of ['distanceKm', 'customerId', 'visitId'] as const) if (i[k] != null) o[k] = i[k];
    if (i.receiptFileIds?.length) o.receiptFileIds = [...i.receiptFileIds];
    if (i.customData && Object.keys(i.customData).length) o.customData = { ...i.customData };
    return o;
  });
  const payload: R = { periodFrom: draft.periodFrom, periodTo: draft.periodTo, items, ...(text(draft.title) ? { title: text(draft.title) } : {}) };
  if (draft.customData && Object.keys(draft.customData).length) payload.customData = { ...draft.customData };
  return {
    op: { entity: 'expense_claim', entityId: id, op: existing ? 'UPDATE' : 'CREATE', payload, baseVersion: existing?.version ?? null },
    local: { entity: 'expense_claim', id, dataset: 'expenses', record: { id, ...payload, itemCount: items.length, totalAmount: items.reduce((n, i) => n + (i.amount as number), 0) } },
  };
}
/** §11.8 ACTION submit / withdraw `{ comment? }` (withdraw of a DRAFT cancels it). */
export function expenseActionOp(id: string, action: 'submit' | 'withdraw', version: number | null, comment?: string | null): FieldOp {
  return { op: { entity: 'expense_claim', entityId: id, op: 'ACTION', action, payload: text(comment) ? { comment: text(comment) } : {}, baseVersion: version }, local: null };
}

// PHASE10 §11.2 Custom records (entity_record CREATE / UPDATE / ACTION transition) and form submissions ------------
/** Record CREATE: the phone names the record id; owner / node are decided by the server's scope. */
export function entityRecordCreateOp(id: string, entityKey: string, data: R, now: string): FieldOp {
  need(/^[a-z][a-zA-Z0-9_-]{1,39}$/.test(entityKey), 'entityKey', 'INVALID');
  const payload: R = { entityKey, data: { ...data } };
  return {
    op: { entity: 'entity_record', entityId: id, op: 'CREATE', payload, baseVersion: null },
    // Local copy until the server's arrives (no state / title of its own: "waiting to sync").
    local: { entity: 'entity_record', id, dataset: 'entity_records', record: { id, entityKey, data: { ...data }, stateKey: null, version: 0, createdAt: now, updatedAt: now } },
  };
}
/** Record UPDATE: only the changed keys (`null` clears a key), against the version edited. */
export function entityRecordUpdateOp(id: string, baseVersion: number | null, changed: R, current: R): FieldOp {
  need(Object.keys(changed).length > 0, 'data', 'EMPTY');
  return {
    op: { entity: 'entity_record', entityId: id, op: 'UPDATE', payload: { data: { ...changed } }, baseVersion },
    local: { entity: 'entity_record', id, dataset: 'entity_records', record: { ...current, data: { ...((current.data as R | undefined) ?? {}), ...changed } } },
  };
}
export function entityRecordTransitionOp(id: string, baseVersion: number | null, transitionKey: string, comment?: string | null): FieldOp {
  need(/^[A-Za-z0-9_.-]{1,64}$/.test(transitionKey), 'transitionKey', 'INVALID');
  const c = text(comment);
  return { op: { entity: 'entity_record', entityId: id, op: 'ACTION', action: 'transition', payload: { transitionKey, ...(c ? { comment: c } : {}) }, baseVersion }, local: null };
}
export type FormContext = { customerId?: string | null; recordId?: string | null };
export function formSubmissionOp(id: string, formKey: string, formVersion: number | null, values: R, context: FormContext, now: string): FieldOp {
  need(/^[A-Za-z0-9_.:-]{1,64}$/.test(formKey), 'formKey', 'INVALID');
  const ctx: R = {};
  if (context.customerId) ctx.customerId = context.customerId;
  if (context.recordId) ctx.recordId = context.recordId;
  const payload: R = { formKey, values: { ...values }, ...(formVersion ? { formVersion } : {}), ...(Object.keys(ctx).length ? { context: ctx } : {}) };
  return {
    op: { entity: 'form_submission', entityId: id, op: 'CREATE', payload, baseVersion: null },
    local: { entity: 'form_submission', id, dataset: 'submissions', record: { id, formKey, formVersion, values: { ...values }, ...ctx, createdAt: now } },
  };
}

/** Keys whose value differs (deep, JSON) between the stored data and the edited values; removed keys → null. */
export function changedKeys(before: R, after: R): R {
  const out: R = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[k] === undefined ? null : before[k];
    const b = after[k] === undefined ? null : after[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = b;
  }
  return out;
}
