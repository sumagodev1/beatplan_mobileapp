/**
 * P11-C82 / P11-M142 (contract "Work names its person"; the mock follows it): pushes,
 * position batches and photos name the person they belong to. Refused because somebody else is signed in at the server:
 * everything waits as it was, with the same ids, does not go again by itself, and goes once its person is there or asks.
 */
import { waitFor } from '@testing-library/react-native';
import { actions, api, engine, fileQueue, repos, setGpsStoreForTests, useApp } from '../core/app';
import { sendNamed } from '../core/api/capabilities';
import { raiseSessionNumber } from '../core/api/refreshTurn';
import { ApiError } from '../core/api/types';
import { SqliteFileRefStore } from '../core/db/sqliteStores';
import { KEYS } from '../core/storage';
import { queueAs, queuedEntry, unqueue } from '../testing/queued';
import { getDb } from '../core/db/database';
import { GpsBuffer, MemorySampleStore } from '../core/tracking/buffer';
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
  // said on the Sync screen, and not tried again by itself
  expect(useApp.getState().otherPersonAtServer).toBe(true);
  await actions.syncNow();
  await actions.syncNow();
  expect(push).toHaveBeenCalledTimes(1);
  expect(await waiting()).toMatchObject([{ operationId: before[0]!.operationId, status: 'QUEUED', attempts: before[0]!.attempts, nextAttemptAt: before[0]!.nextAttemptAt }]);
  push.mockRestore();
  await actions.syncNow(true); // "Sync now"
  expect(useApp.getState().otherPersonAtServer).toBe(false);
  expect(await waiting()).toEqual([]);
  expect((await repos.visits.get(visitId))!.version).toBe(1);
});

