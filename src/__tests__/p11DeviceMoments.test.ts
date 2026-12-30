/**
 * PHASE11_CONTRACT 13.B7a-2 on the phone: the moment of a consent on the phone's clock (`deviceAcceptedAt`,
 * `deviceConfirmedAt`) and one `clientId` per profile confirmation. Both are made when the person answers and travel
 * with the queued copy, so every repetition (also days later, after an unknown result) sends the same content.
 */
import { actions, api, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { KEYS } from '../core/storage';
import { queueAs, queuedEntry, unqueue } from '../testing/queued';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import type { TrackingConfig } from '../core/fieldwork/contract';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

jest.setTimeout(30_000);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const unknown = () => new ApiError('INTERNAL_ERROR', 'Result unknown', true, { reason: 'RESULT_UNKNOWN' }, 503);
const nearNow = (iso: unknown) => typeof iso === 'string' && Math.abs(Date.parse(iso) - Date.now()) < 60_000;

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
}, 60_000);
afterAll(stopApp);
afterEach(async () => {
  jest.restoreAllMocks();
  for (const k of [KEYS.pendingProfileConfirm, KEYS.pendingTrackingConsent, KEYS.pendingLocationDisclosure] as const) await unqueue(k);
  useApp.setState({ online: true, profileConfirmQueued: false, consentQueued: false, disclosureQueued: false });
});

describe('13.B7a-2: moments and client ids made once, sent the same every time', () => {
  it('profile confirmation: a clientId and the phone moment, the same on every repetition', async () => {
    useApp.setState({ online: false });
    expect(await actions.confirmProfile({ correction: { fields: ['team'], note: 'Moved to Nashik' } })).toBe('QUEUED');
    const queued = (await queuedEntry(KEYS.pendingProfileConfirm)) as Record<string, unknown>;
    expect(queued.clientId).toMatch(UUID);
    expect(nearNow(queued.deviceConfirmedAt)).toBe(true);
    useApp.setState({ online: true });
    const send = jest.spyOn(api, 'confirmProfile').mockRejectedValueOnce(unknown());
    await actions.flushProfileConfirm();
    await actions.flushProfileConfirm();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(send.mock.calls[0]![0]).toMatchObject({ clientId: queued.clientId, deviceConfirmedAt: queued.deviceConfirmedAt, correction: { fields: ['team'] } });
    expect(send.mock.calls[0]![1]).toBe(queued.idempotencyKey);
  });
  it('a new confirmation gets a new clientId', async () => {
    useApp.setState({ online: false });
    await actions.confirmProfile({ correction: { fields: ['team'], note: 'a' } });
    const first = ((await queuedEntry(KEYS.pendingProfileConfirm)) as Record<string, unknown>).clientId;
    await actions.confirmProfile({ correction: { fields: ['team'], note: 'b' } });
    const second = ((await queuedEntry(KEYS.pendingProfileConfirm)) as Record<string, unknown>).clientId;
    expect(second).toMatch(UUID);
    expect(second).not.toBe(first);
  });
  it('online confirmation: sent with both at once', async () => {
    const send = jest.spyOn(api, 'confirmProfile');
    await actions.confirmProfile({ name: useApp.getState().me!.user.name });
    expect(send.mock.calls[0]![0]).toMatchObject({ clientId: expect.stringMatching(UUID), deviceConfirmedAt: expect.any(String) });
  });
  it('location disclosure: the moment of acceptance goes with the queued copy', async () => {
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ online: false, trackingConfig: null, bootstrap: { ...boot, mustAcceptLocationDisclosure: true } });
    expect(await actions.acceptLocationDisclosure()).toBe('QUEUED');
    const queued = (await queuedEntry(KEYS.pendingLocationDisclosure)) as Record<string, unknown>;
    expect(nearNow(queued.deviceAcceptedAt)).toBe(true);
    useApp.setState({ online: true });
    const send = jest.spyOn(api, 'acceptLocationDisclosure');
    await actions.flushLocationDisclosure();
    expect(send.mock.calls[0]![0]).toEqual({ accepted: true, textVersion: queued.textVersion, deviceAcceptedAt: queued.deviceAcceptedAt, forUserId: useApp.getState().me!.user.id });
    useApp.setState({ bootstrap: boot });
  });
  it('tracking consent: the moment of acceptance goes with the queued copy', async () => {
    const config = { consent: { required: true, disclosureVersion: 'v1', policyHash: 'h1', accepted: false, acceptedAt: null } } as unknown as TrackingConfig;
    useApp.setState({ online: false, trackingConfig: config });
    expect(await actions.acceptTrackingConsent()).toBe('QUEUED');
    const queued = (await queuedEntry(KEYS.pendingTrackingConsent)) as Record<string, unknown>;
    expect(queued).toMatchObject({ disclosureVersion: 'v1', policyHash: 'h1' });
    expect(nearNow(queued.deviceAcceptedAt)).toBe(true);
    useApp.setState({ online: true });
    const send = jest.spyOn(api, 'trackingConsent').mockRejectedValue(unknown());
    await actions.flushTrackingConsent();
    await actions.flushTrackingConsent();
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(send.mock.calls[0]![0]).toEqual({ disclosureVersion: 'v1', policyHash: 'h1', deviceAcceptedAt: queued.deviceAcceptedAt, forUserId: useApp.getState().me!.user.id });
  });
  it('an older server (no DEVICE_CONSENT_TIME): none of the three moments is sent, decided when the person answers', async () => {
    const boot = useApp.getState().bootstrap!;
    const config = { consent: { required: true, disclosureVersion: 'v1', policyHash: 'h1', accepted: false, acceptedAt: null } } as unknown as TrackingConfig;
    useApp.setState({ online: false, trackingConfig: config, bootstrap: { ...boot, capabilities: undefined, mustAcceptLocationDisclosure: true } });
    try {
      await actions.acceptLocationDisclosure();
      await actions.confirmProfile({ correction: { fields: ['team'], note: 'x' } });
      expect(await queuedEntry(KEYS.pendingLocationDisclosure)).not.toHaveProperty('deviceAcceptedAt');
      expect(await queuedEntry(KEYS.pendingTrackingConsent)).not.toHaveProperty('deviceAcceptedAt');
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).not.toHaveProperty('deviceConfirmedAt');
      // the server learns the capability later: the queued bodies stay as they were
      useApp.setState({ online: true, bootstrap: { ...boot, mustAcceptLocationDisclosure: true } });
      const send = jest.spyOn(api, 'acceptLocationDisclosure').mockRejectedValue(unknown());
      await actions.flushLocationDisclosure();
      expect(send.mock.calls[0]![0]).not.toHaveProperty('deviceAcceptedAt');
    } finally {
      useApp.setState({ bootstrap: boot });
    }
  });
  it('"send again" of a confirmation queued by an older build (no clientId) gives it one, kept from then on', async () => {
    useApp.setState({ online: false });
    await queueAs(KEYS.pendingProfileConfirm, { correction: { fields: ['team'], note: 'old' }, idempotencyKey: 'k-old', unknownSince: 1 });
    await actions.resendProfileCorrection();
    const first = ((await queuedEntry(KEYS.pendingProfileConfirm)) as Record<string, unknown>).clientId;
    expect(first).toMatch(UUID);
    await actions.resendProfileCorrection();
    expect(((await queuedEntry(KEYS.pendingProfileConfirm)) as Record<string, unknown>).clientId).toBe(first);
  });
});
