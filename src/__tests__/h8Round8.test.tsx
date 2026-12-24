/**
 * Simulator round 8 T1 (PHASE10_TEST_REPORT2 Part 8) and the review of 50789b7, on the real migrations (node:sqlite
 * stand-in), the real engine, the app's GPS buffer and the mock with the server's rules:
 *  T1 a day marked present without times; the phone's check-in refused; a correction with the check-in only; the
 *     phone's check-out; approved — the server's day is open, but the person checked out: the day is NOT open on this
 *     phone (one rule: repositories CLOSED_ON_PHONE_SQL), no tracking (app open, background, after a restart), the
 *     Attendance screen says the check-out is not on the server, points after the check-out are deleted and never sent;
 *     a new day, a night shift, a removed check-out, a day the server closed and a waiting check-out work as before;
 *  M8 "keep the server's check-out" removes nothing when the server's day could not be read again (all of it, or only
 *     the attendance data), and says so in the person's language.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { actions, api, engine, repos, setGpsStoreForTests, todayStr, useApp } from '../core/app';
import { MOCK_DECIDE_CORRECTION_KEY, MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n, { formatDate, formatTime } from '../i18n';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import SyncCentre from '../app/(app)/(tabs)/sync';
import AttendanceScreen from '../app/(app)/attendance/index';
import * as authz from '../core/authz';
import * as appModule from '../core/app';
import { KEYS } from '../core/storage';
import { sessionVault } from '../core/db/sessionVault';
import { MemorySampleStore } from '../core/tracking/buffer';
import { EARLY_CHECK_OUT_SQL, earlyCheckOut } from '../core/fieldwork/breaks';
import { loadTrackingWindow, persistSamples, trackingBuffer } from '../core/tracking/sink';
import type { TrackingConfig } from '../core/fieldwork/contract';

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
const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);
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


// ---------------------------------------------------------------------------------------------------------------
// Round 8 T1
// ---------------------------------------------------------------------------------------------------------------
/** Tracking on for these tests: periodic, consent given, every day and hour (the demo policy is check-in only). */
async function trackingOn() {
  const base = useApp.getState().trackingConfig ?? (await api.trackingConfig());
  const cfg = { ...base, mode: 'PERIODIC', trackingDays: 'ALL_DAYS', workWindowOnly: false, consent: { ...base.consent, required: false, accepted: true } } as TrackingConfig;
  jest.spyOn(api, 'trackingConfig').mockResolvedValue(cfg);
  await sessionVault.setJSON(KEYS.trackingConfig, cfg);
  useApp.setState({ trackingConfig: cfg });
  return cfg;
}
/**
 * T1: the day marked present without times; the phone's check-in refused; a correction with the check-in time only;
 * the phone's check-out; approved — the server's day is open (no check-out), the phone holds the check-out.
 */
async function t1Day() {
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
  const me = useApp.getState().bootstrap!.user.id;
  const day = (await repos.attendance.serverCheckIns(me, date)).find((x) => x.date === date)!;
  expect(day.checkOutAt).toBeNull(); // the server's day is open
  const out = (await ops()).find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
  expect(out.status).toBe('FAILED');
  return { date, inAt, me, out, phoneOut: String(out.localChange?.checkOutAt ?? out.clientTime) };
}
const at = (iso: string, mins: number) => new Date(Date.parse(iso) + mins * 60_000).toISOString();
/** (read from the module so this file also runs on a build without it — the proof that the tests fail there) */
const HAS_RULE = typeof (appModule as Partial<typeof appModule>).offDutyRanges === 'function';
const offDutyRanges: typeof appModule.offDutyRanges = (o, s) => (HAS_RULE ? appModule.offDutyRanges(o, s) : []);
const sample = (t: string) => ({ t, lat: 19.99, lng: 73.78, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as const });

