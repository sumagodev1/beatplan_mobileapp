/**
 * Simulator round 7 (PHASE10_TEST_REPORT2 Part 7), on the real migrations (node:sqlite stand-in), the real engine and
 * outbox and the mock with the server's rules:
 *  S2 a break (or field work) held on a day's refused check-in is never taken for a check-out: its card has no
 *     check-out time, its request is filled in without one — or with the day's real check-out when one waits;
 *  Review of f1b789d: the server's day has an EARLIER check-out than this phone's (a request with a check-out time
 *     made while still at work, a forgotten check-out corrected, a manager's request, the day close): never "no longer
 *     needed". The card says both times and offers a correction or "keep the server's", which asks first, removes only
 *     the check-in with its day's own changes, and removes nothing when the server's day changed in the meantime.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { actions, api, engine, repos, todayStr, useApp } from '../core/app';
import { MOCK_DECIDE_CORRECTION_KEY, MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import { LOCAL_CORRECTIONS } from '../core/fieldwork/records';
import { orgTimeZone, zonedParts } from '../core/orgTime';
import type { OutboxOperation, PushRequestItem, PushResult } from '../core/sync/types';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n, { formatDate, formatTime } from '../i18n';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import SyncCentre from '../app/(app)/(tabs)/sync';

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

jest.setTimeout(30_000);
const ops = () => engine.listOperations();
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
const zone = () => orgTimeZone(useApp.getState().bootstrap, useApp.getState().me);
const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);
const clock = (iso: string) => zonedParts(iso, zone())!.time;
const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };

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
async function sync() {
  useApp.setState({ online: true });
  await actions.syncNow(true);
}
const decide = (id: string, status: 'APPROVED' | 'REJECTED') => AsyncStorage.setItem(MOCK_DECIDE_CORRECTION_KEY, JSON.stringify([{ id, status }]));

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
  router.push.mockClear();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await act(async () => void (await i18n.changeLanguage('en')));
});

/** A day marked present without times; the phone's check-in (moved back) refused; a break started after it. */
async function markedDayWithBreak() {
  const date = await markedToday();
  await actions.attendanceCheckIn(LOC);
  const inAt = await checkInEarlier(120);
  await actions.attendanceBreak('start', LOC);
  const { log } = server();
  await sync();
  expect(log[0]).toBe('attendance CREATE -> REJECTED DUPLICATE/MARKED_BY_CORRECTION');
  const all = await ops();
  const ci = all.find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
  const brk = all.find((o) => o.entity === 'attendance' && o.action === 'break_start')!;
  expect([ci.status, brk.status, brk.lastErrorCode, brk.dependsOn]).toEqual(['FAILED', 'FAILED', 'DEPENDENCY_REFUSED', ci.operationId]);
  return { date, inAt, ci, brk };
}
/** The card of one operation (its summary names the change; the card holds its own testIDs). */
async function cardOf(op: OutboxOperation, marker: string) {
  await waitFor(() => expect(cardWith(marker).length).toBeGreaterThan(0), { timeout: 8000 });
  expect(op.status).toBe('FAILED');
  return cardWith(marker);
}