it('a photo: waits as it was and is asked for under the same key; the next one is not even tried', async () => {
  const store = new SqliteFileRefStore(getDb);
  const file = (id: string) => ({ id, purpose: 'VISIT_PHOTO' as const, localUri: `file:///${id}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });
  const ids = ['22222222-2222-4222-8222-222222222221', '22222222-2222-4222-8222-222222222222'];
  for (const id of ids) await fileQueue.add(file(id));
  useApp.setState({ online: true });
  const presign = jest.spyOn(api, 'presignUpload').mockRejectedValueOnce(mismatch());
  await fileQueue.run();
  expect(presign).toHaveBeenCalledTimes(1);
  expect(presign.mock.calls[0]![0]).toMatchObject({ forUserId: me() });
  for (const id of ids) expect(await store.get(id)).toMatchObject({ status: 'PENDING_UPLOAD', attempts: 0, lastError: null, nextAttemptAt: 0 });
  await fileQueue.run();
  expect(presign).toHaveBeenCalledTimes(1); // not by itself
  await actions.syncNow(true);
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
  // no pause of the queue itself: only the refusal holds it, until the next sign-in or "Send now"
  const paused = await mem.getState();
  expect([paused.failures ?? 0, paused.retryAt ?? null, paused.lastError]).toEqual([0, null, 'PERSON_MISMATCH']);
  await actions.uploadGps();
  expect(send).toHaveBeenCalledTimes(1);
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

describe('answers given on the phone and comments (consent is evidence: never dropped, never under the other name)', () => {
  const CONSENT = { disclosureVersion: 'v1', policyHash: 'h' };
  const answers = [
    ['the tracking consent', KEYS.pendingTrackingConsent, 'trackingConsent', CONSENT, () => actions.flushTrackingConsent()],
    ['the location disclosure', KEYS.pendingLocationDisclosure, 'acceptLocationDisclosure', { accepted: true, textVersion: 'v1' }, () => actions.flushLocationDisclosure()],
    ['the no to route sharing', KEYS.pendingRouteNo, 'answerRouteSharing', { textVersion: 'v1', accepted: false, answeredAt: '2026-12-30T10:00:00.000Z' }, () => actions.refreshRouteSharing()],
    ['the profile confirmation', KEYS.pendingProfileConfirm, 'confirmProfile', { name: 'A', clientId: 'c-1' }, () => actions.flushProfileConfirm()],
  ] as const;
  const OK = { accepted: true, disclosureVersion: 'v1', policyHash: 'h', acceptedAt: '2026-12-30T10:00:00.000Z', textVersion: 'v1', deviceAcceptedAt: null, profileConfirmedAt: '2026-12-30T10:00:00.000Z', correctionRequest: null, available: true, at: null };
  afterEach(async () => { for (const [, key] of answers) await unqueue(key); });

  it.each(answers)('%s: refused → it stays as it was; goes for its own person with the same content and key', async (_n, key, method, body, flush) => {
    await queueAs(key, { ...body, idempotencyKey: 'k-1' });
    const before = await queuedEntry(key);
    const send = jest.spyOn(api as never, method as never) as unknown as jest.SpyInstance;
    send.mockRejectedValue(mismatch());
    useApp.setState({ online: true });
    await flush();
    await flush();
    expect(await queuedEntry(key)).toEqual(before);
    expect(send.mock.calls).toEqual([[{ ...body, forUserId: me() }, 'k-1']]); // never without the name, never again by itself
    send.mockClear();
    send.mockResolvedValue(OK);
    await actions.syncNow(true);
    await flush();
    expect(send.mock.calls[0]).toEqual([{ ...body, forUserId: me() }, 'k-1']);
    expect(await queuedEntry(key)).toBeNull();
  });

  it.each(answers)('%s: a server that does not list FOR_USER_ID never gets the field', async (_n, key, method, body, flush) => {
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ online: true, bootstrap: { ...boot, capabilities: boot.capabilities!.filter((c) => c !== 'FOR_USER_ID') } });
    try {
      await queueAs(key, { ...body, idempotencyKey: 'k-2' });
      const send = jest.spyOn(api as never, method as never) as unknown as jest.SpyInstance;
      send.mockResolvedValue(OK);
      await flush();
      expect(send.mock.calls[0]).toEqual([body, 'k-2']);
    } finally {
      useApp.setState({ bootstrap: boot });
    }
  });

  it('an answer given just now and refused: kept for its person instead of an error', async () => {
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.refreshTrackingConfig();
    jest.spyOn(api, 'trackingConsent').mockRejectedValue(mismatch());
    jest.spyOn(api, 'confirmProfile').mockRejectedValue(mismatch());
    expect(await actions.acceptTrackingConsent()).toBe('QUEUED');
    expect(await actions.confirmProfile({ name: 'A' })).toBe('QUEUED');
    for (const key of [KEYS.pendingTrackingConsent, KEYS.pendingProfileConfirm]) expect(await queuedEntry(key)).toMatchObject({ userId: me() });
    expect(await queuedEntry(KEYS.pendingTrackingConsent)).not.toHaveProperty('forUserId');
  });

  it('comments: all wait, none is shown as refused; then they go in order under their ids', async () => {
    const taskId = '00000000-0000-4000-9000-000000000001';
    await actions.addTaskComment(taskId, 'one');
    // nobody writes two comments within one millisecond (their order is their time)
    for (const t = Date.now(); Date.now() === t; ) await new Promise((r) => setTimeout(r, 1));
    await actions.addTaskComment(taskId, 'two');
    const before = await actions.queuedComments(taskId);
    expect(before.map((c) => c.state)).toEqual(['WAITING', 'WAITING']);
    const send = jest.spyOn(api, 'taskComment').mockRejectedValueOnce(mismatch());
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send).toHaveBeenCalledTimes(1); // the second one is not even tried
    expect(send.mock.calls[0]!.slice(0, 3)).toEqual([taskId, 'one', before[0]!.id]);
    expect(send.mock.calls[0]![4]).toBe(me());
    expect(await actions.queuedComments(taskId)).toEqual(before);
    await actions.syncNow(true);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls.slice(1).map((c) => c[2])).toEqual(before.map((c) => c.id));
  });

  it('the mock refuses them for somebody else', async () => {
    useApp.setState({ online: true });
    const taskId = '00000000-0000-4000-9000-000000000001';
    for (const p of [
      api.trackingConsent({ ...CONSENT, forUserId: SOMEBODY }, 'k'),
      api.acceptLocationDisclosure({ accepted: true, textVersion: 'v1', forUserId: SOMEBODY }, 'k'),
      api.answerRouteSharing({ textVersion: 'v1', accepted: false, forUserId: SOMEBODY }, 'k'),
      api.confirmProfile({ name: 'B', forUserId: SOMEBODY }, 'k'),
      api.taskComment(taskId, 'x', 'k', undefined, SOMEBODY),
    ]) await expect(p).rejects.toMatchObject({ code: 'PERSON_MISMATCH', status: 409, retryable: false });
  });
});

describe('the server was set back since the bootstrap was read', () => {
  /** An older server: the error names the field it does not know. */
  const unknownField = () => new ApiError('VALIDATION_FAILED', 'x', false, [{ path: '', message: 'Unrecognized key: "forUserId"' }], 400);
  const listed = () => useApp.setState((s) => ({ bootstrap: { ...s.bootstrap!, capabilities: ['FOR_USER_ID'] } }));
  const rereadDone = () => waitFor(() => expect(useApp.getState().bootstrap!.capabilities).toEqual([]));
  const older = <T extends (...a: never[]) => Promise<unknown>>(real: T, named: (...a: Parameters<T>) => boolean) =>
    ((...a: Parameters<T>) => (named(...a) ? Promise.reject(unknownField()) : real(...a))) as T;

  it('the refused field is left out, the work goes at once with the same ids and nothing counts as refused', async () => {
    const boot = useApp.getState().bootstrap!;
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const fileId = '22222222-2222-4222-8222-222222222224';
    const reread = jest.spyOn(api, 'bootstrap').mockResolvedValue({ ...boot, capabilities: [] });
    const [realPush, realPresign, realSend] = [api.syncPush.bind(api), api.presignUpload.bind(api), api.trackingBatch.bind(api)];
    const push = jest.spyOn(api, 'syncPush').mockImplementation(older(realPush, (_o, m) => !!m?.forUserId));
    const presign = jest.spyOn(api, 'presignUpload').mockImplementation(older(realPresign, (b) => !!b.forUserId));
    const send = jest.spyOn(api, 'trackingBatch').mockImplementation(older(realSend, (b) => !!b.forUserId));
    try {
      await mem.append([{ t: new Date().toISOString(), ...LOC, acc: 10, speed: 0, heading: null, isMock: false, battery: 80, provider: 'mock' } as never]);
      await actions.createUnplannedVisit((await repos.customers.list())[0]!.id, null);
      await fileQueue.add({ id: fileId, purpose: 'VISIT_PHOTO' as const, localUri: 'file:///d.jpg', mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });
      useApp.setState({ online: true });

      listed();
      await actions.syncNow(true);
      expect(push.mock.calls.slice(0, 2).map(([, m]) => m?.forUserId)).toEqual([me(), undefined]);
      expect(push.mock.calls[1]![0]).toEqual(push.mock.calls[0]![0]);
      expect(await waiting()).toEqual([]);
      expect(reread).toHaveBeenCalled();

      await rereadDone();
      listed();
      presign.mockClear();
      await new SqliteFileRefStore(getDb).update(fileId, { status: 'PENDING_UPLOAD', nextAttemptAt: 0 });
      await fileQueue.run();
      expect(presign.mock.calls.map(([b, k]) => [b.fileId, b.forUserId, k])).toEqual([[fileId, me(), presign.mock.calls[0]![1]], [fileId, undefined, presign.mock.calls[0]![1]]]);
      expect((await new SqliteFileRefStore(getDb).get(fileId))!.status).toBe('UPLOADED');

      await rereadDone();
      listed();
      await mem.append([{ t: new Date().toISOString(), ...LOC, acc: 10, speed: 0, heading: null, isMock: false, battery: 80, provider: 'mock' } as never]);
      send.mockClear();
      await actions.uploadGps(true);
      expect(send.mock.calls.map(([b]) => b.forUserId)).toEqual([me(), undefined]);
      expect(send.mock.calls[1]![0].batchId).toBe(send.mock.calls[0]![0].batchId);
      expect([await mem.count(), (await mem.getState()).droppedTotal]).toEqual([0, 0]);
      await rereadDone();
    } finally {
      useApp.setState({ bootstrap: boot });
    }
  });

  it('left out for all later work until the bootstrap is read again; a refusal of anything else is a refusal', async () => {
    const boot = { capabilities: ['FOR_USER_ID'] };
    const sent: (string | undefined)[] = [];
    const send = async (w: { forUserId?: string }) => { sent.push(w.forUserId); if (w.forUserId) throw unknownField(); return 'ok'; };
    const refused = jest.fn();
    expect([await sendNamed(boot, 'A', send, refused), await sendNamed(boot, 'A', send, refused)]).toEqual(['ok', 'ok']);
    expect(sent).toEqual(['A', undefined, undefined]);
    expect(refused).toHaveBeenCalledTimes(1);
    await sendNamed({ capabilities: ['FOR_USER_ID'] }, 'A', send);
    expect(sent.slice(3)).toEqual(['A', undefined]);
    const content = jest.fn().mockRejectedValue(new ApiError('VALIDATION_FAILED', 'x', false, [{ path: 'samples.0.lat', message: 'too big' }], 400));
    await expect(sendNamed({ capabilities: ['FOR_USER_ID'] }, 'A', content)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(content).toHaveBeenCalledTimes(1);
  });

  it('somebody else signed in before the second try: it does not go without the name', async () => {
    const send = jest.fn(async () => { raiseSessionNumber(); throw unknownField(); });
    await expect(sendNamed({ capabilities: ['FOR_USER_ID'] }, 'A', send)).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

it('positions: the pause of the background after such a refusal is the app\'s too, until the person asks (P11-M145)', async () => {
  const mem = new MemorySampleStore();
  setGpsStoreForTests(mem);
  await mem.setState({ ...(await mem.getState()), otherPersonUntil: Date.now() + 600_000 });
  useApp.setState({ online: true });
  await mem.append([{ t: new Date().toISOString(), ...LOC, acc: 10, speed: 0, heading: null, isMock: false, battery: 80, provider: 'mock' } as never]);
  const batch = jest.spyOn(api, 'trackingBatch');
  await actions.uploadGps();
  expect([batch.mock.calls.length, await mem.count()]).toEqual([0, 1]);
  await actions.uploadGps(true);
  expect([batch.mock.calls.length, await mem.count()]).toEqual([1, 0]);
  expect((await mem.getState()).otherPersonUntil).toBeNull();
});

it('positions: a pause that a broken connection began stays as it was', async () => {
  const mem = new MemorySampleStore();
  let now = Date.parse('2026-12-30T06:00:00.000Z');
  const buffer = new GpsBuffer(mem, { now: () => now, uuid: () => 'b-1' });
  await mem.append([{ t: new Date(now).toISOString(), ...LOC, acc: 10, speed: 0, heading: null, isMock: false, battery: 80, provider: 'mock' } as never]);
  await buffer.upload(async () => { throw new ApiError('NETWORK_ERROR', 'x', true); }, 'mock');
  const before = await mem.getState();
  expect(before.failures).toBe(1);
  now += 1_000;
  await buffer.upload(async () => { throw mismatch(); }, 'mock');
  expect(await mem.getState()).toEqual({ ...before, lastError: 'PERSON_MISMATCH' });
});

it('the mock refuses the work of somebody else before anything is stored, and takes it without a name as before', async () => {
  const op = { operationId: '33333333-3333-4333-8333-333333333333', entity: 'visit', entityId: 'x', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1, clientTime: new Date().toISOString() };
  const deviceTime = new Date().toISOString();
  useApp.setState({ online: true });
  await expect(api.syncPush([op] as never, { deviceTime, forUserId: SOMEBODY })).rejects.toMatchObject({ code: 'PERSON_MISMATCH', status: 409, retryable: false });
  await expect(api.presignUpload({ forUserId: SOMEBODY } as never, 'k')).rejects.toMatchObject({ code: 'PERSON_MISMATCH' });
  await expect(api.trackingBatch({ batchId: 'b', deviceTime, samples: [], forUserId: SOMEBODY })).rejects.toMatchObject({ code: 'PERSON_MISMATCH' });
  expect((await api.syncPush([op] as never, { deviceTime })).results[0]).toMatchObject({ status: 'REJECTED', error: { code: 'NOT_FOUND' } });
});
