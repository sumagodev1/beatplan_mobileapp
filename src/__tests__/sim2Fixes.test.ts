/**
 * Simulator run 2 (PHASE10_TEST_REPORT2.md) on the real migrations (node:sqlite stand-in), the real sync engine and the
 * mock server, which now follows the real server's rules where the run found Jest blind: a visit form's files belong
 * to the form submission (C1); a finished upload does not raise its record's version, a manager's correction does (C2, backend 9fc50cf).
 */
import { actions, api, engine, fileQueue, repos, useApp } from '../core/app';
import { getDb } from '../core/db/database';
import { SqliteFileRefStore, SqliteOutboxStore } from '../core/db/sqliteStores';
import { stopApp } from '../testing/stopApp';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MOCK_MANAGER_CORRECTION_KEY, MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';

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

describe('C2: check-out offline after a check-in with a selfie', () => {
  it('a manager correction is a real conflict: the card has values; keep mine keeps the original check-out time', async () => {
    const d = await getDb();
    await d.runAsync('DELETE FROM outbox', []);
    await d.runAsync('DELETE FROM attendance', []);
    // a fresh day on the mock server too (it refuses a second check-in on a date, as the server does — round 4 H1)
    await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
    useApp.setState({ online: true });
    const selfieId = uuid();
    await actions.attendanceCheckIn(here, { id: selfieId, purpose: 'ATTENDANCE_SELFIE', localUri: `file:///evidence/${selfieId}.jpg`, mime: 'image/jpeg', sizeBytes: 900, sha256: 'c'.repeat(64) });
    await actions.syncNow(true); // check-in pushed, pulled; the selfie uploads
    expect((await files()).find((f) => f.id === selfieId)?.status).toBe('UPLOADED');
    const local = (await repos.attendance.forDate((await actions.workingDay()).today, useApp.getState().bootstrap!.user.id))!;
    const dayId = local.id;
    // backend 9fc50cf: the finished selfie upload did not raise the day's version (a check-out queued before it is fine)
    const pulled = await api.syncPull('attendance', null);
    expect(pulled.changes.find((c) => c.id === dayId)?.version).toBe(local.version);
    await AsyncStorage.setItem(MOCK_MANAGER_CORRECTION_KEY, JSON.stringify([dayId])); // the manager corrects the day
    useApp.setState({ online: false });
    const t0 = Date.now();
    await actions.attendanceCheckOut(here);
    const out = (await engine.listOperations()).find((o) => o.entity === 'attendance' && o.op === 'UPDATE')!;
    useApp.setState({ online: true });
    await actions.syncNow(true);
    const conflict = (await engine.listOperations()).find((o) => o.operationId === out.operationId)!;
    expect(conflict.status).toBe('CONFLICT');

    // values on the card
    const { conflictValue } = jest.requireActual('../ui/syncGroups') as typeof import('../ui/syncGroups');
    const text = { when: (iso: string) => iso.slice(11, 19), mineAt: conflict.clientTime, t: (k: string, o?: Record<string, unknown>) => `${k}:${String(o?.time ?? '')}` };
    expect(conflictValue('attendance', conflict.payload, conflict.payload, () => '', text)).toBe(`sync.att.out:${conflict.clientTime.slice(11, 19)}`);
    expect(conflictValue('attendance', conflict.payload, conflict.serverRecord!, () => '', text)).toMatch(/^sync\.att\.in:\d\d:\d\d:\d\d · sync\.att\.notOut:$/);

    // next day: a check-in queued while the conflict waits must not overtake the check-out
    const later = jest.spyOn(Date, 'now').mockReturnValue(t0 + 95_000); // resolved 95 s later
    try {
      const mine = await actions.resolveConflict(out.operationId, 'KEEP_MINE');
      void mine;
      const again = (await engine.listOperations()).find((o) => o.entity === 'attendance' && o.op === 'UPDATE' && o.status !== 'SYNCED')!;
      expect(again.clientTime).toBe(conflict.clientTime);
      await actions.syncNow(true);
    } finally {
      later.mockRestore();
    }
    const day = (await repos.attendance.forDate((await actions.workingDay()).today, useApp.getState().bootstrap!.user.id))!;
    expect(day.checkOutAt).toBeTruthy();
    expect(Math.abs(Date.parse(day.checkOutAt!) - Date.parse(conflict.clientTime))).toBeLessThan(5_000);
  });

  it('keep mine: what waited on the conflicted change waits on the new one', async () => {
    const { SyncEngine } = jest.requireActual('../core/sync/syncEngine') as typeof import('../core/sync/syncEngine');
    const { MemoryOutboxStore } = jest.requireActual('../core/sync/memoryStores') as typeof import('../core/sync/memoryStores');
    void SyncEngine;
    const store = new MemoryOutboxStore();
    const base = { entity: 'attendance', op: 'UPDATE', action: null, payload: { checkOut: true }, baseVersion: 2, attempts: 1, nextAttemptAt: 0, createdAt: 1, updatedAt: 1, resolution: null, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null };
    await store.insert({ ...base, operationId: 'out', seq: 1, entityId: 'd1', dependsOn: null, status: 'CONFLICT', clientTime: '2026-12-22T16:45:38.000Z', serverRecord: { id: 'd1', version: 3 } } as never);
    await store.insert({ ...base, operationId: 'in', seq: 2, entityId: 'd2', op: 'CREATE', payload: {}, dependsOn: 'out', status: 'QUEUED', clientTime: '2026-12-23T03:00:00.000Z', serverRecord: null } as never);
    const eng = Object.create(engine) as typeof engine;
    (eng as unknown as { deps: unknown }).deps = { ...(engine as unknown as { deps: object }).deps, store };
    const next = await eng.resolveConflict('out', 'KEEP_MINE');
    expect(next!.clientTime).toBe('2026-12-22T16:45:38.000Z');
    expect((await store.get('in'))!.dependsOn).toBe(next!.operationId);
  });
});

