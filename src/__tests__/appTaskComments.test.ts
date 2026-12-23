/**
 * PHASE10 §11.9.3 on the composition root with the mock server: a comment written offline is unsent work, goes with the
 * next sync, and is then in the server's thread.
 */
import { actions, repos, useApp } from '../core/app';
import { COMMENT_QUEUE } from '../core/mine/commentQueue';
import { commentsOf } from '../core/mine/reads';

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
const TASK = '00000000-0000-4000-9000-000000000001';

it('offline comment: kept, counted as unsent, sent once on reconnect', async () => {
  const rows = new Map<string, Record<string, unknown>>();
  jest.spyOn(repos.fieldRecords, 'list').mockImplementation(async (entity) => (entity === COMMENT_QUEUE ? [...rows].map(([id, record]) => ({ entity, id, dataset: entity, version: null, record, updatedAt: 0 })) : []));
  jest.spyOn(repos.fieldRecords, 'put').mockImplementation(async (r) => void rows.set(r.id, r.record));
  jest.spyOn(repos.fieldRecords, 'remove').mockImplementation(async (_e, id) => void rows.delete(id));
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.syncNow();

  useApp.setState({ online: false });
  await actions.addTaskComment(TASK, '  Shop closed, back at 4  ');
  expect(await actions.queuedComments(TASK)).toMatchObject([{ body: 'Shop closed, back at 4', state: 'WAITING' }]);
  expect((await actions.pendingWork()).ops).toBe(1);

  useApp.setState({ online: true });
  await actions.syncNow(true);
  expect((await actions.pendingWork()).ops).toBe(0);
  expect(await actions.queuedComments()).toEqual([]);
  expect(await actions.queuedComments(TASK)).toMatchObject([{ state: 'SENT' }]);
  const thread = await actions.taskThread(TASK);
  expect(commentsOf(thread.cached!.data.history).map((c) => c.body)).toEqual(['Shop closed, back at 4']);
  // The thread has it now: the copy on the phone goes.
  expect(await actions.queuedComments(TASK)).toEqual([]);
});
