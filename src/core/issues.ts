/**
 * Issues (PHASE8_CONTRACT §3/§5.5): a field user raises an issue to their manager (routed up the reporting tree by the
 * server — the phone never names the recipient) and reads the replies. ONLINE only (BUILD_GUIDE F.7 lists issues among
 * the online features): nothing is queued; a create / reply carries an operationId (also the Idempotency-Key), so a
 * retry after a lost answer is replayed by the server instead of creating a second issue.
 *
 * Status codes and their labels come from the server (workflow-driven: OPEN / IN_PROGRESS / RESOLVED / CLOSED by
 * seed); the phone only uses the workflow category to colour them. Pure (unit-tested).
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

// ── Wire shapes (contractDrift.test.ts compares them with docs/openapi.json once the backend ships them) ──
export type IssueSummaryWire = {
  id: string; title: string; status: string; statusLabels: Labels | null; statusCategory: string | null;
  raisedBy: { id: string; name: string } | null; owner: { id: string; name: string } | null;
  customerId: string | null; visitId: string | null; commentCount: number; createdAt: string; updatedAt: string;
};
export type IssueCommentWire = { id: string; author: { id: string; name: string } | null; body: string; createdAt: string };

export const issueSummarySchema = z.object({
  id: z.string(),
  title: z.string().catch(''),
  status: z.string().catch('OPEN'),
  statusLabels: labels,
  statusCategory: optStr,
  raisedBy: person,
  owner: person,
  customerId: optStr,
  visitId: optStr,
  commentCount: z.number().int().nullish().catch(null).transform((v) => v ?? 0),
  createdAt: z.string().catch(''),
  updatedAt: z.string().catch(''),
});
export type IssueSummary = z.output<typeof issueSummarySchema>;

const commentSchema = z.object({ id: z.string(), author: person, body: z.string().catch(''), createdAt: z.string().catch('') });
export type IssueComment = z.output<typeof commentSchema>;

export const issueDetailSchema = issueSummarySchema.extend({
  description: optStr,
  comments: z
    .array(z.unknown())
    .catch([])
    .transform((a) => a.map((x) => commentSchema.safeParse(x)).filter((r) => r.success).map((r) => r.data)),
});
export type IssueDetail = z.output<typeof issueDetailSchema>;

export function parseIssueList(v: unknown): IssueSummary[] {
  const items = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray((v as { items?: unknown }).items) ? (v as { items: unknown[] }).items : [];
  return items.map((x) => issueSummarySchema.safeParse(x)).filter((r) => r.success).map((r) => r.data);
}
export function parseIssueDetail(v: unknown): IssueDetail {
  return issueDetailSchema.parse(v);
}

export const ISSUE_TITLE_MAX = 120;
export const ISSUE_BODY_MAX = 2000;
export type NewIssueInput = { operationId: string; title: string; description: string | null; customerId?: string | null; visitId?: string | null };
export type IssueCommentInput = { operationId: string; body: string };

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
