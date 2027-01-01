/**
 * Approvals on the phone (PHASE6_CONTRACT §11.6, BUILD_GUIDE F.3.4 / F.7): inbox (`box=mine` = waiting for me,
 * `box=delegated` = the subset where I am a delegate), request detail (record rendered with the form schema the server
 * sends, steps with the reason each approver was chosen, history) and approve / reject (reason) / return (reason).
 *
 * Decisions are ONLINE-ONLY (F.7: approvals require online). They never enter the offline outbox: the screen disables
 * the buttons while offline, and a decision is sent at once to `POST /approvals/requests/:id/actions` with
 * `{ action, operationId, version, comment? }`. A retry after a lost answer reuses the same operationId (the server
 * replays it, `replayed: true`), so a decision is never applied twice. The inbox and details stay readable offline
 * from the phone's cache.
 *
 * Errors are read as `error.code` + `details.reason` (no approval-specific codes exist):
 *  - CONFLICT  ALREADY_DECIDED / REQUEST_CHANGED → the request moved on: the server copy wins and is shown;
 *  - CONFLICT  OPERATION_ID_REUSED / NO_APPROVER;
 *  - FORBIDDEN NOT_APPROVER (optionally `scope: OUT_OF_SCOPE`) / SELF_APPROVAL_FORBIDDEN / NOT_REQUESTER.
 *
 * Wire shapes are parsed defensively (zod `.catch` defaults): a newer server never crashes the list. Pure module (no
 * React Native imports): unit-tested.
 */
import { z } from 'zod';
import { ApiError } from './api/types';
import type { OutboxOperation } from './sync/types';

/** Outbox entity of decisions queued by builds before 2026-12-16 (dropped at start, see legacyApprovalNotes). */
export const LEGACY_APPROVAL_ENTITY = 'approval' as const;

/** Actions the phone offers (delegate / comment / cancel / bulk are web-only in Phase 6). */
export const APPROVAL_ACTIONS = ['APPROVE', 'REJECT', 'RETURN'] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];
/** Actions whose comment is mandatory (§11.6 action check 4: REJECT / RETURN / DELEGATE / COMMENT). */
export const REASON_REQUIRED: ReadonlySet<ApprovalAction> = new Set<ApprovalAction>(['REJECT', 'RETURN']);
/** ApprovalActionRequest.comment maxLength (openapi). */
export const REASON_MAX = 2000;

export type InboxBox = 'mine' | 'delegated';
/** PHASE10 §4: the online-only boxes — my own requests (with Cancel) and the ones I decided. */
export type ApprovalBox = InboxBox | 'requested' | 'decided';
/** PHASE10 §4: actions beyond the decision (comment / cancel / delegate), each online + idempotent. */
export type ApprovalOtherAction = 'COMMENT' | 'CANCEL' | 'DELEGATE';
export const INBOX_BOXES: readonly InboxBox[] = ['mine', 'delegated'];
/** Which tab an inbox item belongs to: `delegated` when my pending part is as a delegate (review M8). */
export function inboxBoxOf(item: Pick<ApprovalSummary, 'mine'>): InboxBox {
  return item.mine?.delegatedFrom || item.mine?.via === 'DELEGATED' ? 'delegated' : 'mine';
}

const str = z.string().catch('');
const nullableStr = z.string().nullable().catch(null);
const int = z.number().int().catch(0);
const person = z.object({ id: str, name: str });
const nullablePerson = person.nullable().catch(null);

const stepSummarySchema = z
  .object({
    /** 0-based index of the CURRENT step. */
    index: int,
    count: int,
    mode: z.enum(['ANY', 'ALL']).catch('ANY'),
    dueAt: nullableStr,
    overdue: z.boolean().catch(false),
  })
  .catch({ index: 0, count: 0, mode: 'ANY', dueAt: null, overdue: false });

const mineSchema = z.object({ via: str, delegatedFrom: nullablePerson }).nullable().catch(null);

/**
 * PHASE7 §11.7.3: display labels `{en, hi?, mr?}` the server resolves (entity, action, states, rule); `{}` = none, the
 * client falls back to the key. A malformed value reads as `{}`.
 */
const labelsSchema = z.record(z.string(), z.string()).catch({});

