/**
 * Review of 86b1d3c (A1, reviewer's Q8 / Q9): an older server (main) takes the location disclosure only as
 * { accepted, textVersion } (strict). Without the DEVICE_CONSENT_TIME capability the phone sends no device moment, so
 * the disclosure is accepted online and an offline acceptance is not lost.
 */
import { actions, api, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { KEYS } from '../core/storage';
import { queuedEntry, unqueue } from '../testing/queued';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';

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


// main (Phase 10): LocationDisclosureRequest is z.object({ accepted, textVersion }).strict()
const older = async (b: object) => {
  if (Object.keys(b).some((k) => !['accepted', 'textVersion'].includes(k))) throw new ApiError('VALIDATION_FAILED', 'Unrecognized key', false, [{ path: '', code: 'unrecognized_keys' }], 400);
  return { acceptedAt: new Date().toISOString(), textVersion: 'v', deviceAcceptedAt: null };
};
const ask = () => { const boot = useApp.getState().bootstrap!; useApp.setState({ trackingConfig: null, bootstrap: { ...boot, capabilities: undefined, mustAcceptLocationDisclosure: true } }); };
it('Q8 an older server: the disclosure can be accepted online', async () => {
  ask();
  jest.spyOn(api, 'acceptLocationDisclosure').mockImplementation(older as never);
  expect(await actions.acceptLocationDisclosure().catch((e: ApiError) => e.code)).toBe('ACCEPTED');
});
it('Q9 an older server: an offline acceptance is not lost', async () => {
  ask();
  useApp.setState({ online: false });
  await actions.acceptLocationDisclosure();
  useApp.setState({ online: true });
  jest.spyOn(api, 'acceptLocationDisclosure').mockImplementation(older as never);
  await actions.flushLocationDisclosure();
  expect(useApp.getState().bootstrap!.mustAcceptLocationDisclosure).toBe(false);
});

// Review of dc7fe09 (MUST): the server was rolled back after the phone learned DEVICE_CONSENT_TIME
const CAP = { capabilities: ['CLIENT_IDS', 'DEVICE_CONSENT_TIME'] };
const rolledBack = () => {
  const boot = useApp.getState().bootstrap!;
  useApp.setState({ trackingConfig: null, bootstrap: { ...boot, ...CAP, mustAcceptLocationDisclosure: true } });
  jest.spyOn(api, 'acceptLocationDisclosure').mockImplementation(older as never);
  jest.spyOn(api, 'bootstrap').mockImplementation(async () => ({ ...boot, capabilities: undefined, mustAcceptLocationDisclosure: true }) as never);
};
it('R1 the answer waits, the server is rolled back: the acceptance arrives, or can be given again at once', async () => {
  rolledBack();
  useApp.setState({ online: false });
  await actions.acceptLocationDisclosure();
  useApp.setState({ online: true });
  await actions.flushLocationDisclosure();
  await new Promise((r) => setTimeout(r, 100));
  if (!useApp.getState().bootstrap!.mustAcceptLocationDisclosure) return;
  expect(await actions.acceptLocationDisclosure().catch((e: ApiError) => e.code)).toBe('ACCEPTED');
});
it('R2 online with a remembered capability the server no longer has: the second try works', async () => {
  rolledBack();
  await actions.acceptLocationDisclosure().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 100));
  expect(await actions.acceptLocationDisclosure().catch((e: ApiError) => e.code)).toBe('ACCEPTED');
});
it('rolled back, the second try is not answered: the answer stays queued without the moment, under a new key', async () => {
  rolledBack();
  useApp.setState({ online: false });
  await actions.acceptLocationDisclosure();
  const first = (await queuedEntry(KEYS.pendingLocationDisclosure)) as Record<string, unknown>;
  expect(first.deviceAcceptedAt).toEqual(expect.any(String));
  useApp.setState({ online: true });
  const send = jest.spyOn(api, 'acceptLocationDisclosure')
    .mockRejectedValueOnce(new ApiError('VALIDATION_FAILED', 'Unrecognized key', false, [{ path: '', code: 'unrecognized_keys' }], 400))
    .mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 'offline', true));
  await actions.flushLocationDisclosure();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![0]).not.toHaveProperty('deviceAcceptedAt');
  expect(send.mock.calls[1]![1]).not.toBe(first.idempotencyKey);
  const kept = (await queuedEntry(KEYS.pendingLocationDisclosure)) as Record<string, unknown>;
  expect(kept).not.toHaveProperty('deviceAcceptedAt');
  expect(kept.idempotencyKey).toBe(send.mock.calls[1]![1]);
  expect(kept.textVersion).toBe(first.textVersion);
});
it('a text-version refusal is not taken for the moment: asked again, no second try', async () => {
  rolledBack();
  useApp.setState({ online: false });
  await actions.acceptLocationDisclosure();
  useApp.setState({ online: true });
  const send = jest.spyOn(api, 'acceptLocationDisclosure').mockRejectedValue(new ApiError('VALIDATION_FAILED', 'old text', false, [{ path: 'textVersion', code: 'custom' }], 400));
  await actions.flushLocationDisclosure();
  expect(send).toHaveBeenCalledTimes(1);
  expect(useApp.getState().bootstrap!.mustAcceptLocationDisclosure).toBe(true);
});
