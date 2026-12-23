/**
 * PHASE10 §4 / §11.3 — the manager mirror routes (`/mobile/*` only, D-22; never `/admin/*`). Reads are parsed with
 * core/team/reads.ts; every POST carries an Idempotency-Key (the caller keeps it for a retry of the same action, so a
 * lost answer never applies a decision twice). Online-only: the screens show the last good copy offline.
 */
import { z } from 'zod';
import type { HttpClient } from '../api/http';
import { ApiError } from '../api/types';
import {
  exceptionDetailSchema, exceptionListSchema, livePositionsSchema, memberDaySchema, replanDetailSchema, replanListSchema, teamLiveSchema,
  teamTaskDetailSchema, teamTaskListSchema, teamTaskRowSchema, timelineSchema,
  type ExceptionDetail, type ExceptionRow, type LivePosition, type MemberDay, type ReplanDetail, type ReplanRow, type TeamLive, type TeamTaskDetail, type TeamTaskRow, type Timeline,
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
const PAGE = { page: 1, pageSize: 100 };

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
    teamLive: async (q) => must(teamLiveSchema, await http.request('/mobile/team/live', { query: { rootUserId: q?.rootUserId ?? undefined, pageSize: 200 } }), 'team'),
    teamMemberDay: async (userId, date) => must(memberDaySchema, await http.request(`/mobile/team/members/${enc(userId)}/day`, { query: { date: date ?? undefined } }), 'member day'),
    liveTracking: async () => livePositionsSchema.parse(await http.request('/mobile/tracking/live')),
    trackingTimeline: async (userId, date) => must(timelineSchema, await http.request('/mobile/tracking/timeline', { query: { userId, date } }), 'timeline'),
    teamExceptions: async (q) =>
      exceptionListSchema.parse(await http.request('/mobile/exceptions', { query: { status: q?.status ?? undefined, kind: q?.kind ?? undefined, userId: q?.userId ?? undefined, replanningEventId: q?.replanningEventId ?? undefined, ...PAGE } })),
    teamException: async (id) => must(exceptionDetailSchema, await http.request(`/mobile/exceptions/${enc(id)}`), 'exception'),
    exceptionAction: async (id, body, key) => must(exceptionDetailSchema, await post(`/mobile/exceptions/${enc(id)}/actions`, body, key), 'exception'),
    replanningEvents: async (q) => replanListSchema.parse(await http.request('/mobile/replanning-events', { query: { status: q?.status ?? undefined, ...PAGE } })),
    replanningEvent: async (id) => must(replanDetailSchema, await http.request(`/mobile/replanning-events/${enc(id)}`, { query: PAGE }), 'replanning event'),
    createReplanning: async (body, key) => must(replanDetailSchema, await post('/mobile/replanning-events', body, key), 'replanning event'),
    replanningTransition: async (id, body, key) => must(replanDetailSchema, await post(`/mobile/replanning-events/${enc(id)}/transitions`, body, key), 'replanning event'),
    teamTasks: async (q) =>
      teamTaskListSchema.parse(await http.request('/mobile/tasks', { query: { scope: q?.scope, status: q?.status, overdue: q?.overdue === undefined ? undefined : String(q.overdue), assigneeUserId: q?.assigneeUserId, q: q?.q, ...PAGE } })),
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
