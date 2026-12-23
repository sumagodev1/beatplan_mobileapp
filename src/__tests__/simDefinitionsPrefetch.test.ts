/**
 * Simulator H9 — records can be created offline without ever opening Records online: the normal sync fetches the
 * published entities (with their schemas) and every published form the bootstrap lists. Real SQLite stand-in, mock server.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, repos, useApp } from '../core/app';
import { MOCK_AUTH_STATE_KEY } from '../core/api/mockAuth';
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
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}`, getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0, appId: 'com.sumago.beatplan.test' },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted'), getLocation: jest.fn(async () => null) }));

jest.setTimeout(30_000);

beforeAll(async () => {
  await AsyncStorage.removeItem(MOCK_AUTH_STATE_KEY);
  await actions.start();
});
afterAll(stopApp);

it('after one online sync, Records and forms work offline without having been opened', async () => {
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  expect(useApp.getState().session).toBe('signedIn');
  const forms = useApp.getState().bootstrap?.forms ?? [];
  expect(forms.length).toBeGreaterThan(0);
  await actions.syncNow(true);

  useApp.setState({ online: false });
  const entities = await actions.entities();
  expect(entities.cached?.data.length).toBeGreaterThan(0); // Records list + schemas, offline
  for (const f of forms) expect(await repos.forms.get(f.key)).not.toBeNull();
  if (forms[0]) expect(await actions.formFor(forms[0].key)).not.toBeNull();
  // sim run 2 M3: the claim's extra fields too, without the claim screen ever opening online
  expect(await repos.forms.get('custom-fields:claim')).not.toBeNull();
  expect(await actions.customFieldsFor('claim')).toMatchObject({ version: expect.any(Number) });
  useApp.setState({ online: true });
});

it('simulator M14: a cold start while signed in sends waiting work at once (not at the first 60 s tick)', async () => {
  expect(useApp.getState().session).toBe('signedIn');
  const sync = jest.spyOn(actions, 'syncNow').mockResolvedValue(null);
  actions.dispose();
  await actions.start();
  await new Promise((r) => setTimeout(r, 0));
  expect(useApp.getState().session).toBe('signedIn');
  expect(sync).toHaveBeenCalled();
  sync.mockRestore();
});

it('simulator low: the older build\'s URL cache is cleared once per install at start, not at every start', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const files = require('../core/fieldwork/localFiles') as typeof import('../core/fieldwork/localFiles');
  const clear = jest.spyOn(files, 'clearLegacyUrlCache').mockReturnValue(0);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { kv, KEYS } = require('../core/storage') as typeof import('../core/storage');
  await kv.removeItem(KEYS.legacyUrlCacheCleared);
  const sync = jest.spyOn(actions, 'syncNow').mockResolvedValue(null);
  actions.dispose();
  await actions.start();
  expect(clear).toHaveBeenCalledTimes(1);
  expect(clear.mock.calls[0]![1]).toBe('com.sumago.beatplan.test');
  actions.dispose();
  await actions.start();
  expect(clear).toHaveBeenCalledTimes(1);
  sync.mockRestore();
  clear.mockRestore();
});
