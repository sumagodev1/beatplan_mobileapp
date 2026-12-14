/**
 * App composition root: wires storage, API (mock or live), sync engine and stores.
 * Screens talk to `useApp` (state) and `actions` (commands); never to the network directly.
 */
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import { AppState, Platform } from 'react-native';
import { create } from 'zustand';
import i18n, { setTenantTerminology } from '../i18n';
import { env } from '../config/env';
import { createHttpClient } from './api/http';
import { createLiveApi } from './api/liveApi';
import { createMockApi, MOCK_POLICY_KEY, type MockPolicyOverride } from './api/mockApi';
import type { BeatplanApi, Bootstrap } from './api/contracts';
import { ApiError } from './api/types';
import { getDb, wipeDatabase } from './db/database';
import { createRepositories } from './db/repositories';
import { SqliteCursorStore, SqliteOutboxStore } from './db/sqliteStores';
import { SyncEngine, TransportError } from './sync/syncEngine';
import type { SyncReport } from './sync/types';
import { checkVersion, type CachedPolicy } from './version/versionService';
import type { GateDecision } from './version/versionPolicy';
import { KEYS, kv, secure } from './storage';
import { nextStateFor } from './workflow/workflow';

export const uuid = () => Crypto.randomUUID();
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

type AppStore = {
  online: boolean;
  devOffline: boolean;
  gate: GateDecision | null;
  gateChecked: boolean;
  session: 'unknown' | 'signedOut' | 'signedIn';
  orgCode: string | null;
  bootstrap: Bootstrap | null;
  syncing: boolean;
  lastSyncAt: number | null;
  lastReport: SyncReport | null;
  counts: { pending: number; failed: number; conflicts: number };
  /** Bumped after any local write so screens reload from SQLite. */
  dataVersion: number;
};

export const useApp = create<AppStore>(() => ({
  online: true,
  devOffline: false,
  gate: null,
  gateChecked: false,
  session: 'unknown',
  orgCode: null,
  bootstrap: null,
  syncing: false,
  lastSyncAt: null,
  lastReport: null,
  counts: { pending: 0, failed: 0, conflicts: 0 },
  dataVersion: 0,
}));
const set = useApp.setState;
const get = useApp.getState;

let accessToken: string | null = null;
let deviceId: string | null = null;

function blockFromServer(code: string) {
  if (code === 'FORCE_UPDATE_REQUIRED') {
    set({ gate: { kind: 'FORCE_UPDATE', reason: 'SERVER_REJECTED', storeUrl: '', latestVersionName: '' } });
  } else if (code === 'MAINTENANCE_BLOCKED') {
    set({ gate: { kind: 'MAINTENANCE' } });
  } else if (code === 'DEVICE_REVOKED') {
    void actions.logout(true);
  } else if (code === 'UNAUTHENTICATED') {
    set({ session: 'signedOut' });
  }
}

const http = createHttpClient({
  baseUrl: env.apiBaseUrl,
  platform: env.platform,
  appVersion: env.appVersion,
  buildNumber: env.buildNumber,
  getOrgCode: () => get().orgCode,
  getDeviceId: () => deviceId,
  getAccessToken: () => accessToken,
  refresh: async () => {
    const rt = await secure.get(KEYS.refreshToken);
    if (!rt) return null;
    try {
      const tokens = await api.refresh(rt);
      await storeTokens(tokens.accessToken, tokens.refreshToken);
      return tokens.accessToken;
    } catch {
      return null;
    }
  },
  onBlocked: blockFromServer,
  uuid,
});

export const api: BeatplanApi =
  env.apiMode === 'live'
    ? createLiveApi(http, uuid)
    : createMockApi({
        kv,
        platform: env.platform,
        buildNumber: env.buildNumber,
        isOnline: () => get().online,
        today: todayStr,
      });

export const repos = createRepositories(getDb);

export const engine = new SyncEngine({
  store: new SqliteOutboxStore(getDb),
  cursors: new SqliteCursorStore(getDb),
  applier: repos.applier,
  uuid,
  transport: {
    async push(ops) {
      try {
        return (await api.syncPush(ops)).results;
      } catch (e) {
        throw asTransportError(e);
      }
    },
    async pull(ds, cursor) {
      try {
        return await api.syncPull(ds, cursor);
      } catch (e) {
        throw asTransportError(e);
      }
    },
  },
  onBlocked: blockFromServer,
});

function asTransportError(e: unknown) {
  if (e instanceof ApiError) return new TransportError(e.code, e.message, e.retryable);
  return new TransportError('NETWORK_ERROR', String(e));
}

async function storeTokens(access: string, refresh: string) {
  accessToken = access;
  await secure.set(KEYS.accessToken, access);
  await secure.set(KEYS.refreshToken, refresh);
}

async function refreshCounts() {
  const counts = await engine.counts();
  set({ counts });
}