/** `ApprovalInboxItem` (§11.6). */
const strOrNullCatch = z.string().nullable().catch(null);
export const approvalSummarySchema = z.object({
  id: z.string(),
  title: str,
  entityKey: str,
  recordId: str,
  /** The transition action that turned into this request. */
  action: str,
  fromState: nullableStr,
  toState: nullableStr,
  /** PENDING | APPROVED | REJECTED | RETURNED | CANCELLED (an unknown newer status is shown by its code). */
  status: z.string().catch('PENDING'),
  requester: person.catch({ id: '', name: '' }),
  ruleKey: str,
  entityLabels: labelsSchema,
  actionLabels: labelsSchema,
  fromStateLabels: labelsSchema,
  toStateLabels: labelsSchema,
  ruleLabels: labelsSchema,
  step: stepSummarySchema,
  /** My pending part in the current step (null = nothing waits for me). */
  mine: mineSchema,
  version: int,
  createdAt: str,
  updatedAt: str,
  /** PHASE9 §11.9: period / amount / subject of the record (leave, claim, correction, plan, unplanned visit …); null = none. */
  period: z.object({ start: z.string(), end: z.string(), label: z.string().catch('') }).nullable().catch(null),
  amount: z.object({ value: z.number(), currency: z.string().catch('') }).nullable().catch(null),
  subject: z.object({ id: z.string(), name: z.string().catch('') }).nullable().catch(null),
  /**
   * Backend 115cb33 `ApprovalFacts`: the structured subject (master codes, ISO days) rendered with masters and the
   * organization's formats — the title is then plain. null = a server / cached copy from before facts.
   */
  facts: z
    .object({
      leaveTypeCode: strOrNullCatch, from: strOrNullCatch, to: strOrNullCatch, date: strOrNullCatch, days: z.number().nullable().catch(null),
      kindCode: strOrNullCatch, reasonCode: strOrNullCatch, categoryCode: strOrNullCatch, purposeCode: strOrNullCatch, dueAt: strOrNullCatch, number: strOrNullCatch,
    })
    .nullable()
    .catch(null),
  /**
   * Backend f7bdeee: the title in parts (person, customer, number, period kind, free text) so the phone builds it in its
   * own language; null = an older server (the server's `title` is shown).
   */
  titleParts: z
    .object({
      personName: strOrNullCatch, customerName: strOrNullCatch, number: strOrNullCatch,
      periodKind: z.enum(['DAY', 'WEEK', 'MONTH', 'RANGE']).nullable().catch(null), text: strOrNullCatch,
    })
    .nullable()
    .catch(null),
});
export type ApprovalSummary = z.infer<typeof approvalSummarySchema>;
/** Backend f7bdeee (simulator part 2 N4): one outlet of a plan request, by day then sequence. */
export const planStopSchema = z.object({
  itemId: z.string(),
  date: strOrNullCatch,
  sequence: z.number().int().nullable().catch(null),
  customerId: strOrNullCatch,
  customerName: strOrNullCatch,
  customerCode: strOrNullCatch,
  city: strOrNullCatch,
  areaName: strOrNullCatch,
  purposeCode: strOrNullCatch,
  timeFrom: strOrNullCatch,
  timeTo: strOrNullCatch,
});
export type PlanStop = z.infer<typeof planStopSchema>;

/** `ApproverReason` — why a person is an approver; the sentence is rendered from the code. */
const reasonSchema = z.object({ code: str, params: z.record(z.string(), z.unknown()).catch({}) }).catch({ code: '', params: {} });
export type ApproverReason = z.infer<typeof reasonSchema>;

const approverSchema = z.object({
  userId: str,
  name: str,
  /** PENDING | APPROVED | REJECTED | RETURNED | REMOVED | SKIPPED */
  status: z.string().catch('PENDING'),
  via: str,
  delegatedFrom: nullablePerson,
  reason: reasonSchema,
  decidedAt: nullableStr,
});