describe('round 8 T1: a day the phone checked out is not open, whatever the server\'s copy says', () => {
  afterEach(async () => {
    await actions.syncTracking().catch(() => undefined);
  });

  it('app open: no tracking after the approval; the working day is the phone\'s, with its check-out', async () => {
    const { me, phoneOut } = await t1Day();
    await trackingOn();
    useApp.setState({ online: true });
    await actions.syncTracking();
    expect(useApp.getState().tracker.running).toBe(false);
    expect(useApp.getState().tracker.reason).toBe('CHECKED_OUT');
    expect(await repos.attendance.openDay(todayStr(), me)).toBeNull();
    const w = await actions.workingDay();
    expect(w.day?.checkOutAt && Date.parse(w.day.checkOutAt)).toBe(Date.parse(phoneOut));
    // breaks and field work work on that day: refused as for any checked-out day (no "Not found", no wrong time)
    await expect(actions.attendanceBreak('start', LOC)).rejects.toMatchObject({ code: expect.any(String) });
  });

  it('background: the window the OS task records in is closed; positions after the check-out are not stored', async () => {
    const { phoneOut } = await t1Day();
    await trackingOn();
    useApp.setState({ online: true });
    await actions.syncTracking();
    expect((await loadTrackingWindow()).active).toBe(false);
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const r = await persistSamples([sample(at(phoneOut, 1)), sample(at(phoneOut, 2))]);
    expect(r.stored).toBe(0);
    expect(mem.rows).toHaveLength(0);
    setGpsStoreForTests(null);
  });

  it('after a restart: no tracking', async () => {
    await t1Day();
    await trackingOn();
    actions.dispose();
    useApp.setState({ online: false });
    await actions.start();
    await actions.syncTracking();
    expect(useApp.getState().tracker.running).toBe(false);
    expect((await loadTrackingWindow()).active).toBe(false);
  });

  it('points after the phone\'s check-out are deleted and never sent; points before it go as before', async () => {
    // (the store the check-out saw: its newest point id is kept with the check-out)
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const { inAt, phoneOut, out } = await t1Day();
    // the position taken at the check-out itself is a working point (it may be sent); later ones are off duty
    const lastId = Number(out.localChange?.lastPointId);
    expect(Number.isFinite(lastId)).toBe(true);
    const before = [at(inAt, 1), at(inAt, 2)];
    const after = [at(phoneOut, 1), at(phoneOut, 3)];
    await trackingBuffer().add([...before, ...after].map(sample));
    const sent: string[] = [];
    jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => {
      sent.push(...b.samples.map((x) => new Date(Date.parse(x.recordedAt)).toISOString()));
      return { received: b.samples.length, stored: b.samples.length, active: false, inactiveReason: null };
    });
    useApp.setState({ online: true });
    await actions.uploadGps(true);
    expect(sent.filter((t) => t >= phoneOut)).toEqual([]);
    // after the check-out: deleted; before it: still on the phone or sent (held as before, R1) — never lost
    expect(mem.rows.filter((r) => r.t >= phoneOut && r.id > lastId)).toEqual([]);
    expect([...sent, ...mem.rows.map((r) => r.t)].filter((t) => before.includes(t)).sort()).toEqual(expect.arrayContaining(before));
    // a point recorded later (the OS task) is not kept either
    await trackingBuffer().add([sample(at(phoneOut, 9))]);
    await actions.uploadGps(true);
    expect(sent.filter((t) => t >= phoneOut)).toEqual([]);
    expect(mem.rows.filter((r) => r.t >= phoneOut && r.id > lastId)).toEqual([]);
    setGpsStoreForTests(null);
  });

  it('the Attendance screen: the phone\'s check-out "not on the server yet", no Check out, no Start break, the way to Sync', async () => {
    const { phoneOut } = await t1Day();
    render(<AttendanceScreen />);
    const card = await screen.findByTestId('attendance-checkout-not-on-server', {}, { timeout: 8000 });
    expect(within(card).getByText(tr('attendance.checkOutNotOnServer', { time: formatTime(phoneOut, 'en') }))).toBeTruthy();
    expect(screen.queryByTestId('attendance-check-out')).toBeNull();
    expect(screen.queryByTestId('attendance-break-start')).toBeNull();
    expect(screen.queryByTestId('attendance-done')).toBeNull();
    fireEvent.press(within(card).getByTestId('attendance-checkout-issues'));
    expect((router as unknown as { navigate: jest.Mock }).navigate).toHaveBeenLastCalledWith({ pathname: '/(app)/(tabs)/sync', params: { tab: 'failed', at: expect.any(String) } });
    for (const l of [en, hi, mr]) {
      const a = (l as unknown as { attendance: Record<string, string> }).attendance;
      expect(a.checkOutNotOnServer).toContain('{{time}}');
      expect(a.checkOutNotOnServerOpen).toBeTruthy();
    }
  });
});

