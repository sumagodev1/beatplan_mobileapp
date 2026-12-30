/**
 * PHASE10 §11.9 — routes behind the customer page (photos, activity), the assignee's task thread and my form
 * submissions. Live client; the mock is core/api/mockMine.ts.
 */
import type { z } from 'zod';
import type { HttpClient } from '../api/http';
import { ApiError } from '../api/types';
import { teamTaskDetailSchema, type TeamTaskDetail } from '../team/reads';
import { customerPhotosSchema, customerTimelineSchema, parseSubmissionPage, type CustomerPhoto, type CustomerTimelinePage, type MySubmissionPage } from './reads';

export interface MineApi {
  /** Pictures of a customer I may see, newest first (at most 50), each with a link that lives a few minutes. */
  customerPhotos(customerId: string): Promise<CustomerPhoto[]>;
  customerTimeline(customerId: string, cursor?: string | null): Promise<CustomerTimelinePage>;
  /** A task I see, with its history (comments included). */
  taskThread(id: string): Promise<TeamTaskDetail>;
  /** `clientId`: the comment's own id, kept by the server for good (P11-K38); sent only when given. */
  /** `forUserId` (P11-C82): the person who wrote it; only to a server with FOR_USER_ID. */
  taskComment(id: string, body: string, idempotencyKey: string, clientId?: string, forUserId?: string): Promise<void>;
  mySubmissions(cursor?: string | null): Promise<MySubmissionPage>;
}

/**
 * Review of e7b22d3 (4): the server keeps a comment's client id for good and returns it in the thread from backend
 * 88f14f5 (P11-K38, branch phase-11-back-kpi, not merged). The released server's TaskCommentRequest is strict and
 * refuses an unknown field, so the id is prepared but not sent yet: turn this on with that server (GAPS).
 */
export const SEND_COMMENT_CLIENT_ID = false;

export const TIMELINE_PAGE = 20;
export const SUBMISSIONS_PAGE = 20;

function must<T>(schema: z.ZodType<T>, raw: unknown, what: string): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ApiError('UNKNOWN', `Invalid ${what} payload`, true);
  return r.data;
}

export function createLiveMineApi(http: HttpClient): MineApi {
  const enc = encodeURIComponent;
  return {
    customerPhotos: async (id) => must(customerPhotosSchema, await http.request(`/mobile/customers/${enc(id)}/photos`), 'photos').items,
    customerTimeline: async (id, cursor) =>
      must(customerTimelineSchema, await http.request(`/mobile/customers/${enc(id)}/timeline`, { query: { cursor: cursor ?? undefined, limit: TIMELINE_PAGE } }), 'timeline'),
    taskThread: async (id) => must(teamTaskDetailSchema, await http.request(`/mobile/tasks/${enc(id)}`), 'task'),
    taskComment: async (id, body, idempotencyKey, clientId, forUserId) => {
      await http.request(`/mobile/tasks/${enc(id)}/comments`, { method: 'POST', body: { body, ...(clientId ? { clientId } : {}), ...(forUserId ? { forUserId } : {}) }, idempotencyKey });
    },
    mySubmissions: async (cursor) => {
      const res = await http.request<{ data: unknown; pagination: unknown }>('/mobile/forms/submissions', { query: { cursor: cursor ?? undefined, limit: SUBMISSIONS_PAGE }, envelope: true });
      return parseSubmissionPage(res.data, res.pagination);
    },
  };
}