/** `ApprovalStepView`. */
const stepSchema = z.object({
  index: int,
  mode: z.enum(['ANY', 'ALL']).catch('ANY'),
  /** WAITING | PENDING | APPROVED | REJECTED | RETURNED | CANCELLED */
  status: z.string().catch('WAITING'),
  startedAt: nullableStr,
  dueAt: nullableStr,
  escalationLevel: int,
  approvers: z.array(approverSchema).catch([]),
});
export type ApprovalStep = z.infer<typeof stepSchema>;

/** `ApprovalHistoryEntry`. */
const historySchema = z.object({
  id: str,
  /** SUBMIT | APPROVE | REJECT | RETURN | DELEGATE | COMMENT | REMIND | ESCALATE | REROUTE | CANCEL */
  action: str,
  stepIndex: z.number().int().nullable().catch(null),
  /** null = system (reminder, escalation, re-routing). */
  actor: nullablePerson,
  onBehalfOf: nullablePerson,
  comment: nullableStr,
  details: z.record(z.string(), z.unknown()).catch({}),
  createdAt: str,
});
export type ApprovalHistoryItem = z.infer<typeof historySchema>;

const canSchema = z
  .object({
    approve: z.boolean().catch(false),
    reject: z.boolean().catch(false),
    return: z.boolean().catch(false),
    delegate: z.boolean().catch(false),
    comment: z.boolean().catch(false),
    cancel: z.boolean().catch(false),
  })
  .catch({ approve: false, reject: false, return: false, delegate: false, comment: false, cancel: false });
export type ApprovalCan = z.infer<typeof canSchema>;

export const RECORD_DATA_SOURCES = ['LIVE', 'SNAPSHOT', 'HIDDEN'] as const;
export type RecordDataSource = (typeof RECORD_DATA_SOURCES)[number];

/** `ApprovalRequestDetail` = inbox item + record, form, workflow, steps, history, can. */
export const approvalDetailSchema = approvalSummarySchema.extend({
  ruleVersion: int,
  /** The requester's transition comment. */
  comment: nullableStr,
  decidedAt: nullableStr,
  record: z
    .object({
      id: str,
      entityKey: str,
      title: str,
      /**
       * PHASE6_CONTRACT §11.8.4: LIVE = the record as it is now (pending request, requester or current approver);
       * SNAPSHOT = the record as submitted; HIDDEN = no record data for this viewer (rule managers who do not take part).
       * Missing (older server) = LIVE; an unknown newer value is treated as HIDDEN (no claim about the data).
       */
      dataSource: z.enum(RECORD_DATA_SOURCES).default('LIVE').catch('HIDDEN'),
      /** PHASE11 §4.2d (P11-B179): places of a person this approver may not follow were left out; they come as null */
      positionsHidden: z.boolean().optional().catch(undefined),
      data: z.record(z.string(), z.unknown()).catch({}),
      stateKey: nullableStr,
      version: int,
      formKey: str,
      formVersion: int,
    })
    .nullable()
    .catch(null),
  /** FormSchema v1 that renders record.data (key = entityKey, version = the record's entity version). */
  form: z.object({ key: str, version: int, schema: z.unknown() }).nullable().catch(null),
  workflow: z.object({ key: nullableStr, version: z.number().int().nullable().catch(null) }).catch({ key: null, version: null }),
  steps: z.array(stepSchema).catch([]),
  history: z.array(historySchema).catch([]),
  can: canSchema,
  /** N4: the plan's outlets (plan requests, for the approver / participants); null = not a plan or an older server. */
  planStops: z
    .array(z.unknown())
    .nullable()
    .catch(null)
    .transform((a) => (a ? a.flatMap((x) => { const r = planStopSchema.safeParse(x); return r.success ? [r.data] : []; }) : null)),
  /** More than the 500 listed. */
  planStopsTruncated: z.boolean().catch(false),
});
export type ApprovalDetail = z.infer<typeof approvalDetailSchema>;

/** `ApprovalActionRequest` as the phone sends it (no delegate on the phone; comment only when given). */
export type ApprovalActionBody = { action: ApprovalAction | ApprovalOtherAction; operationId: string; version: number; comment?: string; delegateToUserId?: string };

/** `ApprovalActionResult`. */
export const approvalActionResultSchema = z.object({
  requestId: str,
  action: str,
  status: z.string().catch('PENDING'),
  stepIndex: int,
  replayed: z.boolean().catch(false),
  version: int,
});
export type ApprovalActionResult = z.infer<typeof approvalActionResultSchema>;

