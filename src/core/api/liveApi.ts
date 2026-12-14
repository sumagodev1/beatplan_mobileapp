import type { HttpClient } from './http';
import type { BeatplanApi } from './contracts';
import { parsePolicy } from '../version/versionPolicy';
import { ApiError } from './types';

/** Real backend (beatplan_back). Paths per BUILD_GUIDE H.2. */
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
    verifyOtp: (orgCode, mobile, otp) =>
      http.request('/auth/otp/verify', { method: 'POST', auth: false, body: { orgCode, mobile, otp }, idempotencyKey: uuid() }),
    refresh: (refreshToken) => http.request('/auth/refresh', { method: 'POST', auth: false, body: { refreshToken } }),
    registerDevice: (input) => http.request('/mobile/devices/register', { method: 'POST', body: input, idempotencyKey: uuid() }),
    bootstrap: () => http.request('/mobile/bootstrap'),
    syncPush: (operations) =>
      http.request('/mobile/sync/push', { method: 'POST', body: { operations }, idempotencyKey: uuid() }),
    syncPull: (dataset, cursor) => http.request('/mobile/sync/pull', { query: { dataset, cursor } }),
  };
}
