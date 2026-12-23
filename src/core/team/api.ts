/**
 * PHASE10 §4 / §11.3 — the manager mirror routes (`/mobile/*` only, D-22; never `/admin/*`). Reads are parsed with
 * core/team/reads.ts; every POST carries an Idempotency-Key (the caller keeps it for a retry of the same action, so a
 * lost answer never applies a decision twice). Online-only: the screens show the last good copy offline.
 */
import { z } from 'zod';
import type { HttpClient } from '../api/http';
import { ApiError } from '../api/types';
import {
  exceptionDetailSchema, exceptionListSchema, livePositionsSchema, memberDaySchema, replanDetailSchema, replanListSchema, teamLiveSchema, teamSummarySchema,
  teamTaskDetailSchema, teamTaskListSchema, teamTaskRowSchema, timelineSchema,
  type ExceptionDetail, type ExceptionRow, type LivePosition, type MemberDay, type ReplanDetail, type ReplanRow, type TeamLive, type TeamSummary, type TeamTaskDetail, type TeamTaskRow, type Timeline,
} from './reads';

export type ExceptionActionBody = { version: number; action: string; date?: string; userId?: string; reason?: string; remark?: string };
export type ReplanCreateBody = { userId: string; fromDate: string; toDate: string; reason?: string; remark?: string };
export type ReplanTransitionBody = { action: 'close' | 'cancel'; version: number; comment?: string };
export type TeamTaskQuery = { scope?: 'mine' | 'team'; status?: string; overdue?: boolean; assigneeUserId?: string; q?: string };
export type TeamTaskCreateBody = { title: string; description?: string | null; categoryCode: string; priorityCode?: string | null; dueAt: string; assignees: { userIds?: string[]; teamId?: string }; customerId?: string | null; attachmentFileIds?: string[] };
export type TeamTaskTransitionBody = { action: string; version: number; comment?: string | null };
export type ApprovalBulkBody = { action: 'APPROVE' | 'REJECT'; comment?: string; items: { requestId: string; version: number; operationId: string }[] };
export type ApprovalBulkResult = { results: { requestId: string; ok: boolean; status: string | null; error: { code: string; reason: string | null; message: string } | null }[] };
export type DelegationBody = { toUserId: string; startsOn: string; endsOn: string; entityKeys: string[]; reason: string };
export type Delegation = { id: string; from: { id: string; name: string }; to: { id: string; name: string }; startsOn: string; endsOn: string; entityKeys: string[]; reason: string | null; status: string };

export interface TeamApi {
  teamLive(q?: { rootUserId?: string | null }): Promise<TeamLive>;
  /** §11.9.2: counts only (Home card). */
  teamSummary(): Promise<TeamSummary>;
  teamMemberDay(userId: string, date?: string | null): Promise<MemberDay>;
  liveTracking(): Promise<LivePosition[]>;
  trackingTimeline(userId: string, date: string): Promise<Timeline>;
  teamExceptions(q?: { status?: string | null; kind?: string | null; userId?: string | null; replanningEventId?: string | null }): Promise<ExceptionRow[]>;
  teamException(id: string): Promise<ExceptionDetail>;
  exceptionAction(id: string, body: ExceptionActionBody, idempotencyKey: string): Promise<ExceptionDetail>;
  replanningEvents(q?: { status?: string | null }): Promise<ReplanRow[]>;
  replanningEvent(id: string): Promise<ReplanDetail>;
  createReplanning(body: ReplanCreateBody, idempotencyKey: string): Promise<ReplanDetail>;
  replanningTransition(id: string, body: ReplanTransitionBody, idempotencyKey: string): Promise<ReplanDetail>;
  teamTasks(q?: TeamTaskQuery): Promise<TeamTaskRow[]>;
  teamTask(id: string): Promise<TeamTaskDetail>;
  createTeamTask(body: TeamTaskCreateBody, idempotencyKey: string): Promise<{ ids: string[] }>;
  reassignTeamTask(id: string, body: { version: number; userId: string; reason: string }, idempotencyKey: string): Promise<TeamTaskRow>;
  teamTaskTransition(id: string, body: TeamTaskTransitionBody, idempotencyKey: string): Promise<TeamTaskDetail>;
  teamTaskComment(id: string, body: { body: string }, idempotencyKey: string): Promise<TeamTaskRow>;
  approvalsBulk(body: ApprovalBulkBody, idempotencyKey: string): Promise<ApprovalBulkResult>;
  approvalDelegations(): Promise<Delegation[]>;
  createDelegation(body: DelegationBody, idempotencyKey: string): Promise<Delegation>;
}

