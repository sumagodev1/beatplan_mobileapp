import { routeSharingSchema } from '../tracking/routeSharing';
import type { HttpClient } from './http';
import type { BeatplanApi } from './contracts';
import { createLiveMineApi } from '../mine/api';
import { createLiveTeamApi } from '../team/api';
import { kpiValuesSchema } from '../insights/kpi';
import { parseBreakdown, parseFilterOptions } from '../insights/teamFigures';
import { parseCalendar } from '../insights/calendar';
import { oneMoreTry } from './oneMoreTry';
import { parseLayerMap } from '../insights/layerMap';
import { parsePolicy } from '../version/versionPolicy';
import { ApiError } from './types';
import { approvalActionResultSchema, approvalCountSchema, parseApprovalDetail, parseInboxPage } from '../approvals';
import { parseKpiLimits, parseMyTargets } from '../targets';
import { issueCreateBody, ISSUE_PAGE_SIZE, parseIssueDetail, parseIssuePage } from '../issues';
import { parseWeekSummary } from '../weekSummary';
import { parseChangeRequestRow, parsePlan, parsePlansOnDay } from '../plans';
import { HANDOVER_PAGE_SIZE, parseHandoverConflicts } from '../fieldwork/handover';
import { daySummarySchema, expenseDistanceSchema, leavePreviewSchema, parseAttendanceHistory, parseCorrections, parseExpensePolicy, parseFilePurposes, parseMobileLeave } from '../fieldwork/reads';
import { entityRecordSchema, parseEntityRecords, parsePublishedEntities, recordWorkflowSchema } from '../records/reads';
import { fileMetaSchema, fileUploadTicketSchema, notificationItemSchema, notificationPreferencesSchema, parseNotificationItems, parseTrackingConfig, parseUnreadCount, trackingConsentSchema } from '../fieldwork/contract';

