/**
 * Simulator round 6 (PHASE10_TEST_REPORT2 Part 6), on the real migrations (node:sqlite stand-in), the real engine and
 * outbox, the app's GPS buffer and the mock with the server's rules:
 *  R1 a rejected correction no longer releases the day's held points while a new request is allowed; the second,
 *     approved request brings the day and the points go; the end of the correction window ends the hold;
 *  R2 a change that only waits for the day's correction (visit steps and what follows them) says so, in en / hi / mr,
 *     with no Remove; a change of the day itself (a break) says it is kept until the decision, no Remove;
 *  L1 the correction sends the phone's exact times (seconds) when the person keeps those minutes;
 *  L2 a rejection shows on the Sync card when it opens (the list is read again), and a new request is offered;
 *  L3 the first offline claim carries the organization's currency;
 *  L5 / L7 large text: the call-to-action title gets room; a long status wraps at its size;
 *  L6 after the approval the day's old check-in and check-out say so and can be removed (and go);
 *  S  a work window start is never later than the phone's now.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { actions, api, engine, repos, setGpsStoreForTests, todayStr, useApp } from '../core/app';
import { MOCK_DECIDE_CORRECTION_KEY, MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import * as authz from '../core/authz';
import { getDb } from '../core/db/database';
import { sessionVault } from '../core/db/sessionVault';
import { orgTimeZone, zonedParts } from '../core/orgTime';
import type { OutboxOperation, PushRequestItem, PushResult } from '../core/sync/types';
import { MemorySampleStore } from '../core/tracking/buffer';
import { correctionAllowed, trackingHolds } from '../core/tracking/holds';
import { decideWindowStart } from '../core/tracking/sink';
import { CtaBar, FeatureChip } from '../ui/components';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n, { formatDate } from '../i18n';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import CorrectionNew from '../app/(app)/attendance/correction/new';
import SyncCentre from '../app/(app)/(tabs)/sync';
import AttendanceHistory from '../app/(app)/attendance/history';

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
const DAY_MS = 86_400_000;
const zone = () => orgTimeZone(useApp.getState().bootstrap, useApp.getState().me);
const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);
/** The style a node got from its parents' props (the Button's own Pressable style). */
function StyleSheetFlatten(node: { props: { style?: unknown }; parent?: unknown }): unknown {
  let n: { props: { style?: unknown }; parent?: unknown } | null = node;
  for (let i = 0; n && i < 4; i++, n = (n.parent as typeof n) ?? null) if (n.props.style && typeof n.props.style !== 'function') return n.props.style;
  return {};
}

function server(answer: (op: PushRequestItem) => PushResult | null = () => null) {
  if (jest.isMockFunction(api.syncPush)) (api.syncPush as unknown as jest.SpyInstance).mockRestore();
  const real = api.syncPush.bind(api);
  const log: string[] = [];
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
    const results: PushResult[] = [];
    for (const op of operations) {
      const r = answer(op) ?? (await real([op] as never, meta as never)).results[0]!;
      const reason = (r.error?.details as { reason?: string } | undefined)?.reason;
      log.push(`${op.entity} ${op.action ?? op.op} -> ${r.status}${r.error && r.status !== 'RETRYABLE_FAILURE' ? ` ${r.error.code}${reason ? `/${reason}` : ''}` : ''}`);
      results.push(r);
    }
    return { results };
  }) as never);
  return { log };
}
const reject = (op: PushRequestItem, code: string, reason: string): PushResult => ({ operationId: op.operationId, status: 'REJECTED', error: { code, message: reason, details: { reason, permanent: true, date: (op.payload as { date?: string }).date } } });
async function sync() {
  useApp.setState({ online: true });
  await actions.syncNow(true);
}
const decide = (id: string, status: 'APPROVED' | 'REJECTED') => AsyncStorage.setItem(MOCK_DECIDE_CORRECTION_KEY, JSON.stringify([{ id, status }]));
/** Points recorded after `at` (seconds later), as the OS delivers them. */
const points = (at: string, secs: number[]) =>
  secs.map((s) => ({ t: new Date(Date.parse(at) + s * 1000).toISOString(), lat: 19.99, lng: 73.78, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as const }));

