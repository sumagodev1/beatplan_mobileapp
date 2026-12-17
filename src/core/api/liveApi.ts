import type { HttpClient } from './http';
import type { BeatplanApi } from './contracts';
import { parsePolicy } from '../version/versionPolicy';
import { ApiError } from './types';
import { approvalActionResultSchema, parseApprovalDetail, parseInboxPage } from '../approvals';
import { parseMyTargets } from '../targets';
import { issueSummarySchema, parseIssueDetail, parseIssueList } from '../issues';

/** Real backend (beatplan_back). Paths per BUILD_GUIDE H.2 and docs/generated/PHASE2_CONTRACT.md. */
export function createLiveApi(http: HttpClient, uuid: () => string): BeatplanApi {
  return {
    async appConfig() {
      const raw = await http.request<unknown>('/app-config', { auth: false });
      const policy = parsePolicy(raw);
      if (!policy) throw new ApiError('UNKNOWN', 'Invalid app-config payload', true);
      return policy;
    },
    discover: (orgCode) => http.request('/auth/discover', { method: 'POST', auth: false, body: { orgCode } }),
    requestOtp: (orgCode, mobile) => http.request('/auth/otp/request', { method: 'POST', auth: false, body: { orgCode, mobile } }),
    resendOtp: (orgCode, mobile) => http.request('/auth/otp/resend', { method: 'POST', auth: false, body: { orgCode, mobile } }),
    verifyOtp: (orgCode, mobile, otp) =>
      http.request('/auth/otp/verify', { method: 'POST', auth: false, body: { orgCode, mobile, otp }, idempotencyKey: uuid() }),
    passwordLogin: (orgCode, identifier, password) =>
      http.request('/auth/password/login', { method: 'POST', auth: false, body: { orgCode, identifier, password } }),
    forgotPassword: (orgCode, mobile) => http.request('/auth/password/forgot', { method: 'POST', auth: false, body: { orgCode, mobile } }),
    resetPassword: (input) => http.request('/auth/password/reset', { method: 'POST', auth: false, body: input }),
    refresh: (refreshToken) => http.request('/auth/refresh', { method: 'POST', auth: false, body: { refreshToken } }),
    // auth:false: logout must never trigger a token refresh (the refresh token in the body identifies the session).
    logout: (refreshToken) => http.request('/auth/logout', { method: 'POST', auth: false, body: { refreshToken } }),
    me: () => http.request('/auth/me'),
    registerDevice: (input, idempotencyKey) =>
      http.request('/mobile/devices/register', { method: 'POST', body: input, idempotencyKey: idempotencyKey ?? uuid() }),
    heartbeat: (input) => http.request('/mobile/devices/heartbeat', { method: 'POST', body: input }),
    confirmProfile: (input, idempotencyKey) =>
      http.request('/mobile/profile/confirm', { method: 'PATCH', body: input, idempotencyKey: idempotencyKey ?? uuid() }),
    bootstrap: () => http.request('/mobile/bootstrap'),
    acceptLocationDisclosure: (input, idempotencyKey) =>
      http.request('/mobile/me/location-disclosure', { method: 'POST', body: input, idempotencyKey: idempotencyKey ?? uuid() }),
    syncPush: (operations) =>
      http.request('/mobile/sync/push', { method: 'POST', body: { operations }, idempotencyKey: uuid() }),
    syncPull: (dataset, cursor) => http.request('/mobile/sync/pull', { query: { dataset, cursor } }),
    publishedForm: (key) => http.request(`/forms/${encodeURIComponent(key)}/published`),
    async approvalsInbox({ box, cursor, limit }) {
      const res = await http.request<{ data: unknown; pagination: { nextCursor?: string | null; hasMore?: boolean } | null }>('/approvals/inbox', {
        query: { box, cursor, limit, status: 'PENDING' },
        envelope: true,
      });
      const page = parseInboxPage(res.data);
      const next = res.pagination?.hasMore === false ? null : (res.pagination?.nextCursor ?? null);
      return { items: page.items, nextCursor: next };
    },
    customFields: (target) => http.request(`/custom-fields/${encodeURIComponent(target)}`),
    approvalRequest: async (id) => parseApprovalDetail(await http.request(`/approvals/requests/${encodeURIComponent(id)}`)),
    async approvalAction(id, body) {
      const res = await http.request<unknown>(`/approvals/requests/${encodeURIComponent(id)}/actions`, {
        method: 'POST',
        body,
        idempotencyKey: body.operationId,
      });
      return approvalActionResultSchema.parse(res);
    },
    async myTargets(periodKind) {
      const t = parseMyTargets(await http.request<unknown>('/mobile/targets/me', { query: { periodKind } }));
      if (!t) throw new ApiError('UNKNOWN', 'Invalid targets payload', true);
      return t;
    },
    async planChangeRequest(planId, input) {
      const res = await http.request<{ id?: unknown; status?: unknown; replayed?: unknown }>(`/plans/${encodeURIComponent(planId)}/change-requests`, {
        method: 'POST',
        body: input,
        idempotencyKey: input.operationId,
      });
      return { id: String(res.id ?? ''), status: String(res.status ?? ''), replayed: res.replayed === true };
    },
    myIssues: async () => parseIssueList(await http.request<unknown>('/issues', { query: { mine: 'true' } })),
    issue: async (id) => parseIssueDetail(await http.request<unknown>(`/issues/${encodeURIComponent(id)}`)),
    createIssue: async (input) => issueSummarySchema.parse(await http.request<unknown>('/issues', { method: 'POST', body: input, idempotencyKey: input.operationId })),
    async commentIssue(id, input) {
      const res = await http.request<Record<string, unknown>>(`/issues/${encodeURIComponent(id)}/comments`, { method: 'POST', body: input, idempotencyKey: input.operationId });
      const author = res.author && typeof res.author === 'object' ? (res.author as { id?: unknown; name?: unknown }) : null;
      return { id: String(res.id ?? ''), body: String(res.body ?? input.body), createdAt: String(res.createdAt ?? ''), author: author ? { id: String(author.id ?? ''), name: String(author.name ?? '') } : null };
    },
  };
}
