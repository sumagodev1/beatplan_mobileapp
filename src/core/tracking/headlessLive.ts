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
import { inRefreshTurn } from '../api/refreshTurn';
import { ApiError } from '../api/types';
import { getDb } from '../db/database';
import { SqliteOutboxStore } from '../db/sqliteStores';
import { KEYS, kv, secure } from '../storage';
import { native } from '../native/registry';
import { evaluateVersionPolicy, gateBlocks } from '../version/versionPolicy';
import type { CachedPolicy } from '../version/versionService';
import { withNo } from './routeSharing';
import { uuid } from './uuid';
import { HEADLESS_BLOCKED_KEY, type HeadlessDeps } from './headless';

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
    refresh: () => inRefreshTurn(async () => {
      const rt = await secure.get(KEYS.refreshToken);
      if (!rt) return { rejected: true, code: 'UNAUTHENTICATED' };
      try {
        const t = await api.refresh(rt);
        // signed out in the app meanwhile: nothing of the old session is stored again
        if ((await secure.get(KEYS.refreshToken)) !== rt) return { transient: new ApiError('CONFLICT', 'The session changed', true) };
        access = t.accessToken;
        await secure.set(KEYS.accessToken, t.accessToken);
        await secure.set(KEYS.refreshToken, t.refreshToken);
        return { token: t.accessToken };
      } catch (e) {
        if (e instanceof ApiError && !e.retryable) return { rejected: true, code: e.code, error: e };
        return { transient: e instanceof ApiError ? e : new ApiError('NETWORK_ERROR', String(e), true) };
      }
    }),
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
    send: withNo(() => kv.getItem(KEYS.lastUserId), (b) => api.trackingBatch(b)),
    provider: native().background.provider,
    attendanceWaiting: () => new SqliteOutboxStore(getDb).anyUnsynced('attendance'),
  };
}