/** `ApprovalInboxCount` (§11.10.3): `mine` = every row of box=mine, the delegated ones included. */
export const approvalCountSchema = z.object({ mine: z.number().int(), delegated: z.number().int().catch(0), overdue: z.number().int().catch(0) });
export type ApprovalCount = z.infer<typeof approvalCountSchema>;

export type InboxPage = { items: ApprovalSummary[]; nextCursor: string | null };

/** Parses an inbox page (array data); malformed items are dropped (and counted) instead of failing the whole list. */
export function parseInboxPage(raw: unknown): InboxPage & { dropped: number } {
  const list = Array.isArray(raw) ? raw : [];
  const items: ApprovalSummary[] = [];
  let dropped = 0;
  for (const it of list) {
    const r = approvalSummarySchema.safeParse(it);
    if (r.success) items.push(r.data);
    else dropped++;
  }
  return { items, nextCursor: null, dropped };
}

export function parseApprovalDetail(raw: unknown): ApprovalDetail {
  return approvalDetailSchema.parse(raw);
}

/** The summary part of a detail (what the inbox cache keeps per request). */
export function summaryOf(d: ApprovalDetail): ApprovalSummary {
  return approvalSummarySchema.parse(d);
}

export function isPending(a: Pick<ApprovalSummary, 'status'>): boolean {
  return a.status === 'PENDING';
}

/** Delegated to me (inbox "delegated" box): who I decide for. */
export function delegatedFrom(a: Pick<ApprovalSummary, 'mine'>): { id: string; name: string } | null {
  return a.mine?.delegatedFrom ?? null;
}

/**
 * May the caller take this action now? The detail's `can` is the server's answer; with only the inbox item (detail
 * not downloaded yet) a pending request with my part in the current step counts (the server checks again).
 */
export function canTake(a: Pick<ApprovalSummary, 'status' | 'mine'>, detail: Pick<ApprovalDetail, 'can'> | null, action: ApprovalAction): boolean {
  if (!isPending(a)) return false;
  if (detail) return action === 'APPROVE' ? detail.can.approve : action === 'REJECT' ? detail.can.reject : detail.can.return;
  return a.mine != null;
}

/** Local reason check before sending (the server validates again: 400 VALIDATION_FAILED `comment` REQUIRED). */
export function reasonError(action: ApprovalAction, comment: string): 'REQUIRED' | 'TOO_LONG' | null {
  const c = comment.trim();
  if (REASON_REQUIRED.has(action) && !c) return 'REQUIRED';
  if (c.length > REASON_MAX) return 'TOO_LONG';
  return null;
}

/** Wire body of a decision: `comment` is left out when empty (the server rejects null; additionalProperties false). */
export function actionBody(action: ApprovalAction, operationId: string, version: number, comment: string): ApprovalActionBody {
  const c = comment.trim();
  return { action, operationId, version, ...(c ? { comment: c } : {}) };
}

/** `details.reason` values of the approvals endpoints (§11.6). */
export const APPROVAL_ERROR_REASONS = [
  'ALREADY_DECIDED', 'REQUEST_CHANGED', 'OPERATION_ID_REUSED', 'NO_APPROVER', 'NOT_APPROVER', 'SELF_APPROVAL_FORBIDDEN', 'NOT_REQUESTER',
] as const;
export type ApprovalErrorReason = (typeof APPROVAL_ERROR_REASONS)[number];
const CONFLICT_REASONS = new Set<string>(['ALREADY_DECIDED', 'REQUEST_CHANGED', 'OPERATION_ID_REUSED', 'NO_APPROVER']);
const FORBIDDEN_REASONS = new Set<string>(['NOT_APPROVER', 'SELF_APPROVAL_FORBIDDEN', 'NOT_REQUESTER']);

function details(e: ApiError): Record<string, unknown> {
  return e.details && typeof e.details === 'object' && !Array.isArray(e.details) ? (e.details as Record<string, unknown>) : {};
}

