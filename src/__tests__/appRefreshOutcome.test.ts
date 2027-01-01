/**
 * Phase 2 review fixes (live HTTP client): three-way refresh outcome, single-flight endSession with notice
 * priority, C10 SESSION_REVOKED, the "another user's unsynced work" stop (M9) and stable idempotency keys.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { KEYS } from '../core/storage';
import { inRefreshTurn } from '../core/api/refreshTurn';
import { MemorySampleStore } from '../core/tracking/buffer';

type Reply = { status: number; body: unknown };
const ok = (data: unknown): Reply => ({ status: 200, body: { success: true, data, meta: { requestId: 'r' } } });
const err = (status: number, code: string, details?: unknown): Reply => ({
  status,
  body: { success: false, error: { code, message: code, details, retryable: false }, meta: { requestId: 'r' } },
});

const mockRoutes = new Map<string, Reply>();
const mockCalls: string[] = [];
const fetchMock = jest.fn(async (url: string) => {
  const p = url.replace('http://localhost/api/v1', '').split('?')[0]!;
  mockCalls.push(p);
  const r = mockRoutes.get(p) ?? ok({});
  return { status: r.status, json: async () => r.body } as unknown as Response;
});
(globalThis as { fetch: unknown }).fetch = fetchMock;

let mockOutboxRows: unknown[] = [];
let mockFileRows: unknown[] = [];
let mockDraftRows: unknown[] = [];
const mockDb = {
  execAsync: jest.fn(async () => undefined),
  getFirstAsync: jest.fn(async () => null),
  getAllAsync: jest.fn(async (sql: string) =>
    sql.includes('FROM outbox') ? mockOutboxRows : sql.includes('FROM files') ? mockFileRows : sql.includes('FROM field_records') ? mockDraftRows : [],
  ),
  runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })),
  withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  closeAsync: jest.fn(async () => undefined),
};
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => mockDb),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
}));
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'live', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));

// Imported after fetch is installed (the HTTP client captures fetch when app.ts loads).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { actions, api, fileTransport, setGpsStoreForTests, sweepOrphanEvidence, useApp } = require('../core/app') as typeof import('../core/app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const database = require('../core/db/database') as { destroyDatabase: jest.Mock; wipeDatabase: jest.Mock };


jest.setTimeout(20_000);
const settle = () => new Promise((r) => setTimeout(r, 50));

const BOOT = {
  user: { id: 'u-1', name: 'A', mobile: '9876543210', employeeCode: 'E1' },
  tenant: { id: 't-1', name: 'Demo', code: 'DEMO', branding: { primaryColor: '#000' } },
  permissions: [],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 200 },
  workflows: { visit: { states: [], transitions: [] } },
};

async function signedIn() {
  mockSecure.set(KEYS.accessToken, 'old-access');
  mockSecure.set(KEYS.refreshToken, 'old-refresh');
  await AsyncStorage.setItem(KEYS.bootstrap, JSON.stringify(BOOT));
  await AsyncStorage.setItem(KEYS.orgCode, 'DEMO');
  useApp.setState({ session: 'signedIn', orgCode: 'DEMO', bootstrap: BOOT as never, authNotice: null, gate: null, online: true });
}

beforeAll(async () => {
  mockRoutes.set('/mobile/devices/heartbeat', ok({ status: 'ACTIVE', wipe: false, configurationVersion: 1, serverTime: new Date().toISOString() }));
  await signedIn();
  await actions.start();
  await settle();
});
afterAll(() => actions.dispose());
beforeEach(async () => {
  mockRoutes.delete('/auth/me');
  mockRoutes.delete('/auth/refresh');
  mockOutboxRows = [];
  mockCalls.length = 0;
  jest.clearAllMocks();
  await signedIn();
});


const row = (status: string) => ({
  operation_id: `op-${Math.random()}`, seq: 1, entity: 'visit', entity_id: 'v1', op: 'ACTION', action: 'complete', payload: '{}',
  base_version: 1, depends_on: null, status, attempts: 0, last_error_code: null, last_error_message: null, next_attempt_at: 0,
  server_record: null, resolution: null, client_time: '', created_at: 0, updated_at: 0,
});

describe('refresh outcome (H4/M9)', () => {
  it.each([
    ['network failure', null],
    ['5xx', err(500, 'INTERNAL_ERROR')],
    ['429', err(429, 'RATE_LIMITED')],
    ['409 serialization conflict (C6)', err(409, 'CONFLICT')],
  ])('%s on /auth/refresh keeps the session and tokens and throws a RETRYABLE error', async (_n, reply) => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    if (reply) mockRoutes.set('/auth/refresh', reply as Reply);
    else
      fetchMock.mockImplementation(async (url: string) => {
        const p = url.replace('http://localhost/api/v1', '').split('?')[0]!;
        mockCalls.push(p);
        if (p === '/auth/refresh') throw new TypeError('Network request failed');
        const r = mockRoutes.get(p) ?? ok({});
        return { status: r.status, json: async () => r.body } as unknown as Response;
      });
    try {
      await expect(api.me()).rejects.toMatchObject({ retryable: true });
      await settle();
      expect(useApp.getState().session).toBe('signedIn');
      expect(useApp.getState().authNotice).toBeNull();
      expect(mockSecure.get(KEYS.refreshToken)).toBe('old-refresh');
    } finally {
      fetchMock.mockReset();
      fetchMock.mockImplementation(async (url: string) => {
        const p = url.replace('http://localhost/api/v1', '').split('?')[0]!;
        mockCalls.push(p);
        const r = mockRoutes.get(p) ?? ok({});
        return { status: r.status, json: async () => r.body } as unknown as Response;
      });
    }
  });

  it('401 INVALID_CREDENTIALS never triggers a refresh or a sign-out', async () => {
    mockRoutes.set('/auth/me', err(401, 'INVALID_CREDENTIALS'));
    await api.me().catch(() => undefined);
    await settle();
    expect(mockCalls).not.toContain('/auth/refresh');
    expect(useApp.getState().session).toBe('signedIn');
  });

  it('401 with reason SESSION_REVOKED (C10) signs out with that reason, without a refresh call', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED', { reason: 'SESSION_REVOKED' }));
    await api.me().catch(() => undefined);
    await settle();
    expect(mockCalls).not.toContain('/auth/refresh');
    expect(useApp.getState().authNotice).toEqual({ code: 'SESSION_EXPIRED', details: { reason: 'SESSION_REVOKED' } });
  });

  it('refresh rejected with ACCOUNT_LOCKED → signed out once with the ACCOUNT_LOCKED notice', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(423, 'ACCOUNT_LOCKED', { retryAfterSeconds: 600 }));
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().authNotice).toMatchObject({ code: 'ACCOUNT_LOCKED' });
  });

  it('a later SESSION_EXPIRED never overwrites a more specific notice (single-flight endSession)', async () => {
    mockRoutes.set('/auth/me', err(403, 'ACCOUNT_INACTIVE', { status: 'SUSPENDED' }));
    mockRoutes.set('/mobile/bootstrap', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(401, 'UNAUTHENTICATED'));
    await Promise.all([api.me().catch(() => undefined), api.bootstrap().catch(() => undefined)]);
    await settle();
    mockRoutes.delete('/mobile/bootstrap');
    expect(useApp.getState().authNotice).toMatchObject({ code: 'ACCOUNT_INACTIVE' });
  });
});

/** One refresh at a time touches signing in for the whole app: what is under way belongs to the session it began in. */
describe('signing out while a refresh is under way', () => {
  const TOKENS = ok({ accessToken: 'late-access', refreshToken: 'late-refresh' });
  /** The next person is signed in on the same phone, with tokens of their own. */
  async function nextSession() {
    await actions.logout(false);
    await signedIn();
    mockSecure.set(KEYS.accessToken, 'next-access');
    mockSecure.set(KEYS.refreshToken, 'next-refresh');
  }
  const untouched = () => {
    expect(mockSecure.get(KEYS.accessToken)).toBe('next-access');
    expect(mockSecure.get(KEYS.refreshToken)).toBe('next-refresh');
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', authNotice: null });
  };

  it.each([
    ['new tokens', TOKENS],
    ['a refusal', err(401, 'UNAUTHENTICATED')],
    ['the first person is locked', err(423, 'ACCOUNT_LOCKED')],
  ])('the late answer (%s) neither brings the old session back nor touches the next one', async (_n, late) => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      if (!url.endsWith('/auth/refresh')) return real(url);
      mockCalls.push('/auth/refresh');
      await held;
      return { status: late.status, json: async () => late.body } as unknown as Response;
    });
    try {
      const call = api.me().catch((e: unknown) => e);
      await settle();
      expect(mockCalls).toContain('/auth/refresh');
      await nextSession();
      answer();
      expect(await call).toMatchObject({ code: 'CONFLICT', retryable: true });
      await settle();
      untouched();
    } finally {
      answer();
      fetchMock.mockImplementation(real);
    }
  });

  it('a late answer about the first person (deactivated) does not sign the next one out', async () => {
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      if (!url.endsWith('/auth/me')) return real(url);
      await held;
      const r = err(403, 'ACCOUNT_INACTIVE', { status: 'INACTIVE' });
      return { status: r.status, json: async () => r.body } as unknown as Response;
    });
    try {
      const call = api.me().catch((e: unknown) => e);
      await nextSession();
      answer();
      expect(await call).toMatchObject({ code: 'ACCOUNT_INACTIVE' });
      await settle();
      untouched();
    } finally {
      answer();
      fetchMock.mockImplementation(real);
    }
  });

  it('positions in several batches: none goes out after the first person signed out; back again, the rest goes once', async () => {
    const store = new MemorySampleStore();
    const start = Date.now() - 3_600_000;
    await store.append(Array.from({ length: 501 }, (_, i) => ({ t: new Date(start + i * 1000).toISOString(), lat: 1, lng: 2, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'expo' as const })));
    setGpsStoreForTests(store);
    const real = fetchMock.getMockImplementation()!;
    let batches = 0;
    const bodies: { batchId: string; samples: { recordedAt: string }[] }[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/mobile/tracking/batches')) return real(url);
      batches += 1;
      bodies.push(JSON.parse(String(init!.body)) as (typeof bodies)[number]);
      if (batches === 1) await nextSession();
      return { status: 200, json: async () => ok({ received: 500, stored: 500, active: true, inactiveReason: null }).body } as unknown as Response;
    });
    try {
      await actions.uploadGps(true);
      expect(batches).toBe(1);
      expect(await store.count()).toBe(1);
      untouched();
      await actions.logout(false);
      await signedIn(); // the first person again
      await actions.uploadGps(true);
      await actions.uploadGps(true);
      expect(batches).toBe(2);
      expect(await store.count()).toBe(0);
      const times = bodies.flatMap((b) => b.samples.map((x) => x.recordedAt));
      expect([times.length, new Set(times).size, new Set(bodies.map((b) => b.batchId)).size]).toEqual([501, 501, 2]);
    } finally {
      fetchMock.mockImplementation(real);
      setGpsStoreForTests(null);
    }
  });

  it('a refresh that still waits for its turn never presents the next session\'s token', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', TOKENS);
    let done!: () => void;
    const background = inRefreshTurn(() => new Promise<void>((r) => (done = r))); // the sending behind the screen
    const call = api.me().catch((e: unknown) => e);
    await settle();
    await nextSession();
    done();
    await background;
    expect(await call).toMatchObject({ code: 'CONFLICT', retryable: true });
    await settle();
    expect(mockCalls).not.toContain('/auth/refresh');
    untouched();
  });
});

