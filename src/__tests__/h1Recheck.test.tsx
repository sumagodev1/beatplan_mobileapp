/**
 * Code review H1 re-check (PHASE10_CODE_REVIEW3 "H1 fix, re-check", P1–P6), on the real migrations (node:sqlite
 * stand-in), the real sync engine and outbox, the app's own GPS buffer and the mock server — no repository read is
 * stubbed, so a missing link between the parts fails here:
 *  P1 an old check-in stuck on another day never holds a later day's visits; a waiting visit says why (Sync card data);
 *  P2 a day's held points are released by the server's day brought by the attendance pull after a real approval, and
 *     by a rejection read from the corrections list — never by an approved correction alone;
 *  P4 a visit refused DAY_CHECKED_OUT, and visits refused before the organization turned the attendance rule off, go again;
 *  P5 a night-shift correction (22:00 → 06:00) is sent from the screen, accepted by the mock, with "next day" shown;
 *  P6 the holds are rebuilt only when the outbox or a day changed.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { actions, api, engine, repos, setGpsStoreForTests, todayStr, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { MOCK_DECIDE_CORRECTION_KEY, MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import { orgTimeZone, zonedInstant, zonedParts } from '../core/orgTime';
import type { OutboxOperation, PushRequestItem, PushResult } from '../core/sync/types';
import { MemorySampleStore } from '../core/tracking/buffer';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n from '../i18n';
import CorrectionNew from '../app/(app)/attendance/correction/new';
import SyncCentre from '../app/(app)/(tabs)/sync';
import { router } from 'expo-router';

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
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const ops = () => engine.listOperations();
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
const H = 3_600_000;
const zone = () => orgTimeZone(useApp.getState().bootstrap, useApp.getState().me);
const label = (o: Pick<OutboxOperation, 'entity' | 'op' | 'action'>) => `${o.entity} ${o.action ?? o.op}`;

/** The real mock behind a spy: `answer` may answer an op itself (null: the mock decides). `log` = answers, in order. */
function server(answer: (op: PushRequestItem) => PushResult | null = () => null) {
  const real = api.syncPush.bind(api);
  const log: string[] = [];
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
    const results: PushResult[] = [];
    for (const op of operations) {
      const r = answer(op) ?? (await real([op] as never, meta as never)).results[0]!;
      const reason = (r.error?.details as { reason?: string } | undefined)?.reason;
      log.push(`${label(op as never)}${op.entityId === 'old-day' ? '(old)' : ''} -> ${r.status}${r.error && r.status !== 'RETRYABLE_FAILURE' ? ` ${r.error.code}${reason ? `/${reason}` : ''}` : ''}`);
      results.push(r);
    }
    return { results };
  }) as never);
  return { log };
}
const reject = (op: PushRequestItem, code: string, reason: string): PushResult => ({ operationId: op.operationId, status: 'REJECTED', error: { code, message: reason, details: { reason, permanent: true, date: (op.payload as { date?: string }).date } } });
async function sync(force = true) {
  useApp.setState({ online: true });
  await actions.syncNow(force);
}
async function offlineVisit() {
  const customer = (await repos.customers.list())[0]!;
  const visitId = await actions.createUnplannedVisit(customer.id);
  const at = { ...LOC, lat: customer.lat ?? LOC.lat, lng: customer.lng ?? LOC.lng };
  await actions.checkInVisit(visitId, at);
  await actions.completeVisit(visitId, 'ORDER', 'done', at);
  return visitId;
}
const visitOps = async (visitId: string) => (await ops()).filter((o) => o.entityId === visitId).sort((a, b) => a.seq - b.seq);
const decide = (id: string, status: 'APPROVED' | 'REJECTED') => AsyncStorage.setItem(MOCK_DECIDE_CORRECTION_KEY, JSON.stringify([{ id, status }]));

let mem: MemorySampleStore;
beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
}, 60_000);
afterAll(stopApp);
beforeEach(async () => {
  useApp.setState({ online: false });
  const d = await getDb();
  await d.runAsync('DELETE FROM outbox', []);
  await d.runAsync('DELETE FROM attendance', []);
  await d.runAsync("DELETE FROM field_records WHERE entity = 'attendance_correction'", []);
  await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
  mem = new MemorySampleStore();
  setGpsStoreForTests(mem);
});
afterEach(() => {
  jest.restoreAllMocks();
  setGpsStoreForTests(null);
});

