/**
 * PHASE9 wiring on the composition root with the mock server: versioned tracking consent (online / offline / policy
 * change), in-app notifications + unread badge, mock push token, clock offset from the heartbeat, a leave request
 * queued offline with its operation id and sent on the next sync.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, engine, repos, useApp } from '../core/app';
import { MOCK_AUTH_STATE_KEY, MOCK_SCENARIO_KEY } from '../core/api/mockAuth';
import { MOCK_FIELDWORK_KEY, MOCK_TRACKING_REVISION_KEY } from '../core/api/mockFieldwork';
import { KEYS } from '../core/storage';
import { needsTrackingConsent } from '../core/fieldwork/tracking';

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

jest.setTimeout(20_000);

async function signIn() {
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
}

beforeAll(async () => {
  await actions.start();
});
afterAll(() => actions.dispose());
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
    const id = await actions.requestLeave({ typeCode: 'SL', fromDate: '2027-01-10', toDate: '2027-01-10', reason: 'Doctor' });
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
    expect(setExtras).toHaveBeenCalledWith('v-9', { purposeCode: 'ORDER_TAKING', outcomes: [{ code: 'ORDER', value: 1200 }], photoFileIds: ['f-1'], signatureFileId: 'f-2' });
  });

  it('limits are checked before anything is queued', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    const enqueue = jest.spyOn(engine, 'enqueue');
    await expect(actions.completeVisit('v-9', 'ORDER', null, null, { photoFileIds: Array(11).fill('f') })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(enqueue).not.toHaveBeenCalled();
  });
});
