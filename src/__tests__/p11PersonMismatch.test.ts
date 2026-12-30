/**
 * P11-C82 (contract "Work names its person"; the server side is not merged yet, the mock follows the contract): pushes,
 * position batches and photos name the person they belong to. Refused because somebody else is signed in at the server:
 * everything waits as it was, with the same ids, and goes once its person is there.
 */
import { actions, api, engine, fileQueue, repos, setGpsStoreForTests, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { SqliteFileRefStore } from '../core/db/sqliteStores';
import { getDb } from '../core/db/database';
import { MemorySampleStore } from '../core/tracking/buffer';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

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

const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
const SOMEBODY = '11111111-1111-4111-8111-111111111111';
const mismatch = () => new ApiError('PERSON_MISMATCH', 'x', false, undefined, 409);
const me = () => useApp.getState().me!.user.id;
const waiting = async () => (await engine.listOperations()).filter((o) => o.status !== 'SYNCED');

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.attendanceCheckIn(LOC);
  useApp.setState({ online: true });
  await actions.syncNow(true);
}, 60_000);
beforeEach(() => useApp.setState({ online: false }));
afterEach(() => jest.restoreAllMocks());
afterAll(stopApp);

it('a push: refused whole, the changes wait with the same ids and no pause, then go', async () => {
  const visitId = await actions.createUnplannedVisit((await repos.customers.list())[0]!.id, null);
  const before = await waiting();
  expect(before).toHaveLength(1);
  useApp.setState({ online: true });
  const push = jest.spyOn(api, 'syncPush').mockRejectedValue(mismatch());
  await actions.syncNow(true);
  expect(push.mock.calls[0]![1]).toMatchObject({ forUserId: me() });
  expect(await waiting()).toMatchObject([{ operationId: before[0]!.operationId, status: 'QUEUED', attempts: before[0]!.attempts, nextAttemptAt: before[0]!.nextAttemptAt }]);
  push.mockRestore();
  await actions.syncNow();
  expect(await waiting()).toEqual([]);
  expect((await repos.visits.get(visitId))!.version).toBe(1);
});

it('a photo: waits as it was and is asked for under the same key; the next one is not even tried', async () => {
  const store = new SqliteFileRefStore(getDb);
  const file = (id: string) => ({ id, purpose: 'VISIT_PHOTO' as const, localUri: `file:///${id}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });
  const ids = ['22222222-2222-4222-8222-222222222221', '22222222-2222-4222-8222-222222222222'];
  for (const id of ids) await fileQueue.add(file(id));
  const presign = jest.spyOn(api, 'presignUpload').mockRejectedValueOnce(mismatch());
  await fileQueue.run();
  expect(presign).toHaveBeenCalledTimes(1);
  expect(presign.mock.calls[0]![0]).toMatchObject({ forUserId: me() });
  for (const id of ids) expect(await store.get(id)).toMatchObject({ status: 'PENDING_UPLOAD', attempts: 0, lastError: null, nextAttemptAt: 0 });
  await fileQueue.run();
  expect(presign.mock.calls[1]).toEqual(presign.mock.calls[0]);
  for (const id of ids) expect((await store.get(id))!.status).toBe('UPLOADED');
});

it('positions: the batch stays with its id and goes again; it is never taken for other content', async () => {
  const mem = new MemorySampleStore();
  setGpsStoreForTests(mem);
  await mem.append([{ t: new Date().toISOString(), ...LOC, acc: 10, speed: 0, heading: null, isMock: false, battery: 80, provider: 'mock' } as never]);
  useApp.setState({ online: true });
  const send = jest.spyOn(api, 'trackingBatch').mockRejectedValueOnce(mismatch());
  await actions.uploadGps(true);
  expect(send.mock.calls[0]![0]).toMatchObject({ forUserId: me() });
  expect(await mem.count()).toBe(1);
  await actions.uploadGps(true);
  expect(send.mock.calls[1]![0].batchId).toBe(send.mock.calls[0]![0].batchId);
  expect(await mem.count()).toBe(0);
});

it('a server that does not list FOR_USER_ID never gets the field: push, photo and positions as before', async () => {
  const boot = useApp.getState().bootstrap!;
  useApp.setState({ bootstrap: { ...boot, capabilities: boot.capabilities!.filter((c) => c !== 'FOR_USER_ID') } });
  const mem = new MemorySampleStore();
  setGpsStoreForTests(mem);
  try {
    await mem.append([{ t: new Date().toISOString(), ...LOC, acc: 10, speed: 0, heading: null, isMock: false, battery: 80, provider: 'mock' } as never]);
    await actions.createUnplannedVisit((await repos.customers.list())[0]!.id, null);
    await fileQueue.add({ id: '22222222-2222-4222-8222-222222222223', purpose: 'VISIT_PHOTO' as const, localUri: 'file:///c.jpg', mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });
    const [push, presign, send] = [jest.spyOn(api, 'syncPush'), jest.spyOn(api, 'presignUpload'), jest.spyOn(api, 'trackingBatch')];
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await fileQueue.run();
    await actions.uploadGps(true);
    for (const sent of [push.mock.calls[0]![1], presign.mock.calls[0]![0], send.mock.calls[0]![0]]) expect(sent).not.toHaveProperty('forUserId');
    expect(await waiting()).toEqual([]);
  } finally {
    useApp.setState({ bootstrap: boot });
  }
});

it('the mock refuses the work of somebody else before anything is stored, and takes it without a name as before', async () => {
  const op = { operationId: '33333333-3333-4333-8333-333333333333', entity: 'visit', entityId: 'x', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1, clientTime: new Date().toISOString() };
  const deviceTime = new Date().toISOString();
  await expect(api.syncPush([op] as never, { deviceTime, forUserId: SOMEBODY })).rejects.toMatchObject({ code: 'PERSON_MISMATCH', status: 409, retryable: false });
  await expect(api.presignUpload({ forUserId: SOMEBODY } as never, 'k')).rejects.toMatchObject({ code: 'PERSON_MISMATCH' });
  await expect(api.trackingBatch({ batchId: 'b', deviceTime, samples: [], forUserId: SOMEBODY })).rejects.toMatchObject({ code: 'PERSON_MISMATCH' });
  expect((await api.syncPush([op] as never, { deviceTime })).results[0]).toMatchObject({ status: 'REJECTED', error: { code: 'NOT_FOUND' } });
});
