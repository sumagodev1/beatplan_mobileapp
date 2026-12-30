/**
 * Emulator test of ce05f66: after a restart of the phone or an update of the app every position was lost until the app
 * was opened, because the background task was defined in a route file and those load only when something is drawn. Here
 * only the file package.json names is loaded, nothing is drawn, and a position goes the whole way: stored, then sent.
 */
import type { MemorySampleStore } from '../core/tracking/buffer';

const mockTasks = new Map<string, (e: unknown) => Promise<unknown>>();
const mockSeen: { tasksAtRouter: string[] | null; appLoaded: boolean } = { tasksAtRouter: null, appLoaded: false };
const mockSecure = new Map<string, string>();
// drawing is not part of this: the router only registers its root component
jest.mock('expo-router/entry', () => { mockSeen.tasksAtRouter = [...mockTasks.keys()]; return {}; });
jest.mock('../core/app', () => { mockSeen.appLoaded = true; throw new Error('the app store is not part of a start without a screen'); });
jest.mock('expo', () => ({ ...jest.requireActual('expo'), requireOptionalNativeModule: () => ({}) }));
jest.mock('expo-task-manager', () => ({
  isTaskDefined: (n: string) => mockTasks.has(n),
  defineTask: (n: string, run: (e: unknown) => Promise<unknown>) => void mockTasks.set(n, run),
}));
jest.mock('expo-battery', () => ({ getBatteryLevelAsync: async () => 0.7 }));
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void mockSecure.set(k, v),
  deleteItemAsync: async (k: string) => void mockSecure.delete(k),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: async () => ({ isConnected: true, isInternetReachable: true }), addEventListener: () => () => undefined }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'live', platform: 'android', appVersion: '1.0.0', buildNumber: 5 } }));
jest.mock('../core/db/database', () => ({ getDb: async () => Promise.reject(new Error('no database in this test')) }));

declare const __dirname: string;
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as { readdirSync(p: string, o: { recursive: true; encoding: 'utf8' }): string[]; readFileSync(p: string, e: 'utf8'): string };
const root = `${__dirname}/../..`;
const entry = (require('../../package.json') as { main: string }).main;

const NOW = Date.parse('2026-12-30T05:00:00.000Z');
const position = (ms: number) => ({ timestamp: ms, coords: { latitude: 19.99, longitude: 73.78, accuracy: 12, speed: 0, heading: 0 } });
let store: MemorySampleStore;
let answers = true;
let duringRefresh: () => void = () => undefined;
let sent: { path: string; auth: string | null; body: { samples?: unknown[] } }[];

beforeAll(async () => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  require(`${root}/${entry}`);
  const { KEYS, kv, secure } = require('../core/storage') as typeof import('../core/storage');
  const sink = require('../core/tracking/sink') as typeof import('../core/tracking/sink');
  const { MemorySampleStore: Store } = require('../core/tracking/buffer') as typeof import('../core/tracking/buffer');
  store = new Store();
  sink.configureTrackingSink({ store });
  await kv.setItem(KEYS.lastUserId, 'u-1');
  await kv.setItem(KEYS.orgCode, 'demo');
  await kv.setItem(KEYS.deviceId, 'd-1');
  await secure.set(KEYS.refreshToken, 'refresh-1');
  await secure.set(KEYS.accessToken, 'access-1');
  await sink.saveTrackingWindow({ active: true, until: NOW + 3_600_000, userId: 'u-1', openedAt: NOW - 60_000 });
  sent = [];
  globalThis.fetch = jest.fn(async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
    const path = String(url).replace('http://localhost/api/v1', '');
    const auth = init?.headers?.Authorization ?? null;
    const body = JSON.parse(init?.body ?? '{}') as { samples?: unknown[]; refreshToken?: string };
    sent.push({ path, auth, body });
    if (!answers) throw new TypeError('Network request failed');
    const answer = (status: number, json: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) });
    if (path === '/auth/refresh') duringRefresh();
    if (path === '/auth/refresh') return answer(200, { success: true, data: { accessToken: 'access-2', refreshToken: 'refresh-2' } });
    if (auth === 'Bearer access-1') return answer(401, { success: false, error: { code: 'TOKEN_EXPIRED', message: 'expired', retryable: false } });
    return answer(200, { success: true, data: { received: body.samples?.length, stored: body.samples?.length, active: true, inactiveReason: null } });
  }) as unknown as typeof fetch;
});
afterAll(() => jest.restoreAllMocks());

const TASK = (require('../core/tracking/taskName') as typeof import('../core/tracking/taskName')).BACKGROUND_LOCATION_TASK;

it('the entry file defines the location task before the router, without the app store or a screen', () => {
  expect(entry).not.toBe('expo-router/entry');
  expect(mockSeen.tasksAtRouter).toEqual([TASK]);
  expect(mockSeen.appLoaded).toBe(false);
});

it('a position is stored and sent with what the phone kept, also when the access token has expired', async () => {
  await mockTasks.get(TASK)!({ data: { locations: [position(NOW - 1000)] }, error: null });
  expect(sent.map((s) => [s.path, s.auth])).toEqual([
    ['/mobile/tracking/batches', 'Bearer access-1'], ['/auth/refresh', null], ['/mobile/tracking/batches', 'Bearer access-2'],
  ]);
  expect(sent[2]!.body.samples).toHaveLength(1);
  expect(await store.count()).toBe(0);
  expect([...mockSecure.values()]).toContain('refresh-2');
});

it('the server does not answer: the position stays on the phone', async () => {
  answers = false; // the HTTP client keeps the fetch it was made with, so the same one stops answering
  sent = [];
  const later = NOW + 20 * 60_000; // the next upload is due
  jest.spyOn(Date, 'now').mockReturnValue(later);
  await mockTasks.get(TASK)!({ data: { locations: [position(later - 500), position(later)] }, error: null });
  expect(sent.map((s) => s.path)).toContain('/mobile/tracking/batches');
  expect(await store.count()).toBe(2);
});

it('signed out while the background refresh is under way: no token is stored again, the positions stay', async () => {
  answers = true;
  sent = [];
  const kept = new Map(mockSecure);
  for (const [k, v] of kept) if (v === 'access-2') mockSecure.set(k, 'access-1');
  duringRefresh = () => mockSecure.clear();
  const later = NOW + 40 * 60_000;
  jest.spyOn(Date, 'now').mockReturnValue(later);
  await mockTasks.get(TASK)!({ data: { locations: [position(later)] }, error: null });
  expect(sent.map((s) => s.path)).toEqual(['/mobile/tracking/batches', '/auth/refresh']);
  expect([...mockSecure.values()]).toEqual([]);
  expect(await store.count()).toBe(3);
});

it('every background task is defined in the module the entry file loads', () => {
  const found = fs.readdirSync(`${root}/src`, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'))
    .filter((f) => /\b(defineTask|registerHeadlessTask|setBackgroundMessageHandler)\s*[(<]/.test(fs.readFileSync(`${root}/src/${f}`, 'utf8')));
  expect(found).toEqual(['core/tracking/task.ts']);
});
