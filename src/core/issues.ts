/**
 * Issues (PHASE8_CONTRACT §11.5): a field user raises an issue to their manager (the server routes it to the reporting
 * manager — the phone never names the recipient), reads the thread and replies; the raiser may reopen / close a resolved
 * issue (workflow actions the server lists in `actions`). Routes `GET|POST /mobile/issues`, `GET /mobile/issues/:id`,
 * `POST /mobile/issues/:id/comments`, `POST /mobile/issues/:id/transitions` (gate `mobile.issues`, module beat_planning).
 * ONLINE only (BUILD_GUIDE F.7): nothing is queued; a create / reply carries an operationId (also the Idempotency-Key),
 * so a retry after a lost answer is replayed by the server instead of creating a second issue.
 *
 * Status codes and labels come from the server (published workflow `issue`); the phone uses the workflow category to
 * colour them. Wire shapes mirror docs/openapi.json (contractDrift.test.ts). Pure (unit-tested).
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';

const optStr = z.string().nullish().catch(null).transform((v) => v ?? null);
const labels = z
  .record(z.string(), z.unknown())
  .nullish()
  .catch(null)
  .transform((v) => (v ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Labels) : null));
const person = z.object({ id: z.string().catch(''), name: z.string().catch('') }).nullish().catch(null).transform((v) => v ?? null);
const int0 = z.number().int().nullish().catch(null).transform((v) => v ?? 0);

// ── Wire shapes = docs/openapi.json (contractDrift.test.ts) ──
export type PersonRef = { id: string; name: string };
/** `IssueSummary`. */
export type IssueSummaryWire = {
  id: string; typeCode: string | null; title: string; description: string | null; status: string; statusLabels: Labels | null; statusCategory: string | null;
  raisedBy: PersonRef | null; owner: PersonRef | null; customerId: string | null; visitId: string | null; exceptionId: string | null;
  escalationLevel: number; slaDueAt: string | null; overdue: boolean; resolvedAt: string | null; commentCount: number; version: number;
  createdAt: string; updatedAt: string;
};
/** `IssueDetail.actions[]`: workflow transitions from the current state whose permissions I hold. */
export type IssueActionWire = { action: string; to: string; labels: Labels | null; reasonRequired: boolean };
/** `IssueDetail.comments[]` (oldest first): COMMENT | TRANSITION | ESCALATION | REMINDER; author null = system. */
/** `clientId` (13.B7a-2 addition): the comment's operationId as the server kept it (null: none). */
export type IssueCommentWire = { id: string; kind: string; author: PersonRef | null; body: string; metadata: Record<string, unknown>; createdAt: string; clientId?: string | null };
/** `IssueDetail`; `canComment` (§11.9) = the raiser, the owner or `issue.record.respond`. */
export type IssueDetailWire = IssueSummaryWire & { actions: IssueActionWire[]; comments: IssueCommentWire[]; canComment: boolean };
/** `IssueCreateRequest` (the phone never sends `toUserId`: default owner = my reporting manager). */
export type IssueCreateRequest = { title: string; description?: string | null; typeCode?: string; toUserId?: string; customerId?: string | null; visitId?: string | null; operationId?: string };
/** `IssueCommentRequest`. */
export type IssueCommentRequest = { body: string; operationId?: string };
/** `IssueTransitionRequest`. */
export type IssueTransitionRequest = { action: string; version: number; comment?: string };

export const issueSummarySchema = z.object({
  id: z.string(),
  typeCode: optStr,
  title: z.string().catch(''),
  description: optStr,
  status: z.string().catch(''),
  statusLabels: labels,
  statusCategory: optStr,
  raisedBy: person,
  owner: person,
  customerId: optStr,
  visitId: optStr,
  exceptionId: optStr,
  escalationLevel: int0,
  slaDueAt: optStr,
  overdue: z.boolean().catch(false),
  resolvedAt: optStr,
  commentCount: int0,
  version: int0,
  createdAt: z.string().catch(''),
  updatedAt: z.string().catch(''),
});
export type IssueSummary = z.output<typeof issueSummarySchema>;

/** Thread entry kinds the phone tells apart (others read as COMMENT). */
export const ISSUE_COMMENT_KINDS = ['COMMENT', 'TRANSITION', 'ESCALATION', 'REMINDER'] as const;
const commentSchema = z.object({
  id: z.string(),
  kind: z.enum(ISSUE_COMMENT_KINDS).catch('COMMENT'),
  author: person,
  body: z.string().catch(''),
  createdAt: z.string().catch(''),
});
export type IssueComment = z.output<typeof commentSchema>;
const actionSchema = z.object({ action: z.string().min(1), to: z.string().catch(''), labels, reasonRequired: z.boolean().catch(false) });
export type IssueAction = z.output<typeof actionSchema>;

