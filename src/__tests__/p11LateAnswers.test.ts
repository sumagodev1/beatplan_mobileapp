/**
 * Review of c1b1721 (S1, S2; first written by the reviewer): answers that come late, around the refresh turn. The server
 * knows whose a batch is only by the token it comes with, so a batch never goes out in another person's session.
 */
import { KEYS, kv, secure } from '../core/storage';
import { sessionVault } from '../core/db/sessionVault';
import { inRefreshTurn, raiseSessionNumber } from '../core/api/refreshTurn';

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

type Sent = { path: string; auth: string | null; rt: string | undefined; who: string | undefined };
const sent: Sent[] = [];
let refreshAnswer: (rt: string) => Promise<unknown>;
const good = (n: string) => ({ success: true, data: { accessToken: `access-${n}`, refreshToken: `refresh-${n}` } });
(globalThis as { fetch: unknown }).fetch = async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
  const path = String(url).replace('http://localhost/api/v1', '').split('?')[0]!;
  const auth = init?.headers?.Authorization ?? null;
  const { refreshToken: rt, forUserId: who } = JSON.parse(init?.body ?? '{}') as { refreshToken?: string; forUserId?: string };
  sent.push({ path, auth, rt, who });
  const reply = (status: number, json: () => Promise<unknown>) => ({ ok: status < 400, status, headers: { get: () => null }, json });
  if (path === '/auth/refresh') return reply(200, () => refreshAnswer(rt!)); // headers at once, the body later
  if (auth === 'Bearer access-old' || auth === null) return reply(401, async () => ({ success: false, error: { code: 'TOKEN_EXPIRED', message: 'x', retryable: false } }));
  return reply(200, async () => ({ success: true, data: { received: 1, stored: 1, active: true, inactiveReason: null } }));
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { liveHeadlessDeps } = require('../core/tracking/headlessLive') as typeof import('../core/tracking/headlessLive');
const batch = { batchId: 'b-A', deviceTime: new Date().toISOString(), samples: [], meta: { provider: 'expo' } } as never;

beforeEach(async () => {
  sent.length = 0;
  mockSecure.clear();
  await secure.set(KEYS.accessToken, 'access-old');
  await secure.set(KEYS.refreshToken, 'refresh-old');
  await kv.setItem(KEYS.lastUserId, 'u-A');
  await kv.setItem(KEYS.orgCode, 'demo');
  await kv.setItem(KEYS.deviceId, 'd-1');
});

async function waitingUpload(whileWaiting: () => Promise<void>) {
  refreshAnswer = async (rt) => good(rt === 'refresh-B' ? 'B2' : 'A2');
  let free!: () => void;
  const held = inRefreshTurn(() => new Promise<void>((r) => { free = r; }));
  const d = liveHeadlessDeps()!;
  await d.signedInUser();
  const up = d.send(batch).then(() => 'sent', (e: { code: string }) => e.code);
  await new Promise((r) => setTimeout(r, 50));
  expect(sent.map((s) => s.path)).toEqual(['/mobile/tracking/batches']);
  await whileWaiting();
  free();
  await held;
  return up;
}

it('control: the same person, the upload goes on after its turn', async () => {
  expect(await waitingUpload(async () => undefined)).toBe('sent');
  expect(sent.map((s) => s.auth ?? s.rt)).toEqual(['Bearer access-old', 'refresh-old', 'Bearer access-A2']);
});

it.each([[['FOR_USER_ID'], 'u-A'], [['UNSENT_COUNTS'], undefined], [undefined, undefined]])('P11-C82: a server that lists %j gets the person %s with the points of a closed app', async (capabilities, who) => {
  const stored = jest.spyOn(sessionVault, 'getJSON').mockResolvedValue({ capabilities } as never);
  await secure.set(KEYS.accessToken, 'access-A2');
  const d = liveHeadlessDeps()!;
  await d.signedInUser();
  await d.send(batch);
  stored.mockRestore();
  expect(sent.map((s) => [s.path, s.who])).toEqual([['/mobile/tracking/batches', who]]);
});

it('another person signed in while the upload waited: the first person\'s points do not go with the new session', async () => {
  const outcome = await waitingUpload(async () => {
    raiseSessionNumber(); // what the app does at every sign-out and sign-in
    await secure.set(KEYS.accessToken, 'access-B');
    await secure.set(KEYS.refreshToken, 'refresh-B');
    await kv.setItem(KEYS.lastUserId, 'u-B');
  });
  expect(sent.filter((s) => s.path === '/mobile/tracking/batches').map((s) => s.auth)).toEqual(['Bearer access-old']);
  expect(sent.filter((s) => s.path === '/auth/refresh')).toEqual([]);
  expect(outcome).toBe('CONFLICT');
  expect(await secure.get(KEYS.refreshToken)).toBe('refresh-B');
});

it('the app\'s refresh answers after 25 s, the background has newer tokens: they stay', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { api } = require('../core/app') as typeof import('../core/app');
  let late!: (v: unknown) => void;
  let n = 0;
  refreshAnswer = () => (++n === 1 ? new Promise((r) => { late = r; }) : Promise.resolve(good('newer')));
  // the app has no access token in memory: give it one through a refused call
  const first = api.me().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  if (!sent.some((s) => s.path === '/auth/refresh')) throw new Error('setup: the app did not refresh: ' + JSON.stringify(sent));
  const d = liveHeadlessDeps()!;
  await d.signedInUser();
  await d.send(batch);
  expect(await secure.get(KEYS.refreshToken)).toBe('refresh-newer');
  late(good('late'));
  expect(await first).toBeUndefined();
  await new Promise((r) => setTimeout(r, 50));
  expect(await secure.get(KEYS.refreshToken)).toBe('refresh-newer');
});