describe('another user signs in on a phone with unsynced work (M9)', () => {
  const ME = (id: string) => ok({ user: { id, name: 'B', mobile: '1', email: null, employeeCode: 'E2', profileConfirmedAt: '2026-01-01' }, tenant: {}, channels: ['MOBILE'], roles: [] });

  beforeEach(async () => {
    await AsyncStorage.setItem(KEYS.lastUserId, 'u-1');
    useApp.setState({ session: 'signedOut', previousUserPending: null });
    mockRoutes.set('/mobile/bootstrap', ok(BOOT));
    mockRoutes.set('/mobile/devices/register', ok({ deviceId: 'd' }));
  });

  it('stops before wiping and reports the count; nothing is deleted', async () => {
    mockRoutes.set('/auth/me', ME('u-2'));
    mockOutboxRows = [row('QUEUED'), row('CONFLICT')];
    await expect(actions.finishSignIn()).rejects.toMatchObject({ name: 'PreviousUserDataError', count: 2 });
    expect(database.wipeDatabase).not.toHaveBeenCalled();
    expect(useApp.getState().previousUserPending).toEqual({ count: 2, ops: 2, files: 0, samples: 0, drafts: 0, acceptances: 0 });
    expect(useApp.getState().session).toBe('signedOut');
    expect(mockSecure.get(KEYS.accessToken)).toBe('old-access'); // kept for "discard and continue"
  });

  it.each([
    ['only photos still uploading', () => (mockFileRows = [{ id: 'f1', purpose: 'VISIT_PHOTO', local_uri: 'bp-doc://evidence/f1.jpg', mime: 'image/jpeg', size_bytes: 1, sha256: 'x', status: 'PENDING_UPLOAD', attempts: 0, created_at: 1, updated_at: 1 }]), { files: 1 }],
    ['only a saved draft', () => (mockDraftRows = [{ entity: 'form_draft', id: 'k', dataset: 'form_draft', version: null, record: '{"values":{},"files":[]}', updated_at: 1 }]), { drafts: 1 }],
  ])('review M1: %s (no queued change) still stops the switch and says what', async (_n, arrange, want) => {
    mockRoutes.set('/auth/me', ME('u-2'));
    mockOutboxRows = [row('SYNCED')];
    arrange();
    try {
      await expect(actions.finishSignIn()).rejects.toMatchObject({ name: 'PreviousUserDataError', count: 1 });
      expect(database.wipeDatabase).not.toHaveBeenCalled();
      expect(useApp.getState().previousUserPending).toMatchObject({ count: 1, ops: 0, ...want });
      expect(await actions.pendingWork()).toMatchObject(want);
    } finally {
      mockFileRows = [];
      mockDraftRows = [];
    }
  });

  it('review M1: only GPS positions waiting still stops the switch', async () => {
    mockRoutes.set('/auth/me', ME('u-2'));
    mockOutboxRows = [row('SYNCED')];
    const store = new MemorySampleStore();
    await store.append([{ t: '2026-12-23T05:00:00Z', lat: 1, lng: 2, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'expo' }]);
    setGpsStoreForTests(store);
    try {
      await expect(actions.finishSignIn()).rejects.toMatchObject({ name: 'PreviousUserDataError', count: 1 });
      expect(useApp.getState().previousUserPending).toMatchObject({ samples: 1 });
    } finally {
      setGpsStoreForTests(null);
    }
  });

  it('"discard and continue" wipes and finishes the sign-in', async () => {
    mockRoutes.set('/auth/me', ME('u-2'));
    mockOutboxRows = [row('QUEUED')];
    await actions.discardPreviousUserDataAndContinue();
    expect(database.wipeDatabase).toHaveBeenCalled();
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', previousUserPending: null });
  });

  it('nothing unsynced → wipes silently (no question needed)', async () => {
    mockRoutes.set('/auth/me', ME('u-3'));
    mockOutboxRows = [row('SYNCED')];
    await actions.finishSignIn();
    expect(database.wipeDatabase).toHaveBeenCalled();
    expect(useApp.getState().session).toBe('signedIn');
  });

  it('device registration uses the same idempotency key on a retry of the same sign-in, and deviceId = X-Device-Id (C8)', async () => {
    mockRoutes.set('/auth/me', ME('u-1'));
    const regs: { key: string; header: string; body: string }[] = [];
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/mobile/devices/register')) {
        const h = init!.headers as Record<string, string>;
        regs.push({ key: h['Idempotency-Key']!, header: h['X-Device-Id']!, body: (JSON.parse(String(init!.body)) as { deviceId: string }).deviceId });
        if (regs.length === 1) throw new TypeError('Network request failed');
      }
      return real(url);
    });
    try {
      await expect(actions.finishSignIn()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
      await actions.finishSignIn();
    } finally {
      fetchMock.mockImplementation(real);
    }
    expect(regs).toHaveLength(2);
    expect(regs[0]!.key).toBe(regs[1]!.key);
    expect(regs[0]!.body).toBe(regs[0]!.header);
  });
});