describe('sim run 2 M3: an offline claim the server refuses for an extra field', () => {
  it('stays on the phone with the field message; saving again with the value goes through', async () => {
    const { demoClaimCustomFields } = jest.requireActual('../core/api/mockData') as typeof import('../core/api/mockData');
    const field = demoClaimCustomFields.schema.fields[0] as { required?: boolean };
    field.required = true;
    try {
      useApp.setState({ online: false });
      const draft = { title: 'Trip', periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [] };
      const id = await actions.saveExpenseDraft(null, draft);
      useApp.setState({ online: true });
      await actions.syncNow(true);
      const { sync } = await actions.fieldRecordWithSync('expense_claim', id);
      expect(sync).toMatchObject({ status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED' });
      expect(JSON.stringify(sync!.lastErrorDetails)).toContain('customData.tripPurpose');
      const { describeError } = jest.requireActual('../core/api/errorText') as typeof import('../core/api/errorText');
      const { ApiError } = jest.requireActual('../core/api/types') as typeof import('../core/api/types');
      expect(describeError(new ApiError('VALIDATION_FAILED', '', false, sync!.lastErrorDetails ?? undefined))).toEqual({ key: 'errors.customDataInvalid' });
      expect(await repos.fieldRecords.get('expense_claim', id)).toMatchObject({ record: { title: 'Trip' } }); // kept
      await actions.saveExpenseDraft(id, { ...draft, customData: { tripPurpose: 'Dealer meet' } });
      await actions.syncNow(true);
      const after = await actions.fieldRecordWithSync('expense_claim', id);
      expect(after.sync).toBeNull();
      expect(after.row?.record).toMatchObject({ customData: { tripPurpose: 'Dealer meet' } });
      expect((await engine.listOperations()).filter((o) => o.entityId === id && o.status === 'FAILED')).toEqual([]);
    } finally {
      delete field.required;
    }
  });
});

describe('code review 3 B1 / B2: a refused claim can always be corrected and submitted again', () => {
  const { demoClaimCustomFields } = jest.requireActual('../core/api/mockData') as typeof import('../core/api/mockData');
  const field = demoClaimCustomFields.schema.fields[0] as { required?: boolean };
  beforeEach(() => void (field.required = true));
  afterEach(() => void delete field.required);

  async function refusedWithSubmit() {
    useApp.setState({ online: false });
    const draft = { title: 'Trip', periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [{ id: uuid(), typeCode: 'MISC', date: '2026-12-01', amount: 120, receiptFileIds: [] }] };
    const id = await actions.saveExpenseDraft(null, draft);
    await actions.expenseAction(id, 'submit');
    useApp.setState({ online: true });
    await actions.syncNow(true);
    return { id, draft };
  }

  it('B2: a submit that waited on the refused CREATE is not pending; the person is told to submit again', async () => {
    const { id } = await refusedWithSubmit();
    const { sync } = await actions.fieldRecordWithSync('expense_claim', id);
    expect(sync).toMatchObject({ status: 'FAILED', waitingAction: null, refusedAction: 'submit' });
  });

  it('B1: a save the phone refuses (end before start) changes nothing; the corrected save is a CREATE and goes through', async () => {
    const { id, draft } = await refusedWithSubmit();
    const before = (await engine.unsyncedOpsFor(id)).map((o) => [o.operationId, o.status]);
    await expect(actions.saveExpenseDraft(id, { ...draft, periodFrom: '2026-12-05', periodTo: '2026-12-02' })).rejects.toMatchObject({ code: 'ORDER' });
    expect((await engine.unsyncedOpsFor(id)).map((o) => [o.operationId, o.status])).toEqual(before); // the refused CREATE is still there
    await actions.saveExpenseDraft(id, { ...draft, customData: { tripPurpose: 'Dealer meet' } });
    const queued = (await engine.unsyncedOpsFor(id)).filter((o) => o.status === 'QUEUED');
    expect(queued.map((o) => o.op)).toEqual(['CREATE']);
    await actions.syncNow(true);
    const after = await actions.fieldRecordWithSync('expense_claim', id);
    expect(after.sync).toBeNull();
    expect(after.row?.version).not.toBeNull();
    await actions.expenseAction(id, 'submit');
    await actions.syncNow(true);
    expect((await actions.fieldRecordWithSync('expense_claim', id)).sync).toBeNull();
  });

  it('B1: a claim an earlier build already damaged (UPDATE refused NOT_FOUND, CREATE closed) becomes a CREATE again', async () => {
    useApp.setState({ online: false });
    const draft = { title: 'Fuel', periodFrom: '2026-12-03', periodTo: '2026-12-03', items: [] };
    const id = await actions.saveExpenseDraft(null, draft);
    // what the earlier build left: the CREATE closed, an UPDATE the server answered NOT_FOUND
    const [create] = await engine.unsyncedOpsFor(id);
    await new SqliteOutboxStore(getDb).update(create!.operationId, { status: 'SYNCED', resolution: 'SUPERSEDED' });
    const upd = await engine.enqueue({ entity: 'expense_claim', entityId: id, op: 'UPDATE', payload: { ...draft, items: [] }, baseVersion: null });
    await new SqliteOutboxStore(getDb).update(upd.operationId, { status: 'FAILED', lastErrorCode: 'NOT_FOUND' });
    useApp.setState({ online: true });
    await actions.saveExpenseDraft(id, { ...draft, customData: { tripPurpose: 'Depot' } });
    expect((await engine.unsyncedOpsFor(id)).map((o) => `${o.op}:${o.status}`)).toEqual(['CREATE:QUEUED']);
    await actions.syncNow(true);
    expect((await actions.fieldRecordWithSync('expense_claim', id)).sync).toBeNull();
  });
});

describe('code review 3 B1, same pattern in custom records', () => {
  it('a record whose CREATE the server refused is corrected by saving it again (a fresh CREATE), never stuck behind the refusal', async () => {
    useApp.setState({ online: false });
    const id = await actions.createEntityRecord('asset', { name: 'Fridge', quantity: 1, purchaseValue: 900 }); // serial missing
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect((await actions.fieldRecordWithSync('entity_record', id)).sync).toMatchObject({ status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED' });
    expect(await actions.updateEntityRecord(id, { name: 'Fridge', quantity: 1, purchaseValue: 900, serial: 'SN-1' })).toBe(true);
    expect((await engine.unsyncedOpsFor(id)).map((o) => `${o.op}:${o.status}`)).toEqual(['CREATE:QUEUED']);
    await actions.syncNow(true);
    const after = await actions.fieldRecordWithSync('entity_record', id);
    expect(after.sync).toBeNull();
    // the role may not pull records (the synced copy is not kept): the server's answer to the CREATE has the values
    const sent = (await engine.listOperations()).find((o) => o.entityId === id && o.op === 'CREATE' && o.status === 'SYNCED' && !o.resolution);
    expect(sent).toBeTruthy();
    expect((await api.syncPush([{ operationId: sent!.operationId, entity: 'entity_record', entityId: id, op: 'CREATE', payload: sent!.payload, baseVersion: null, clientTime: sent!.clientTime }])).results[0]).toMatchObject({
      status: 'DUPLICATE_ALREADY_PROCESSED', serverRecord: { data: { serial: 'SN-1', name: 'Fridge' } },
    });
  });
});