const listOf = <T>(schema: z.ZodType<T>) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((a) => a.map((x) => schema.safeParse(x)).filter((r) => r.success).map((r) => r.data as T));

export const issueDetailSchema = issueSummarySchema.extend({
  actions: listOf(actionSchema),
  comments: listOf(commentSchema),
  /** Not sent by an older server → replying is allowed (the server still decides). */
  canComment: z.boolean().catch(true),
});
export type IssueDetail = z.output<typeof issueDetailSchema>;

/** `GET /mobile/issues` data: the paged list (array). Unreadable items are dropped. */
export function parseIssueList(v: unknown): IssueSummary[] {
  const items = Array.isArray(v) ? v : [];
  return items.map((x) => issueSummarySchema.safeParse(x)).filter((r) => r.success).map((r) => r.data);
}
export function parseIssueDetail(v: unknown): IssueDetail {
  return issueDetailSchema.parse(v);
}
/**
 * Issues list boxes (review M13; backend §11.9 `box=all|raised|assigned`): `all` = raised by me OR routed to me (system
 * escalations, a manager on the phone), `raised` = I raised it, `assigned` = it is with me (I own it). Default `all`.
 */
export const ISSUE_BOXES = ['all', 'raised', 'assigned'] as const;
export type IssueBox = (typeof ISSUE_BOXES)[number];
/** Page size of the issues list (load-more pages). */
export const ISSUE_PAGE_SIZE = 25;
export type IssuePage = { items: IssueSummary[]; page: number; hasMore: boolean; total: number | null };
/**
 * `GET /mobile/issues?box&page&pageSize` envelope (`data` = rows, `pagination` = { nextCursor, hasMore, page, pageSize,
 * total }, §11.9) →
 * one page. Without pagination (older server) the page is the last one.
 */
export function parseIssuePage(data: unknown, pagination: unknown, page: number): IssuePage {
  const p = pagination && typeof pagination === 'object' ? (pagination as Record<string, unknown>) : {};
  const total = typeof p.total === 'number' && Number.isFinite(p.total) ? p.total : null;
  return { items: parseIssueList(data), page: typeof p.page === 'number' ? p.page : page, hasMore: p.hasMore === true, total };
}
/** Pages appended in order; a row seen on an earlier page (list moved while paging) is kept once, at its first place. */
export function mergeIssuePages(prev: readonly IssueSummary[], next: readonly IssueSummary[]): IssueSummary[] {
  const seen = new Set(prev.map((i) => i.id));
  return [...prev, ...next.filter((i) => !seen.has(i.id))];
}

/** The list row of a detail (after raising / replying, the list is updated without a new request). */
export function summaryOfIssue(d: IssueDetail): IssueSummary {
  return issueSummarySchema.parse(d);
}

export const ISSUE_TITLE_MAX = 120;
export const ISSUE_BODY_MAX = 2000;
/** The screen's draft: operationId (= Idempotency-Key) + the request fields the phone fills. */
export type NewIssueInput = { operationId: string; title: string; description: string | null; typeCode?: string | null; customerId?: string | null; visitId?: string | null };
export type IssueCommentInput = { operationId: string; body: string };
export type IssueTransitionInput = { action: string; version: number; comment?: string | null };

/** Draft → `IssueCreateRequest` (empty optional fields left out). */
export function issueCreateBody(input: NewIssueInput): IssueCreateRequest {
  const body: IssueCreateRequest = { title: input.title.trim(), operationId: input.operationId };
  const description = input.description?.trim();
  if (description) body.description = description;
  if (input.typeCode) body.typeCode = input.typeCode;
  if (input.customerId) body.customerId = input.customerId;
  if (input.visitId) body.visitId = input.visitId;
  return body;
}

/** i18n keys per field, or {} when valid. */
export function newIssueErrors(input: { title: string; description: string }): Record<string, string> {
  const e: Record<string, string> = {};
  if (!input.title.trim()) e.title = 'validation.required';
  else if (input.title.trim().length > ISSUE_TITLE_MAX) e.title = 'validation.tooLong';
  if (input.description.trim().length > ISSUE_BODY_MAX) e.description = 'validation.tooLong';
  return e;
}

/** Tone of an issue status by its workflow category. */
export function issueTone(category: string | null): 'info' | 'warning' | 'success' | 'neutral' {
  if (category === 'OPEN') return 'info';
  if (category === 'IN_PROGRESS') return 'warning';
  if (category === 'DONE') return 'success';
  return 'neutral';
}
