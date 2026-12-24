/**
 * P10-S8 — the background upload's connection to the real server, built from what the phone stored (no app store, no
 * screens): the tokens in secure storage (a refresh stores the new pair, as the app does), the organization code and
 * device id, the version policy cache, the network state. With the mock API (development) background deliveries are
 * only stored: the mock server lives inside the running app, which sends them on its next sync.
 */
import NetInfo from '@react-native-community/netinfo';
import { env } from '../../config/env';
import { createHttpClient } from '../api/http';
import { createLiveApi } from '../api/liveApi';
import { ApiError } from '../api/types';
import { KEYS, kv, secure } from '../storage';
import { native } from '../native/registry';
import { evaluateVersionPolicy, gateBlocks } from '../version/versionPolicy';
import type { CachedPolicy } from '../version/versionService';
import { HEADLESS_BLOCKED_KEY, type HeadlessDeps } from './headless';

const uuid = () => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};

export function liveHeadlessDeps(): HeadlessDeps | null {
  if (env.apiMode !== 'live') return null;
  let access: string | null = null;
  let org: string | null = null;
  let device: string | null = null;
  const http = createHttpClient({
    baseUrl: env.apiBaseUrl,
    platform: env.platform,
    appVersion: env.appVersion,
    buildNumber: env.buildNumber,
    getOrgCode: () => org,
    getDeviceId: () => device,
    getAccessToken: () => access,
    timeoutMs: 15_000,
    refresh: async () => {
      const rt = await secure.get(KEYS.refreshToken);
      if (!rt) return { rejected: true, code: 'UNAUTHENTICATED' };
      try {
        const t = await api.refresh(rt);
        access = t.accessToken;
        await secure.set(KEYS.accessToken, t.accessToken);
        await secure.set(KEYS.refreshToken, t.refreshToken);
        return { token: t.accessToken };
      } catch (e) {
        if (e instanceof ApiError && !e.retryable) return { rejected: true, code: e.code, error: e };
        return { transient: e instanceof ApiError ? e : new ApiError('NETWORK_ERROR', String(e), true) };
      }
    },
    onBlocked: (code) => void kv.setItem(HEADLESS_BLOCKED_KEY, code).catch(() => undefined),
    uuid,
  });
  const api = createLiveApi(http, uuid);
  return {
    now: () => Date.now(),
    isOnline: async () => {
      const s = await NetInfo.fetch();
      return s.isConnected !== false && s.isInternetReachable !== false && (await kv.getItem(KEYS.devOffline)) !== '1';
    },
    signedInUser: async () => {
      const [rt, at, user, o, d] = await Promise.all([secure.get(KEYS.refreshToken), secure.get(KEYS.accessToken), kv.getItem(KEYS.lastUserId), kv.getItem(KEYS.orgCode), kv.getItem(KEYS.deviceId)]);
      access = at;
      org = o;
      device = d;
      return rt && user ? user : null;
    },
    updateRequired: async () => {
      const c = await kv.getJSON<CachedPolicy>(KEYS.versionPolicy);
      return !!c?.policy && gateBlocks(evaluateVersionPolicy(env.buildNumber, c.policy));
    },
    send: (b) => api.trackingBatch(b),
    provider: native().background.provider,
  };
}
