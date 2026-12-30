/**
 * Review of 85cd624 (must 2, first written by the reviewer): "this device was revoked" about a person who is signed out by
 * now never signs the next person out or wipes their data. It comes as an error of any call, or in a heartbeat's answer.
 */
import { KEYS, kv, secure } from '../core/storage';
import { raiseSessionNumber } from '../core/api/refreshTurn';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void mockSecure.set(k, v),
  deleteItemAsync: async (k: string) => void mockSecure.delete(k),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: async () => ({ isConnected: true, isInternetReachable: true }), addEventListener: () => () => undefined }));
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'live', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('../core/db/database', () => ({ getDb: async () => Promise.reject(new Error('no database here')), wipeDatabase: async () => undefined, destroyDatabase: async () => undefined }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.setTimeout(60_000);

let answer!: () => void;
(globalThis as { fetch: unknown }).fetch = async (url: string) => {
  const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  const beat = String(url).includes('/heartbeat');
  if (!beat && !String(url).includes('/me')) return reply(200, { success: true, data: {} });
  await new Promise<void>((r) => { answer = r; });
  if (beat) return reply(200, { success: true, data: { status: 'REVOKED', wipe: true, configurationVersion: 1, serverTime: new Date().toISOString() } });
  return reply(403, { success: false, error: { code: 'DEVICE_REVOKED', message: 'x', retryable: false, details: { wipe: true } } });
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { api, actions, useApp } = require('../core/app') as typeof import('../core/app');

const calls: [string, () => Promise<unknown>][] = [
  ['an error of a call', () => api.me().catch((e: { code: string }) => e.code)],
  ['the heartbeat\'s answer', () => actions.heartbeat(true)],
];
async function lateRevocation(call: () => Promise<unknown>, meanwhile: () => void) {
  await secure.set(KEYS.accessToken, 'a');
  await kv.setItem(KEYS.lastUserId, 'u-A');
  useApp.setState({ session: 'signedIn', online: true });
  const revoked = jest.spyOn(actions, 'handleDeviceRevoked').mockResolvedValue(undefined);
  revoked.mockClear();
  answer = () => { throw new Error('nothing was asked'); };
  const done = call();
  await new Promise((r) => setTimeout(r, 100));
  meanwhile();
  answer();
  await done;
  return revoked.mock.calls;
}
describe.each(calls)('%s', (_n, call) => {
  it('the same person: the phone is wiped', async () => {
    expect(await lateRevocation(call, () => undefined)).toEqual([[true]]);
  });
  it('the next person is signed in: they stay, with their data', async () => {
    expect(await lateRevocation(call, () => { raiseSessionNumber(); raiseSessionNumber(); })).toEqual([]);
  });
  it('nobody is signed in: what the phone holds is still the first person\'s, it goes', async () => {
    expect(await lateRevocation(call, () => { raiseSessionNumber(); useApp.setState({ session: 'signedOut' }); })).toEqual([[true]]);
  });
});