/** Real backend (beatplan_back). Paths per BUILD_GUIDE H.2 and docs/generated/PHASE2_CONTRACT.md. */
export function createLiveApi(http: HttpClient, uuid: () => string): BeatplanApi {
  /** A plan call answers with the plan itself (WorkPlanDetail). */
  const planCall = async (route: string, body: unknown, operationId: string) => {
    const record = await http.request<Record<string, unknown>>(route, { method: 'POST', body, idempotencyKey: operationId });
    const plan = parsePlan(record);
    if (!plan) throw new ApiError('UNKNOWN', 'Invalid plan payload', true);
    return { plan, record };
  };
  return {
    ...createLiveTeamApi(http),
    ...createLiveMineApi(http),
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
    syncPush: (operations, meta) =>
      http.request('/mobile/sync/push', {
        method: 'POST',
        body: { operations, ...(meta?.deviceTime ? { deviceTime: meta.deviceTime } : {}), ...(meta?.unsent ? { unsent: meta.unsent } : {}), ...(meta?.forUserId ? { forUserId: meta.forUserId } : {}) },
        idempotencyKey: uuid(),
      }),
    syncPull: (dataset, cursor) => http.request('/mobile/sync/pull', { query: { dataset, cursor } }),
    publishedForm: (key) => http.request(`/forms/${encodeURIComponent(key)}/published`),
    workForm: (key) => http.request(`/mobile/work-forms/${encodeURIComponent(key)}`),
    approvalCount: async () => approvalCountSchema.parse(await http.request<unknown>('/approvals/inbox/count')),
    async approvalsInbox({ box, cursor, limit, status }) {
      const res = await http.request<{ data: unknown; pagination: { nextCursor?: string | null; hasMore?: boolean } | null }>('/approvals/inbox', {
        // Waiting boxes ask for PENDING; `status: null` = any status (requested / decided boxes).
        query: { box, cursor, limit, status: status === undefined ? 'PENDING' : (status ?? undefined) },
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
      const t = parseMyTargets(await oneMoreTry(() => http.request<unknown>('/mobile/targets/me', { query: { periodKind } })));
      if (!t) throw new ApiError('UNKNOWN', 'Invalid targets payload', true);
      return t;
    },
    async ownKpis() {
      const k = parseKpiLimits(await http.request<unknown>('/kpis', { query: { own: 'true' } }));
      if (!k) throw new ApiError('UNKNOWN', 'Invalid KPI list payload', true);
      return k;
    },
    async kpiValues(body) {
      const v = kpiValuesSchema.safeParse(await oneMoreTry(() => http.request<unknown>('/mobile/kpis/values', { method: 'POST', body })));
      if (!v.success) throw new ApiError('UNKNOWN', 'Invalid KPI values payload', true);
      return v.data;
    },
    async kpiBreakdown(body) {
      const b = parseBreakdown(await oneMoreTry(() => http.request<unknown>('/mobile/kpis/breakdown', { method: 'POST', body })));
      if (!b) throw new ApiError('UNKNOWN', 'Invalid KPI breakdown payload', true);
      return b;
    },
    async filterOptions(q) {
      const o = parseFilterOptions(await http.request<unknown>('/mobile/filter-options', { query: q }));
      if (!o) throw new ApiError('UNKNOWN', 'Invalid filter options payload', true);
      return o;
    },
    async calendar(q) {
      const c = parseCalendar(await oneMoreTry(() => http.request<unknown>('/mobile/calendar', { query: q })));
      if (!c) throw new ApiError('UNKNOWN', 'Invalid calendar payload', true);
      return c;
    },
    async layerMap(q) {
      const m = parseLayerMap(await oneMoreTry(() => http.request<unknown>('/mobile/map', { query: q })));
      if (!m) throw new ApiError('UNKNOWN', 'Invalid map payload', true);
      return m;
    },
    async planChangeRequest(planId, body, operationId) {
      return parseChangeRequestRow(await http.request<unknown>(`/mobile/plans/${encodeURIComponent(planId)}/change-requests`, { method: 'POST', body, idempotencyKey: operationId }));
    },
    planTransition: (planId, body, operationId) => planCall(`/mobile/plans/${encodeURIComponent(planId)}/transitions`, body, operationId),
    myDayPlan: async (date) => parsePlan((await http.request<{ day?: unknown } | null>('/mobile/plans', { query: { date } }))?.day),
    myPlansOn: async (date) => parsePlansOnDay(await http.request<unknown>('/mobile/plans', { query: { date } })),
    createDayPlan: (body, operationId) => planCall('/mobile/plans/day', body, operationId),
    editDayPlan: (planId, body, operationId) => planCall(`/mobile/plans/${encodeURIComponent(planId)}/edit`, body, operationId),
    myIssues: async (box, page) => {
      const res = await http.request<{ data: unknown; pagination: unknown }>('/mobile/issues', { query: { box, page, pageSize: ISSUE_PAGE_SIZE }, envelope: true });
      return parseIssuePage(res.data, res.pagination, page);
    },
    myWeekSummary: async (date) => parseWeekSummary(await http.request<unknown>('/mobile/plans/week-summary', { query: { date } })),
    issue: async (id) => parseIssueDetail(await http.request<unknown>(`/mobile/issues/${encodeURIComponent(id)}`)),
    createIssue: async (input) =>
      parseIssueDetail(await http.request<unknown>('/mobile/issues', { method: 'POST', body: issueCreateBody(input), idempotencyKey: input.operationId })),
    commentIssue: async (id, input) =>
      parseIssueDetail(
        await http.request<unknown>(`/mobile/issues/${encodeURIComponent(id)}/comments`, {
          method: 'POST',
          body: { body: input.body.trim(), operationId: input.operationId },
          idempotencyKey: input.operationId,
        }),
      ),
    issueTransition: async (id, input) =>
      parseIssueDetail(
        await http.request<unknown>(`/mobile/issues/${encodeURIComponent(id)}/transitions`, {
          method: 'POST',
          body: { action: input.action, version: input.version, ...(input.comment?.trim() ? { comment: input.comment.trim() } : {}) },
        }),
      ),
    // ---- PHASE9 ----
    async trackingConfig() {
      const c = parseTrackingConfig(await http.request<unknown>('/mobile/tracking/config'));
      if (!c) throw new ApiError('UNKNOWN', 'Invalid tracking config payload', true);
      return c;
    },
    async trackingBatch(body) {
      const r = await http.request<{ received?: unknown; stored?: unknown; active?: unknown; inactiveReason?: unknown; decidedBy?: { trackingDay?: unknown } | null }>('/mobile/tracking/batches', { method: 'POST', body, idempotencyKey: body.batchId });
      return { received: Number(r?.received ?? 0), stored: Number(r?.stored ?? 0), active: r?.active === true, inactiveReason: typeof r?.inactiveReason === 'string' ? r.inactiveReason : null, dayOff: r?.decidedBy?.trackingDay === false };
    },
    trackingConsent: async (body, idempotencyKey) =>
      trackingConsentSchema.parse(await http.request<unknown>('/mobile/tracking/consent', { method: 'POST', body, idempotencyKey })),
    routeSharing: async () => routeSharingSchema.parse(await http.request<unknown>('/mobile/tracking/route-sharing')),
    answerRouteSharing: async (body, idempotencyKey) =>
      routeSharingSchema.parse(await http.request<unknown>('/mobile/tracking/route-sharing', { method: 'POST', body, idempotencyKey })),
    async notifications({ status, cursor, limit }) {
      const res = await http.request<{ data: unknown; pagination: { nextCursor?: string | null; hasMore?: boolean } | null }>('/me/notifications', {
        query: { status, cursor, limit },
        envelope: true,
      });
      const next = res.pagination?.hasMore === false ? null : (res.pagination?.nextCursor ?? null);
      return { items: parseNotificationItems(res.data), nextCursor: next };
    },
    async notification(id) {
      const r = notificationItemSchema.safeParse(await http.request<unknown>(`/me/notifications/${encodeURIComponent(id)}`));
      if (!r.success) throw new ApiError('INTERNAL_ERROR', 'Unreadable notification', false);
      return r.data;
    },
    notificationPreferences: async () => notificationPreferencesSchema.parse(await http.request<unknown>('/me/notification-preferences')),
    updateNotificationPreferences: async (body) => notificationPreferencesSchema.parse(await http.request<unknown>('/me/notification-preferences', { method: 'PUT', body })),
    notificationCount: async () => parseUnreadCount(await http.request<unknown>('/me/notifications/count')),
    markNotificationsRead: (body) => http.request('/me/notifications/read', { method: 'POST', body }),
    registerPushToken: (body) => http.request('/me/push-tokens', { method: 'POST', body, idempotencyKey: uuid() }),
    myPreferences: () => http.request('/me/preferences'),
    setMyLanguage: (language) => http.request('/me/preferences', { method: 'PATCH', body: { language } }),
    async deletePushToken(id) {
      await http.request(`/me/push-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    presignUpload: async (body, idempotencyKey) =>
      fileUploadTicketSchema.parse(await http.request<unknown>('/files/presign-upload', { method: 'POST', body, idempotencyKey })),
    completeFile: async (id, sha256) =>
      fileMetaSchema.parse(await http.request<unknown>(`/files/${encodeURIComponent(id)}/complete`, { method: 'POST', body: { sha256 } })),
    getFile: async (id) => fileMetaSchema.parse(await http.request<unknown>(`/files/${encodeURIComponent(id)}`)),
    // ---- PHASE10 N.11 ----
    filePurposes: async () => parseFilePurposes(await http.request<unknown>('/files/purposes')),
    async myLeave() {
      const v = parseMobileLeave(await http.request<unknown>('/mobile/leave'));
      if (!v) throw new ApiError('UNKNOWN', 'Invalid leave payload', true);
      return v;
    },
    leavePreview: async (q) => leavePreviewSchema.parse(await http.request<unknown>('/mobile/leave/preview', { query: { ...q, fromHalf: q.fromHalf ?? undefined, toHalf: q.toHalf ?? undefined } })),
    async expensePolicy(date) {
      const v = parseExpensePolicy(await http.request<unknown>('/mobile/expenses/policy', { query: { date } }));
      if (!v) throw new ApiError('UNKNOWN', 'Invalid expense policy payload', true);
      return v;
    },
    expenseDistance: async (date) => expenseDistanceSchema.parse(await http.request<unknown>('/mobile/expenses/distance', { query: { date } })),
    handoverConflicts: async () =>
      parseHandoverConflicts(await http.request<unknown>('/mobile/visits/handover-conflicts', { query: { page: 1, pageSize: HANDOVER_PAGE_SIZE } })) ?? [],
    daySummary: async (date) => daySummarySchema.parse(await http.request<unknown>('/mobile/attendance/day-summary', { query: { date } })),
    attendanceHistory: async (month) => parseAttendanceHistory(await http.request<unknown>('/mobile/attendance/history', { query: { month } })),
    myCorrections: async () => parseCorrections(await http.request<unknown>('/mobile/attendance/corrections')),
    // ---- PHASE10 N.10 ----
    publishedEntities: async () => parsePublishedEntities(await http.request<unknown>('/entities')) ?? [],
    entityRecords: async (key, q = {}) =>
      parseEntityRecords(await http.request<unknown>(`/entities/${encodeURIComponent(key)}/records`, { query: { ...(q.search ? { search: q.search } : {}), limit: q.limit ?? 30 } })),
    entityRecord: async (key, id) => entityRecordSchema.parse(await http.request<unknown>(`/entities/${encodeURIComponent(key)}/records/${encodeURIComponent(id)}`)),
    recordWorkflow: async (key, id) => recordWorkflowSchema.parse(await http.request<unknown>(`/entities/${encodeURIComponent(key)}/records/${encodeURIComponent(id)}/workflow`)),
  };
}