/** `details.reason` of an approvals error when it is one of §11.6's (CONFLICT / FORBIDDEN only), else null. */
export function approvalErrorReason(e: unknown): ApprovalErrorReason | null {
  if (!(e instanceof ApiError)) return null;
  const reason = details(e).reason;
  if (typeof reason !== 'string') return null;
  if (e.code === 'CONFLICT' && CONFLICT_REASONS.has(reason)) return reason as ApprovalErrorReason;
  if (e.code === 'FORBIDDEN' && FORBIDDEN_REASONS.has(reason)) return reason as ApprovalErrorReason;
  return null;
}

/**
 * What a failed decision means for the screen:
 *  - STALE: the request moved on (decided elsewhere / next step) — server wins, reload and show it;
 *  - REFUSED: the server will not take it from me (not my turn, own request, permission, module, validation …);
 *  - RETRY: no answer (network / timeout / 5xx / 429) — the same operationId may be sent again safely.
 */
export type DecisionFailure = 'STALE' | 'REFUSED' | 'RETRY';
export function decisionFailure(e: unknown): DecisionFailure {
  const reason = approvalErrorReason(e);
  if (reason === 'ALREADY_DECIDED' || reason === 'REQUEST_CHANGED') return 'STALE';
  if (!(e instanceof ApiError)) return 'RETRY';
  if (e.code === 'NETWORK_ERROR' || e.code === 'TIMEOUT' || e.code === 'RATE_LIMITED' || (e.status ?? 0) >= 500) return 'RETRY';
  return 'REFUSED';
}

/** Server status carried by an ALREADY_DECIDED conflict (`details.status`), if any. */
export function conflictStatus(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null;
  const s = details(e).status;
  return typeof s === 'string' ? s : null;
}

/** Title of a request: the record title at submit, else entity key + short id. */
export function approvalTitle(a: Pick<ApprovalSummary, 'title' | 'entityKey' | 'recordId' | 'id'> & Partial<Pick<ApprovalSummary, 'entityLabels'>>, lang = 'en'): string {
  if (a.title) return a.title;
  return `${pickLabel(a.entityLabels, lang, a.entityKey)} ${(a.recordId || a.id).slice(0, 8)}`;
}

/** A server label in the user's language, else English, else the key (PHASE7 §11.7.3: prefer server labels). */
export function pickLabel(labels: Record<string, string> | null | undefined, lang: string, fallback: string): string {
  return labels?.[lang] || labels?.en || fallback;
}

export type ApprovalDisplay = { entity: string; action: string; from: string | null; to: string | null; rule: string | null };
/** Entity / action / states / rule of a request, in the user's language (server labels first, keys as fallback). */
export function approvalDisplay(
  a: Pick<ApprovalSummary, 'entityKey' | 'action' | 'fromState' | 'toState' | 'ruleKey'> &
    Partial<Pick<ApprovalSummary, 'entityLabels' | 'actionLabels' | 'fromStateLabels' | 'toStateLabels' | 'ruleLabels'>>,
  lang: string,
): ApprovalDisplay {
  return {
    entity: pickLabel(a.entityLabels, lang, a.entityKey),
    action: pickLabel(a.actionLabels, lang, a.action),
    from: a.fromState ? pickLabel(a.fromStateLabels, lang, a.fromState) : null,
    to: a.toState ? pickLabel(a.toStateLabels, lang, a.toState) : null,
    rule: a.ruleKey ? pickLabel(a.ruleLabels, lang, a.ruleKey) : null,
  };
}

/**
 * A decision queued in the outbox by a build before 2026-12-16 (approvals were offline-capable then). They are taken
 * out of the outbox at start and kept as a visible note: the approver opens the request online and decides again on
 * what the server shows now (DECISIONS_LOG 2026-12-16).
 */
export type LegacyDecisionNote = {
  /** The dropped outbox op (de-duplication key; missing in notes written before 2026-12-16 review M1). */
  operationId?: string;
  requestId: string; action: string; title: string | null; comment: string | null; decidedAt: string; status: string;
};
export function legacyNoteOf(op: OutboxOperation): LegacyDecisionNote {
  const p = op.payload ?? {};
  return {
    operationId: op.operationId,
    requestId: op.entityId,
    action: String(op.action ?? p.action ?? ''),
    title: typeof p.name === 'string' ? p.name : null,
    comment: typeof p.comment === 'string' ? p.comment : null,
    decidedAt: op.clientTime,
    status: op.status,
  };
}
export function isLegacyApprovalOp(op: Pick<OutboxOperation, 'entity'>): boolean {
  return (op.entity as string) === LEGACY_APPROVAL_ENTITY;
}

