/**
 * Backend 4fcf1a7 (PHASE10 §11.10.x): every visit record carries `customerName`, and a visits cursor issued before it
 * gets `resetRequired` once, so the phone wipes its visits and pulls them again. That one-time wipe must not lose
 * anything not yet on the server: an unsent visit completion and its photo, a saved form draft. Real migrations
 * (node:sqlite stand-in), the real sync engine and the mock server (which answers a cursor of the older shape the
 * same way).
 */
import { actions, api, engine, fileQueue, repos, useApp, visitFormDraftKey } from '../core/app';
import { getDb } from '../core/db/database';
import { SqliteFileRefStore } from '../core/db/sqliteStores';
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
jest.mock('../core/location', () => ({ ...jest.requireActual('../core/location'), locationPermission: jest.fn(async () => 'granted') }));
jest.setTimeout(30_000);

// eslint-disable-next-line @typescript-eslint/no-require-imports
const uuid = (): string => require('crypto').randomUUID();
const here = { lat: 18.52, lng: 73.85, accuracyM: 8, isMock: false };
const files = () => new SqliteFileRefStore(getDb).listAll();

beforeAll(async () => {
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
});
afterAll(stopApp);
afterEach(() => jest.restoreAllMocks());

async function visitsCursor(value?: string | null): Promise<string | null> {
  const d = await getDb();
  if (value !== undefined) await d.runAsync('INSERT OR REPLACE INTO sync_cursors (dataset, cursor) VALUES (?, ?)', ['visits', value]);
  return (await d.getFirstAsync<{ cursor: string | null }>('SELECT cursor FROM sync_cursors WHERE dataset = ?', ['visits']))?.cursor ?? null;
}

test('pulled visits carry the name of their customer, also when the customer is not on this phone', async () => {
  const today = (await actions.workingDay()).today;
  const me = useApp.getState().bootstrap!.user.id;
  const rows = await repos.visits.listForDate(today, { mine: me });
  expect(rows.length).toBeGreaterThan(0);
  const d = await getDb();
  for (const r of rows) {
    const stored = await d.getFirstAsync<{ data: string }>('SELECT data FROM visits WHERE id = ?', [r.id]);
    const customer = await repos.customers.get(r.customerId);
    expect(JSON.parse(stored!.data).customerName).toBe(customer!.name);
  }
  // the customer leaves the phone (out of scope / not yet pulled): the list still names it from the visit
  const v = rows[0]!;
  await d.runAsync('DELETE FROM customers WHERE id = ?', [v.customerId]);
  const again = (await repos.visits.listForDate(today, { mine: me })).find((x) => x.id === v.id)!;
  expect(again.customerName).toBe(v.customerName);
  expect(again.customerName).toBeTruthy();
  await visitsCursor(null);
  await actions.syncNow(true); // brings the customer back
});

test('the one-time reset of an older visits cursor loses no unsent visit work, photo or draft', async () => {
  useApp.setState({ online: true });
  if (!(await actions.workingDay()).day?.checkInAt) await actions.attendanceCheckIn(null);
  await actions.syncNow(true);
  const today = (await actions.workingDay()).today;
  const me = useApp.getState().bootstrap!.user.id;
  const wf = useApp.getState().bootstrap!.workflows.visit;
  const open = (await repos.visits.listForDate(today, { mine: me })).filter((v) => wf.states.find((s) => s.code === v.status)?.category === 'OPEN');
  expect(open.length).toBeGreaterThanOrEqual(2);
  const [worked, drafted] = open as [typeof open[0], typeof open[0]];

  // offline: the visit is checked in and completed with a form photo; another visit gets a saved form draft
  useApp.setState({ online: false });
  await actions.checkInVisit(worked.id, here);
  const fileId = uuid();
  const photo = { id: fileId, purpose: 'FORM_FILE' as const, localUri: `file:///evidence/${fileId}.jpg`, mime: 'image/jpeg', sizeBytes: 1000, sha256: 'c'.repeat(64), parentType: 'visit', parentId: worked.id };
  await actions.completeVisit(worked.id, 'ORDER', null, here, { form: { formKey: 'visit_order', formVersion: 1, values: { shelfPhoto: fileId, orderValue: 250 } } }, [], [photo]);
  const draftKey = visitFormDraftKey(drafted.id, 'visit_order');
  await actions.saveDraft(draftKey, { orderValue: 75 }, []);
  const opsBefore = (await engine.unsyncedOpsFor(worked.id)).map((o) => o.operationId).sort();
  expect(opsBefore.length).toBeGreaterThanOrEqual(2);
  const localStatus = (await repos.visits.get(worked.id))!.status;

  // the phone still holds a cursor from before 4fcf1a7; back online, but the server cannot take the changes yet
  await visitsCursor('legacy-before-4fcf1a7');
  useApp.setState({ online: true });
  const pull = jest.spyOn(api, 'syncPull');
  jest.spyOn(api, 'syncPush').mockImplementation(async (ops) => ({
    results: ops.map((o) => ({ operationId: o.operationId, status: 'RETRYABLE_FAILURE' as const, error: { code: 'SERVICE_UNAVAILABLE', message: 'try later' } })),
  }));
  await actions.syncNow(true);

  // the reset happened: the visits were pulled again from the start and the new cursor is of the current shape
  const visitPulls = pull.mock.calls.filter((c) => c[0] === 'visits');
  expect(visitPulls[0]?.[1]).toBe('legacy-before-4fcf1a7');
  expect(visitPulls.some((c) => c[1] == null)).toBe(true);
  expect(await visitsCursor()).toMatch(/^\d+$/);

  // nothing unsent was lost: the visit keeps its local state and its queued changes, the photo, the draft
  const kept = await repos.visits.get(worked.id);
  expect(kept).toMatchObject({ status: localStatus });
  expect(kept!.syncStatus).not.toBe('SYNCED');
  expect((await engine.unsyncedOpsFor(worked.id)).map((o) => o.operationId).sort()).toEqual(opsBefore);
  expect((await files()).find((f) => f.id === fileId)).toMatchObject({ ownerEntityId: worked.id });
  expect((await actions.loadDraft(draftKey))?.values).toEqual({ orderValue: 75 });
  // every other visit of the day is back, with its customer's name
  const after = await repos.visits.listForDate(today, { mine: me });
  expect(after.map((v) => v.id).sort()).toEqual(expect.arrayContaining(open.map((v) => v.id).sort()));
  expect(after.every((v) => !!v.customerName)).toBe(true);

  // and once the server takes them, the work arrives as it was
  jest.restoreAllMocks();
  await actions.syncNow(true);
  expect(await engine.unsyncedOpsFor(worked.id)).toEqual([]);
  await fileQueue.run({ force: true });
  expect((await files()).find((f) => f.id === fileId)?.status).toBe('UPLOADED');
  expect((await repos.visits.get(worked.id))!.status).toBe(localStatus);
  expect((await actions.loadDraft(draftKey))?.values).toEqual({ orderValue: 75 });
});