describe('P1: an old check-in stuck on another day never holds a later day\'s visits', () => {
  it('yesterday\'s check-in keeps failing; today\'s is accepted — today\'s visit is sent and completed; the waiting visit said why', async () => {
    const y = new Date(Date.now() - 24 * H).toISOString();
    await engine.enqueue({ entity: 'attendance', entityId: 'old-day', op: 'CREATE', payload: { id: 'old-day', date: new Date(Date.parse(y)).toISOString().slice(0, 10), checkInAt: y }, baseVersion: null, clientTime: y });
    await actions.attendanceCheckIn(LOC);
    const visitId = await offlineVisit();
    // offline: the visit's check-in waits for today's check-in (not yesterday's) — the Sync card says so, with the date
    const [, ci] = await visitOps(visitId);
    const waits = await actions.checkInWaits(await ops());
    expect(waits[ci!.operationId]).toEqual({ date: todayStr() });
    const { log } = server((op) => (op.entityId === 'old-day' ? { operationId: op.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } } : null));
    await sync();
    await sync();
    expect(log).toContain('visit check_in -> ACCEPTED');
    expect(log).toContain('visit complete -> ACCEPTED');
    expect((await visitOps(visitId)).every((o) => o.status === 'SYNCED')).toBe(true);
    expect((await ops()).find((o) => o.entityId === 'old-day')!.status).not.toBe('SYNCED');
    expect(await actions.checkInWaits(await ops())).toEqual({});
  });
});