export type LegacyMigrationDeps = {
  /** Runs `fn` with no sync push / pull in flight (engine.exclusive). */
  exclusive: <T>(fn: () => Promise<T>) => Promise<T>;
  listOperations: () => Promise<OutboxOperation[]>;
  dropOperations: (match: (op: OutboxOperation) => boolean) => Promise<OutboxOperation[]>;
  /** Stored notes; MUST throw when the store cannot be read (a silent empty read would overwrite earlier notes). */
  readNotes: () => Promise<LegacyDecisionNote[] | null>;
  writeNotes: (notes: LegacyDecisionNote[]) => Promise<void>;
};

/**
 * Review M1: legacy approval ops leave the outbox only AFTER their notes are persisted. In one exclusive section:
 * list the legacy ops → append a note per unsent op (de-duplicated by operationId, so a crash between the write and
 * the drop is idempotent) → drop exactly those operationIds. A failing read / write throws before anything is
 * dropped (the ops stay for the next start; the engine never sends them). Settled (SYNCED) legacy rows are dropped
 * without a note.
 */
export async function migrateLegacyDecisions(deps: LegacyMigrationDeps): Promise<{ noted: number; dropped: number }> {
  return deps.exclusive(async () => {
    // Notes in the order the decisions were made (code review 3 A: listOperations is newest first).
    const ops = (await deps.listOperations()).filter(isLegacyApprovalOp).sort((a, b) => a.seq - b.seq);
    if (!ops.length) return { noted: 0, dropped: 0 };
    const unsent = ops.filter((op) => op.status !== 'SYNCED');
    let noted = 0;
    if (unsent.length) {
      const prev = (await deps.readNotes()) ?? [];
      const known = new Set(prev.map((n) => n.operationId).filter((id): id is string => !!id));
      const seen = new Set<string>();
      const add: LegacyDecisionNote[] = [];
      for (const op of unsent) {
        if (known.has(op.operationId) || seen.has(op.operationId)) continue;
        seen.add(op.operationId);
        add.push(legacyNoteOf(op));
      }
      if (add.length) await deps.writeNotes([...prev, ...add]);
      noted = add.length;
    }
    const ids = new Set(ops.map((op) => op.operationId));
    const dropped = await deps.dropOperations((op) => ids.has(op.operationId));
    return { noted, dropped: dropped.length };
  });
}

/**
 * Review M2: a decision sent without an answer (network / timeout / 5xx) is remembered per request id + version in
 * the session vault (survives an app restart, wiped at sign-out). Until it is answered, a retry resends the SAME
 * operationId, action and reason (the screen locks both), so the server replays it instead of refusing it.
 */
export type PendingDecision = { operationId: string; action: ApprovalAction; comment: string; at: string };
export type PendingDecisions = Record<string, PendingDecision>;
export const pendingDecisionKey = (requestId: string, version: number) => `${requestId}|${version}`;

/**
 * After a retry was refused with NOT_APPROVER: did the first attempt actually land? True when the reloaded history
 * holds my decision with that action (and reason) — then the screen reports it as done, not refused.
 */
export function historyShowsDecision(
  detail: Pick<ApprovalDetail, 'history'> | null | undefined,
  userId: string | null | undefined,
  pending: Pick<PendingDecision, 'action' | 'comment'>,
): ApprovalHistoryItem | null {
  if (!detail || !userId) return null;
  const comment = pending.comment.trim();
  return (
    detail.history.find((h) => h.action === pending.action && h.actor?.id === userId && (h.comment ?? '').trim() === comment) ?? null
  );
}

/**
 * Simulator run L1: a request title as the server built it ("Rahul Patil · CASUAL · 2026-12-29–2026-12-29") made
 * readable — calendar days in the organization's format, a leave type code replaced by its master label.
 */