/** The manager marked today present without times (attendance-corrections.service), as the server has it. */
async function markedToday() {
  const date = todayStr();
  const real = api.syncPush.bind(api);
  const mark = 'mark-' + Date.now();
  useApp.setState({ online: true });
  await real([{ operationId: `op-${mark}`, entity: 'attendance_correction', entityId: mark, op: 'CREATE', payload: { date, kind: 'MARK_PRESENT', reasonCode: 'OTHER' }, baseVersion: null, clientTime: new Date().toISOString() }] as never, { deviceTime: new Date().toISOString() } as never);
  useApp.setState({ online: false });
  await decide(mark, 'APPROVED');
  return date;
}
async function offlineVisit() {
  const customer = (await repos.customers.list())[0]!;
  const visitId = await actions.createUnplannedVisit(customer.id);
  const at = { ...LOC, lat: customer.lat ?? LOC.lat, lng: customer.lng ?? LOC.lng };
  await actions.checkInVisit(visitId, at);
  await actions.completeVisit(visitId, 'ORDER', 'done', at);
  return visitId;
}
/** The attendance check-in moved back (on the phone and in its op), so later steps fall inside the corrected day. */
async function checkInEarlier(minutes: number) {
  const ci = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
  const start = Date.parse(`${todayStr()}T00:00:00Z`) - 5.5 * 3_600_000; // the organization's midnight (IST)
  const at = new Date(Math.max(Date.now() - minutes * 60_000, start + 1000)).toISOString();
  const d = await getDb();
  await d.runAsync('UPDATE attendance SET check_in_at = ? WHERE id = ?', [at, ci.entityId]);
  await d.runAsync('UPDATE outbox SET payload = json_set(payload, \'$.checkInAt\', ?), client_time = ? WHERE operation_id = ?', [at, at, ci.operationId]);
  return at;
}
async function issuesTab() {
  const view = render(<SyncCentre />);
  await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
  return view;
}
const cardWith = (id: string) => screen.getAllByTestId('op-FAILED').filter((c) => within(c).queryByTestId(id));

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
afterEach(async () => {
  jest.restoreAllMocks();
  setGpsStoreForTests(null);
  await act(async () => void (await i18n.changeLanguage('en')));
});