describe('P2: the points of a day refused for good wait for its correction — released by the server\'s day or a rejection', () => {
  /** A check-in refused DAY_CLOSED (a correction can fix it), points recorded after it, a correction with its time sent. */
  async function heldDay() {
    await actions.attendanceCheckIn(LOC);
    const create = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
    const at = String(create.payload.checkInAt);
    await mem.append([1, 2, 3].map((m) => ({ t: new Date(Date.parse(at) + m * 1000).toISOString(), lat: 19.99, lng: 73.78, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as const })));
    server((op) => (op.entity === 'attendance' && op.op === 'CREATE' ? reject(op, 'INVALID_TRANSITION', 'DAY_CLOSED') : null));
    await sync();
    expect((await mem.getState()).holds).toMatchObject([{ from: at, reason: 'CORRECTION' }]);
    const corr = await actions.requestCorrection({ date: String(create.payload.date), kind: 'MISSED_CHECK_IN', requestedCheckInAt: at, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    const sentCorr = (await ops()).find((o) => o.entityId === corr)!;
    expect([sentCorr.status, sentCorr.lastErrorCode, JSON.stringify(sentCorr.lastErrorDetails)]).toEqual(['SYNCED', null, 'null']);
    expect((await mem.getState()).holds).toMatchObject([{ reason: 'CORRECTION' }]);
    expect(mem.rows.filter((r) => r.sentAt == null)).toHaveLength(3);
    return { corr, date: String(create.payload.date) };
  }

  it('approved: the attendance pull brings the day with its check-in, the hold ends and the points go (no screen opened)', async () => {
    const { corr, date } = await heldDay();
    const batches = jest.spyOn(api, 'trackingBatch');
    await decide(corr, 'APPROVED');
    await sync();
    const day = (await (await getDb()).getAllAsync<{ id: string; check_in_at: string | null }>('SELECT id, check_in_at FROM attendance WHERE date = ? AND version IS NOT NULL', [date]));
    expect(day.some((d) => d.check_in_at)).toBe(true);
    expect((await mem.getState()).holds).toEqual([]);
    await actions.uploadGps(true);
    expect(batches).toHaveBeenCalled();
    expect(mem.rows.filter((r) => r.sentAt == null)).toHaveLength(0);
  });

  it('rejected: the decision is read with the sync; the points stay held while a new request is allowed (H5 R1) — removing the check-in ends the hold', async () => {
    const { corr } = await heldDay();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now + 31 * 60_000); // the list is read at most every 30 minutes
    await decide(corr, 'REJECTED');
    await sync();
    expect((await repos.fieldRecords.get('attendance_correction', corr))?.record.status).toBe('REJECTED');
    expect((await mem.getState()).holds).toMatchObject([{ reason: 'CORRECTION' }]);
    expect(mem.rows.filter((r) => r.sentAt == null)).toHaveLength(3);
    const create = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
    expect(await actions.discardUnsendableOp(create.operationId)).not.toBeNull();
    await sync();
    expect((await mem.getState()).holds).toEqual([]);
  });

  it('an approved correction WITHOUT times (a day marked present) does not release the points', async () => {
    const { corr } = await heldDay();
    await repos.fieldRecords.put({ entity: 'attendance_correction', id: 'mark', dataset: 'corrections', version: 2, record: { id: 'mark', date: todayStr(), kind: 'MARK_PRESENT', status: 'APPROVED', requested: {} } });
    await sync();
    expect((await mem.getState()).holds).toMatchObject([{ reason: 'CORRECTION' }]);
    expect(corr).toBeTruthy();
  });
});

describe('P4: visits refused DAY_CHECKED_OUT, or before the attendance rule was turned off, go again', () => {
  it('DAY_CHECKED_OUT: the completion is held (never refused INVALID_TRANSITION) and both go once the day covers the visit', async () => {
    await actions.attendanceCheckIn(LOC);
    const visitId = await offlineVisit();
    let once = true;
    const { log } = server((op) => (op.action === 'check_in' && once ? ((once = false), reject(op, 'FORBIDDEN', 'DAY_CHECKED_OUT')) : null));
    await sync();
    await sync();
    expect(log.filter((l) => l.startsWith('visit'))).toEqual(['visit CREATE -> ACCEPTED', 'visit check_in -> REJECTED FORBIDDEN/DAY_CHECKED_OUT', 'visit check_in -> ACCEPTED', 'visit complete -> ACCEPTED']);
    expect((await visitOps(visitId)).every((o) => o.status === 'SYNCED')).toBe(true);
  });

  it('refused ATTENDANCE_REQUIRED, then the organization turns the rule off: the visit goes again (once) and is accepted', async () => {
    await actions.attendanceCheckIn(LOC);
    const visitId = await offlineVisit();
    // the day's check-in is refused for good (the server has no day): the visit's check-in is refused ATTENDANCE_REQUIRED
    const { log } = server((op) => (op.entity === 'attendance' && op.op === 'CREATE' ? reject(op, 'INVALID_TRANSITION', 'DAY_CLOSED') : null));
    await sync();
    expect(log).toContain('visit check_in -> REJECTED FORBIDDEN/ATTENDANCE_REQUIRED');
    const boot = useApp.getState().bootstrap!;
    const visitPolicy = demoBootstrap.policy.visit as Record<string, unknown>;
    const was = visitPolicy.requireAttendance;
    visitPolicy.requireAttendance = false; // the mock server's policy
    useApp.setState({ bootstrap: { ...boot, policy: { ...boot.policy, visit: { ...(boot.policy?.visit ?? {}), requireAttendance: false } } } as never });
    try {
      await sync();
      await sync();
      expect(log.filter((l) => l.startsWith('visit check_in'))).toEqual(['visit check_in -> REJECTED FORBIDDEN/ATTENDANCE_REQUIRED', 'visit check_in -> ACCEPTED']);
      expect((await visitOps(visitId)).every((o) => o.status === 'SYNCED')).toBe(true);
    } finally {
      visitPolicy.requireAttendance = was;
      useApp.setState({ bootstrap: boot });
    }
  });
});

describe('P5: a night-shift correction (22:00 → 06:00) from the screen to the mock', () => {
  afterEach(() => act(async () => void (await i18n.changeLanguage('en'))));
  it.each(['en', 'hi', 'mr'])('%s: "next day" beside the check-out; sent with the check-out on the next morning; accepted', async (lang) => {
    await act(async () => void (await i18n.changeLanguage(lang)));
    const date = new Date(Date.now() - 3 * 24 * H).toISOString().slice(0, 10);
    useLocalSearchParams.mockReturnValue({ date, kind: 'WRONG_TIME', in: '22:00', out: '06:00' });
    const view = render(<CorrectionNew />);
    expect(await screen.findByTestId('correction-out-note')).toHaveTextContent(i18n.t('correction.nextDay'));
    fireEvent.press(await screen.findByTestId('correction-reason-FORGOT_CHECK_OUT'));
    fireEvent.changeText(screen.getByTestId('correction-remark'), 'Night shift');
    const sent = jest.spyOn(actions, 'requestCorrection');
    await act(async () => fireEvent.press(screen.getByTestId('correction-submit')));
    expect(sent).toHaveBeenCalled();
    const input = sent.mock.calls[0]![0];
    const next = new Date(Date.parse(`${date}T00:00:00Z`) + 24 * H).toISOString().slice(0, 10);
    expect(input).toMatchObject({ date, kind: 'WRONG_TIME', requestedCheckInAt: zonedInstant(date, '22:00', zone()), requestedCheckOutAt: zonedInstant(next, '06:00', zone()) });
    view.unmount();
    const { log } = server();
    await sync();
    expect(log).toContain('attendance_correction CREATE -> ACCEPTED');
  });
  it('the mock refuses a check-out before the check-in (as the server does)', async () => {
    const date = new Date(Date.now() - 3 * 24 * H).toISOString().slice(0, 10);
    await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: zonedInstant(date, '22:00', zone()), requestedCheckOutAt: zonedInstant(date, '06:00', zone()), reasonCode: 'FORGOT_CHECK_IN' });
    const { log } = server();
    await sync();
    expect(log).toContain('attendance_correction CREATE -> REJECTED VALIDATION_FAILED');
  });
});