const bad = (what: string) => new ApiError('UNKNOWN', `Invalid ${what} payload`, true);
function must<T>(schema: z.ZodType<T>, raw: unknown, what: string): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw bad(what);
  return r.data;
}
const enc = encodeURIComponent;
/** Review M16: lists are read page by page (never page 1 only); MAX_PAGES bounds a runaway list. */
export const LIST_PAGE_SIZE = 100;
export const MAX_PAGES = 20;
/** Review M16: the whole reporting chain below the manager (server maximum), not the server default of 2 levels. */
export const TEAM_DEPTH = 6;
export type Paged<T> = T[] & { truncated?: boolean };

/**
 * Reads every page of a list (`{ data, pagination }` envelopes: hasMore / total). Stops at MAX_PAGES and then marks
 * the result `truncated` so the screen can say that not everything is shown (never cut off silently).
 */
export async function readAllPages<T>(fetchPage: (page: number) => Promise<{ data: unknown; pagination: unknown }>, parse: (data: unknown) => T[], key: (x: T) => string): Promise<Paged<T>> {
  const out: T[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetchPage(page);
    const rows = parse(res.data);
    for (const r of rows) {
      if (seen.has(key(r))) continue;
      seen.add(key(r));
      out.push(r);
    }
    const p = (res.pagination && typeof res.pagination === 'object' ? res.pagination : {}) as Record<string, unknown>;
    const total = typeof p.total === 'number' ? p.total : null;
    const more = p.hasMore === true || (total !== null && out.length < total && rows.length > 0);
    if (!more) return out;
  }
  return Object.assign(out, { truncated: true });
}

export const bulkResultSchema = z.object({
  results: z.array(z.object({
    requestId: z.string(), ok: z.boolean().catch(false), status: z.string().nullable().catch(null),
    error: z.object({ code: z.string().catch('UNKNOWN'), reason: z.string().nullable().catch(null), message: z.string().catch('') }).nullable().catch(null),
  })).catch([]),
});
export const delegationSchema = z.object({
  id: z.string(), from: z.object({ id: z.string(), name: z.string().catch('') }), to: z.object({ id: z.string(), name: z.string().catch('') }),
  startsOn: z.string().catch(''), endsOn: z.string().catch(''), entityKeys: z.array(z.string()).catch([]), reason: z.string().nullable().catch(null), status: z.string().catch('ACTIVE'),
});
const delegationsSchema = z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = delegationSchema.safeParse(x); return r.success ? [r.data] : []; }));
const createdIds = z.unknown().transform((raw) => {
  const o = (raw ?? {}) as { ids?: unknown; tasks?: { id?: unknown }[]; id?: unknown };
  if (Array.isArray(o.ids)) return { ids: o.ids.filter((x): x is string => typeof x === 'string') };
  if (Array.isArray(o.tasks)) return { ids: o.tasks.map((t) => t.id).filter((x): x is string => typeof x === 'string') };
  return { ids: typeof o.id === 'string' ? [o.id] : [] };
});