describe('device wipe vs a sync run in flight (M8)', () => {
  it('waits for the run, refuses its late writes, then destroys the DB; getDb stays locked until a new sign-in', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { engine } = require('../core/app') as typeof import('../core/app');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const dbLock = require('../core/db/dbLock') as typeof import('../core/db/dbLock');
    const op = row('QUEUED');
    mockOutboxRows = [op];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/mobile/sync/push')) {
        await gate;
        return { status: 200, json: async () => ok({ results: [{ operationId: op.operation_id, status: 'ACCEPTED', serverVersion: 2 }] }).body } as unknown as Response;
      }
      return real(url);
    });
    const events: string[] = [];
    database.destroyDatabase.mockImplementation(async () => {
      events.push(engine.isRunning() ? 'destroy-while-running' : 'destroy');
    });
    try {
      const sync = actions.syncNow(true);
      await settle();
      expect(engine.isRunning()).toBe(true);
      const revoke = actions.handleDeviceRevoked(true);
      await settle();
      expect(database.destroyDatabase).not.toHaveBeenCalled(); // still waiting for the run
      mockDb.runAsync.mockClear();
      release();
      await Promise.all([sync, revoke]);
      // The ACCEPTED result arrived after the wipe started: nothing was written for it.
      expect((mockDb.runAsync.mock.calls as unknown as [string][]).filter(([sql]) => sql.includes('UPDATE outbox'))).toEqual([]);
      expect(events).toEqual(['destroy']);
      expect(dbLock.isDatabaseLocked()).toBe(true);
    } finally {
      fetchMock.mockImplementation(real);
      database.destroyDatabase.mockImplementation(async () => undefined);
      dbLock.unlockDatabase();
    }
  });
});