describe('#5 on the real store: a day marked present by a correction — the Sync card offers a correction with the phone\'s times', () => {
  it('check-in and check-out made offline; the manager marked the day present (no times): refused MARKED_BY_CORRECTION, request filled in', async () => {
    const date = todayStr();
    const real = api.syncPush.bind(api);
    // the manager's own correction for the day: marked present, no times (as attendance-corrections.service applies it)
    const mark = 'mark-' + Date.now();
    useApp.setState({ online: true });
    await real([{ operationId: `op-${mark}`, entity: 'attendance_correction', entityId: mark, op: 'CREATE', payload: { date, kind: 'MARK_PRESENT', reasonCode: 'OTHER' }, baseVersion: null, clientTime: new Date().toISOString() }] as never, { deviceTime: new Date().toISOString() } as never);
    useApp.setState({ online: false });
    await decide(mark, 'APPROVED');
    await actions.attendanceCheckIn(LOC);
    await actions.attendanceCheckOut(LOC);
    const day = (await repos.attendance.forDate(date, useApp.getState().bootstrap!.user.id))!;
    const { log } = server();
    await sync();
    expect(log[0]).toBe('attendance CREATE -> REJECTED DUPLICATE/MARKED_BY_CORRECTION');
    const view = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    expect(await screen.findByTestId('op-check-in-marked-by-correction')).toBeTruthy();
    // the check-in's card: no Remove (the only copy of the times), no Retry
    const card = screen.getAllByTestId('op-FAILED').find((c) => within(c).queryByTestId('op-check-in-marked-by-correction'))!;
    expect(within(card).queryByTestId('discard-op')).toBeNull();
    expect(within(card).queryByTestId('retry-op')).toBeNull();
    fireEvent.press(await within(card).findByTestId('op-request-correction'));
    const clock = (iso: string) => zonedParts(iso, zone())!.time;
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/attendance/correction/new', params: { date, kind: 'WRONG_TIME', in: clock(day.checkInAt!), inAt: day.checkInAt!, out: clock(day.checkOutAt!), outAt: day.checkOutAt! } });
    await waitFor(() => expect(screen.getByTestId('op-check-in-marked-by-correction')).toBeTruthy());
    view.unmount();
  });
});

describe('P6: the holds are rebuilt only when the outbox or a day changed', () => {
  it('many deliveries without a change read the outbox once; a new check-in is seen at once', async () => {
    useApp.setState({ online: true });
    await actions.uploadGps(true);
    const list = jest.spyOn(engine, 'listOperations');
    for (let i = 0; i < 5; i++) await actions.uploadGps(true);
    expect(list).not.toHaveBeenCalled();
    useApp.setState({ online: false });
    await actions.attendanceCheckIn(LOC);
    useApp.setState({ online: true });
    jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[]) => ({ results: operations.map((o) => ({ operationId: o.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } })) })) as never);
    await actions.uploadGps(true);
    expect(list).toHaveBeenCalled();
    expect((await mem.getState()).holds).toMatchObject([{ reason: 'CHECK_IN' }]);
  });
});
