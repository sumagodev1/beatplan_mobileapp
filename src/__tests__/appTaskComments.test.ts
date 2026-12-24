/**
 * PHASE10 §11.9.3 on the composition root with the mock server: a comment written offline is unsent work, goes with the
 * next sync, and is then in the server's thread.
 */
import { ApiError } from '../core/api/types';
import { actions, api, repos, useApp } from '../core/app';
import { COMMENT_QUEUE } from '../core/mine/commentQueue';
import { parsePlan } from '../core/plans';
import { commentsOf } from '../core/mine/reads';
import { stopApp } from '../testing/stopApp';

/** The kept server reads (session vault table) really persist here. */
const mockVault = new Map<string, string>();
const mockDb = {
  execAsync: jest.fn(async () => undefined),
  getFirstAsync: jest.fn(async (sql: string, p: string[] = []) => (sql.includes('session_vault') && mockVault.has(p[0]!) ? { value: mockVault.get(p[0]!) } : null)),
  getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(async (sql: string, p: string[] = []) => {
    if (sql.includes('INTO session_vault')) mockVault.set(p[0]!, p[1]!);
    if (sql.includes('FROM session_vault')) mockVault.delete(p[0]!);
    return { changes: 0, lastInsertRowId: 0 };
  }),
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
afterAll(stopApp);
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

it('round 6 (6): saved on the server, but only an unclear answer came back for a day: the thread says it is there — done', async () => {
  useApp.setState({ online: true });
  const real = api.taskComment.bind(api);
  // every try reaches the server (saved once under its key), every answer is lost
  const send = jest.spyOn(api, 'taskComment').mockImplementation(async (...a: Parameters<typeof api.taskComment>) => {
    await real(...a);
    throw new ApiError('INTERNAL_ERROR', 'x', false, { reason: 'RESULT_UNKNOWN' }, 503);
  });
  await actions.addTaskComment(TASK, 'Cheque collected');
  await actions.syncNow(true);
  expect(await actions.queuedComments(TASK)).toMatchObject([{ body: 'Cheque collected', state: 'WAITING' }]);
  const tries = send.mock.calls.length;
  const later = Date.now() + 24 * 3_600_000;
  jest.spyOn(Date, 'now').mockReturnValue(later);
  try {
    await actions.syncNow(true);
  } finally {
    (Date.now as jest.Mock).mockRestore();
  }
  expect(send).toHaveBeenCalledTimes(tries); // after the day: not posted again, not asked — found in the thread
  expect(await actions.queuedComments(TASK)).toMatchObject([{ body: 'Cheque collected', state: 'SENT' }]);
  expect((await actions.pendingWork()).ops).toBe(0);
  const thread = await actions.taskThread(TASK);
  expect(commentsOf(thread.cached!.data.history).filter((c) => c.body === 'Cheque collected')).toHaveLength(1);
  send.mockRestore();
});

it.each(['NOT_FOUND', 'FORBIDDEN', 'SCOPE_VIOLATION'] as const)('review 2 no. 10: %s removes the kept copy; other failures keep it', async (code) => {
  const ID = `lost-${code}`;
  const answer = { id: ID, title: 'Collect cheque', status: 'OPEN', history: [] };
  const read = jest.spyOn(api, 'taskThread').mockResolvedValue(answer as never);
  expect((await actions.taskThread(ID)).cached!.data.title).toBe('Collect cheque');
  read.mockRejectedValue(new ApiError('INTERNAL_ERROR', 'x', true));
  expect((await actions.taskThread(ID)).cached).toBeTruthy();
  read.mockRejectedValue(new ApiError(code, 'x', false));
  expect(await actions.taskThread(ID)).toMatchObject({ cached: null, error: { code } });
  // Gone from the phone, not only from this answer.
  useApp.setState({ online: false });
  expect((await actions.taskThread(ID)).cached).toBeNull();
  useApp.setState({ online: true });
  read.mockRestore();
});

describe('review 2 no. 21: the answer to a plan call', () => {
  const body = { date: '2099-01-06', items: [], submit: true };
  const record = { id: 'pl-9', kind: 'DAY', periodStart: '2099-01-06', periodEnd: '2099-01-06', status: 'SUBMITTED', statusCategory: 'OPEN', ownPlan: true, version: 1, items: [] };
  const answer = { plan: parsePlan(record)!, record };
  let write: jest.SpyInstance;
  beforeEach(() => {
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ session: 'signedIn', online: true, bootstrap: { ...boot, permissions: [...(boot.permissions ?? []), 'plan.own.create'] } });
    jest.spyOn(repos.plans, 'overlapping').mockResolvedValue([]);
    write = jest.spyOn(repos.applier, 'applyChanges').mockResolvedValue(undefined as never);
    write.mockClear();
  });

  it('is on the phone and back at the button without waiting for a sync', async () => {
    const sync = jest.spyOn(actions, 'syncNow').mockReturnValue(new Promise(() => undefined));
    jest.spyOn(api, 'createDayPlan').mockResolvedValue(answer);
    expect((await actions.createOwnDayPlan(body, 'k')).id).toBe('pl-9');
    expect(write).toHaveBeenCalledWith('plans', [expect.objectContaining({ id: 'pl-9', version: 1 })]);
    sync.mockRestore();
  });

  it('that comes after logout is not written into the next database', async () => {
    let arrive: (v: typeof answer) => void = () => undefined;
    jest.spyOn(api, 'createDayPlan').mockReturnValue(new Promise((r) => { arrive = r; }));
    const made = actions.createOwnDayPlan(body, 'k');
    await actions.logout();
    arrive(answer);
    await expect(made).rejects.toMatchObject({ code: 'STALE_SESSION' });
    expect(write.mock.calls.filter((c) => c[0] === 'plans')).toEqual([]);
  });
});