export function createLiveTeamApi(http: HttpClient): TeamApi {
  const post = (path: string, body: unknown, idempotencyKey: string) => http.request<unknown>(path, { method: 'POST', body, idempotencyKey });
  return {
    teamLive: async (q) => {
      // Review M16: every level (depth) and every page of the tree.
      const first = must(teamLiveSchema, await http.request('/mobile/team/live', { query: { rootUserId: q?.rootUserId ?? undefined, depth: TEAM_DEPTH, page: 1, pageSize: 200 } }), 'team');
      const people = [...first.people];
      let page = 1;
      while (people.length < first.total && page < MAX_PAGES) {
        page++;
        const next = must(teamLiveSchema, await http.request('/mobile/team/live', { query: { rootUserId: q?.rootUserId ?? undefined, depth: TEAM_DEPTH, page, pageSize: 200 } }), 'team');
        if (!next.people.length) break;
        for (const p of next.people) if (!people.some((x) => x.userId === p.userId)) people.push(p);
      }
      return { ...first, people, page: 1, pageSize: people.length, truncated: people.length < first.total };
    },
    teamSummary: async () => must(teamSummarySchema, await http.request('/mobile/team/summary', { query: { depth: TEAM_DEPTH } }), 'team summary'),
    teamMemberDay: async (userId, date) => must(memberDaySchema, await http.request(`/mobile/team/members/${enc(userId)}/day`, { query: { date: date ?? undefined } }), 'member day'),
    liveTracking: async () => livePositionsSchema.parse(await http.request('/mobile/tracking/live')),
    trackingTimeline: async (userId, date) => must(timelineSchema, await http.request('/mobile/tracking/timeline', { query: { userId, date } }), 'timeline'),
    teamExceptions: async (q) =>
      readAllPages(
        (page) => http.request('/mobile/exceptions', { query: { status: q?.status ?? undefined, kind: q?.kind ?? undefined, userId: q?.userId ?? undefined, replanningEventId: q?.replanningEventId ?? undefined, page, pageSize: LIST_PAGE_SIZE }, envelope: true }),
        (d) => exceptionListSchema.parse(d),
        (x) => x.id,
      ),
    teamException: async (id) => must(exceptionDetailSchema, await http.request(`/mobile/exceptions/${enc(id)}`), 'exception'),
    exceptionAction: async (id, body, key) => must(exceptionDetailSchema, await post(`/mobile/exceptions/${enc(id)}/actions`, body, key), 'exception'),
    replanningEvents: async (q) =>
      readAllPages((page) => http.request('/mobile/replanning-events', { query: { status: q?.status ?? undefined, page, pageSize: LIST_PAGE_SIZE }, envelope: true }), (d) => replanListSchema.parse(d), (x) => x.id),
    replanningEvent: async (id) => must(replanDetailSchema, await http.request(`/mobile/replanning-events/${enc(id)}`, { query: { page: 1, pageSize: LIST_PAGE_SIZE } }), 'replanning event'),
    createReplanning: async (body, key) => must(replanDetailSchema, await post('/mobile/replanning-events', body, key), 'replanning event'),
    replanningTransition: async (id, body, key) => must(replanDetailSchema, await post(`/mobile/replanning-events/${enc(id)}/transitions`, body, key), 'replanning event'),
    teamTasks: async (q) =>
      readAllPages(
        (page) => http.request('/mobile/tasks', { query: { scope: q?.scope, status: q?.status, overdue: q?.overdue === undefined ? undefined : String(q.overdue), assigneeUserId: q?.assigneeUserId, q: q?.q, page, pageSize: LIST_PAGE_SIZE }, envelope: true }),
        (d) => teamTaskListSchema.parse(d),
        (x) => x.id,
      ),
    teamTask: async (id) => must(teamTaskDetailSchema, await http.request(`/mobile/tasks/${enc(id)}`), 'task'),
    createTeamTask: async (body, key) => createdIds.parse(await post('/mobile/tasks', body, key)),
    reassignTeamTask: async (id, body, key) => must(teamTaskRowSchema, await post(`/mobile/tasks/${enc(id)}/reassign`, body, key), 'task'),
    teamTaskTransition: async (id, body, key) => must(teamTaskDetailSchema, await post(`/mobile/tasks/${enc(id)}/transitions`, body, key), 'task'),
    teamTaskComment: async (id, body, key) => must(teamTaskRowSchema, await post(`/mobile/tasks/${enc(id)}/comments`, body, key), 'task'),
    approvalsBulk: async (body, key) => bulkResultSchema.parse(await post('/approvals/bulk', body, key)),
    approvalDelegations: async () => delegationsSchema.parse(await http.request('/approvals/delegations', { query: { who: 'mine' } })),
    createDelegation: async (body, key) => must(delegationSchema, await post('/approvals/delegations', body, key), 'delegation'),
  };
}
