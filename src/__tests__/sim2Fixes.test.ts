/**
 * Simulator run 2 (PHASE10_TEST_REPORT2.md) on the real migrations (node:sqlite stand-in), the real sync engine and the
 * mock server, which now follows the real server's rules where the run found Jest blind: a visit form's files belong
 * to the form submission (C1); a finished upload raises its record's version (C2).
 */
import { actions, api, engine, fileQueue, repos, useApp } from '../core/app';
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

/** A visit of mine in progress on the server. */
async function visitInProgress() {
  useApp.setState({ online: true });
  if (!(await actions.workingDay()).day?.checkInAt) await actions.attendanceCheckIn(null);
  await actions.syncNow(true);
  const today = (await actions.workingDay()).today;
  const me = useApp.getState().bootstrap!.user.id;
  const wf = useApp.getState().bootstrap!.workflows.visit;
  const open = (await repos.visits.listForDate(today, { mine: me })).find((v) => wf.states.find((s) => s.code === v.status)?.category === 'OPEN');
  expect(open).toBeTruthy();
  await actions.checkInVisit(open!.id, here);
  await actions.syncNow(true);
  return open!.id;
}

describe('C1: the files of a visit purpose form', () => {
  it('upload without the visit as parent and end READY under the form submission', async () => {
    const visitId = await visitInProgress();
    const fileId = uuid();
    const photo = { id: fileId, purpose: 'FORM_FILE' as const, localUri: `file:///evidence/${fileId}.jpg`, mime: 'image/jpeg', sizeBytes: 1000, sha256: 'a'.repeat(64), parentType: 'visit', parentId: visitId };
    useApp.setState({ online: false });
    await actions.completeVisit(visitId, 'ORDER', null, here, { form: { formKey: 'visit_order', formVersion: 1, values: { shelfPhoto: fileId, orderValue: 100 } } }, [], [photo]);
    expect((await files()).find((f) => f.id === fileId)).toMatchObject({ parentType: null, parentId: null, ownerEntityId: visitId });
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await fileQueue.run({ force: true });
    expect((await files()).find((f) => f.id === fileId)?.status).toBe('UPLOADED');
    expect(await api.getFile(fileId)).toMatchObject({ status: 'READY', parent: { type: 'form_submission' } });
  });

  it('a file an older build sent with the visit as parent (refused MISMATCH) is released and uploads after the update', async () => {
    const visitId = await visitInProgress();
    const fileId = uuid();
    useApp.setState({ online: false });
    await actions.completeVisit(visitId, 'ORDER', null, here, { form: { formKey: 'visit_order', formVersion: 1, values: { shelfPhoto: fileId } } }, [], []);
    // as the old build stored it, after the server refused it
    await new SqliteFileRefStore(getDb).insert({
      id: fileId, purpose: 'FORM_FILE', parentType: 'visit', parentId: visitId, ownerEntityId: visitId, localUri: `file:///evidence/${fileId}.jpg`, mime: 'image/jpeg',
      sizeBytes: 1000, sha256: 'b'.repeat(64), fileName: null, capturedAt: null, lat: null, lng: null, status: 'FAILED', attempts: 1, lastError: 'VALIDATION_FAILED', nextAttemptAt: 0,
      serverStatus: null, createdAt: 1, updatedAt: 1,
    });
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await fileQueue.run({ force: true });
    expect((await files()).find((f) => f.id === fileId)?.status).toBe('UPLOADED');
    void engine;
  });
});

describe('C1: a refused file never asks for a retake that is impossible', () => {
  it('the refusal texts do not tell the person to take it again', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const reasons = (lng: string) => require(`../i18n/locales/${lng}.json`).files.reason as Record<string, string>;
    expect(reasons('en').VALIDATION_FAILED).not.toMatch(/take it again/i);
    expect(reasons('en').REJECTED).not.toMatch(/take it again/i);
    expect(reasons('hi').VALIDATION_FAILED).not.toMatch(/फिर से लें/);
    expect(reasons('mr').VALIDATION_FAILED).not.toMatch(/पुन्हा घ्या/);
  });
});