async function afterLocalWrite() {
  set((s) => ({ dataVersion: s.dataVersion + 1 }));
  await refreshCounts();
  if (get().online) void actions.syncNow();
}

let started = false;

export const actions = {
  /** Called once from the root layout. */
  async start() {
    if (started) return;
    started = true;
    deviceId = (await kv.getItem(KEYS.deviceId)) ?? uuid();
    await kv.setItem(KEYS.deviceId, deviceId);
    const devOffline = (await kv.getItem(KEYS.devOffline)) === '1';
    const net = await NetInfo.fetch();
    set({ devOffline, online: isOnline(net.isConnected, net.isInternetReachable, devOffline) });

    NetInfo.addEventListener((s) => {
      const was = get().online;
      const now = isOnline(s.isConnected, s.isInternetReachable, get().devOffline);
      set({ online: now });
      if (!was && now) void actions.onReconnect();
    });
    AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        void actions.checkGate();
        if (get().online) void actions.syncNow();
      }
    });
    engine.subscribe(() => void refreshCounts());
    setInterval(() => {
      if (get().online && get().session === 'signedIn') void actions.syncNow();
    }, 60_000);

    // Session restore (works offline: data and bootstrap are local).
    const [at, org, boot, last] = await Promise.all([
      secure.get(KEYS.accessToken),
      kv.getItem(KEYS.orgCode),
      kv.getJSON<Bootstrap>(KEYS.bootstrap),
      kv.getItem(KEYS.lastSyncAt),
    ]);
    accessToken = at;
    set({ orgCode: org, bootstrap: boot, lastSyncAt: last ? Number(last) : null, session: at && boot ? 'signedIn' : 'signedOut' });
    if (at && boot) {
      await getDb();
      await engine.recoverAfterRestart(); // app was killed mid-sync → re-queue (server is idempotent)
      await loadTerminology();
      await refreshCounts();
    }
  },

  async checkGate() {
    const res = await checkVersion({
      fetchPolicy: () => api.appConfig(),
      readCache: () => kv.getJSON<CachedPolicy>(KEYS.versionPolicy),
      writeCache: (c) => kv.setJSON(KEYS.versionPolicy, c),
      buildNumber: env.buildNumber,
    });
    let decision = res.decision;
    if (decision.kind === 'RECOMMENDED_UPDATE') {
      const dismissed = Number((await kv.getItem(KEYS.dismissedRecommendedBuild)) ?? 0);
      if (dismissed >= decision.latestBuild) decision = { kind: 'OK' };
    }
    set({ gate: decision, gateChecked: true });
    return decision;
  },

  async dismissRecommended(latestBuild: number) {
    await kv.setItem(KEYS.dismissedRecommendedBuild, String(latestBuild));
    set({ gate: { kind: 'OK' } });
  },

  async onReconnect() {
    await actions.checkGate();
    if (get().session === 'signedIn') await actions.syncNow();
  },

  async syncNow(force = false) {
    if (!get().online || get().session !== 'signedIn') return null;
    const gate = get().gate;
    if (gate && (gate.kind === 'FORCE_UPDATE' || gate.kind === 'MAINTENANCE')) return null;
    set({ syncing: true });
    try {
      const report = await engine.syncNow({ force });
      const patch: Partial<AppStore> = { lastReport: report };
      if (!report.error) {
        patch.lastSyncAt = Date.now();
        await kv.setItem(KEYS.lastSyncAt, String(patch.lastSyncAt));
      }
      set(patch);
      if (report.pulled) await loadTerminology();
      set((s) => ({ dataVersion: s.dataVersion + 1 }));
      return report;
    } finally {
      set({ syncing: false });
      await refreshCounts();
    }
  },

  // ---------- auth ----------
  async discover(orgCode: string) {
    const res = await api.discover(orgCode.trim().toUpperCase());
    await kv.setItem(KEYS.orgCode, res.orgCode);
    set({ orgCode: res.orgCode });
    return res;
  },
  requestOtp: (mobile: string) => api.requestOtp(get().orgCode ?? '', mobile),
  async verifyOtp(mobile: string, otp: string) {
    const tokens = await api.verifyOtp(get().orgCode ?? '', mobile, otp);
    await storeTokens(tokens.accessToken, tokens.refreshToken);
    await api.registerDevice({ deviceId: deviceId ?? uuid(), platform: Platform.OS, model: String(Platform.Version) });
    const boot = await api.bootstrap();
    await kv.setJSON(KEYS.bootstrap, boot);
    await getDb();
    set({ bootstrap: boot, session: 'signedIn' });
    await actions.syncNow(true);
  },
  async logout(wipe = true) {
    accessToken = null;
    await secure.remove(KEYS.accessToken);
    await secure.remove(KEYS.refreshToken);
    await kv.removeItem(KEYS.bootstrap);
    await kv.removeItem(KEYS.lastSyncAt);
    if (wipe) await wipeDatabase();
    setTenantTerminology({});
    set({ session: 'signedOut', bootstrap: null, counts: { pending: 0, failed: 0, conflicts: 0 }, lastSyncAt: null });
  },

  // ---------- field actions (offline-first: local write + outbox in ONE transaction) ----------
  async checkInVisit(visitId: string, loc: { lat: number; lng: number } | null) {
    return transitionVisit(visitId, 'check_in', {
      checkInAt: new Date().toISOString(),
      checkInLat: loc?.lat ?? null,
      checkInLng: loc?.lng ?? null,
    });
  },
  async completeVisit(visitId: string, outcome: string, notes: string | null) {
    return transitionVisit(visitId, 'complete', { outcome, notes, completedAt: new Date().toISOString() });
  },
  async markVisitMissed(visitId: string, reason: string, notes: string | null) {
    return transitionVisit(visitId, 'mark_missed', { missedReason: reason, notes });
  },
  async createCustomer(input: { name: string; phone: string | null; category: string; address: string | null; lat: number | null; lng: number | null }) {
    const id = uuid();
    const customer = { id, code: null, version: null, ...input };
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      await repos.customers.upsert(customer);
      await engine.enqueue({ entity: 'customer', entityId: id, op: 'CREATE', payload: customer, baseVersion: null });
    });
    await afterLocalWrite();
    return id;
  },
  async attendanceCheckIn(loc: { lat: number; lng: number } | null) {
    const date = todayStr();
    const existing = await repos.attendance.forDate(date);
    if (existing?.checkInAt) return;
    const rec = { id: existing?.id ?? uuid(), date, checkInAt: new Date().toISOString(), checkInLat: loc?.lat ?? null, checkInLng: loc?.lng ?? null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: null };
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      await repos.attendance.upsert(rec);
      await engine.enqueue({ entity: 'attendance', entityId: rec.id, op: 'CREATE', payload: rec, baseVersion: null });
    });
    await afterLocalWrite();
  },
  async attendanceCheckOut(loc: { lat: number; lng: number } | null) {
    const a = await repos.attendance.forDate(todayStr());
    if (!a?.checkInAt || a.checkOutAt) return;
    const patch = { checkOutAt: new Date().toISOString(), checkOutLat: loc?.lat ?? null, checkOutLng: loc?.lng ?? null };
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      await repos.attendance.upsert({ ...a, ...patch });
      // Depends on the check-in CREATE reaching the server first.
      const ops = await engine.listOperations();
      const createOp = ops.find((o) => o.entityId === a.id && o.op === 'CREATE' && o.status !== 'SYNCED');
      await engine.enqueue({ entity: 'attendance', entityId: a.id, op: 'UPDATE', payload: patch, baseVersion: a.version, dependsOn: createOp?.operationId ?? null });
    });
    await afterLocalWrite();
  },

  async retryOp(operationId: string) {
    await engine.retry(operationId);
    await afterLocalWrite();
  },
  async resolveConflict(operationId: string, choice: 'KEEP_SERVER' | 'KEEP_MINE') {
    await engine.resolveConflict(operationId, choice);
    await afterLocalWrite();
  },

  // ---------- dev tools (mock mode only) ----------
  async setDevOffline(on: boolean) {
    await kv.setItem(KEYS.devOffline, on ? '1' : '0');
    const net = await NetInfo.fetch();
    const online = isOnline(net.isConnected, net.isInternetReachable, on);
    const was = get().online;
    set({ devOffline: on, online });
    if (!was && online) void actions.onReconnect();
  },
  async setMockPolicy(override: MockPolicyOverride | null) {
    if (override) await kv.setJSON(MOCK_POLICY_KEY, override);
    else await kv.removeItem(MOCK_POLICY_KEY);
    await kv.removeItem(KEYS.dismissedRecommendedBuild);
    return actions.checkGate();
  },
};

async function transitionVisit(visitId: string, action: string, patch: Record<string, unknown>) {
  const boot = get().bootstrap;
  const v = await repos.visits.get(visitId);
  if (!boot || !v) throw new ApiError('NOT_FOUND', 'Visit not found', false);
  const to = nextStateFor(boot.workflows.visit, v.status, action);
  if (!to) throw new ApiError('INVALID_TRANSITION', `${action} not allowed from ${v.status}`, false);
  const payload = { ...patch, status: to };
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await repos.visits.upsert({ ...v, ...(payload as object) } as typeof v);
    await engine.enqueue({ entity: 'visit', entityId: v.id, op: 'ACTION', action, payload, baseVersion: v.version });
  });
  await afterLocalWrite();
}

async function loadTerminology() {
  try {
    setTenantTerminology(await repos.terminology.all());
  } catch {
    /* DB not ready yet */
  }
}

export function isOnline(connected: boolean | null, reachable: boolean | null, devOffline: boolean) {
  if (devOffline) return false;
  return connected !== false && reachable !== false;
}

export { i18n };