describe('review M8: orphan sweep and delete-after-upload never remove a referenced file', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { nativeFs } = require('../core/fieldwork/localFiles') as typeof import('../core/fieldwork/localFiles');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { engine, fileQueue } = require('../core/app') as typeof import('../core/app');
  const D = 'file:///mock/document/evidence/';
  const fileRow = (name: string, status: string, serverStatus: string | null, owner: string | null = null) => ({
    id: name, purpose: 'VISIT_PHOTO', local_uri: `bp-doc://evidence/${name}.jpg`, mime: 'image/jpeg', size_bytes: 1, sha256: 'x', status, server_status: serverStatus,
    owner_entity_id: owner, parent_id: owner, attempts: 0, created_at: 1, updated_at: 1,
  });
  afterEach(() => {
    mockFileRows = [];
    mockDraftRows = [];
    jest.restoreAllMocks();
  });

  it('sweep keeps: waiting uploads, unconfirmed uploads (scan running), files of records with unsynced / conflicted ops, draft files', async () => {
    mockFileRows = [
      fileRow('wait', 'PENDING_UPLOAD', null),
      fileRow('failed', 'FAILED', 'REJECTED'),
      fileRow('scanning', 'UPLOADED', 'PENDING_UPLOAD'),
      fileRow('conflicted', 'UPLOADED', 'READY', 'v-conflict'),
      fileRow('done', 'UPLOADED', 'READY', 'v-ok'),
    ];
    mockDraftRows = [{ entity: 'form_draft', id: 'k', dataset: 'form_draft', version: null, record: JSON.stringify({ values: {}, files: [{ localUri: 'bp-doc://evidence/draft.jpg' }] }), updated_at: 1 }];
    jest.spyOn(engine, 'unsyncedOpsFor').mockImplementation(async (id: string) => (id === 'v-conflict' ? [{ status: 'CONFLICT' }] : []) as never);
    const names = ['wait', 'failed', 'scanning', 'conflicted', 'done', 'draft', 'cancelled'];
    jest.spyOn(nativeFs, 'listDirectory').mockReturnValue(names.map((n) => `${D}${n}.jpg`));
    const del = jest.spyOn(nativeFs, 'deleteFile').mockImplementation(() => undefined);
    expect(await sweepOrphanEvidence()).toBe(2);
    expect(del.mock.calls.map((c) => c[0])).toEqual([`${D}done.jpg`, `${D}cancelled.jpg`]);
  });

  it('drafts unreadable → nothing is swept', async () => {
    jest.spyOn(nativeFs, 'listDirectory').mockReturnValue([`${D}x.jpg`]);
    const del = jest.spyOn(nativeFs, 'deleteFile').mockImplementation(() => undefined);
    mockDb.getAllAsync.mockImplementationOnce(async () => {
      throw new Error('locked');
    });
    expect(await sweepOrphanEvidence()).toBe(0);
    expect(del).not.toHaveBeenCalled();
  });

  it('delete-after-upload: only READY, and never while a draft or an unsynced op of its record refers to it', async () => {
    const del = jest.spyOn(nativeFs, 'deleteFile').mockImplementation(() => undefined);
    const onUploaded = (fileQueue as unknown as { deps: { onUploaded: (f: unknown) => Promise<void> } }).deps.onUploaded;
    const ref = (name: string, owner: string | null, serverStatus = 'READY') => ({ id: name, localUri: `bp-doc://evidence/${name}.jpg`, status: 'UPLOADED', serverStatus, ownerEntityId: owner, parentId: owner });
    jest.spyOn(engine, 'unsyncedOpsFor').mockImplementation(async (id: string) => (id === 'busy' ? [{ status: 'QUEUED' }] : []) as never);
    mockDraftRows = [{ entity: 'form_draft', id: 'k', dataset: 'form_draft', version: null, record: JSON.stringify({ values: {}, files: [{ localUri: 'bp-doc://evidence/indraft.jpg' }] }), updated_at: 1 }];
    await onUploaded(ref('indraft', null));
    await onUploaded(ref('queued', 'busy'));
    await onUploaded(ref('scan', null, 'PENDING_UPLOAD'));
    expect(del).not.toHaveBeenCalled();
    await onUploaded(ref('free', 'v-1'));
    expect(del.mock.calls.map((c) => c[0])).toEqual([`${D}free.jpg`]);
  });
});

