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
import { sendNamed } from '../api/capabilities';
import type { Bootstrap } from '../api/contracts';
import { queuedConsentStillCurrent } from '../fieldwork/tracking';
import type { TrackingConfig, TrackingConsentRequest } from '../fieldwork/contract';
import { sessionVault } from '../db/sessionVault';
import { readQueued } from '../queuedAcceptances';
import { inRefreshTurn, inStoreTurn, sessionChanged, sessionNumber } from '../api/refreshTurn';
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
  /** P11-C82: whose points this run sends, read together with the tokens. */
  let person: string | null = null;
  let org: string | null = null;
  let device: string | null = null;
  /** The session this upload began in: its points are that person's and never go out in another one. */
  let mine = sessionNumber();
  const http = createHttpClient({
    baseUrl: env.apiBaseUrl,
    platform: env.platform,
    appVersion: env.appVersion,
    buildNumber: env.buildNumber,
    getOrgCode: () => org,
    getDeviceId: () => device,
    getAccessToken: () => access,
    session: () => mine,
    timeoutMs: 15_000,
    refresh: () => inRefreshTurn(async () => {
      const over = () => mine !== sessionNumber();
      if (over()) return { transient: sessionChanged() };
      const rt = await secure.get(KEYS.refreshToken);
      if (!rt) return { rejected: true, code: 'UNAUTHENTICATED' };
      try {
        const t = await api.refresh(rt);
        return await inStoreTurn(async () => {
          // signed out in the app meanwhile: nothing of the old session is stored again
          if ((await secure.get(KEYS.refreshToken)) !== rt || over()) return { transient: sessionChanged() };
          access = t.accessToken;
          await secure.set(KEYS.accessToken, t.accessToken);
          await secure.set(KEYS.refreshToken, t.refreshToken);
          return { token: t.accessToken };
        });
      } catch (e) {
        if (over()) return { transient: sessionChanged() };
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
      mine = sessionNumber();
      const [rt, at, user, o, d] = await Promise.all([secure.get(KEYS.refreshToken), secure.get(KEYS.accessToken), kv.getItem(KEYS.lastUserId), kv.getItem(KEYS.orgCode), kv.getItem(KEYS.deviceId)]);
      // someone else signed in while this was read: it could be a mix of both
      if (mine !== sessionNumber()) return null;
      access = at;
      org = o;
      device = d;
      person = user;
      return rt && user ? user : null;
    },
    updateRequired: async () => {
      const c = await kv.getJSON<CachedPolicy>(KEYS.versionPolicy);
      return !!c?.policy && gateBlocks(evaluateVersionPolicy(env.buildNumber, c.policy));
    },
    send: withNo(() => kv.getItem(KEYS.lastUserId), async (b) => {
      const boot = await sessionVault.getJSON<Bootstrap>(KEYS.bootstrap).catch(() => null);
      return sendNamed(boot, person, (whose) => api.trackingBatch({ ...b, ...whose }));
    }),
    provider: native().background.provider,
    attendanceWaiting: () => new SqliteOutboxStore(getDb).anyUnsynced('attendance'),
    consentWaiting: async (asked) => {
      const queued = await readQueued<TrackingConsentRequest>(KEYS.pendingTrackingConsent, await kv.getItem(KEYS.lastUserId));
      const pair = asked as { disclosureVersion?: string | null; policyHash?: string } | null | undefined;
      if (!queued || !pair?.policyHash) return !!queued;
      // given for an older policy or text: it does not answer this refusal
      return queuedConsentStillCurrent(queued, { consent: { disclosureVersion: pair.disclosureVersion ?? null, policyHash: pair.policyHash } });
    },
    noteSwitchedOff: async (off) => {
      const c = await sessionVault.getJSON<TrackingConfig>(KEYS.trackingConfig);
      if (!c || mine !== sessionNumber()) return;
      // the pair stays the one whose settings the phone can show; the new one comes with the next contact
      const consent = off === 'CONSENT_REQUIRED' ? { ...c.consent, required: true, accepted: false, acceptedAt: null } : c.consent;
      await sessionVault.setJSON(KEYS.trackingConfig, { ...c, mode: off === 'MODE_DISABLED' ? 'DISABLED' : c.mode, active: false, inactiveReason: off, consent } satisfies TrackingConfig);
    },
  };
}