describe('round 7 S2: a break held on the day\'s check-in is never taken for a check-out', () => {
  it('no check-out waits: the break card names no check-out time and its request is filled in without one', async () => {
    const { date, inAt, brk } = await markedDayWithBreak();
    const view = await issuesTab();
    const cards = await cardOf(brk, 'op-day-change-held');
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(within(card).getByTestId('op-day-change-held')).toHaveTextContent(tr('sync.dayChangeMarkedByCorrection', { date: formatDate(date, 'en') }));
    // no card of that day speaks of a check-out (there is none on the phone)
    expect(screen.queryAllByTestId('op-check-out-marked-by-correction')).toHaveLength(0);
    expect(screen.queryAllByTestId('op-check-out-not-on-server')).toHaveLength(0);
    expect(within(card).queryByTestId('discard-op')).toBeNull();
    fireEvent.press(within(card).getByTestId('op-request-correction'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(app)/attendance/correction/new', params: { date, kind: 'MISSED_CHECK_IN', in: clock(inAt), inAt } });
    view.unmount();
  });

  it('a real check-out waits: every card of that day (check-in, break, check-out) asks with that check-out\'s time', async () => {
    const { date, inAt, ci, brk } = await markedDayWithBreak();
    useApp.setState({ online: false });
    await actions.attendanceCheckOut(LOC);
    server();
    await sync();
    const all = await ops();
    const out = all.find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
    expect(out.status).toBe('FAILED');
    const outAt = String(out.localChange?.checkOutAt ?? out.clientTime);
    const want = { pathname: '/(app)/attendance/correction/new', params: { date, kind: 'WRONG_TIME', in: clock(inAt), inAt, out: clock(outAt), outAt } };
    const view = await issuesTab();
    const breakCard = (await cardOf(brk, 'op-day-change-held'))[0]!;
    fireEvent.press(within(breakCard).getByTestId('op-request-correction'));
    expect(router.push).toHaveBeenLastCalledWith(want);
    const checkInCard = cardWith('op-check-in-marked-by-correction')[0]!;
    fireEvent.press(within(checkInCard).getByTestId('op-request-correction'));
    expect(router.push).toHaveBeenLastCalledWith(want);
    // the check-out's own card (if it is held on the check-in) says its own time
    for (const c of cardWith('op-check-out-marked-by-correction')) {
      expect(within(c).getByTestId('op-check-out-marked-by-correction')).toHaveTextContent(tr('sync.checkOutMarkedByCorrection', { date: formatDate(date, 'en'), time: formatTime(outAt, 'en') }));
    }
    expect(ci.status).toBe('FAILED');
    view.unmount();
  });

  it('the texts exist in en / hi / mr with the date and the tenant term', () => {
    for (const k of ['dayChangeMarkedByCorrection', 'dayChangeNotOnServer']) {
      const all = [en, hi, mr].map((l) => (l as unknown as { sync: Record<string, string> }).sync[k]!);
      for (const s of all) expect(s).toMatch(/\{\{date\}\}[\s\S]*\{\{attendance\}\}/);
      expect(new Set(all).size).toBe(3);
    }
  });
});


/**
 * A day marked present without times; the phone's check-in (moved back) refused. `askFirst`: the correction (with a
 * check-out time earlier than the phone's) is asked while still at work, before the phone's check-out; else after it
 * (a forgotten check-out). Returns once the approval is on the phone.
 */
async function earlierOnServer(askFirst: boolean) {
  const date = await markedToday();
  await actions.attendanceCheckIn(LOC);
  const inAt = await checkInEarlier(120);
  server();
  await sync();
  const half = () => new Date(Math.floor((Date.parse(inAt) + Date.now()) / 2 / 60_000) * 60_000).toISOString();
  let reqOut = '';
  let corr = '';
  const ask = async () => {
    reqOut = half();
    corr = await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: inAt, requestedCheckOutAt: reqOut, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
  };
  if (askFirst) await ask();
  useApp.setState({ online: false });
  await actions.attendanceCheckOut(LOC); // the phone's (later) check-out
  if (!askFirst) await ask();
  await decide(corr, 'APPROVED');
  await sync();
  await sync();
  await actions.refreshCorrections();
  const all = await ops();
  const ci = all.find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
  const out = all.find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
  const phoneOut = String(out.localChange?.checkOutAt ?? out.clientTime);
  expect(Date.parse(phoneOut) - Date.parse(reqOut)).toBeGreaterThan(60_000);
  const day = (await repos.attendance.serverCheckIns(useApp.getState().bootstrap!.user.id, date)).find((x) => x.date === date)!;
  expect(Date.parse(day.checkOutAt!)).toBe(Date.parse(reqOut));
  return { date, inAt, ci, out, phoneOut, serverOut: day.checkOutAt! };
}
const both = (date: string, serverOut: string, phoneOut: string) => ({ date: formatDate(date, 'en'), serverTime: formatTime(serverOut, 'en'), phoneTime: formatTime(phoneOut, 'en') });

describe('review of f1b789d: the server has an earlier check-out than the phone — never "no longer needed"', () => {
  it('asked with a check-out time while still at work, checked out an hour later, approved: both times, no Remove, the later time is kept', async () => {
    const { date, inAt, ci, out, phoneOut, serverOut } = await earlierOnServer(true);
    const w = await actions.correctionWaits(await ops());
    expect(w.settled).toEqual([]);
    expect(w.keepsCheckOut).toEqual([ci.operationId]);
    expect(w.earlier[ci.operationId]).toEqual({ serverOut, phoneOut });
    const view = await issuesTab();
    const text = (await screen.findAllByTestId('op-server-has-earlier-check-out', {}, { timeout: 8000 }))[0]!;
    expect(text).toHaveTextContent(tr('sync.serverHasEarlierCheckOut', both(date, serverOut, phoneOut)));
    expect(screen.queryAllByTestId('op-correction-applied')).toHaveLength(0);
    expect(screen.queryAllByTestId('discard-op')).toHaveLength(0);
    const card = cardWith('op-server-has-earlier-check-out')[0]!;
    fireEvent.press(within(card).getByTestId('op-request-correction'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(app)/attendance/correction/new', params: { date, kind: 'WRONG_TIME', in: clock(inAt), inAt, out: clock(phoneOut), outAt: phoneOut } });
    view.unmount();
    // the plain removal keeps refusing: only the confirmed "keep the server's" may remove it
    useApp.setState({ online: true });
    expect(await actions.discardUnsendableOp(ci.operationId)).toBeNull();
    expect((await ops()).find((o) => o.operationId === out.operationId)?.status).toBe('FAILED');
  });

  it('a forgotten check-out corrected to the true earlier time: "keep" asks with both times, then removes the check-in with its day', async () => {
    const { date, ci, out, phoneOut, serverOut } = await earlierOnServer(false);
    const view = await issuesTab();
    const card = (await waitFor(() => {
      const c = cardWith('op-server-has-earlier-check-out');
      expect(c.length).toBe(1);
      return c;
    }, { timeout: 8000 }))[0]!;
    const keep = within(card).getByTestId('op-keep-server-check-out');
    expect(keep).toHaveTextContent(tr('sync.keepServerCheckOut', both(date, serverOut, phoneOut)));
    // cancel first: nothing happens
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => void buttons?.find((b) => b.style === 'cancel')?.onPress?.());
    await act(async () => fireEvent.press(keep));
    expect(alert).toHaveBeenLastCalledWith(tr('sync.keepServerCheckOutTitle'), tr('sync.keepServerCheckOutBody', both(date, serverOut, phoneOut)), expect.any(Array));
    expect((alert.mock.calls.at(-1)![2] as { text: string }[]).map((b) => b.text)).toEqual([tr('common.cancel'), tr('sync.keepServerCheckOutConfirm', both(date, serverOut, phoneOut))]);
    expect((await ops()).filter((o) => o.entity === 'attendance' && o.status === 'FAILED')).toHaveLength(2);
    // confirmed: the check-in and its check-out go; the server's 18:00 stays
    alert.mockImplementation((_t, _m, buttons) => void buttons?.find((b) => b.style === 'destructive')?.onPress?.());
    await act(async () => fireEvent.press(within(card).getByTestId('op-keep-server-check-out')));
    await waitFor(async () => expect((await ops()).filter((o) => o.entity === 'attendance' && o.status !== 'SYNCED')).toEqual([]), { timeout: 8000 });
    expect((await ops()).filter((o) => o.operationId === ci.operationId || o.operationId === out.operationId).every((o) => o.status === 'SYNCED' && o.resolution === 'DISCARDED')).toBe(true);
    const day = (await repos.attendance.serverCheckIns(useApp.getState().bootstrap!.user.id, date)).find((x) => x.date === date)!;
    expect(Date.parse(day.checkOutAt!)).toBe(Date.parse(serverOut));
    view.unmount();
  });

  it('the server\'s day changed between opening the dialog and confirming: nothing is removed, the person is told', async () => {
    const { date, inAt, ci, out, phoneOut, serverOut } = await earlierOnServer(false);
    const view = await issuesTab();
    const card = (await waitFor(() => {
      const c = cardWith('op-server-has-earlier-check-out');
      expect(c.length).toBe(1);
      return c;
    }, { timeout: 8000 }))[0]!;
    let confirm: (() => void) | undefined;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      confirm = buttons?.find((b) => b.style === 'destructive')?.onPress as (() => void) | undefined; // the dialog stays open
    });
    await act(async () => fireEvent.press(within(card).getByTestId('op-keep-server-check-out')));
    expect(confirm).toBeDefined();
    // meanwhile the manager approves another check-out for that day (still earlier than the phone's)
    const other = new Date(Date.parse(serverOut) + 2 * 60_000).toISOString();
    expect(Date.parse(phoneOut) - Date.parse(other)).toBeGreaterThan(60_000);
    const second = await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: inAt, requestedCheckOutAt: other, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await decide(second, 'APPROVED');
    useApp.setState({ online: true });
    alert.mockClear();
    await act(async () => void confirm!());
    await waitFor(() => expect(alert).toHaveBeenCalledWith(tr('sync.keepServerCheckOutTitle'), tr('sync.keepServerCheckOutChanged', { date: formatDate(date, 'en') })), { timeout: 8000 });
    const after = await ops();
    expect(after.find((o) => o.operationId === ci.operationId)?.status).toBe('FAILED');
    expect(after.find((o) => o.operationId === out.operationId)?.status).toBe('FAILED');
    const day = (await repos.attendance.serverCheckIns(useApp.getState().bootstrap!.user.id, date)).find((x) => x.date === date)!;
    expect(Date.parse(day.checkOutAt!)).toBe(Date.parse(other));
    view.unmount();
  });

  it('a manager\'s own request with a check-out time, or the day close: the same choice, never settled', async () => {
    const date = todayStr();
    const me = useApp.getState().bootstrap!.user.id;
    const h = (n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - 5.5 * 3_600_000 + n * 3_600_000).toISOString();
    const d = await getDb();
    // the server's day: check-in 9:00, check-out 18:00; the phone's refused check-in and its check-out at 21:00
    await d.runAsync("INSERT INTO attendance (id, user_id, date, check_in_at, check_out_at, version, updated_at, data) VALUES ('srv-day', ?, ?, ?, ?, 1, 1, '{}')", [me, date, h(9), h(18)]);
    const mk = (id: string, seq: number, extra: Record<string, unknown>) => ({ operationId: id, seq, entityId: 'p1', clientTime: h(9), createdAt: 1, updatedAt: 1, attempts: 1, nextAttemptAt: 0, baseVersion: null, action: null, dependsOn: null, localChange: null, ...extra }) as unknown as OutboxOperation;
    const ops2 = [
      mk('p1-in', 1, { entity: 'attendance', op: 'CREATE', payload: { date, checkInAt: h(9) }, status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'ALREADY_CHECKED_IN', date } }),
      mk('p1-out', 2, { entity: 'attendance', op: 'UPDATE', payload: { checkOut: true }, clientTime: h(21), status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', lastErrorDetails: { dependsOn: 'p1-in' }, dependsOn: 'p1-in' }),
    ];
    const choice = { settled: [], keepsCheckOut: ['p1-in'], earlier: { 'p1-in': { serverOut: h(18), phoneOut: h(21) } } };
    // the day close gave the check-out (no request)
    expect(await actions.correctionWaits(ops2)).toMatchObject(choice);
    // the manager's own request for this person, with a check-out time, approved
    await repos.fieldRecords.put({ entity: 'attendance_correction', id: 'mgr-1', dataset: LOCAL_CORRECTIONS, version: 1, record: { id: 'mgr-1', date, kind: 'WRONG_TIME', status: 'APPROVED', requestedBy: 'manager-1', requested: { checkInAt: h(9), checkOutAt: h(18) } } });
    expect(await actions.correctionWaits(ops2)).toMatchObject(choice);
    // a visit step held on that check-in: no choice to remove it (only that day's own changes may go with a check-in).
    // Second review of 7eb7d14..db2af86 (6): the two times are still given, flagged othersWait — the card says the
    // visit has to be decided first and offers no "Keep" (keepServerCheckOut refuses it too).
    const step = mk('v-step', 3, { entity: 'visit', entityId: 'v1', op: 'ACTION', payload: {}, status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', lastErrorDetails: { dependsOn: 'p1-in' }, dependsOn: 'p1-in' });
    expect((await actions.correctionWaits([...ops2, step])).earlier).toEqual({ 'p1-in': expect.objectContaining({ othersWait: true }) });
    // the server's check-out at least the phone's (minus a minute): settled, as before
    await d.runAsync("UPDATE attendance SET check_out_at = ? WHERE id = 'srv-day'", [new Date(Date.parse(h(21)) - 30_000).toISOString()]);
    expect(await actions.correctionWaits(ops2)).toMatchObject({ settled: ['p1-in'], keepsCheckOut: [], earlier: {} });
    // no check-out on the server's day: no choice, no Remove (as before)
    await d.runAsync("UPDATE attendance SET check_out_at = NULL WHERE id = 'srv-day'", []);
    expect(await actions.correctionWaits(ops2)).toMatchObject({ settled: [], keepsCheckOut: ['p1-in'], earlier: {} });
  });

  it('the texts exist in en / hi / mr with both times', () => {
    for (const k of ['serverHasEarlierCheckOut', 'keepServerCheckOutBody']) {
      const all = [en, hi, mr].map((l) => (l as unknown as { sync: Record<string, string> }).sync[k]!);
      for (const x of all) for (const v of ['{{date}}', '{{serverTime}}', '{{phoneTime}}']) expect(x).toContain(v);
      expect(new Set(all).size).toBe(3);
    }
    for (const k of ['keepServerCheckOut', 'keepServerCheckOutConfirm', 'keepServerCheckOutChanged', 'keepServerCheckOutTitle', 'dayChangeServerHasCheckOut']) {
      expect(new Set([en, hi, mr].map((l) => (l as unknown as { sync: Record<string, string> }).sync[k]!)).size).toBe(3);
    }
  });
});
describe('second review of 7eb7d14..db2af86 (6): a visit step also waits on the refused check-in', () => {
  it('the card says the server has a check-out (both times), that the visit is decided first, and offers no "Keep"', async () => {
    const { date, ci, out, phoneOut, serverOut } = await earlierOnServer(false);
    // a visit step made while the check-in was still on its way: it waits on it, refused with it
    const step = await engine.enqueue({ entity: 'visit', entityId: 'visit-waiting', op: 'UPDATE', payload: { note: 'x' }, baseVersion: 1, dependsOn: ci.operationId });
    await (await getDb()).runAsync(
      "UPDATE outbox SET status = 'FAILED', last_error_code = 'DEPENDENCY_REFUSED', last_error_details = ?, updated_at = updated_at + 1 WHERE operation_id = ?",
      [JSON.stringify({ dependsOn: ci.operationId }), step.operationId],
    );
    const w = await actions.correctionWaits(await ops());
    expect(w.keepsCheckOut).toEqual([ci.operationId]);
    expect(w.earlier[ci.operationId]).toEqual({ serverOut, phoneOut, othersWait: true });
    const view = await issuesTab();
    const card = (await waitFor(() => {
      const c = cardWith('op-server-has-earlier-check-out');
      expect(c.length).toBe(1);
      return c;
    }, { timeout: 8000 }))[0]!;
    expect(within(card).getByTestId('op-server-has-earlier-check-out')).toHaveTextContent(tr('sync.serverHasEarlierCheckOut', both(date, serverOut, phoneOut)));
    expect(within(card).getByTestId('op-earlier-check-out-others-wait')).toHaveTextContent(tr('sync.earlierCheckOutOthersWait'));
    expect(within(card).queryByTestId('op-check-out-not-on-server')).toBeNull();
    expect(within(card).queryByTestId('op-keep-server-check-out')).toBeNull();
    view.unmount();
    // the action refuses too: nothing is removed while the visit step waits
    useApp.setState({ online: true });
    await expect(actions.keepServerCheckOut(ci.operationId, w.earlier[ci.operationId]!)).resolves.toBe('CHANGED');
    const after = await ops();
    expect(after.find((o) => o.operationId === ci.operationId)?.status).toBe('FAILED');
    expect(after.find((o) => o.operationId === out.operationId)?.status).toBe('FAILED');
    expect(after.find((o) => o.operationId === step.operationId)?.status).toBe('FAILED');
  });
});