describe('R1: a rejected correction keeps the day\'s points while a new request is allowed', () => {
  it('the rule: held after a rejection while the window is open; released when it closed, or by the server\'s day', () => {
    const IN = '2026-12-24T03:30:00.000Z';
    const op = { operationId: 'o', seq: 1, entity: 'attendance', entityId: 'd', op: 'CREATE', status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'MARKED_BY_CORRECTION', date: '2026-12-24' }, payload: { date: '2026-12-24', checkInAt: IN } } as unknown as OutboxOperation;
    const rejected = [{ date: '2026-12-24', status: 'REJECTED', givesCheckIn: true }];
    const NOW = Date.parse(IN) + 3_600_000;
    expect(trackingHolds([op], rejected, new Set(), 90, NOW, () => true)).toMatchObject([{ date: '2026-12-24', reason: 'CORRECTION' }]);
    expect(trackingHolds([op], rejected, new Set(), 90, NOW, () => false)).toEqual([]);
    expect(trackingHolds([op], rejected, new Set(['2026-12-24']), 90, NOW, () => true)).toEqual([]);
    // removed from the phone (discarded = SYNCED): nothing held
    expect(trackingHolds([{ ...op, status: 'SYNCED' }], rejected, new Set(), 90, NOW, () => true)).toEqual([]);
    // the organization's window (policy attendance.correctionWindowDays; server default 7)
    expect(correctionAllowed('2026-12-17', '2026-12-24', 7)).toBe(true);
    expect(correctionAllowed('2026-12-16', '2026-12-24', 7)).toBe(false);
    expect(correctionAllowed('2026-12-16', '2026-12-24', undefined)).toBe(false);
    expect(correctionAllowed('2026-12-24', '2026-12-24', 0)).toBe(true);
    expect(correctionAllowed('2026-12-25', '2026-12-24', 7)).toBe(false);
  });

  it('rejected, asked again, approved: the points wait through the rejection and reach the server with the day', async () => {
    await actions.attendanceCheckIn(LOC);
    const create = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
    const at = String(create.payload.checkInAt);
    await mem.append(points(at, [1, 2, 3]));
    server((op) => (op.entity === 'attendance' && op.op === 'CREATE' ? reject(op, 'INVALID_TRANSITION', 'DAY_CLOSED') : null));
    await sync();
    const first = await actions.requestCorrection({ date: String(create.payload.date), kind: 'MISSED_CHECK_IN', requestedCheckInAt: at, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now + 31 * 60_000); // the list is read at most every 30 minutes
    await decide(first, 'REJECTED');
    await sync();
    expect((await repos.fieldRecords.get('attendance_correction', first))?.record.status).toBe('REJECTED');
    // still held, nothing sent (before: released and sent — the server stored none of them)
    const batches = jest.spyOn(api, 'trackingBatch');
    await actions.uploadGps(true);
    expect((await mem.getState()).holds).toMatchObject([{ from: at, reason: 'CORRECTION' }]);
    expect(mem.rows.filter((r) => r.sentAt == null)).toHaveLength(3);
    expect(batches).not.toHaveBeenCalled();
    // asked again; approved: the day comes with the attendance pull, the hold ends and the points go
    const second = await actions.requestCorrection({ date: String(create.payload.date), kind: 'MISSED_CHECK_IN', requestedCheckInAt: at, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    clock.mockImplementation(() => now + 62 * 60_000);
    await decide(second, 'APPROVED');
    await sync();
    expect((await mem.getState()).holds).toEqual([]);
    await actions.uploadGps(true);
    expect(batches).toHaveBeenCalled();
    expect(mem.rows.filter((r) => r.sentAt == null)).toHaveLength(0);
  });
});

describe('R2 / L6: a day marked present without times — what waits for its correction says so, nothing good is removed', () => {
  async function markedDayWithVisit() {
    const date = await markedToday();
    await actions.attendanceCheckIn(LOC);
    const inAt = await checkInEarlier(120);
    const visitId = await offlineVisit();
    await actions.attendanceBreak('start', LOC);
    await actions.attendanceBreak('end', LOC);
    await actions.attendanceCheckOut(LOC);
    const { log } = server();
    await sync();
    expect(log[0]).toBe('attendance CREATE -> REJECTED DUPLICATE/MARKED_BY_CORRECTION');
    return { date, inAt, visitId };
  }

  it.each(['en', 'hi', 'mr'])('%s: the visit steps say they go by themselves (no Remove, no Retry); the break says it is kept; the check-out offers the correction', async (lang) => {
    const { date, visitId } = await markedDayWithVisit();
    // the visit's check-in refused ATTENDANCE_REQUIRED, its completion held DEPENDENCY_REFUSED on it
    const visitOps = (await ops()).filter((o) => o.entityId === visitId && o.status === 'FAILED');
    expect(visitOps.map((o) => o.action).sort()).toEqual(['check_in', 'complete']);
    await act(async () => void (await i18n.changeLanguage(lang)));
    const view = await issuesTab();
    await waitFor(() => expect(cardWith('op-waits-for-correction').length).toBe(visitOps.length));
    for (const card of cardWith('op-waits-for-correction')) {
      expect(within(card).getByTestId('op-waits-for-correction')).toHaveTextContent(tr('sync.waitsForCorrection', { date: formatDate(date, lang) }));
      expect(within(card).queryByTestId('discard-op')).toBeNull();
      expect(within(card).queryByTestId('retry-op')).toBeNull();
      expect(within(card).queryByTestId('op-dependency-refused')).toBeNull();
    }
    // the break of that day (attendance, behind the check-in): kept until the decision, no Remove
    const dayCards = cardWith('op-day-waits-for-correction');
    expect(dayCards.length).toBeGreaterThanOrEqual(1);
    for (const card of dayCards) expect(within(card).queryByTestId('discard-op')).toBeNull();
    // no card of that day gives the general "remove that change" advice
    expect(screen.queryAllByTestId('op-dependency-refused')).toHaveLength(0);
    expect(screen.queryAllByTestId('discard-op')).toHaveLength(0);
    expect(date).toBe(todayStr());
    view.unmount();
  });

  it('the texts exist in en / hi / mr with the date and the tenant terms', () => {
    for (const k of ['waitsForCorrection', 'dayWaitsForCorrection', 'correctionApplied', 'correctionAppliedCheckOut', 'correctionRejected']) {
      const e = (en as unknown as { sync: Record<string, string> }).sync[k]!;
      const h = (hi as unknown as { sync: Record<string, string> }).sync[k]!;
      const m = (mr as unknown as { sync: Record<string, string> }).sync[k]!;
      for (const s of [e, h, m]) expect(s).toContain('{{date}}');
      expect(h).not.toBe(e);
      expect(m).not.toBe(e);
    }
    expect((en as unknown as { sync: Record<string, string> }).sync.waitsForCorrection).toContain('{{attendance}}');
  });

  it('approved with the phone\'s exact times: the visit goes by itself; the old check-in and check-out say so, are removable, and go', async () => {
    const { date, inAt, visitId } = await markedDayWithVisit();
    const outOp = (await ops()).find((o) => o.entity === 'attendance' && o.op !== 'CREATE' && o.payload.checkOut === true)!;
    const outAt = String(outOp.localChange?.checkOutAt ?? outOp.clientTime);
    const corr = await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: inAt, requestedCheckOutAt: outAt, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await decide(corr, 'APPROVED');
    const { log } = server();
    await sync();
    await sync();
    // the decision as the corrections list brings it (review of f098e13 (4): "applied" only for an approved request)
    await actions.refreshCorrections();
    expect(log).toContain('visit complete -> ACCEPTED');
    expect((await ops()).filter((o) => o.entityId === visitId).every((o) => o.status === 'SYNCED')).toBe(true);
    const view = await issuesTab();
    // check-in, check-out, break start and end: each says the correction was applied; only the check-in offers Remove
    await waitFor(() => expect(cardWith('op-correction-applied')).toHaveLength(4));
    expect(screen.queryAllByTestId('op-dependency-refused')).toHaveLength(0);
    expect(screen.getAllByTestId('discard-op')).toHaveLength(1);
    expect(screen.getAllByTestId('op-correction-applied').map((n) => String(n.props.children))).toEqual(
      expect.arrayContaining([tr('sync.correctionApplied', { date: formatDate(date, 'en') }), tr('sync.correctionAppliedCheckOut', { date: formatDate(date, 'en') }), tr('sync.correctionAppliedDayChange', { date: formatDate(date, 'en') })]),
    );
    const checkInCard = cardWith('op-correction-applied').find((c) => within(c).queryByTestId('discard-op'))!;
    expect(checkInCard).toBeTruthy();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => void buttons?.find((b) => b.style === 'destructive')?.onPress?.());
    useApp.setState({ online: true });
    await act(async () => fireEvent.press(within(checkInCard).getByTestId('discard-op')));
    expect(alert).toHaveBeenCalled();
    await waitFor(async () => expect((await ops()).filter((o) => o.entity === 'attendance' && o.status !== 'SYNCED')).toEqual([]));
    view.unmount();
  });

  it('a check-in whose correction gave the day both times is never removed while another record waits on it', async () => {
    const { date, inAt } = await markedDayWithVisit();
    const outOp = (await ops()).find((o) => o.entity === 'attendance' && o.op !== 'CREATE' && o.payload.checkOut === true)!;
    const corr = await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: inAt, requestedCheckOutAt: String(outOp.localChange?.checkOutAt ?? outOp.clientTime), reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await decide(corr, 'APPROVED');
    server();
    await sync();
    const ci = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
    // a task change held on that check-in (nothing releases it: it is not a visit step)
    const d = await getDb();
    const seq = ((await d.getFirstAsync<{ n: number }>('SELECT MAX(seq) AS n FROM outbox'))?.n ?? 0) + 1;
    await d.runAsync(
      "INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at, depends_on, last_error_code, last_error_details) VALUES ('op-task-held', ?, 'task', 'task-held', 'ACTION', '{}', 'FAILED', ?, 1, 1, ?, 'DEPENDENCY_REFUSED', ?)",
      [seq, inAt, ci.operationId, JSON.stringify({ dependsOn: ci.operationId, refusedCode: ci.lastErrorCode })],
    );
    const waits = await actions.correctionWaits(await ops());
    expect(waits.settled).not.toContain(ci.operationId);
    useApp.setState({ online: true });
    expect(await actions.discardUnsendableOp(ci.operationId)).toBeNull();
    const after = await ops();
    expect(after.find((o) => o.operationId === 'op-task-held')?.status).toBe('FAILED');
    expect(after.find((o) => o.operationId === ci.operationId)?.status).toBe('FAILED');
  });
});

describe('Review of f098e13 (blocker): a correction with the check-in only never settles a day whose check-out waits on the phone', () => {
  it('asked while at work, checked out later, approved: the check-out card asks for a new request with both times; nothing can be removed', async () => {
    const date = await markedToday();
    await actions.attendanceCheckIn(LOC);
    const inAt = await checkInEarlier(120);
    server();
    await sync();
    const corr = await actions.requestCorrection({ date, kind: 'MISSED_CHECK_IN', requestedCheckInAt: inAt, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    useApp.setState({ online: false });
    await actions.attendanceCheckOut(LOC);
    await decide(corr, 'APPROVED');
    await sync();
    await sync();
    const all = await ops();
    const ci = all.find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
    const out = all.find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
    expect(ci.status).toBe('FAILED');
    expect(out.status).toBe('FAILED');
    const day = (await repos.attendance.serverCheckIns(useApp.getState().bootstrap!.user.id, date)).find((x) => x.date === date)!;
    expect(day.checkInAt).toBeTruthy();
    expect(day.checkOutAt).toBeNull();
    const waits = await actions.correctionWaits(all);
    expect(waits.settled).toEqual([]);
    expect(waits.keepsCheckOut).toEqual([ci.operationId]);
    // the screen: the check-out card keeps the old card (its time, a new request with both times), no Remove anywhere
    const view = await issuesTab();
    const card = (await screen.findAllByTestId('op-check-out-not-on-server', {}, { timeout: 8000 }))[0]!;
    expect(screen.queryAllByTestId('op-correction-applied')).toHaveLength(0);
    expect(screen.queryAllByTestId('discard-op')).toHaveLength(0);
    expect(card).toBeTruthy();
    const outCard = cardWith('op-check-out-not-on-server')[0]!;
    fireEvent.press(await within(outCard).findByTestId('op-request-correction'));
    const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
    const clock = (iso: string) => zonedParts(iso, zone())!.time;
    const outAt = String(out.localChange?.checkOutAt ?? out.clientTime);
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(app)/attendance/correction/new', params: { date, kind: 'WRONG_TIME', in: clock(inAt), inAt, out: clock(outAt), outAt } });
    view.unmount();
    // the action refuses too (not only the screen): the only copy of the check-out time stays
    useApp.setState({ online: true });
    expect(await actions.discardUnsendableOp(ci.operationId)).toBeNull();
    expect((await ops()).find((o) => o.operationId === out.operationId)?.status).toBe('FAILED');
    // a second request with both times, approved: now the day is settled and the copies may go
    const second = await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: inAt, requestedCheckOutAt: outAt, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await decide(second, 'APPROVED');
    await sync();
    await sync();
    expect((await actions.correctionWaits(await ops())).settled).toEqual([ci.operationId]);
    useApp.setState({ online: true });
    expect(await actions.discardUnsendableOp(ci.operationId)).not.toBeNull();
    expect((await ops()).filter((o) => o.entity === 'attendance' && o.status !== 'SYNCED')).toEqual([]);
  });

  it('two check-ins of one date: the server\'s day settles the first session, not the second one\'s later check-out', async () => {
    const date = todayStr();
    const me = useApp.getState().bootstrap!.user.id;
    const h = (n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - 5.5 * 3_600_000 + n * 3_600_000).toISOString();
    const d = await getDb();
    await d.runAsync("INSERT INTO attendance (id, user_id, date, check_in_at, check_out_at, version, updated_at, data) VALUES ('srv-day', ?, ?, ?, ?, 1, 1, '{}')", [me, date, h(9), h(12)]);
    const refused = { status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'ALREADY_CHECKED_IN', date } };
    const mk = (id: string, seq: number, extra: Record<string, unknown>) => ({ operationId: id, seq, entityId: id.slice(0, 2), clientTime: h(9), createdAt: 1, updatedAt: 1, attempts: 1, nextAttemptAt: 0, baseVersion: null, action: null, dependsOn: null, localChange: null, ...extra }) as unknown as OutboxOperation;
    const ops2 = [
      mk('p1-in', 1, { entity: 'attendance', op: 'CREATE', payload: { date, checkInAt: h(9) }, ...refused }),
      mk('p1-out', 2, { entity: 'attendance', op: 'UPDATE', payload: { checkOut: true }, clientTime: h(12), status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', lastErrorDetails: { dependsOn: 'p1-in' }, dependsOn: 'p1-in' }),
      mk('p2-in', 3, { entity: 'attendance', op: 'CREATE', payload: { date, checkInAt: h(14) }, ...refused }),
      mk('p2-out', 4, { entity: 'attendance', op: 'UPDATE', payload: { checkOut: true }, clientTime: h(18), status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', lastErrorDetails: { dependsOn: 'p2-in' }, dependsOn: 'p2-in' }),
    ].map((o) => ({ ...o, entityId: o.operationId.slice(0, 2) }));
    const w = await actions.correctionWaits(ops2);
    expect(w.settled).toEqual(['p1-in']);
    expect(w.keepsCheckOut).toEqual(['p2-in']);
  });
});

describe('Review of f098e13 (2): no request on its way and no new one possible — nothing waits for a correction', () => {
  it('the rule: a request on its way holds; none, a rejected one or one never sent does not, once the window is over', () => {
    const IN = '2026-12-24T03:30:00.000Z';
    const op = { operationId: 'o', seq: 1, entity: 'attendance', entityId: 'd', op: 'CREATE', status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'MARKED_BY_CORRECTION', date: '2026-12-24' }, payload: { date: '2026-12-24', checkInAt: IN } } as unknown as OutboxOperation;
    const NOW = Date.parse(IN) + 3_600_000;
    const closed = () => false;
    const c = (status: string | null) => [{ date: '2026-12-24', status, givesCheckIn: true }];
    expect(trackingHolds([op], [], new Set(), 90, NOW, closed)).toEqual([]);
    expect(trackingHolds([op], c('REJECTED'), new Set(), 90, NOW, closed)).toEqual([]);
    for (const st of [null, 'PENDING', 'APPROVED']) expect(trackingHolds([op], c(st), new Set(), 90, NOW, closed)).toMatchObject([{ reason: 'CORRECTION' }]);
    // R1 unchanged: the window open keeps them, with or without a request
    expect(trackingHolds([op], [], new Set(), 90, NOW, () => true)).toMatchObject([{ reason: 'CORRECTION' }]);
    expect(trackingHolds([op], c('REJECTED'), new Set(), 90, NOW, () => true)).toMatchObject([{ reason: 'CORRECTION' }]);
  });

  it('without the right to ask, and with a request refused before the server stored it: the points go, the visit steps get Remove back', async () => {
    const date = await markedToday();
    await actions.attendanceCheckIn(LOC);
    const at = await checkInEarlier(60);
    await mem.append(points(at, [1, 2, 3]));
    const visitId = await offlineVisit();
    server((op) => (op.entity === 'attendance_correction' ? reject(op, 'VALIDATION_FAILED', 'OUTSIDE_WINDOW') : null));
    await sync();
    // a request the server refused for good (never stored): no request on its way
    await actions.requestCorrection({ date, kind: 'MISSED_CHECK_IN', requestedCheckInAt: at, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await actions.uploadGps(true);
    expect((await mem.getState()).holds).toMatchObject([{ reason: 'CORRECTION' }]); // the window is still open (R1)
    jest.spyOn(authz, 'canRequestCorrection').mockReturnValue(false);
    await actions.uploadGps(true);
    expect((await mem.getState()).holds).toEqual([]);
    const waits = await actions.correctionWaits(await ops());
    const visitFailed = (await ops()).filter((o) => o.entityId === visitId && o.status === 'FAILED');
    expect(visitFailed.length).toBeGreaterThan(0);
    for (const o of visitFailed) expect(waits.waits[o.operationId]).toBeUndefined();
  });
});

describe('round 7 (3): after the day\'s correction was rejected the visit steps say so (no longer "nothing to do here")', () => {
  it('the request is rejected: each waiting visit step says the rejection and where to ask again', async () => {
    const date = await markedToday();
    await actions.attendanceCheckIn(LOC);
    const inAt = await checkInEarlier(120);
    const visitId = await offlineVisit();
    server();
    await sync();
    const corr = await actions.requestCorrection({ date, kind: 'MISSED_CHECK_IN', requestedCheckInAt: inAt, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await decide(corr, 'REJECTED');
    await sync();
    await actions.myCorrections();
    const visitOps = (await ops()).filter((o) => o.entityId === visitId && o.status === 'FAILED');
    expect(visitOps.length).toBeGreaterThan(0);
    const view = await issuesTab();
    await waitFor(() => expect(cardWith('op-waits-for-correction-rejected').length).toBe(visitOps.length), { timeout: 8000 });
    for (const card of cardWith('op-waits-for-correction-rejected')) {
      expect(within(card).getByTestId('op-waits-for-correction-rejected')).toHaveTextContent(tr('sync.waitsForCorrectionRejected', { date: formatDate(date, 'en') }));
    }
    expect(cardWith('op-waits-for-correction')).toHaveLength(0);
    view.unmount();
  });
});

describe('L2: a rejection shows when the Sync card opens', () => {
  it('the stored request says PENDING; the server rejected it: the card reads the list again, says so and offers a new one', async () => {
    const date = await markedToday();
    await actions.attendanceCheckIn(LOC);
    server();
    await sync();
    const corr = await actions.requestCorrection({ date, kind: 'MISSED_CHECK_IN', requestedCheckInAt: new Date(Date.now() - 60_000).toISOString(), reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    expect((await repos.fieldRecords.get('attendance_correction', corr))?.record.status).toBe('PENDING');
    await decide(corr, 'REJECTED');
    useApp.setState({ online: true });
    const view = await issuesTab();
    expect(await screen.findByTestId('op-correction-rejected', {}, { timeout: 8000 })).toHaveTextContent(tr('sync.correctionRejected', { date: formatDate(date, 'en') }));
    expect(screen.queryByTestId('op-correction-waiting')).toBeNull();
    expect(await screen.findByTestId('op-request-correction')).toBeTruthy();
    view.unmount();
  }, 30_000);
});

describe('L1: the correction sends the phone\'s exact times', () => {
  it('kept minutes: the exact check-in and check-out (with seconds); another minute: that minute', async () => {
    const date = new Date(Date.now() - 2 * DAY_MS).toISOString().slice(0, 10);
    const inAt = new Date(Date.parse(`${date}T03:31:47.250Z`)).toISOString();
    const outAt = new Date(Date.parse(`${date}T12:44:59.900Z`)).toISOString();
    const clock = (iso: string) => zonedParts(iso, zone())!.time;
    const send = async (params: Record<string, string>) => {
      useLocalSearchParams.mockReturnValue(params);
      const view = render(<CorrectionNew />);
      fireEvent.press(await screen.findByTestId('correction-reason-FORGOT_CHECK_IN'));
      fireEvent.changeText(screen.getByTestId('correction-remark'), 'x');
      const sent = jest.spyOn(actions, 'requestCorrection').mockResolvedValue('c');
      await act(async () => fireEvent.press(screen.getByTestId('correction-submit')));
      view.unmount();
      const input = sent.mock.calls[0]![0];
      sent.mockRestore();
      return input;
    };
    expect(await send({ date, kind: 'WRONG_TIME', in: clock(inAt), inAt, out: clock(outAt), outAt })).toMatchObject({ requestedCheckInAt: inAt, requestedCheckOutAt: outAt });
    // a time from another minute than the one shown is never used
    const other = await send({ date, kind: 'WRONG_TIME', in: clock(inAt), inAt: new Date(Date.parse(inAt) + 120_000).toISOString(), out: clock(outAt) });
    expect(Date.parse(other.requestedCheckInAt!) % 60_000).toBe(0);
    expect(Date.parse(other.requestedCheckOutAt!) % 60_000).toBe(0);
  });
});

describe('L3: the first claim made offline shows the organization\'s currency', () => {
  it('no expense policy read yet: the claim carries the currency of the organization (as the server gives it)', async () => {
    for (const k of (await sessionVault.getJSON<string[]>('field.read.v1:index:expensePolicy:')) ?? []) await sessionVault.remove('field.read.v1:' + k);
    await sessionVault.remove('field.read.v1:index:expensePolicy:');
    const boot = useApp.getState().bootstrap!;
    const org = (boot.orgSettings as { currency?: string } | null | undefined)?.currency;
    expect(org).toBe('INR');
    const id = await actions.saveExpenseDraft(null, { periodFrom: todayStr(), periodTo: todayStr(), items: [] });
    expect((await repos.fieldRecords.get('expense_claim', id))!.record.currency).toBe('INR');
  });
});

describe('L5 / L7: large text', () => {
  it('a call-to-action at the largest text: the title gets four lines and the icon\'s room', () => {
    const { UNSAFE_root } = render(<CtaBar icon="add" title="Apply for Leave" testID="cta" onPress={() => undefined} />);
    // Jest's window reports a large font scale (≥ 1.4)
    expect(screen.getByTestId('cta-title').props.numberOfLines).toBe(4);
    expect(UNSAFE_root.findAll((n) => n.props?.name === 'add' && n.props?.tone === 'hero')).toHaveLength(0);
  });
  it('the month buttons of the history get room that grows with the text size ("Previous" stays whole)', async () => {
    const { Text, useWindowDimensions } = jest.requireActual('react-native') as typeof import('react-native');
    const view = render(<AttendanceHistory />);
    const prev = await screen.findByTestId('history-prev', {}, { timeout: 8000 });
    const flat = (st: unknown): Record<string, unknown> => (Array.isArray(st) ? Object.assign({}, ...st.map(flat)) : ((st as Record<string, unknown>) ?? {}));
    function Probe() {
      return <Text testID="font-scale">{String(useWindowDimensions().fontScale)}</Text>;
    }
    render(<Probe />);
    const scale = Number(screen.getByTestId('font-scale').props.children);
    const basis = Number(flat(prev.props.style).flexBasis ?? flat(StyleSheetFlatten(prev)).flexBasis);
    expect(basis).toBeGreaterThanOrEqual(140 * Math.max(1, scale));
    expect(scale).toBeGreaterThan(1);
    // round 7 (4): never wider than the row (the basis grows past a narrow screen at the largest size)
    expect(flat(prev.props.style)).toEqual(expect.objectContaining({ flexShrink: 1, maxWidth: '100%' }));
    view.unmount();
  });
  it('round 7 (4): at a large text size a tile takes half the row and its caption two lines (never cut to one)', () => {
    render(<FeatureChip testID="chip" icon="flag" caption="Synchronisation" value="Waiting" />);
    const flat = (st: unknown): Record<string, unknown> => (Array.isArray(st) ? Object.assign({}, ...st.map(flat)) : ((st as Record<string, unknown>) ?? {}));
    expect(screen.getByTestId('chip-caption').props.numberOfLines).toBe(2);
    expect(flat(screen.getByTestId('chip').props.style)).toEqual(expect.objectContaining({ flexBasis: '45%', minWidth: '45%' }));
  });
  it('a long status wraps at its size instead of shrinking', () => {
    render(<FeatureChip testID="chip" icon="flag" caption="Status" value="Not accepted — action needed" lines={4} />);
    const v = screen.getByTestId('chip-value');
    expect(v.props.numberOfLines).toBe(4);
    expect(v.props.adjustsFontSizeToFit).toBeFalsy();
  });
});

describe('S: a work window start is never later than the phone\'s now', () => {
  it('a check-in time ahead of the phone (offset not known yet) is stored as now', async () => {
    await AsyncStorage.removeItem('tracking.windowStart');
    const before = Date.now();
    const from = await decideWindowStart('u-1', todayStr(), before + 3_600_000, null);
    expect(from).not.toBeNull();
    expect(from!).toBeLessThanOrEqual(Date.now());
    const saved = JSON.parse((await AsyncStorage.getItem('tracking.windowStart'))!) as { from: number };
    expect(saved.from).toBeLessThanOrEqual(Date.now());
  });
});