it('P11-M142: work refused as another person\'s waits 15 minutes, also with a new token; then it goes, as it was (P11-M145)', async () => {
  const route = '/files/presign-upload';
  const sent = () => fetchMock.mock.calls.filter(([url]) => url.endsWith(route)) as unknown as [string, { body: string; headers: Record<string, string> }][];
  useApp.setState({ bootstrap: { ...BOOT, capabilities: ['FOR_USER_ID'] } as never });
  mockRoutes.set(route, err(409, 'PERSON_MISMATCH'));
  const send = () => fileTransport.presign({ fileId: 'f-1', forUserId: 'u-1' } as never, 'k-1').then(() => 'taken', (e: { code: string }) => e.code);
  expect([await send(), await send()]).toEqual(['PERSON_MISMATCH', 'PERSON_MISMATCH']);
  expect([sent().length, useApp.getState().otherPersonAtServer]).toEqual([1, true]);
  // any other call finds the token too old: a new one comes
  mockRoutes.set('/auth/refresh', ok({ accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 900 }));
  fetchMock.mockImplementationOnce(async () => ({ status: 401, json: async () => err(401, 'TOKEN_EXPIRED').body }) as unknown as Response);
  await api.me().catch(() => undefined);
  expect(mockSecure.get(KEYS.accessToken)).toBe('new-access');
  expect([await send(), sent().length]).toEqual(['PERSON_MISMATCH', 1]);
  const later = Date.now() + 15 * 60_000 + 1;
  const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
  await send();
  clock.mockRestore();
  expect(sent()).toHaveLength(2);
  expect(sent()[1]![1].body).toBe(sent()[0]![1].body);
  mockRoutes.delete(route);
  actions.dispose(); // the clock of the next wait
});