/** Simulator round 3: Monday of an ISO week ("2027-W04" → "2027-01-25"); null for anything else. */
export function isoWeekMonday(week: string): string | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return null;
  const n = Number(m[2]);
  if (n < 1 || n > 53) return null;
  const jan4 = Date.UTC(Number(m[1]), 0, 4);
  const dow = (new Date(jan4).getUTCDay() + 6) % 7; // Monday 0
  return new Date(jan4 - dow * 86_400_000 + (n - 1) * 7 * 86_400_000).toISOString().slice(0, 10);
}

export function readableApprovalTitle(title: string, entityKey: string, f: { date: (d: string) => string; leaveType: (code: string) => string | null; targetType?: (code: string) => string; week?: (monday: string) => string }): string {
  // Sim run 2 L8: a code without a master on this phone is still not shown raw ("CASUAL" → "Casual"); a one-day range
  // is one day ("2026-12-30–2026-12-30" → "30/12/2026").
  const word = (code: string) => code.toLowerCase().replace(/_/g, ' ').replace(/^\p{L}/u, (c) => c.toUpperCase());
  const parts = title.split(' · ').map((p) => (entityKey === 'leave_request' && /^[A-Z][A-Z0-9_]*$/.test(p) ? (f.leaveType(p) ?? word(p)) : p));
  return parts
    .join(' · ')
    // P11-M147: the server's title of a target begins with its type's code ("ORDER_VALUE Jan 2027")
    .replace(/^[A-Z][A-Z0-9_]*(?= )/, (c) => (entityKey === 'target' && f.targetType ? f.targetType(c) : c))
    .replace(/(\d{4}-\d{2}-\d{2})\s*[–-]\s*(\d{4}-\d{2}-\d{2})/g, (all, a: string, b: string) => (a === b ? a : all))
    .replace(/\d{4}-\d{2}-\d{2}/g, (d) => f.date(d))
    // Simulator round 3: a week plan's ISO week ("2027-W04") reads as the week of its Monday.
    .replace(/\b\d{4}-W\d{2}\b/g, (w) => {
      const monday = isoWeekMonday(w);
      return monday ? (f.week ? f.week(monday) : f.date(monday)) : w;
    });
}

export type ApprovalFacts = NonNullable<ApprovalSummary['facts']>;
export type FactsFormat = {
  date: (d: string) => string;
  dateTime: (d: string) => string;
  master: (list: 'leave_type' | 'task_category' | 'visit_purpose', code: string) => string | null;
  t: (key: string, opts?: Record<string, unknown>) => string;
};
/** Facts with any value (an all-null object from a record without facts counts as none). */
export function hasFacts(f: ApprovalSummary['facts'] | undefined): f is ApprovalFacts {
  return !!f && Object.values(f).some((v) => v !== null);
}
/**
 * Backend 115cb33: the request's facts as readable parts — leave type / task category / visit purpose labels from the
 * masters, correction kind in words, days in the organization's date format, the number as sent. Codes never shown
 * raw (an unknown one says that this app has no name for it).
 */
export function approvalFactParts(f: ApprovalFacts, fmt: FactsFormat): string[] {
  const out: string[] = [];
  if (f.number) out.push(f.number);
  if (f.leaveTypeCode) out.push(fmt.master('leave_type', f.leaveTypeCode) ?? fmt.t('common.unknownCode'));
  if (f.categoryCode) out.push(fmt.master('task_category', f.categoryCode) ?? fmt.t('common.unknownCode'));
  if (f.purposeCode) out.push(fmt.master('visit_purpose', f.purposeCode) ?? fmt.t('common.unknownCode'));
  if (f.kindCode) out.push(fmt.t(`approvals.facts.kind.${f.kindCode}`, { defaultValue: fmt.t('common.unknownCode') }));
  if (f.from && f.to && f.from !== f.to) out.push(fmt.t('approvals.facts.range', { from: fmt.date(f.from), to: fmt.date(f.to) }));
  else if (f.from ?? f.date) out.push(fmt.date((f.from ?? f.date)!));
  if (f.days !== null) out.push(fmt.t('approvals.facts.days', { count: f.days }));
  if (f.dueAt) out.push(fmt.t('approvals.facts.due', { when: fmt.dateTime(f.dueAt) }));
  return out;
}
