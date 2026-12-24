/**
 * Phase 11, small fixes left from Phase 10 (docs/GAPS.md rows of 2026-12-24 and PHASE10_TEST_REPORT2 part 9), on the
 * real migrations (node:sqlite stand-in), the real engine, the app's GPS buffer and the mock with the server's rules.
 *  G1 the "closed on this phone" rule and the clock: a phone clock behind by more than the time worked; a clock set
 *     back just before a refused check-out (only points stored after the check-out are off duty); one DELETE.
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
async function t1Day(beforeCheckOut?: () => Promise<void>, afterCheckOut?: () => Promise<void>) {
  const date = await markedToday();
  await actions.attendanceCheckIn(LOC);
  const inAt = await checkInEarlier(120);
  server();
  await sync();
  const corr = await actions.requestCorrection({ date, kind: 'MISSED_CHECK_IN', requestedCheckInAt: inAt, reasonCode: 'FORGOT_CHECK_IN' });
  await sync();
  useApp.setState({ online: false });
  await beforeCheckOut?.();
  await actions.attendanceCheckOut(LOC);
  await afterCheckOut?.();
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

/** The phone's check-out op made with another clock time (`iso`): its client time and the time kept on the phone. */
async function checkOutClock(operationId: string, iso: string) {
  await (await getDb()).runAsync(
    "UPDATE outbox SET client_time = ?, local_change = json_set(local_change, '$.checkOutAt', ?), updated_at = updated_at + 1 WHERE operation_id = ?",
    [iso, iso, operationId],
  );
}
function batches() {
  const sent: string[] = [];
  jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => {
    sent.push(...b.samples.map((x) => new Date(Date.parse(x.recordedAt)).toISOString()));
    return { received: b.samples.length, stored: b.samples.length, active: false, inactiveReason: null };
  });
  return sent;
}

describe('G1 the "closed on this phone" rule and the clock', () => {
  afterEach(() => setGpsStoreForTests(null));

  it('(1) phone clock behind by more than the time worked: the check-out time is before the server\'s check-in — still closed, no tracking', async () => {
    const t = await t1Day();
    await checkOutClock(t.out.operationId, at(t.inAt, -30));
    await trackingOn();
    useApp.setState({ online: true });
    await actions.syncTracking();
    expect(await repos.attendance.openDay(todayStr(), t.me)).toBeNull();
    expect(useApp.getState().tracker.running).toBe(false);
    expect(useApp.getState().tracker.reason).toBe('CHECKED_OUT');
  });

  it('(1) a check-in made on this phone after the check-out (a second session) stays open, whatever the clock', async () => {
    const t = await t1Day();
    // the phone's clock behind: the new check-in's time is before the server's check-in of the day
    const d = await getDb();
    const me = t.me;
    await d.runAsync("INSERT INTO attendance (id, user_id, date, check_in_at, check_out_at, version, updated_at, data) VALUES ('second', ?, ?, ?, NULL, NULL, ?, '{}')", [me, t.date, at(t.inAt, -20), Date.now()]);
    await d.runAsync("INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at) VALUES ('second-in', 999999, 'attendance', 'second', 'CREATE', ?, 'QUEUED', ?, 1, 1)", [JSON.stringify({ date: t.date, checkInAt: at(t.inAt, -20) }), at(t.inAt, -20)]);
    expect((await repos.attendance.openDay(todayStr(), me))?.id).toBe('second');
  });

  it('(2) clock set back just before a check-out that is then refused: working points stay; only later ones are deleted', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    // four working points, stored before the check-out, from the last 50 minutes
    const working = [50, 40, 30, 10].map((m) => new Date(Date.now() - m * 60_000).toISOString());
    // nothing reaches the server until the end (no connection for the points)
    jest.spyOn(api, 'trackingBatch').mockRejectedValue(Object.assign(new Error('offline'), { status: 503 }));
    await t1Day(
      async () => void (await trackingBuffer().add(working.map(sample))),
      // the phone's clock was an hour behind at the check-out
      async () => {
        const out = (await ops()).find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
        await checkOutClock(out.operationId, new Date(Date.now() - 60 * 60_000).toISOString());
      },
    );
    expect(mem.rows.filter((r) => r.sentAt != null).map((r) => r.t).filter((x) => working.includes(x))).toEqual([]);
    const later = new Date(Date.now() + 60_000).toISOString();
    await trackingBuffer().add([sample(later)]);
    const sent = batches();
    useApp.setState({ online: true });
    await actions.uploadGps(true);
    const kept = [...sent, ...mem.rows.map((r) => r.t)];
    for (const w of working) expect(kept).toContain(w);
    expect(kept).not.toContain(later);
  });

  it('(3) setOffDuty deletes in the store (one call), never loading the points', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const t = await t1Day();
    await trackingBuffer().add([1, 2, 3].map((m) => sample(at(t.phoneOut, m))));
    const since = jest.spyOn(mem, 'since');
    const remove = jest.spyOn(mem, 'remove');
    useApp.setState({ online: true });
    await actions.uploadGps(true);
    expect(since).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(mem.rows.filter((r) => r.sentAt == null && r.t > t.phoneOut)).toEqual([]);
  });
});

describe('G2 (B3) points between the server\'s earlier check-out and the phone\'s later one', () => {
  afterEach(() => setGpsStoreForTests(null));
  /** The card's state, and three points recorded between the two check-outs (stored before the choice). */
  async function between() {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const r = await earlierOnServer(false);
    const mid = (k: number) => new Date(Date.parse(r.serverOut) + ((Date.parse(r.phoneOut) - Date.parse(r.serverOut)) * k) / 4).toISOString();
    const pts = [1, 2, 3].map(mid);
    await trackingBuffer().add(pts.map(sample));
    const sent = batches();
    useApp.setState({ online: true });
    return { ...r, mem, pts, sent };
  }
  const iso = (t: string) => new Date(Date.parse(t)).toISOString();

  it('held while the choice on the card is open', async () => {
    const { pts, sent, mem } = await between();
    await actions.uploadGps(true);
    expect(sent.filter((t) => pts.includes(t))).toEqual([]);
    expect(mem.rows.filter((x) => pts.includes(x.t) && x.sentAt == null)).toHaveLength(3);
    expect(useApp.getState().tracker.heldForCorrection).toBeGreaterThanOrEqual(3);
  });

  it('sent once the later time is approved', async () => {
    const { pts, sent, date, inAt, phoneOut } = await between();
    await actions.uploadGps(true);
    // not before: the server's day then ended earlier and would not keep them
    expect(sent.filter((t) => pts.includes(t))).toEqual([]);
    const corr = await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: inAt, requestedCheckOutAt: phoneOut, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await decide(corr, 'APPROVED');
    await sync();
    await sync();
    await actions.refreshCorrections();
    await actions.uploadGps(true);
    expect(sent.filter((t) => pts.includes(t)).sort()).toEqual(pts.map(iso));
  });

  it('deleted when the person keeps the server\'s time', async () => {
    const { pts, sent, mem, ci, serverOut, phoneOut } = await between();
    await actions.uploadGps(true);
    expect(await actions.keepServerCheckOut(ci.operationId, { serverOut, phoneOut })).toBe('REMOVED');
    await actions.uploadGps(true);
    expect(sent.filter((t) => pts.includes(t))).toEqual([]);
    expect(mem.rows.filter((x) => pts.includes(x.t))).toEqual([]);
  });
});
