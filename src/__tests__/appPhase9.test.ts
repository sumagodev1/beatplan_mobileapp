/**
 * PHASE9 wiring on the composition root with the mock server: versioned tracking consent (online / offline / policy
 * change), in-app notifications + unread badge, mock push token, clock offset from the heartbeat, a leave request
 * queued offline with its operation id and sent on the next sync.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, fileQueue, i18n, orgToday, repos, useApp } from '../core/app';
import { MOCK_AUTH_STATE_KEY, MOCK_SCENARIO_KEY } from '../core/api/mockAuth';
import { MOCK_FIELDWORK_KEY, MOCK_TRACKING_REVISION_KEY } from '../core/api/mockFieldwork';
import { KEYS } from '../core/storage';
import { needsTrackingConsent } from '../core/fieldwork/tracking';
import type { OutboxOperation } from '../core/sync/types';
import { CACHE_TEMP_DIRS } from '../core/fieldwork/localFiles';
import { stopApp } from '../testing/stopApp';

const mockDb = {
  execAsync: jest.fn(async () => undefined),
  getFirstAsync: jest.fn(async () => null),
  getAllAsync: jest.fn(async () => []),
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
  getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({
  ...jest.requireActual('../core/location'),
  locationPermission: jest.fn(async () => 'granted'),
}));

// Simulator run M3: the native file system replaced by a recorder (the wipe logic itself is the real one).
const mockFsCalls: string[] = [];
jest.mock('../core/fieldwork/localFiles', () => {
  const actual = jest.requireActual('../core/fieldwork/localFiles');
  return {
    ...actual,
    nativeFs: {
      roots: () => ['file:///app/Documents/', 'file:///app/Caches/'],
      deleteDirectory: (root: string, name: string) => void mockFsCalls.push(`dir:${root}/${name}`),
      emptyDirectory: (root: string, name?: string) => void mockFsCalls.push(`empty:${root}${name ? `/${name}` : ''}`),
      deleteFile: (uri: string) => void mockFsCalls.push(`file:${uri}`),
    },
  };
});

jest.setTimeout(20_000);

async function signIn() {
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
}

beforeAll(async () => {
  await actions.start();
});
afterAll(stopApp);
beforeEach(async () => {
  await AsyncStorage.multiRemove([MOCK_AUTH_STATE_KEY, MOCK_FIELDWORK_KEY, MOCK_TRACKING_REVISION_KEY, KEYS.pushTokenRegistration, KEYS.pendingTrackingConsent, KEYS.lastTrackingConsent]);
  await AsyncStorage.setItem(MOCK_SCENARIO_KEY, '');
  jest.restoreAllMocks();
  if (useApp.getState().session === 'signedIn') await actions.logout(true);
  useApp.setState({ online: true, devOffline: false, gate: null });
  jest.clearAllMocks();
});

describe('PHASE9 §5.1 tracking consent', () => {
  it('after sign-in the consent screen is asked; agreeing records the exact pair and stops asking', async () => {
    await signIn();
    const config = useApp.getState().trackingConfig;
    expect(config?.consent).toMatchObject({ required: true, accepted: false });
    useApp.setState({ needsProfileConfirm: false });
    expect(actions.nextRoute()).toBe('/(app)/location-disclosure');
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('ACCEPTED');
    expect(useApp.getState().trackingConfig?.consent.accepted).toBe(true);
    expect(needsTrackingConsent(useApp.getState().trackingConfig)).toBe(false);
    expect(actions.nextRoute()).not.toBe('/(app)/location-disclosure');
    expect(await actions.lastAcceptedConsent()).toMatchObject({ disclosureVersion: config!.consent.disclosureVersion, policyHash: config!.consent.policyHash });
  });

  it('a tracking-policy change asks again (heartbeat re-reads the config)', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    await AsyncStorage.setItem(MOCK_TRACKING_REVISION_KEY, '7');
    await actions.heartbeat(true);
    expect(useApp.getState().trackingConfig?.consent.accepted).toBe(false);
    useApp.setState({ needsProfileConfirm: false, disclosureDeferred: false });
    expect(actions.nextRoute()).toBe('/(app)/location-disclosure');
  });

  it('offline: kept on the phone (field work not blocked), sent on reconnect', async () => {
    await signIn();
    useApp.setState({ online: false });
    await expect(actions.acceptTrackingConsent()).resolves.toBe('QUEUED');
    expect(useApp.getState().consentQueued).toBe(true);
    expect(useApp.getState().trackingConfig?.consent.accepted).toBe(true);
    useApp.setState({ online: true });
    await actions.flushTrackingConsent();
    expect(useApp.getState().consentQueued).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.pendingTrackingConsent)).toBeNull();
    expect(useApp.getState().trackingConfig?.consent.accepted).toBe(true);
  });

  it('offline acceptance of a pair that changed meanwhile is dropped and asked again (stale notice)', async () => {
    await signIn();
    useApp.setState({ online: false });
    await actions.acceptTrackingConsent();
    useApp.setState({ online: true });
    await AsyncStorage.setItem(MOCK_TRACKING_REVISION_KEY, '9');
    await actions.flushTrackingConsent();
    expect(useApp.getState().consentQueued).toBe(false);
    expect(useApp.getState().consentStale).toBe(true);
    expect(useApp.getState().trackingConfig?.consent.accepted).toBe(false);
  });
});

describe('PHASE9 §2 notifications + push token', () => {
  it('unread badge, list cached for offline, mark all read', async () => {
    await signIn();
    expect(await actions.refreshUnreadCount()).toBeGreaterThan(0);
    const page = await actions.loadNotifications(null);
    expect(page.items.length).toBeGreaterThan(0);
    // Cached in the session vault (encrypted DB) for offline reading.
    const write = (mockDb.runAsync.mock.calls as unknown as [string, string[]][]).filter(([sql, args]) => sql.includes('session_vault') && args?.[0] === KEYS.notificationsCache).pop();
    expect(JSON.parse(write![1][1]!)).toHaveLength(page.items.length);
    const after = await actions.markNotificationsRead(null);
    expect(after.every((n) => n.readAt)).toBe(true);
    expect(useApp.getState().notificationsUnread).toBe(0);
  });

  it('review L6: "load more" keeps every page on screen; only the newest 200 are cached offline', async () => {
    await signIn();
    const item = (i: number) => ({ id: `n-${String(i).padStart(3, '0')}`, eventKey: 'x', title: 't', body: 'b', link: null, createdAt: new Date(Date.UTC(2026, 0, 1) + (500 - i) * 60_000).toISOString(), readAt: null });
    const shown = Array.from({ length: 200 }, (_, i) => item(i));
    jest.spyOn(api, 'notifications').mockResolvedValue({ items: Array.from({ length: 30 }, (_, i) => item(200 + i)) as never, nextCursor: 'c3' });
    const page = await actions.loadNotifications('c2', shown as never);
    expect(page.items).toHaveLength(230);
    expect(page.nextCursor).toBe('c3');
    const write = (mockDb.runAsync.mock.calls as unknown as [string, string[]][]).filter(([sql, args]) => sql.includes('session_vault') && args?.[0] === KEYS.notificationsCache).pop();
    expect(JSON.parse(write![1][1]!)).toHaveLength(200);
  });

  it('mock push token is registered once per device + user', async () => {
    await signIn();
    await actions.registerPushToken();
    const stored = JSON.parse((await AsyncStorage.getItem(KEYS.pushTokenRegistration))!);
    expect(stored.token).toMatch(/^mock-push-/);
    await actions.registerPushToken();
    expect(JSON.parse((await AsyncStorage.getItem(KEYS.pushTokenRegistration))!).id).toBe(stored.id);
  });
});

describe('PHASE9 §3.2 / §3.4 offline field work', () => {
  it('heartbeat records the phone clock offset', async () => {
    await signIn();
    await actions.heartbeat(true);
    expect(typeof useApp.getState().clockOffsetMs).toBe('number');
  });

  it('a leave request is queued offline with its local copy in one transaction', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
    const enqueue = jest.spyOn(engine, 'enqueue');
    const id = await actions.requestLeave({ typeCode: 'SICK', fromDate: '2027-01-10', toDate: '2027-01-10', reason: 'Doctor' });
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ entity: 'leave_request', entityId: id, op: 'CREATE', baseVersion: null, dependsOn: null }));
    // The local copy and the op are written in one transaction.
    expect(mockDb.withTransactionAsync).toHaveBeenCalled();
    expect((mockDb.runAsync.mock.calls as unknown as [string, unknown[]][]).some(([sql, args]) => sql.includes('field_records') && args?.includes(id))).toBe(true);
  });
});

describe('PHASE9 §11.6 visit completion (offline, atomic)', () => {
  it('outcomes, form, evidence file ids, follow-up and position evidence travel in the one complete op; phone-only times stay local', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
    const me = useApp.getState().bootstrap!.user.id;
    const visit = {
      id: 'v-9', customerId: 'c-1', customerName: 'Shree', plannedDate: '2026-12-21', sequence: 1, status: 'IN_PROGRESS', outcome: null, notes: null,
      missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 3, userId: me,
    };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visit as never);
    const upsert = jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({ purposeCode: 'ORDER_TAKING' });
    const setExtras = jest.spyOn(repos.visits, 'setExtras').mockResolvedValue(undefined);
    const enqueue = jest.spyOn(engine, 'enqueue');
    const followUp = { kind: 'VISIT' as const, date: '2026-12-28', note: 'Bring samples' };
    await actions.completeVisit('v-9', 'ORDER', 'ok', { lat: 18.5, lng: 73.8, accuracyM: 12, isMock: false }, {
      outcomes: [{ code: 'ORDER', value: 1200 }], form: { formKey: 'visit_report', formVersion: 2, values: { shelf: 'OK' } },
      photoFileIds: ['f-1'], signatureFileId: 'f-2', followUp,
    });
    const op = enqueue.mock.calls.at(-1)![0];
    expect(op).toMatchObject({ entity: 'visit', entityId: 'v-9', op: 'ACTION', action: 'complete', baseVersion: 3 });
    expect(op.payload).toMatchObject({
      status: 'COMPLETED', outcome: 'ORDER', notes: 'ok', lat: 18.5, lng: 73.8, accuracyM: 12, isMock: false, outcomes: [{ code: 'ORDER', value: 1200 }],
      form: { formKey: 'visit_report', formVersion: 2 }, photoFileIds: ['f-1'], signatureFileId: 'f-2', followUp,
    });
    expect(op.payload).not.toHaveProperty('completedAt');
    // The local row keeps the visit columns; the extended record keeps the evidence (shown offline) next to what the server sent.
    expect(upsert.mock.calls.at(-1)![0]).toMatchObject({ status: 'COMPLETED', outcome: 'ORDER' });
    expect(upsert.mock.calls.at(-1)![0]).not.toHaveProperty('form');
    expect(setExtras).toHaveBeenCalledWith('v-9', { purposeCode: 'ORDER_TAKING', outcomes: [{ code: 'ORDER', value: 1200 }], photoFileIds: ['f-1'], signatureFileId: 'f-2', _followUpRequested: { ...followUp, at: expect.any(String) } });
  });

  it('review 2 #4: the form draft goes only when the form went with the completion', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
    const me = useApp.getState().bootstrap!.user.id;
    const visit = { id: 'v-7', customerId: 'c-1', plannedDate: '2026-12-21', sequence: 1, status: 'IN_PROGRESS', outcome: null, notes: null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 3, userId: me };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visit as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({});
    jest.spyOn(repos.visits, 'setExtras').mockResolvedValue(undefined);
    const discard = jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined as never);
    await actions.completeVisit('v-7', 'ORDER', null, null, {});
    expect(discard).not.toHaveBeenCalledWith('visit:form:v-7');
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...visit, id: 'v-6' } as never);
    await actions.completeVisit('v-6', 'ORDER', null, null, { form: { formKey: 'visit_order', formVersion: 1, values: { orderValue: 1 } } });
    expect(discard).toHaveBeenCalledWith('visit:form:v-6:visit_order'); // review 2 #13: the key names the form
    expect(discard).toHaveBeenCalledWith('visit:form:v-6'); // and an older build's draft goes too
  });

  it('review 2 #5: a new completion without a follow-up takes the old request away; keep server takes it away too', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
    const me = useApp.getState().bootstrap!.user.id;
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ id: 'v-5', customerId: 'c-1', plannedDate: '2026-12-21', sequence: 1, status: 'IN_PROGRESS', outcome: null, notes: null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 3, userId: me } as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({ _followUpRequested: { kind: 'VISIT', date: '2026-12-28', at: 'x' } });
    const setExtras = jest.spyOn(repos.visits, 'setExtras').mockResolvedValue(undefined);
    await actions.completeVisit('v-5', 'ORDER', null, null, {});
    expect(JSON.parse(JSON.stringify(setExtras.mock.calls.at(-1)![1]))).not.toHaveProperty('_followUpRequested');

    const op = { operationId: 'op-fu', entity: 'visit', entityId: 'v-5', op: 'ACTION', action: 'complete', status: 'CONFLICT', payload: { followUp: { kind: 'VISIT', date: '2026-12-28' } }, serverRecord: { id: 'v-5', version: 4 } };
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op] as never);
    jest.spyOn(engine, 'resolveConflict').mockResolvedValue(null);
    mockDb.getFirstAsync.mockImplementation((async (sql: string) => (sql.includes('SELECT data FROM visits') ? { data: JSON.stringify({ id: 'v-5', _followUpRequested: { kind: 'VISIT', date: '2026-12-28' } }) } : null)) as never);
    mockDb.runAsync.mockClear();
    await actions.resolveConflict('op-fu', 'KEEP_SERVER');
    mockDb.getFirstAsync.mockImplementation((async () => null) as never);
    const write = (mockDb.runAsync.mock.calls as unknown as unknown[][]).find((c) => String(c[0]).startsWith('UPDATE visits SET data'));
    expect(write).toBeTruthy();
    expect(JSON.parse(String((write![1] as unknown[])[0]))).not.toHaveProperty('_followUpRequested');
  });

  it('limits are checked before anything is queued', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    const enqueue = jest.spyOn(engine, 'enqueue');
    await expect(actions.completeVisit('v-9', 'ORDER', null, null, { photoFileIds: Array(11).fill('f') })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('PHASE9 review M9 / M10 / H6: one transaction, cross-record order, files wait for their owner record', () => {
  const receipt = (id: string, parentId: string) => ({
    id, purpose: 'EXPENSE_RECEIPT' as const, localUri: `file:///${id}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), parentType: 'expense_item', parentId,
  });
  function trackTx() {
    let inTx = false;
    mockDb.withTransactionAsync.mockImplementation(async (fn: () => Promise<void>) => {
      inTx = true;
      try {
        await fn();
      } finally {
        inTx = false;
      }
    });
    const added: { id: string; ownerEntityId: string | null; inTx: boolean }[] = [];
    jest.spyOn(fileQueue, 'add').mockImplementation(async (f) => (added.push({ id: f.id, ownerEntityId: f.ownerEntityId ?? null, inTx }), f as never));
    return added;
  }
  const unsynced = (map: Record<string, { op: string; operationId: string; seq: number }[]>) =>
    jest.spyOn(engine, 'unsyncedOpsFor').mockImplementation(async (id: string) => (map[id] ?? []) as never);

  it('an expense draft with a visit created offline waits for that visit CREATE; receipts are written in the same transaction and wait for the claim', async () => {
    await signIn();
    const added = trackTx();
    unsynced({ 'v-new': [{ op: 'CREATE', operationId: 'op-visit', seq: 4 }, { op: 'ACTION', operationId: 'op-visit-2', seq: 6 }] });
    const enqueue = jest.spyOn(engine, 'enqueue');
    const id = await actions.saveExpenseDraft(null, {
      periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [{ id: 'item-1', typeCode: 'TA', date: '2026-12-01', amount: 40, visitId: 'v-new', receiptFileIds: ['r-1'] }],
    }, [receipt('r-1', 'item-1')]);
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'expense_claim', entityId: id, op: 'CREATE', dependsOn: 'op-visit' });
    expect(added).toEqual([{ id: 'r-1', ownerEntityId: id, inTx: true }]);
  });

  it('review LOW 7: attendance and tracking take today from the organization\'s zone, not the phone\'s', async () => {
    await signIn();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { todayStr } = require('../core/app') as typeof import('../core/app');
    const forDate = jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    const boot = useApp.getState().bootstrap!;
    jest.useFakeTimers({ now: new Date('2026-12-22T20:00:00.000Z'), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      // 20:00 UTC = 01:30 on the 23rd in India, 09:00 on the 23rd in Kiritimati, 12:00 on the 22nd in Los Angeles
      useApp.setState({ bootstrap: { ...boot, tenant: { ...(boot as { tenant?: object }).tenant, timezone: 'America/Los_Angeles' } } as never });
      expect(todayStr()).toBe('2026-12-22');
      await actions.syncTracking();
      expect(forDate).toHaveBeenLastCalledWith('2026-12-22', useApp.getState().bootstrap!.user.id);
      useApp.setState({ bootstrap: { ...boot, tenant: { ...(boot as { tenant?: object }).tenant, timezone: 'Pacific/Kiritimati' } } as never });
      expect(todayStr()).toBe('2026-12-23');
    } finally {
      jest.useRealTimers();
      useApp.setState({ bootstrap: boot });
    }
  });

  it('review LOW 9: KEEP_SERVER drops the files only that change carried (not those the server copy, another change or a draft names)', async () => {
    await signIn();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SqliteFileRefStore } = require('../core/db/sqliteStores') as typeof import('../core/db/sqliteStores');
    const conflict = { operationId: 'op-c', entity: 'task', entityId: 't-1', op: 'ACTION', status: 'CONFLICT', payload: { evidenceFileIds: ['f-a', 'f-b', 'f-s'] }, serverRecord: { id: 't-1', version: 4, attachmentFileIds: ['f-s'] } };
    const other = { operationId: 'op-o', entity: 'task', entityId: 't-2', op: 'ACTION', status: 'QUEUED', payload: { evidenceFileIds: ['f-b'] } };
    jest.spyOn(engine, 'listOperations').mockResolvedValue([conflict, other] as never);
    const resolve = jest.spyOn(engine, 'resolveConflict').mockResolvedValue(null);
    const file = (id: string) => ({ id, status: 'PENDING_UPLOAD', localUri: `bp-doc://evidence/${id}.jpg`, parentType: 'task', parentId: 't-1' });
    jest.spyOn(SqliteFileRefStore.prototype, 'listAll').mockResolvedValue([file('f-a'), file('f-b'), file('f-s'), file('f-x')] as never);
    const remove = jest.spyOn(SqliteFileRefStore.prototype, 'remove').mockResolvedValue(undefined as never);
    await actions.resolveConflict('op-c', 'KEEP_SERVER');
    expect(resolve).toHaveBeenCalledWith('op-c', 'KEEP_SERVER');
    expect(remove.mock.calls.map((c) => c[0])).toEqual(['f-a']);
    remove.mockClear();
    await actions.resolveConflict('op-c', 'KEEP_MINE');
    expect(remove).not.toHaveBeenCalled();
  });

  it('review LOW 6: a read answered after logout is not written into the vault (no data for the next person)', async () => {
    await signIn();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { sessionVault } = require('../core/db/sessionVault') as typeof import('../core/db/sessionVault');
    const write = jest.spyOn(sessionVault, 'setJSON');
    let answer!: (v: unknown) => void;
    jest.spyOn(api, 'daySummary').mockImplementation(() => new Promise((r) => (answer = r)) as never);
    const read = actions.daySummary('2026-12-22');
    await new Promise((r) => setTimeout(r, 0));
    await actions.logout();
    write.mockClear();
    answer({ date: '2026-12-22' });
    const r = await read;
    expect(r.cached).toBeNull();
    expect(write.mock.calls.filter(([k]) => String(k).includes('daySummary'))).toEqual([]);
  });

  it('review LOW 4: photo-only customer edits are written in one transaction', async () => {
    await signIn();
    const added = trackTx();
    useApp.setState((st) => ({ bootstrap: { ...st.bootstrap!, mustAcceptLocationDisclosure: false } as never }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { emptyCustomer } = require('../core/customers/record') as typeof import('../core/customers/record');
    const before = { ...emptyCustomer('c-9'), name: 'Asha', version: 2, syncStatus: 'SYNCED' as const };
    jest.spyOn(repos.customers, 'get').mockResolvedValue(before);
    const enqueue = jest.spyOn(engine, 'enqueue');
    const photo = (id: string) => ({ ...receipt(id, 'c-9'), purpose: 'CUSTOMER_PHOTO', parentType: 'customer' }) as never;
    const changed = await actions.updateCustomer('c-9', before as never, { photos: [photo('p-1'), photo('p-2')] });
    expect(enqueue).not.toHaveBeenCalled(); // photo-only: no record change is sent
    expect(changed).toBe(true);
    expect(added.map((a) => [a.id, a.inTx])).toEqual([['p-1', true], ['p-2', true]]);
  });

  it('review test: on USE_EXISTING the photos of the local customer move to the existing one (uploaded ones stay)', async () => {
    await signIn();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SqliteFileRefStore } = require('../core/db/sqliteStores') as typeof import('../core/db/sqliteStores');
    const files = [
      { id: 'p-1', parentType: 'customer', parentId: 'c-local', status: 'PENDING_UPLOAD' },
      { id: 'p-2', parentType: 'customer', parentId: 'c-local', status: 'UPLOADED' },
      { id: 'p-3', parentType: 'customer', parentId: 'c-other', status: 'PENDING_UPLOAD' },
    ];
    jest.spyOn(SqliteFileRefStore.prototype, 'listAll').mockResolvedValue(files as never);
    const update = jest.spyOn(SqliteFileRefStore.prototype, 'update').mockResolvedValue(undefined as never);
    jest.spyOn(engine, 'resolveDuplicate').mockImplementation(async (_id, _c, onClosed) => {
      await onClosed?.({ entity: 'customer', entityId: 'c-local', op: 'CREATE' } as never, 'c-1');
      return null as never;
    });
    await actions.resolveCustomerDuplicate('op-1', { kind: 'USE_EXISTING', existingId: 'c-1' });
    expect(update.mock.calls).toEqual([['p-1', { parentId: 'c-1', ownerEntityId: 'c-1' }]]);
  });

  it('own unsynced CREATE comes first; a task action waits for its visit; nothing pending → no dependency', async () => {
    await signIn();
    trackTx();
    const enqueue = jest.spyOn(engine, 'enqueue');
    unsynced({ 'claim-1': [{ op: 'CREATE', operationId: 'op-claim', seq: 2 }], 'v-2': [{ op: 'CREATE', operationId: 'op-v2', seq: 3 }] });
    await actions.expenseAction('claim-1', 'submit');
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entityId: 'claim-1', dependsOn: 'op-claim' });
    jest.spyOn(repos.fieldRecords, 'get').mockResolvedValue({ entity: 'task', id: 't-1', dataset: 'tasks', version: 2, record: { id: 't-1', visitId: 'v-2' } } as never);
    await actions.taskAction('t-1', 'start');
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'task', entityId: 't-1', dependsOn: 'op-v2' });
    unsynced({});
    await actions.taskAction('t-1', 'submit', { comment: 'ok' }, [{ ...receipt('e-1', 't-1'), purpose: 'TASK_EVIDENCE', parentType: 'task' }]);
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ dependsOn: null, payload: { comment: 'ok', evidenceFileIds: ['e-1'] } });
  });

  it('review M3: a form for a customer created offline (context.customerId) and a record with a lookup to a local record wait for those CREATEs', async () => {
    await signIn();
    trackTx();
    const CUST = '11111111-1111-4111-8111-111111111111';
    const ASSET = '22222222-2222-4222-8222-222222222222';
    unsynced({ [CUST]: [{ op: 'CREATE', operationId: 'op-cust', seq: 3 }], [ASSET]: [{ op: 'CREATE', operationId: 'op-asset', seq: 7 }] });
    const enqueue = jest.spyOn(engine, 'enqueue');
    useApp.setState((st) => ({ bootstrap: { ...st.bootstrap!, permissions: [...(st.bootstrap!.permissions ?? []), 'form.submission.create'] } }));
    await actions.submitForm('audit', 1, { score: 3 }, { customerId: CUST });
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'form_submission', dependsOn: 'op-cust' });
    // A nested reference (entity lookup inside data) is found too; the newest local CREATE wins.
    await actions.submitForm('audit', 1, { site: { id: ASSET }, customer: CUST }, {});
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ dependsOn: 'op-asset' });
  });

  it('review M4: a restored draft is diffed against its base copy and sent with the base version (newer server copy → CONFLICT, not overwrite)', async () => {
    await signIn();
    trackTx();
    unsynced({});
    const enqueue = jest.spyOn(engine, 'enqueue');
    jest.spyOn(repos.fieldRecords, 'get').mockResolvedValue({ entity: 'entity_record', id: 'r1', dataset: 'entity_records', version: 5, record: { id: 'r1', entityKey: 'asset', data: { name: 'Server name', qty: 1 } } } as never);
    // The person only changed qty in the draft (started at version 2, name was "Old").
    await actions.updateEntityRecord('r1', { name: 'Old', qty: 4 }, [], { version: 2, values: { name: 'Old', qty: 1 } });
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'entity_record', op: 'UPDATE', baseVersion: 2, payload: { data: { qty: 4 } } });
    expect((enqueue.mock.calls.at(-1)![0].payload as { data: Record<string, unknown> }).data).not.toHaveProperty('name'); // never reverts the server's name
  });

  it('a visit check-in waits for today\'s attendance check-in that is not on the server yet', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    trackTx();
    const me = useApp.getState().bootstrap!.user.id;
    jest.spyOn(repos.visits, 'get').mockResolvedValue({
      id: 'v-7', customerId: 'c-1', plannedDate: '2026-12-22', sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null,
      checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, userId: me,
    } as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'att-1', checkInAt: '2026-12-22T03:30:00.000Z', checkOutAt: null } as never);
    unsynced({ 'att-1': [{ op: 'CREATE', operationId: 'op-att', seq: 1 }] });
    const enqueue = jest.spyOn(engine, 'enqueue');
    await actions.checkInVisit('v-7', { lat: 1, lng: 2 });
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'visit', action: 'check_in', dependsOn: 'op-att' });
  });

  it('simulator H8 / §11.8: a check-in without a position carries noFixReason on the wire; with a position it does not', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    trackTx();
    const me = useApp.getState().bootstrap!.user.id;
    jest.spyOn(repos.visits, 'get').mockResolvedValue({
      id: 'v-9', customerId: 'c-1', plannedDate: '2026-12-22', sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null,
      checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, userId: me,
    } as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'att-1', checkInAt: '2026-12-22T03:30:00.000Z', checkOutAt: null } as never);
    const enqueue = jest.spyOn(engine, 'enqueue');
    await actions.checkInVisit('v-9', null, 'PERMISSION_DENIED');
    expect(enqueue.mock.calls.at(-1)![0].payload).toMatchObject({ noFixReason: 'PERMISSION_DENIED' });
    expect(enqueue.mock.calls.at(-1)![0].payload).not.toHaveProperty('lat');
    await actions.checkInVisit('v-9', { lat: 1, lng: 2 }, 'UNAVAILABLE');
    expect(enqueue.mock.calls.at(-1)![0].payload).not.toHaveProperty('noFixReason');
  });

  it('review M11: with "Start field work" on, a check-in before the start is refused locally; after a local start it waits for that start op', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    trackTx();
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ bootstrap: { ...boot, policy: { ...boot.policy, attendance: { ...(boot.policy?.attendance ?? {}), startFieldWorkStep: true } } as never } });
    jest.spyOn(repos.visits, 'get').mockResolvedValue({
      id: 'v-8', customerId: 'c-1', plannedDate: '2026-12-22', sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null,
      checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, userId: boot.user.id,
    } as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'att-2', checkInAt: '2026-12-22T03:30:00.000Z', checkOutAt: null } as never);
    const extras = jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    const enqueue = jest.spyOn(engine, 'enqueue');
    await expect(actions.checkInVisit('v-8', { lat: 1, lng: 2 })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'FIELD_WORK_NOT_STARTED' } });
    expect(enqueue).not.toHaveBeenCalled();
    extras.mockResolvedValue({ fieldWorkStartedAt: '2026-12-22T03:40:00.000Z' });
    unsynced({ 'att-2': [{ op: 'ACTION', action: 'start_field_work', operationId: 'op-start', seq: 5 } as never] });
    await actions.checkInVisit('v-8', { lat: 1, lng: 2 });
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'visit', action: 'check_in', dependsOn: 'op-start' });
  });

  it('completeVisit writes its new photo refs in the op transaction; they wait for the visit', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    const added = trackTx();
    const me = useApp.getState().bootstrap!.user.id;
    jest.spyOn(repos.visits, 'get').mockResolvedValue({
      id: 'v-8', customerId: 'c-1', plannedDate: '2026-12-22', sequence: 1, status: 'IN_PROGRESS', outcome: null, notes: null, missedReason: null,
      checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 2, userId: me,
    } as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({});
    jest.spyOn(repos.visits, 'setExtras').mockResolvedValue(undefined);
    unsynced({});
    await actions.completeVisit('v-8', 'ORDER', null, null, { photoFileIds: ['p-1'] }, [{ ...receipt('p-1', 'v-8'), purpose: 'VISIT_PHOTO', parentType: 'visit' }]);
    expect(added).toEqual([{ id: 'p-1', ownerEntityId: 'v-8', inTx: true }]);
  });
});

describe('P10-B1: the visit purpose form on the completion', () => {
  const visitRow = (me: string) => ({
    id: 'v-7', customerId: 'c-1', plannedDate: '2026-12-22', sequence: 1, status: 'IN_PROGRESS', outcome: null, notes: null, missedReason: null,
    checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 2, userId: me,
  });
  const ref = (id: string) => ({ id, purpose: 'FORM_FILE' as const, localUri: `file:///${id}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), parentType: 'visit' });

  it('form { formKey, formVersion, values } goes in the complete op; only the files its values name are queued, owned by the visit, in the same transaction; the form draft goes', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
    const me = useApp.getState().bootstrap!.user.id;
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visitRow(me) as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({ purposeCode: 'ORDER' });
    jest.spyOn(repos.visits, 'setExtras').mockResolvedValue(undefined);
    jest.spyOn(engine, 'unsyncedOpsFor').mockResolvedValue([]);
    let inTx = false;
    mockDb.withTransactionAsync.mockImplementation(async (fn: () => Promise<void>) => {
      inTx = true;
      try {
        await fn();
      } finally {
        inTx = false;
      }
    });
    const added: { id: string; owner: string | null; parentId: string | null | undefined; inTx: boolean }[] = [];
    jest.spyOn(fileQueue, 'add').mockImplementation(async (f) => (added.push({ id: f.id, owner: f.ownerEntityId ?? null, parentId: f.parentId, inTx }), f as never));
    const discard = jest.spyOn(actions, 'discardDraft');
    const enqueue = jest.spyOn(engine, 'enqueue');
    const form = { formKey: 'visit_order', formVersion: 1, values: { orderValue: 1200, collectionAmount: 300, schemeCode: 'QR-77', shelf: ['ph-1'] } };
    await actions.completeVisit('v-7', 'ORDER', null, null, { form }, [], [ref('ph-1'), ref('ph-dropped')]);
    const op = enqueue.mock.calls.at(-1)![0];
    expect(op).toMatchObject({ entity: 'visit', entityId: 'v-7', action: 'complete' });
    expect(op.payload.form).toEqual(form);
    expect(added).toEqual([{ id: 'ph-1', owner: 'v-7', parentId: null, inTx: true }]); // sim run 2 C1: the server attaches them to the submission
    expect(discard).toHaveBeenCalledWith('visit:form:v-7');
  });

  it('P10-B2: the follow-up goes on the wire and its request is kept next to the visit; a task follow-up needs the tasks module', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
    const me = useApp.getState().bootstrap!.user.id;
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visitRow(me) as never);
    jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined as never);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({});
    const setExtras = jest.spyOn(repos.visits, 'setExtras').mockResolvedValue(undefined);
    jest.spyOn(engine, 'unsyncedOpsFor').mockResolvedValue([]);
    const enqueue = jest.spyOn(engine, 'enqueue');
    const followUp = { kind: 'TASK' as const, date: '2026-12-24', taskCategoryCode: 'COLLECTION_FOLLOW_UP' };
    await actions.completeVisit('v-7', 'ORDER', null, null, { followUp });
    expect(enqueue.mock.calls.at(-1)![0].payload.followUp).toEqual(followUp);
    expect(setExtras.mock.calls.at(-1)![1]).toMatchObject({ _followUpRequested: { ...followUp, at: expect.any(String) } });
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ bootstrap: { ...boot, modules: boot.modules!.filter((m) => m !== 'tasks') } });
    enqueue.mockClear();
    await expect(actions.completeVisit('v-7', 'ORDER', null, null, { followUp })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('visitForm: stored copy, fetch when online, not offered (bootstrap list / 403), not cached offline, older copy', async () => {
    await signIn();
    const stored = { key: 'visit_order', version: 1, labels: { en: 'Order' }, purpose: 'visit', schema: { schemaVersion: 1, fields: [] }, configVersion: null, fetchedAt: 1 };
    const boot = useApp.getState().bootstrap!;
    const getStored = jest.spyOn(repos.forms, 'get').mockResolvedValue(stored as never);
    jest.spyOn(repos.forms, 'put').mockResolvedValue(undefined);
    useApp.setState({ bootstrap: { ...boot, forms: [{ key: 'visit_order', version: 1, purpose: 'visit', updatedAt: '2026-12-01T00:00:00Z' }] } });
    expect(await actions.visitForm('visit_order')).toMatchObject({ status: 'READY', form: { key: 'visit_order', version: 1 }, newer: false });
    // not in the forms this person may fill
    expect(await actions.visitForm('other')).toEqual({ status: 'UNAVAILABLE' });
    // a newer published version: fetched online …
    useApp.setState({ online: true, bootstrap: { ...boot, forms: [{ key: 'visit_order', version: 2, purpose: 'visit', updatedAt: '2026-12-02T00:00:00Z' }] } });
    // §11.10 H2: a visit-purpose form comes from /mobile/work-forms (no form.submission.create needed), never /forms/…
    const published = jest.spyOn(api, 'publishedForm').mockRejectedValue(Object.assign(new Error('no'), { code: 'FORBIDDEN' }));
    const fetch = jest.spyOn(api, 'workForm').mockResolvedValue({ ...stored, version: 2 } as never);
    expect(await actions.visitForm('visit_order')).toMatchObject({ status: 'READY', form: { version: 2 }, newer: false });
    expect(fetch).toHaveBeenCalledWith('visit_order');
    expect(published).not.toHaveBeenCalled();
    // … offline: the older copy, said so
    useApp.setState({ online: false });
    expect(await actions.visitForm('visit_order')).toMatchObject({ status: 'READY', form: { version: 1 }, newer: true });
    // nothing stored, offline → not cached; online and the server says 403 → not offered
    getStored.mockResolvedValue(null);
    expect(await actions.visitForm('visit_order')).toEqual({ status: 'NOT_CACHED' });
    useApp.setState({ online: true });
    fetch.mockRejectedValue(Object.assign(new Error('no'), { code: 'FORBIDDEN' }));
    expect(await actions.visitForm('visit_order')).toEqual({ status: 'UNAVAILABLE' });
    fetch.mockRejectedValue(Object.assign(new Error('net'), { code: 'NETWORK' }));
    expect(await actions.visitForm('visit_order')).toEqual({ status: 'NOT_CACHED' });
  });
});

describe('P10-S1: a day left open past midnight', () => {
  const day = (over: Record<string, unknown> = {}) => ({
    id: 'att-y', date: '2026-12-22', checkInAt: '2026-12-22T16:30:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null,
    version: 2, syncStatus: 'SYNCED', ...over,
  });
  async function ready() {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
  }

  it('the working day is the latest open day (asked up to the organization day), else today; carried when earlier', async () => {
    await ready();
    const open = jest.spyOn(repos.attendance, 'openDay').mockResolvedValue(day() as never);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    const w = await actions.workingDay();
    expect(open).toHaveBeenCalledWith(orgToday(), useApp.getState().bootstrap!.user.id);
    expect(w).toMatchObject({ day: { id: 'att-y' }, carried: w.today > '2026-12-22' });
    open.mockResolvedValue(null);
    expect(await actions.workingDay()).toMatchObject({ day: null, carried: false });
  });

  it('night shift: check-out after midnight closes the open earlier day (not a silent no-op on today)', async () => {
    await ready();
    jest.spyOn(repos.attendance, 'openDay').mockResolvedValue(day() as never);
    const upsert = jest.spyOn(repos.attendance, 'upsert').mockResolvedValue(undefined);
    const enqueue = jest.spyOn(engine, 'enqueue');
    await actions.attendanceCheckOut({ lat: 18.5, lng: 73.8 } as never);
    expect(upsert.mock.calls.at(-1)![0]).toMatchObject({ id: 'att-y', date: '2026-12-22', checkOutAt: expect.any(String) });
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'attendance', entityId: 'att-y', op: 'UPDATE', payload: { checkOut: true }, baseVersion: 2 });
  });

  it('never silent: check-in with an earlier day open, twice, check-out with nothing open or already closed', async () => {
    await ready();
    const enqueue = jest.spyOn(engine, 'enqueue');
    const open = jest.spyOn(repos.attendance, 'openDay').mockResolvedValue(day({ date: '2000-01-01' }) as never);
    const forDate = jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    await expect(actions.attendanceCheckIn(null)).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'OPEN_DAY_EXISTS', date: '2000-01-01' } });
    open.mockResolvedValue(null);
    forDate.mockResolvedValue(day({ date: orgToday() }) as never);
    await expect(actions.attendanceCheckIn(null)).rejects.toMatchObject({ details: { reason: 'ALREADY_CHECKED_IN' } });
    forDate.mockResolvedValue(day({ date: orgToday(), checkOutAt: '2026-12-23T12:00:00.000Z' }) as never);
    await expect(actions.attendanceCheckIn(null)).rejects.toMatchObject({ details: { reason: 'ALREADY_CHECKED_OUT' } });
    await expect(actions.attendanceCheckOut(null)).rejects.toMatchObject({ details: { reason: 'ALREADY_CHECKED_OUT' } });
    forDate.mockResolvedValue(null);
    await expect(actions.attendanceCheckOut(null)).rejects.toMatchObject({ details: { reason: 'NOT_CHECKED_IN' } });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('a check-out of the earlier day queued offline goes before the new day check-in', async () => {
    await ready();
    jest.spyOn(repos.attendance, 'openDay').mockResolvedValue(null);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    jest.spyOn(repos.attendance, 'upsert').mockResolvedValue(undefined);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([{ operationId: 'op-out-y', entity: 'attendance', entityId: 'att-y', op: 'UPDATE', status: 'QUEUED', seq: 3 }] as never);
    const enqueue = jest.spyOn(engine, 'enqueue');
    await actions.attendanceCheckIn(null);
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'attendance', op: 'CREATE', payload: { date: orgToday() }, dependsOn: 'op-out-y' });
  });

  it('start field work and the visit attendance gate use the open earlier day', async () => {
    await ready();
    jest.spyOn(repos.attendance, 'openDay').mockResolvedValue(day() as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({ fieldWorkStartedAt: '2026-12-22T17:00:00.000Z' });
    expect(await actions.fieldWorkStartedAt()).toBe('2026-12-22T17:00:00.000Z');
  });
});

describe('PHASE9 §3.3: breaks on the open day', () => {
  const day = (over: Record<string, unknown> = {}) => ({
    id: 'att-b', date: '2026-12-22', checkInAt: '2026-12-22T03:30:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null,
    version: 2, syncStatus: 'SYNCED', ...over,
  });
  async function ready(open: ReturnType<typeof day> | null = day()) {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: false });
    jest.spyOn(repos.attendance, 'openDay').mockResolvedValue(open as never);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({ onBreakSince: null, breakMinutes: 0 });
  }
  const setPolicy = (on: boolean) => {
    const b = useApp.getState().bootstrap!;
    useApp.setState({ bootstrap: { ...b, policy: { ...b.policy, attendance: { ...(b.policy?.attendance ?? {}), trackBreaks: on } } } as never });
  };

  it('start: ACTION break_start on the open day (also one carried past midnight), after its unsent check-in', async () => {
    await ready();
    setPolicy(true);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([{ operationId: 'op-ci', entity: 'attendance', entityId: 'att-b', op: 'CREATE', status: 'QUEUED', seq: 4 }] as never);
    const enqueue = jest.spyOn(engine, 'enqueue');
    await actions.attendanceBreak('start', { lat: 18.5, lng: 73.8, accuracyM: 12 } as never);
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ entity: 'attendance', entityId: 'att-b', op: 'ACTION', action: 'break_start', payload: { lat: 18.5, lng: 73.8 }, baseVersion: 2, dependsOn: 'op-ci' });
  });

  it('end waits for its unsent start; double taps and wrong order are refused on the phone with the reason', async () => {
    await ready();
    setPolicy(true);
    const start = { operationId: 'op-bs', entity: 'attendance', entityId: 'att-b', op: 'ACTION', action: 'break_start', status: 'QUEUED', seq: 7, clientTime: '2026-12-22T08:00:00.000Z', payload: {} };
    const list = jest.spyOn(engine, 'listOperations').mockResolvedValue([start] as never);
    const enqueue = jest.spyOn(engine, 'enqueue');
    await expect(actions.attendanceBreak('start')).rejects.toMatchObject({ details: { reason: 'ALREADY_ON_BREAK' } });
    await actions.attendanceBreak('end');
    expect(enqueue.mock.calls.at(-1)![0]).toMatchObject({ action: 'break_end', payload: {}, dependsOn: 'op-bs' });
    list.mockResolvedValue([] as never);
    enqueue.mockClear();
    await expect(actions.attendanceBreak('end')).rejects.toMatchObject({ details: { reason: 'NOT_ON_BREAK' } });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('two quick taps on Start break queue one start', async () => {
    await ready();
    setPolicy(true);
    const queued: unknown[] = [];
    jest.spyOn(engine, 'listOperations').mockImplementation(async () => queued as never);
    jest.spyOn(engine, 'enqueue').mockImplementation(async (o) => {
      const row = { ...o, operationId: `q-${queued.length}`, seq: queued.length + 1, status: 'QUEUED', clientTime: new Date().toISOString() };
      queued.push(row);
      return row as never;
    });
    const r = await Promise.allSettled([actions.attendanceBreak('start'), actions.attendanceBreak('start')]);
    expect(queued).toHaveLength(1);
    expect(r.filter((x) => x.status === 'rejected')).toHaveLength(1);
  });

  it('policy off, no check-in, day closed → refused, nothing queued', async () => {
    await ready();
    const enqueue = jest.spyOn(engine, 'enqueue');
    jest.spyOn(engine, 'listOperations').mockResolvedValue([] as never);
    setPolicy(false);
    await expect(actions.attendanceBreak('start')).rejects.toMatchObject({ details: { reason: 'BREAKS_OFF' } });
    setPolicy(true);
    jest.spyOn(repos.attendance, 'openDay').mockResolvedValue(null);
    await expect(actions.attendanceBreak('start')).rejects.toMatchObject({ details: { reason: 'NOT_CHECKED_IN' } });
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(day({ date: orgToday(), checkOutAt: '2026-12-22T12:00:00.000Z' }) as never);
    await expect(actions.attendanceBreak('start')).rejects.toMatchObject({ details: { reason: 'ALREADY_CHECKED_OUT' } });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('dayBreaks: the server values with the unsent actions folded on top', async () => {
    await ready();
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({ onBreakSince: null, breakMinutes: 12 });
    jest.spyOn(engine, 'listOperations').mockResolvedValue([{ operationId: 'b1', entity: 'attendance', entityId: 'att-b', op: 'ACTION', action: 'break_start', status: 'QUEUED', seq: 1, clientTime: '2026-12-22T09:00:00.000Z' }] as never);
    expect(await actions.dayBreaks()).toMatchObject({ onBreakSince: '2026-12-22T09:00:00.000Z', minutes: 12, pending: true });
  });

  it('a check-out for an auto-closed day: CONFLICT → server day kept (offline); other ops never cleared this way', async () => {
    await ready();
    const conflict = { operationId: 'op-out', entity: 'attendance', entityId: 'att-b', op: 'UPDATE', status: 'CONFLICT', seq: 3, payload: { checkOut: true }, serverRecord: { id: 'att-b', checkOutAt: '2026-12-22T16:30:00.000Z', autoCheckedOut: true, version: 3 } };
    const list = jest.spyOn(engine, 'listOperations').mockResolvedValue([conflict] as never);
    const resolve = jest.spyOn(engine, 'resolveConflict').mockResolvedValue(null);
    await actions.clearClosedDayOp('op-out');
    expect(resolve).toHaveBeenCalledWith('op-out', 'KEEP_SERVER');
    // a refusal is closed on its own (review 2 #3: never with what waits on it) — see review2Attendance.test.ts
    const discard = jest.spyOn(actions, 'discardUnsendableOp').mockResolvedValue(null as never);
    // any other op is never cleared this way
    list.mockResolvedValue([{ ...conflict, entity: 'visit' }] as never);
    discard.mockClear();
    resolve.mockClear();
    expect(await actions.clearClosedDayOp('op-out')).toBeNull();
    expect(discard).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe('simulator run M3: logout wipe removes the evidence files', () => {
  it('own files of the local references and the evidence folders go; files outside the app are never touched', async () => {
    await signIn();
    mockFsCalls.length = 0;
    const row = (id: string, uri: string) => ({ id, purpose: 'VISIT_PHOTO', local_uri: uri, mime: 'image/jpeg', size_bytes: 1, sha256: 'a', status: 'PENDING_UPLOAD', attempts: 0, next_attempt_at: 0, created_at: 1, updated_at: 1 });
    mockDb.getAllAsync.mockImplementation((async (sql: string) =>
      sql.includes('FROM files') ? [row('f1', 'file:///app/Documents/evidence/f1.jpg'), row('f2', 'content://media/external/images/9')] : []) as never);
    await actions.logout(true);
    mockDb.getAllAsync.mockImplementation((async () => []) as never);
    expect(mockFsCalls).toEqual(['file:file:///app/Documents/evidence/f1.jpg', 'dir:document/evidence', ...CACHE_TEMP_DIRS.map((d) => `empty:cache/${d}`), 'empty:cache', 'dir:cache/map-tiles', 'empty:tmp']);
  });
  it('a logout without wipe keeps them', async () => {
    await signIn();
    mockFsCalls.length = 0;
    await actions.logout(false);
    expect(mockFsCalls).toEqual([]);
  });
});

describe('simulator re-test (1): attendance first and removing a refused check-in with what waits on it', () => {
  const visit = (me: string) => ({
    id: 'v-9', customerId: 'c-1', plannedDate: '2026-12-22', sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null,
    checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, userId: me,
  });
  it('no check-in for the day / the day checked out → refused on the phone with the reason, nothing queued', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visit(useApp.getState().bootstrap!.user.id) as never);
    const enqueue = jest.spyOn(engine, 'enqueue');
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    await expect(actions.checkInVisit('v-9', { lat: 1, lng: 2 })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'ATTENDANCE_REQUIRED' } });
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'a', checkInAt: '2026-12-22T03:00:00Z', checkOutAt: '2026-12-22T12:00:00Z' } as never);
    await expect(actions.checkInVisit('v-9', { lat: 1, lng: 2 })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'DAY_CHECKED_OUT' } });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('Remove takes the refused check-in, the completion waiting on it and the completion photos', async () => {
    await signIn();
    const base = { entity: 'visit', entityId: 'v-9', op: 'ACTION', baseVersion: 1, attempts: 1, nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null };
    const ci = { ...base, operationId: 'op-ci', seq: 1, action: 'check_in', payload: {}, dependsOn: null, status: 'FAILED', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED' } } as unknown as OutboxOperation;
    const done = { ...base, operationId: 'op-done', seq: 2, action: 'complete', payload: { status: 'COMPLETED', photoFileIds: ['ph-1'] }, dependsOn: 'op-ci', status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', lastErrorDetails: { dependsOn: 'op-ci' } } as unknown as OutboxOperation;
    jest.spyOn(engine, 'dependentsOf').mockResolvedValue([done]);
    const discarded: string[] = [];
    jest.spyOn(engine, 'discard').mockImplementation(async (id, allowed) => {
      const o = id === 'op-ci' ? ci : done;
      if (!allowed(o)) return null;
      discarded.push(id);
      return o;
    });
    jest.spyOn(engine, 'unsyncedOpsFor').mockResolvedValue([]);
    jest.spyOn(engine, 'refetchDataset').mockResolvedValue(undefined as never);
    const file = { id: 'ph-1', parentId: 'v-9', ownerEntityId: null, status: 'PENDING_UPLOAD', localUri: 'file:///app/Documents/evidence/ph-1.jpg' };
    mockDb.getAllAsync.mockImplementation((async (sql: string) => (sql.includes('FROM files') ? [{ ...file, local_uri: file.localUri, parent_id: 'v-9' }] : [])) as never);
    mockFsCalls.length = 0;
    await actions.discardUnsendableOp('op-ci');
    mockDb.getAllAsync.mockImplementation((async () => []) as never);
    expect(discarded).toEqual(['op-ci', 'op-done']);
    expect(mockDb.runAsync).toHaveBeenCalledWith('DELETE FROM files WHERE id = ?', ['ph-1']);
    expect(mockFsCalls).toEqual(['file:file:///app/Documents/evidence/ph-1.jpg']);
  });
  it('review 2 #12: a removed refused completion gives its form answers back to the draft (not those naming removed files; never over a newer draft)', async () => {
    await signIn();
    const done = {
      entity: 'visit', entityId: 'v-4', op: 'ACTION', baseVersion: 1, attempts: 1, nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null,
      operationId: 'op-c', seq: 1, action: 'complete', dependsOn: null, status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: null,
      payload: { status: 'COMPLETED', form: { formKey: 'visit_order', formVersion: 1, values: { orderValue: 1200, shelfPhoto: 'ff-1' } } },
    } as unknown as OutboxOperation;
    jest.spyOn(engine, 'dependentsOf').mockResolvedValue([]);
    jest.spyOn(engine, 'discard').mockResolvedValue(done);
    jest.spyOn(engine, 'unsyncedOpsFor').mockResolvedValue([]);
    jest.spyOn(engine, 'refetchDataset').mockResolvedValue(undefined as never);
    const file = { id: 'ff-1', parentId: 'v-4', ownerEntityId: null, status: 'PENDING_UPLOAD', localUri: 'file:///app/Documents/evidence/ff-1.jpg' };
    mockDb.getAllAsync.mockImplementation((async (sql: string) => (sql.includes('FROM files') ? [{ ...file, local_uri: file.localUri, parent_id: 'v-4' }] : [])) as never);
    const load = jest.spyOn(actions, 'loadDraft').mockResolvedValue(null);
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    await actions.discardUnsendableOp('op-c');
    expect(save).toHaveBeenCalledWith('visit:form:v-4:visit_order', { orderValue: 1200 }, []);
    save.mockClear();
    load.mockResolvedValue({ values: { orderValue: 5 }, files: [], savedAt: 2, base: null });
    await actions.discardUnsendableOp('op-c');
    mockDb.getAllAsync.mockImplementation((async () => []) as never);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('review 2 #20: drafts of a visit / plan that closed', () => {
  it('are removed after a sync and counted for the Sync notice; open ones, unsent work and other drafts stay', async () => {
    await signIn();
    const wf = useApp.getState().bootstrap!.workflows.visit;
    const doneState = wf.states.find((x) => x.category === 'DONE')!.code;
    const openState = wf.states.find((x) => x.category !== 'DONE' && x.category !== 'CANCELLED')!.code;
    const row = (id: string) => ({ entity: 'form_draft', id, dataset: 'form_draft', version: null, record: { values: { a: 1 }, files: [], savedAt: 1 } });
    jest.spyOn(repos.fieldRecords, 'list').mockResolvedValue([
      row('visit:complete:v-done'), row('visit:form:v-done:visit_order'), row('visit:form:v-open'), row('visit:complete:v-unsent'), row('visit:complete:v-gone'),
      row('plan:day:p-closed'), row('plan:day:p-open'), row('plan:day:new'), row('expense:claim:c-1'),
    ] as never);
    jest.spyOn(repos.visits, 'get').mockImplementation((async (id: string) =>
      id === 'v-gone' ? null : { id, status: id === 'v-open' ? openState : doneState, syncStatus: 'SYNCED' }) as never);
    jest.spyOn(engine, 'unsyncedOpsFor').mockImplementation((async (id: string) => (id === 'v-unsent' ? [{ operationId: 'x' }] : [])) as never);
    const plan = (id: string, statusCategory: string) => ({ id, kind: 'DAY', ownPlan: true, statusCategory, locked: false, lockedReason: null, pendingApproval: false, periodStart: '2099-01-01', periodEnd: '2099-01-01', published: false, actions: [], cancelReason: null, items: [] });
    jest.spyOn(repos.plans, 'overlapping').mockResolvedValue([plan('p-closed', 'CLOSED'), plan('p-open', 'OPEN')] as never);
    const discard = jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined as never);
    useApp.setState({ droppedDrafts: 0 });
    expect(await actions.pruneDeadDrafts()).toBe(3);
    expect(discard.mock.calls.map(([k]) => k).sort()).toEqual(['plan:day:p-closed', 'visit:complete:v-done', 'visit:form:v-done:visit_order']);
    expect(useApp.getState().droppedDrafts).toBe(3);
  });
});

describe('backend 9a47ef3 §11.14: the person language goes to the server', () => {
  it('after sign-in: read first, write only when it differs; once confirmed nothing is sent; a switch offline goes on the next try', async () => {
    await signIn();
    await new Promise((r) => setTimeout(r, 0));
    await AsyncStorage.removeItem('prefs.languageOnServer');
    const read = jest.spyOn(api, 'myPreferences').mockResolvedValue({ language: 'en' });
    const write = jest.spyOn(api, 'setMyLanguage').mockImplementation(async (language) => ({ language }));
    await i18n.changeLanguage('mr');
    await actions.syncLanguage();
    expect(read).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('mr');
    await actions.syncLanguage();
    expect(write).toHaveBeenCalledTimes(1);
    // offline switch: nothing sent, sent when back online (no new read: the server value is known)
    useApp.setState({ online: false });
    await i18n.changeLanguage('hi');
    await actions.syncLanguage();
    expect(write).toHaveBeenCalledTimes(1);
    useApp.setState({ online: true });
    await actions.syncLanguage();
    expect(write).toHaveBeenLastCalledWith('hi');
    expect(read).toHaveBeenCalledTimes(1);
    await i18n.changeLanguage('en');
  });
  it('the server already has the language: no write', async () => {
    await signIn();
    await new Promise((r) => setTimeout(r, 0));
    await AsyncStorage.removeItem('prefs.languageOnServer');
    jest.spyOn(api, 'myPreferences').mockResolvedValue({ language: 'en' });
    const write = jest.spyOn(api, 'setMyLanguage');
    await i18n.changeLanguage('en');
    await actions.syncLanguage();
    expect(write).not.toHaveBeenCalled();
  });
});
