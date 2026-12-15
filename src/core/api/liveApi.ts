import type { HttpClient } from './http';
import type { BeatplanApi } from './contracts';
import { parsePolicy } from '../version/versionPolicy';
import { ApiError } from './types';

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
  };
}