describe('round 8 T1: what must keep working (one rule, CLOSED_ON_PHONE_SQL)', () => {
  const D = () => todayStr();
  const prev = () => new Date(Date.parse(`${D()}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const h = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - 5.5 * 3_600_000 + n * 3_600_000).toISOString();
  async function row(id: string, date: string, inAt: string, outAt: string | null, version: number | null = 1) {
    const me = useApp.getState().bootstrap!.user.id;
    await (await getDb()).runAsync('INSERT INTO attendance (id, user_id, date, check_in_at, check_out_at, version, updated_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, \'{}\')', [id, me, date, inAt, outAt, version, Date.now()]);
  }
  let seq = 1000;
  async function op(id: string, entityId: string, kind: 'in' | 'out', at: string, status: string, extra: { date?: string; resolution?: string } = {}) {
    const payload = kind === 'in' ? { date: extra.date, checkInAt: at } : { checkOut: true };
    await (await getDb()).runAsync(
      'INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at, local_change, resolution) VALUES (?, ?, \'attendance\', ?, ?, ?, ?, ?, 1, 1, ?, ?)',
      [id, ++seq, entityId, kind === 'in' ? 'CREATE' : 'UPDATE', JSON.stringify(payload), status, at, kind === 'out' ? JSON.stringify({ checkOutAt: at }) : null, extra.resolution ?? null],
    );
  }
  const me = () => useApp.getState().bootstrap!.user.id;

  it('T1 rows: the server\'s open copy is not the open day; the phone\'s row (with its check-out) is the day', async () => {
    await row('own', D(), h(D(), 9), h(D(), 18), null);
    await row('srv', D(), h(D(), 9), null);
    await op('o-in', 'own', 'in', h(D(), 9), 'FAILED', { date: D() });
    await op('o-out', 'own', 'out', h(D(), 18), 'FAILED');
    expect(await repos.attendance.openDay(D(), me())).toBeNull();
    expect((await repos.attendance.forDate(D(), me()))?.id).toBe('own');
  });

  it('a check-out the person removed: the day is open again (tracking may start)', async () => {
    await row('own', D(), h(D(), 9), null, null);
    await row('srv', D(), h(D(), 9), null);
    await op('o-out', 'own', 'out', h(D(), 18), 'SYNCED', { resolution: 'DISCARDED' });
    expect((await repos.attendance.openDay(D(), me()))?.id).toBeDefined();
    expect(offDutyRanges(await ops(), [])).toEqual([]);
  });

  it('a new check-in the next day, and a second check-in of the same date after the check-out, are open', async () => {
    await row('own', prev(), h(prev(), 9), h(prev(), 18), null);
    await row('srv', prev(), h(prev(), 9), null);
    await op('o-out', 'own', 'out', h(prev(), 18), 'FAILED');
    await row('next', D(), h(D(), 9), null, null);
    await op('n-in', 'next', 'in', h(D(), 9), 'QUEUED', { date: D() });
    expect((await repos.attendance.openDay(D(), me()))?.id).toBe('next');
    // the off-duty time of the old check-out ends at the new check-in (these ops carry no newest point, like an older
    // build's: held, never deleted — review of 7eb7d14 (3, 4))
    expect(offDutyRanges(await ops(), [])).toEqual([{ from: h(prev(), 18), until: h(D(), 9), keep: true }]);
    // second session of the same date
    await (await getDb()).runAsync('DELETE FROM attendance WHERE id = ?', ['next']);
    await row('second', prev(), h(prev(), 19), null, null);
    expect((await repos.attendance.openDay(D(), me()))?.id).toBe('second');
  });

  it('a night shift: the day begun yesterday stays open today; its own check-out after midnight closes it', async () => {
    await row('night', prev(), h(prev(), 22), null, null);
    await op('night-in', 'night', 'in', h(prev(), 22), 'SYNCED', { date: prev() });
    expect((await repos.attendance.openDay(D(), me()))?.id).toBe('night');
    await op('night-out', 'night', 'out', h(D(), 6), 'QUEUED');
    await (await getDb()).runAsync('UPDATE attendance SET check_out_at = ? WHERE id = ?', [h(D(), 6), 'night']);
    expect(await repos.attendance.openDay(D(), me())).toBeNull();
    // the night's off-duty time starts at its check-out, not at midnight
    expect(offDutyRanges(await ops(), [])).toEqual(HAS_RULE ? [{ from: h(D(), 6), until: null, keep: true }] : []);
  });

  it('a day the server closed, and a normal check-out waiting offline: not open; the day shows its check-out', async () => {
    await row('closed', D(), h(D(), 9), h(D(), 23.9));
    expect(await repos.attendance.openDay(D(), me())).toBeNull();
    await (await getDb()).runAsync('DELETE FROM attendance', []);
    await row('own', D(), h(D(), 9), h(D(), 18), null);
    await op('o-out', 'own', 'out', h(D(), 18), 'QUEUED');
    expect(await repos.attendance.openDay(D(), me())).toBeNull();
    expect((await repos.attendance.forDate(D(), me()))?.checkOutAt).toBe(h(D(), 18));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Review of 50789b7: "keep the server's check-out" never removes on a day it could not read again
// ---------------------------------------------------------------------------------------------------------------
async function openKeepDialog() {
  const r = await earlierOnServer(false);
  const view = await issuesTab();
  const card = (await waitFor(() => {
    const c = cardWith('op-server-has-earlier-check-out');
    expect(c.length).toBe(1);
    return c;
  }, { timeout: 8000 }))[0]!;
  let confirm: (() => void) | undefined;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    confirm = buttons?.find((b) => b.style === 'destructive')?.onPress as (() => void) | undefined;
  });
  await act(async () => fireEvent.press(within(card).getByTestId('op-keep-server-check-out')));
  expect(confirm).toBeDefined();
  // meanwhile the server's day gets another (still earlier) check-out
  const other = new Date(Date.parse(r.serverOut) + 2 * 60_000).toISOString();
  const second = await actions.requestCorrection({ date: r.date, kind: 'WRONG_TIME', requestedCheckInAt: r.inAt, requestedCheckOutAt: other, reasonCode: 'FORGOT_CHECK_IN' });
  await sync();
  await decide(second, 'APPROVED');
  useApp.setState({ online: true });
  alert.mockClear();
  return { ...r, view, alert, confirm: confirm! };
}

describe('review of 50789b7: the server\'s day must be read again before "keep" removes anything', () => {
  it('the read fails: nothing is removed, and the person is told in their language (never the error\'s own text)', async () => {
    const { date, ci, out, view, alert, confirm } = await openKeepDialog();
    jest.spyOn(api, 'syncPull').mockRejectedValue(new Error('socket hang up'));
    await act(async () => void confirm());
    await waitFor(() => expect(alert).toHaveBeenCalledWith(tr('sync.keepServerCheckOutTitle'), tr('sync.keepServerCheckOutNotRead', { date: formatDate(date, 'en') })), { timeout: 8000 });
    expect(JSON.stringify(alert.mock.calls)).not.toMatch(/The day could not be read|socket hang up|NETWORK_ERROR/);
    const after = await ops();
    expect(after.find((o) => o.operationId === ci.operationId)?.status).toBe('FAILED');
    expect(after.find((o) => o.operationId === out.operationId)?.status).toBe('FAILED');
    for (const l of [en, hi, mr]) expect((l as unknown as { sync: Record<string, string> }).sync.keepServerCheckOutNotRead).toContain('{{date}}');
    view.unmount();
  });

  it('only the attendance data could not be read (the rest of the sync went well): counts as failed, nothing is removed', async () => {
    const { date, ci, out, view, alert, confirm } = await openKeepDialog();
    const real = authz.canPullDataset;
    jest.spyOn(authz, 'canPullDataset').mockImplementation((b, ds) => ds !== 'attendance' && real(b, ds));
    await act(async () => void confirm());
    await waitFor(() => expect(alert).toHaveBeenCalledWith(tr('sync.keepServerCheckOutTitle'), tr('sync.keepServerCheckOutNotRead', { date: formatDate(date, 'en') })), { timeout: 8000 });
    const after = await ops();
    expect(after.find((o) => o.operationId === ci.operationId)?.status).toBe('FAILED');
    expect(after.find((o) => o.operationId === out.operationId)?.status).toBe('FAILED');
    view.unmount();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Review of 47f1fda: a check-out refused as earlier than an event of the day (BEFORE_LAST_EVENT) leaves the day open
// ---------------------------------------------------------------------------------------------------------------
const earlyAnswer = (op: PushRequestItem): PushResult | null =>
  op.entity === 'attendance' && (op.payload as { checkOut?: boolean })?.checkOut
    ? ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'The check-out is earlier than an event already recorded for the day', details: { issues: [{ path: 'clientTime', code: 'BEFORE_LAST_EVENT', params: {} }] } } } as unknown as PushResult)
    : null;

describe('review of 47f1fda: an early check-out (BEFORE_LAST_EVENT) never counts as "not at work"', () => {
  it('the SQL and the JS meaning of "early" agree on every kind of row', async () => {
    const d = await getDb();
    const issues = (code: unknown) => JSON.stringify({ issues: [{ path: 'clientTime', code }] });
    const rows: [string, string, string, string, string | null, string | null][] = [
      // op, status, payload, error code, error details, label
      ['UPDATE', 'FAILED', '{"checkOut":true}', 'VALIDATION_FAILED', issues('BEFORE_LAST_EVENT'), 'early'],
      ['UPDATE', 'FAILED', '{"checkOut":true}', 'VALIDATION_FAILED', JSON.stringify({ issues: ['x', 5, null, { code: 'BEFORE_LAST_EVENT' }] }), 'mixed issues'],
      ['UPDATE', 'FAILED', '{"checkOut":true}', 'VALIDATION_FAILED', issues('OTHER'), 'other issue'],
      ['UPDATE', 'FAILED', '{"checkOut":true}', 'VALIDATION_FAILED', JSON.stringify({ issues: 'BEFORE_LAST_EVENT' }), 'not an array'],
      ['UPDATE', 'FAILED', '{"checkOut":true}', 'VALIDATION_FAILED', '"BEFORE_LAST_EVENT"', 'a string'],
      ['UPDATE', 'FAILED', '{"checkOut":true}', 'VALIDATION_FAILED', null, 'no details'],
      ['UPDATE', 'FAILED', '{"checkOut":true}', 'INVALID_TRANSITION', issues('BEFORE_LAST_EVENT'), 'other code'],
      ['UPDATE', 'QUEUED', '{"checkOut":true}', 'VALIDATION_FAILED', issues('BEFORE_LAST_EVENT'), 'queued again'],
      ['UPDATE', 'FAILED', '{"checkOut":false}', 'VALIDATION_FAILED', issues('BEFORE_LAST_EVENT'), 'no check-out'],
      ['UPDATE', 'FAILED', '{}', 'VALIDATION_FAILED', issues('BEFORE_LAST_EVENT'), 'no flag'],
      ['ACTION', 'FAILED', '{"checkOut":true}', 'VALIDATION_FAILED', issues('BEFORE_LAST_EVENT'), 'an action'],
    ];
    let i = 0;
    for (const [op, status, payload, code, details] of rows) {
      i += 1;
      await d.runAsync(
        'INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at, last_error_code, last_error_details) VALUES (?, ?, \'attendance\', ?, ?, ?, ?, ?, 1, 1, ?, ?)',
        [`p-${i}`, 5000 + i, `e-${i}`, op, payload, status, new Date().toISOString(), code, details],
      );
    }
    const sqlEarly = new Set((await d.getAllAsync<{ id: string }>(`SELECT o.operation_id AS id FROM outbox o WHERE ${EARLY_CHECK_OUT_SQL('o')}`, [])).map((r) => r.id));
    const all = (await ops()).filter((o) => o.operationId.startsWith('p-'));
    expect(all).toHaveLength(rows.length);
    for (const o of all) expect([o.operationId, sqlEarly.has(o.operationId)]).toEqual([o.operationId, earlyCheckOut(o)]);
    expect([...sqlEarly].sort()).toEqual(['p-1', 'p-2']);
  });

  for (const night of [false, true]) {
    it(`${night ? 'a day carried past midnight' : 'the same day'}: the day stays open, points are kept and sent, checking out again works`, async () => {
      useApp.setState({ online: true });
      server();
      await actions.attendanceCheckIn(LOC);
      await sync();
      const d = await getDb();
      const row = (await actions.workingDay()).day!;
      const prev = new Date(Date.parse(`${todayStr()}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      await d.runAsync('UPDATE attendance SET check_in_at = ?, date = ? WHERE id = ?', [new Date(Date.now() - 4 * 3_600_000).toISOString(), night ? prev : row.date, row.id]);
      useApp.setState({ online: false });
      await actions.attendanceCheckOut(LOC);
      server(earlyAnswer);
      await sync();
      await sync();
      const early = (await ops()).find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
      expect(earlyCheckOut(early)).toBe(true);
      const me = useApp.getState().bootstrap!.user.id;
      // the day is open again on the phone (reopenEarlyCheckOuts) and by the rule
      expect((await repos.attendance.openDay(todayStr(), me))?.id).toBe(row.id);
      expect(offDutyRanges(await ops(), [])).toEqual([]);
      await trackingOn();
      await actions.syncTracking();
      expect(useApp.getState().tracker.running).toBe(true);
      // points recorded after the reopening are kept and sent
      const mem = new MemorySampleStore();
      setGpsStoreForTests(mem);
      const sent: string[] = [];
      jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => {
        sent.push(...b.samples.map((x) => x.recordedAt));
        return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null };
      });
      const pts = [1, 2, 3].map((m) => new Date(Date.now() + m * 60_000).toISOString());
      await trackingBuffer().add(pts.map(sample));
      useApp.setState({ online: true });
      await actions.uploadGps(true);
      expect(sent.map((t) => Date.parse(t)).sort()).toEqual(pts.map((t) => Date.parse(t)));
      setGpsStoreForTests(null);
      // checking out again works, and nothing waits for ever on the early check-out
      server();
      useApp.setState({ online: false });
      await actions.attendanceCheckOut(LOC); // throws NOT_CHECKED_IN when the day is not open
      await sync();
      await sync();
      const after = (await ops()).filter((o) => o.entity === 'attendance' && o.status !== 'SYNCED' && o.operationId !== early.operationId);
      expect(after.filter((o) => o.dependsOn)).toEqual([]);
      expect((await d.getFirstAsync<{ c: string | null }>('SELECT check_out_at AS c FROM attendance WHERE id = ?', [row.id]))?.c).toBeTruthy();
      expect(await repos.attendance.openDay(todayStr(), me)).toBeNull();
      await actions.syncTracking();
      expect(useApp.getState().tracker.running).toBe(false);
    });
  }
});
