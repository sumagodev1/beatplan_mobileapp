/**
 * Phase 11, small fixes left from Phase 10 (docs/GAPS.md rows of 2026-12-24 and PHASE10_TEST_REPORT2 part 9), on the
 * real migrations (node:sqlite stand-in), the real engine, the app's GPS buffer and the mock with the server's rules.
 *  G1 the "closed on this phone" rule and the clock: a phone clock behind by more than the time worked; a clock set
 *     back just before a refused check-out (only points stored after the check-out are off duty); one DELETE.
 *  G2 (B3) points between the server's earlier check-out and the phone's later one: held, then sent or deleted.
 *  G5 the small Sync points: B1 the Issues tab; B2 a correction from any refused check-out; B4 / B5 texts; the second
 *     dialog; no ordinary Remove of a kept check-out; the date of each time on another day; a rejection seen in place.
 */
import '../testing/fixedClock'; // first: see the clock below
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as RN from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { actions, api, engine, repos, setGpsStoreForTests, todayStr, useApp } from '../core/app';
import { MOCK_DECIDE_CORRECTION_KEY, MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n, { formatDate, formatDateTime, formatTime } from '../i18n';
import SyncCentre from '../app/(app)/(tabs)/sync';
import { WaitingComments } from '../ui/taskComments';
import { BreaksCard } from '../ui/attendanceBreaks';
import type { BreakState } from '../core/fieldwork/breaks';
import { KEYS, kv } from '../core/storage';
import { queueAs, queuedEntry, unqueue } from '../testing/queued';
import { ApiError } from '../core/api/types';
import { sessionVault } from '../core/db/sessionVault';
import { MemorySampleStore } from '../core/tracking/buffer';
import { loadTrackingWindow, trackingBuffer, trackingStore } from '../core/tracking/sink';
import * as appModule from '../core/app';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { orgTimeZone, zonedParts } from '../core/orgTime';

// Today, but always from noon (IST): many cases need a day that is some minutes old, which there is none of just after the organization's midnight.
// Set while the first import loads, so that the app, the engine and the mock server are made with this clock: they keep
// the one they find then, and a later jump would put them apart.
jest.mock('../testing/fixedClock', () => {
  const clock = jest.requireActual<typeof import('../testing/fixedClock')>('../testing/fixedClock');
  clock.shiftClockTo(`${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)}T12:00:00+05:30`);
  return clock;
});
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
  // A sync the previous test started with a local write (afterLocalWrite, not awaited) finishes first: else it can
  // push or store that test's correction after the reset below (G5 (8) under load showed the earlier test's request).
  await engine.whenIdle(15_000);
  for (let i = 0; i < 150 && useApp.getState().syncing; i++) await new Promise((r) => setTimeout(r, 100));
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

  it('(1) …and the points after such a check-out are off duty: the day\'s own check-in is no "next check-in"', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    jest.spyOn(api, 'trackingBatch').mockRejectedValue(Object.assign(new Error('offline'), { status: 503 }));
    // the phone's clock behind at the check-out: its time 30 minutes before the day's check-in
    const t = await t1Day(undefined, async () => {
      const all = await ops();
      const out = all.find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
      const ci = all.find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
      await checkOutClock(out.operationId, at(String(ci.payload.checkInAt), -30));
    });
    const later = new Date(Date.now() + 60_000).toISOString();
    await trackingBuffer().add([sample(later)]);
    const sent = batches();
    useApp.setState({ online: true });
    await actions.uploadGps(true);
    expect(appModule.offDutyRanges(await ops(), [{ id: 'server-row', date: t.date, checkInAt: t.inAt }])).toEqual([expect.objectContaining({ from: at(t.inAt, -30), until: null })]);
    expect([...sent, ...mem.rows.map((r) => r.t)]).not.toContain(later);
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

  /**
   * Review of 7eb7d14 (1): keeping the server's time deletes nothing on the phone — the two times are on different
   * clocks. The points go up; the server keeps only what lies in its day. `serverKeeps` is the server's rule
   * (beatplan_back tracking.service.ts ingest): the batch's device time against its own clock gives the skew, ignored up to
   * 2 minutes, and a point is stored only inside a check-in … check-out interval of the day.
   */
  const SKEW_IGNORE_MS = 2 * 60_000;
  const serverKeeps = (phoneT: string, skewMs: number, dayIn: string, dayOut: string) => {
    const t = Date.parse(phoneT) - (Math.abs(skewMs) > SKEW_IGNORE_MS ? skewMs : 0);
    return t >= Date.parse(dayIn) && t <= Date.parse(dayOut);
  };
  for (const [name, skewMin] of [['an hour ahead', 60], ['90 seconds ahead', 1.5], ['right', 0]] as const) {
    it(`kept server's time, phone clock ${name}: points of the server's day arrive, none after its check-out is stored, nothing deleted`, async () => {
      const mem = new MemorySampleStore();
      setGpsStoreForTests(mem);
      const r = await earlierOnServer(false);
      // the phone's points are never stamped in its own future: on a short day (00:30 on the organization's clock) an
      // hour ahead becomes as much as the day leaves — still well over the server's 2-minute tolerance
      const skew = skewMin > 2 ? Math.min(skewMin * 60_000, Date.now() - Date.parse(r.serverOut) - 60_000) : skewMin * 60_000;
      if (skewMin > 2) expect(skew).toBeGreaterThan(5 * 60_000);
      // the person worked through the server's day (real time; at 00:30 on the organization's clock that day is short);
      // the phone stamps its own (skewed) clock
      const dayMs = Date.parse(r.serverOut) - Date.parse(r.inAt);
      const work = [0.2, 0.4, 0.6, 0.8].map((f) => new Date(Date.parse(r.inAt) + Math.round(f * dayMs) + skew).toISOString());
      const after = [1, 5, 10].map((m) => new Date(Date.parse(r.serverOut) + m * 60_000 + skew).toISOString());
      await trackingBuffer().add([...work, ...after].map(sample));
      const sent: string[] = [];
      jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => {
        sent.push(...b.samples.map((x) => new Date(Date.parse(x.recordedAt)).toISOString()));
        return { received: b.samples.length, stored: b.samples.length, active: false, inactiveReason: null };
      });
      useApp.setState({ online: true });
      expect(await actions.keepServerCheckOut(r.ci.operationId, { serverOut: r.serverOut, phoneOut: r.phoneOut })).toBe('REMOVED');
      await actions.uploadGps(true);
      const stored = sent.filter((t) => serverKeeps(t, skew, r.inAt, r.serverOut));
      // nothing deleted on the phone: every point went up, none is left behind
      expect(sent.filter((t) => work.includes(t)).sort()).toEqual([...work].sort());
      expect(mem.rows.filter((x) => [...work, ...after].includes(x.t) && x.sentAt == null)).toEqual([]);
      // the server keeps no point after its check-out …
      expect(stored.filter((t) => after.includes(t))).toEqual([]);
      // … and the work inside its day (with a skew under 2 minutes, the last minute stamped after it is the server's call)
      expect(stored.filter((t) => work.includes(t)).length).toBeGreaterThanOrEqual(skewMin > 0 && skewMin < 2 ? 3 : 4);
    });
  }
  it('kept server\'s time, phone clock 90 seconds BEHIND: the server\'s own 2-minute tolerance may keep a point stamped up to 90 s after its check-out', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const r = await earlierOnServer(false);
    const skew = -90_000;
    const after = new Date(Date.parse(r.serverOut) + 60_000 + skew).toISOString(); // 1 minute after, real time
    await trackingBuffer().add([sample(after)]);
    const sent = batches();
    useApp.setState({ online: true });
    await actions.keepServerCheckOut(r.ci.operationId, { serverOut: r.serverOut, phoneOut: r.phoneOut });
    await actions.uploadGps(true);
    expect(sent).toContain(after);
    expect(serverKeeps(after, skew, r.inAt, r.serverOut)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// G5 the small Sync points (simulator round 9 B1 B2 B4 B5; review of 50789b7 (1) (2) (4); rounds 7 / 8)
// ---------------------------------------------------------------------------------------------------------------
describe('review of 7eb7d14 (3, 4): an off-duty time never deletes on a guess', () => {
  afterEach(() => setGpsStoreForTests(null));
  /** Yesterday's day checked in and out on this phone, the check-out still waiting (offline). */
  async function yesterdayOutWaiting() {
    await actions.attendanceCheckIn(LOC);
    await actions.attendanceCheckOut(LOC);
    const d = await getDb();
    const y = new Date(Date.parse(`${todayStr()}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const out = (await ops()).find((o) => o.payload.checkOut === true)!;
    const yOut = new Date(Date.now() - 15 * 3_600_000).toISOString();
    await d.runAsync('UPDATE attendance SET date = ?, check_in_at = ?, check_out_at = ?', [y, at(yOut, -500), yOut]);
    await d.runAsync("UPDATE outbox SET payload = json_set(payload, '$.date', ?, '$.checkInAt', ?), client_time = ? WHERE op = 'CREATE'", [y, at(yOut, -500), at(yOut, -500)]);
    await checkOutClock(out.operationId, yOut);
    return { d, yOut };
  }
  it('the clock was 3 h ahead at today\'s check-in and then put right: today\'s points stay and go up', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const { d, yOut } = await yesterdayOutWaiting();
    const night = [at(yOut, 60), at(yOut, 120)]; // off duty: recorded after yesterday's check-out, before today's check-in
    await trackingBuffer().add(night.map(sample));
    await actions.attendanceCheckIn(LOC);
    const ci = (await ops()).find((o) => o.op === 'CREATE' && o.payload.date === todayStr())!;
    const shown = new Date(Date.now() + 3 * 3_600_000).toISOString();
    await d.runAsync('UPDATE attendance SET check_in_at = ? WHERE id = ?', [shown, ci.entityId]);
    await d.runAsync("UPDATE outbox SET payload = json_set(payload, '$.checkInAt', ?), client_time = ?, updated_at = updated_at + 1 WHERE operation_id = ?", [shown, shown, ci.operationId]);
    const work = [1, 20, 60, 120].map((m) => new Date(Date.now() + m * 60_000).toISOString()); // after the clock was put right
    await trackingBuffer().add(work.map(sample));
    await trackingOn();
    await actions.syncTracking();
    expect(mem.rows.filter((x) => work.includes(x.t)).length).toBe(4);
    // the night between the two days is still sure on both ends (by place): deleted as before
    expect(mem.rows.filter((x) => night.includes(x.t))).toEqual([]);
    expect(appModule.offDutyRanges(await ops(), [])).toEqual([expect.objectContaining({ untilId: expect.any(Number) })]);
    expect(appModule.offDutyRanges(await ops(), [])[0]!.keep).toBeUndefined();
  });
  it('the day ends at a check-in made elsewhere (a time on the server\'s clock): the points are held, not deleted', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    const { yOut } = await yesterdayOutWaiting();
    const pts = [at(yOut, 60), at(yOut, 600)];
    await trackingBuffer().add(pts.map(sample));
    const ranges = appModule.offDutyRanges(await ops(), [{ id: 'other-device-day', date: todayStr(), checkInAt: at(yOut, 300) }]);
    expect(ranges).toEqual([expect.objectContaining({ until: at(yOut, 300), keep: true })]);
    await trackingBuffer().setOffDuty(ranges);
    expect(mem.rows.filter((x) => pts.includes(x.t)).length).toBe(2);
  });
  it('a check-out queued by an older build (no newest point stored with it): held, not deleted', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    await actions.attendanceCheckIn(LOC);
    const pts = [1, 10].map((m) => new Date(Date.now() + m * 60_000).toISOString());
    await actions.attendanceCheckOut(LOC);
    const out = (await ops()).find((o) => o.payload.checkOut === true)!;
    await (await getDb()).runAsync("UPDATE outbox SET local_change = json_remove(local_change, '$.lastPointId'), updated_at = updated_at + 1 WHERE operation_id = ?", [out.operationId]);
    await trackingBuffer().add(pts.map(sample));
    await trackingOn();
    await actions.syncTracking();
    expect(appModule.offDutyRanges(await ops(), [])).toEqual([expect.objectContaining({ until: null, keep: true })]);
    expect(mem.rows.filter((x) => pts.includes(x.t)).length).toBe(2);
  });
  it('a clock set back an hour before a check-out that stays unsent: the working points before it stay', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    await actions.attendanceCheckIn(LOC);
    const work = [50, 40, 30, 10].map((m) => new Date(Date.now() - m * 60_000).toISOString());
    await trackingBuffer().add(work.map(sample));
    await actions.attendanceCheckOut(LOC);
    const out = (await ops()).find((o) => o.payload.checkOut === true)!;
    await checkOutClock(out.operationId, new Date(Date.now() - 60 * 60_000).toISOString());
    await trackingOn();
    await actions.syncTracking();
    expect(mem.rows.filter((x) => work.includes(x.t)).length).toBe(4);
  });
});

describe('second review of 7eb7d14..db2af86 (4): a check-out the server accepted with CLOCK_SKEW', () => {
  afterEach(() => setGpsStoreForTests(null));
  /** Checked in and out, both accepted; the day's record as the server sent it carries `flags`. */
  async function acceptedOut(flags: string[], olderBuild = false) {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    await actions.attendanceCheckIn(LOC);
    const work = [-30, -20].map((m) => new Date(Date.now() + m * 60_000).toISOString());
    await trackingBuffer().add(work.map(sample)); // recorded before the check-out
    await actions.attendanceCheckOut(LOC);
    const out = (await ops()).find((o) => o.payload.checkOut === true)!;
    if (olderBuild) await (await getDb()).runAsync("UPDATE outbox SET local_change = json_remove(local_change, '$.lastPointId'), updated_at = updated_at + 1 WHERE operation_id = ?", [out.operationId]);
    server();
    await sync();
    expect((await ops()).find((o) => o.operationId === out.operationId)!.status).toBe('SYNCED');
    await repos.attendance.setExtras(out.entityId, { ...(await repos.attendance.extras(out.entityId)), flags });
    const outAt = String(out.localChange?.checkOutAt);
    return { mem, work, outAt };
  }
  it('the points stored after the check-out AND recorded after it (both sure) are deleted, never sent; earlier ones go up', async () => {
    const { mem, work, outAt } = await acceptedOut(['CLOCK_SKEW']);
    const after = [at(outAt, 1), at(outAt, 5)];
    await trackingBuffer().add(after.map(sample));
    await trackingOn();
    await actions.uploadGps(true); // the hold is decided again before anything is sent
    expect(mem.rows.filter((x) => after.includes(x.t))).toEqual([]);
    expect(mem.rows.filter((x) => work.includes(x.t) && x.sentAt != null).length).toBe(2);
  });
  it('a point stored after the check-out but with an earlier time (the clock set back) is not sure: sent as before', async () => {
    const { mem, outAt } = await acceptedOut(['CLOCK_SKEW']);
    const back = [at(outAt, -40)];
    await trackingBuffer().add(back.map(sample));
    await trackingOn();
    await actions.uploadGps(true); // the hold is decided again before anything is sent
    expect(mem.rows.filter((x) => back.includes(x.t) && x.sentAt != null).length).toBe(1);
  });
  it('a check-out queued by an older build (no newest point): nothing deleted, sent as before', async () => {
    const { mem, outAt } = await acceptedOut(['CLOCK_SKEW'], true);
    const after = [at(outAt, 1)];
    await trackingBuffer().add(after.map(sample));
    await trackingOn();
    await actions.uploadGps(true); // the hold is decided again before anything is sent
    expect(mem.rows.filter((x) => after.includes(x.t) && x.sentAt != null).length).toBe(1);
    expect(appModule.offDutyRanges(await ops(), [], new Set((await ops()).filter((o) => o.payload.checkOut === true).map((o) => o.operationId)))).toEqual([]);
  });
  it('without the flag nothing changes (the server stores only points inside its own check-in … check-out)', async () => {
    const { mem, outAt } = await acceptedOut([]);
    const after = [at(outAt, 1)];
    await trackingBuffer().add(after.map(sample));
    await trackingOn();
    await actions.uploadGps(true); // the hold is decided again before anything is sent
    expect(mem.rows.filter((x) => after.includes(x.t) && x.sentAt != null).length).toBe(1);
  });
});

describe('backend b2e4d64 / 58f69c9: ALREADY_SAVED is done, RESULT_UNKNOWN never drops a queued entry', () => {
  const saved = () => new ApiError('CONFLICT', 'Already saved', false, { reason: 'ALREADY_SAVED' }, 409);
  const unknown = (retryable: boolean) => new ApiError('INTERNAL_ERROR', 'Result unknown', retryable, { reason: 'RESULT_UNKNOWN' }, 503);
  let before: Pick<ReturnType<typeof useApp.getState>, 'bootstrap' | 'me' | 'needsProfileConfirm' | 'consentStale' | 'disclosureDeferred' | 'disclosureTextUpdated'>;
  beforeEach(() => {
    const st = useApp.getState();
    before = { bootstrap: st.bootstrap, me: st.me, needsProfileConfirm: st.needsProfileConfirm, consentStale: st.consentStale, disclosureDeferred: st.disclosureDeferred, disclosureTextUpdated: st.disclosureTextUpdated };
    useApp.setState({ online: true });
  });
  // whatever a test leaves queued (or a refusal changed) never reaches the tests after it
  afterEach(async () => {
    for (const k of [KEYS.pendingProfileConfirm, KEYS.pendingTrackingConsent, KEYS.pendingLocationDisclosure] as const) await unqueue(k);
    await sessionVault.setJSON(KEYS.bootstrap, before.bootstrap);
    useApp.setState({ ...before, profileConfirmQueued: false, consentQueued: false, disclosureQueued: false });
  });

  describe('profile confirmation', () => {
    const queue = () => queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', idempotencyKey: 'pk-1' });
    const me = async (confirmed: boolean, user: { name?: string; email?: string | null } = { name: 'Ravi K' }) => {
      const real = await api.me();
      return { ...real, user: { ...real.user, ...user, profileConfirmedAt: confirmed ? '2026-12-24T06:00:00.000Z' : null } };
    };
    it('ALREADY_SAVED: done — the queue is empty and the profile counts as confirmed', async () => {
      await queue();
      useApp.setState({ profileConfirmQueued: true });
      const mine = await me(true);
      jest.spyOn(api, 'me').mockResolvedValue(mine);
      jest.spyOn(api, 'confirmProfile').mockRejectedValue(saved());
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
      expect(useApp.getState()).toMatchObject({ profileConfirmQueued: false, needsProfileConfirm: false });
    });
    it('RESULT_UNKNOWN retryable: kept with its key; not retryable: the server decides (not confirmed → kept, confirmed → done)', async () => {
      await queue();
      useApp.setState({ needsProfileConfirm: false, profileConfirmQueued: true }); // answered on the phone, waiting to go
      const confirm = jest.spyOn(api, 'confirmProfile').mockRejectedValue(unknown(true));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ idempotencyKey: 'pk-1' });
      confirm.mockRejectedValue(unknown(false));
      const meSpy = jest.spyOn(api, 'me').mockResolvedValue(await me(false));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ idempotencyKey: 'pk-1' });
      expect(useApp.getState().needsProfileConfirm).toBe(false); // never sent back to "ask again"
      meSpy.mockResolvedValue(await me(true));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
    });
    it('third review of 12f7f38 (7): confirmed on the server with another name or e-mail → not this confirmation, kept', async () => {
      await queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', email: 'ravi@example.com', idempotencyKey: 'pk-2' });
      useApp.setState({ needsProfileConfirm: false, profileConfirmQueued: true });
      jest.spyOn(api, 'confirmProfile').mockRejectedValue(unknown(false));
      const meSpy = jest.spyOn(api, 'me').mockResolvedValue(await me(true, { name: 'Ravi Kumar', email: 'ravi@example.com' }));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ idempotencyKey: 'pk-2' });
      meSpy.mockResolvedValue(await me(true, { name: 'Ravi K', email: 'old@example.com' }));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ idempotencyKey: 'pk-2' });
      meSpy.mockResolvedValue(await me(true, { name: 'Ravi K', email: 'Ravi@Example.com' }));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
    });
    it('third review of 12f7f38 (7): a queued correction request is never concluded "done" from the profile', async () => {
      await queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', correction: { fields: ['designation'], note: 'wrong' }, idempotencyKey: 'pk-3' });
      useApp.setState({ needsProfileConfirm: false, profileConfirmQueued: true });
      jest.spyOn(api, 'confirmProfile').mockRejectedValue(unknown(false));
      jest.spyOn(api, 'me').mockResolvedValue(await me(true));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ idempotencyKey: 'pk-3', correction: { fields: ['designation'] } });
      expect(useApp.getState().profileConfirmQueued).toBe(true);
    });
    it('third review of 12f7f38 (9): a correction request with only RESULT_UNKNOWN for about a day → asked in the Sync centre, then sent again on request', async () => {
      // the phone clock is moved only for the sends; the screen runs on the real clock (25 h after the first answer)
      const t0 = Date.now() - 25 * 3_600_000;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(t0);
      await queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', correction: { fields: ['designation'], note: null }, idempotencyKey: 'pk-4' });
      useApp.setState({ needsProfileConfirm: false, profileConfirmQueued: true });
      const confirm = jest.spyOn(api, 'confirmProfile').mockRejectedValue(unknown(false));
      jest.spyOn(api, 'me').mockResolvedValue(await me(false));
      await actions.flushProfileConfirm();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ unknownSince: t0 });
      clock.mockReturnValue(t0 + 22 * 3_600_000);
      await actions.flushProfileConfirm();
      expect(confirm).toHaveBeenCalledTimes(2); // within the server's memory of the key: sent again
      expect(await actions.unconfirmedProfileCorrection()).toBeNull();
      clock.mockReturnValue(t0 + 24 * 3_600_000);
      await actions.flushProfileConfirm();
      expect(confirm).toHaveBeenCalledTimes(2); // not sent a second time without a question
      expect(await actions.unconfirmedProfileCorrection()).toMatchObject({ since: t0, fields: ['designation'] });
      clock.mockRestore();
      render(<SyncCentre />);
      expect(await screen.findByTestId('sync-profile-unconfirmed-body')).toHaveTextContent(i18n.t('sync.unconfirmed.profile'));
      expect(screen.getByTestId('sync-profile-unconfirmed-state')).toHaveTextContent(i18n.t('sync.unconfirmed.title'));
      confirm.mockResolvedValue({ profileConfirmedAt: '2026-12-25T06:00:00.000Z', correctionRequest: null });
      await act(async () => fireEvent.press(screen.getByTestId('sync-profile-unconfirmed-resend')));
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(3)); // (encrypted storage: a few more steps)
      expect(confirm.mock.calls[2]![1]).not.toBe('pk-4'); // the server forgot the old key: a new one
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
      await waitFor(() => expect(screen.queryByTestId('sync-profile-unconfirmed')).toBeNull());
    });
    it('third review of 12f7f38 (9): removed by the person → gone from the phone; not confirmed on the server → the confirmation comes again', async () => {
      const t0 = Date.now() - 24 * 3_600_000;
      await queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', correction: { fields: ['designation'], note: null }, idempotencyKey: 'pk-5', unknownSince: t0 });
      useApp.setState({ needsProfileConfirm: false, profileConfirmQueued: true });
      const confirm = jest.spyOn(api, 'confirmProfile');
      jest.spyOn(api, 'me').mockResolvedValue(await me(false));
      expect(await actions.unconfirmedProfileCorrection()).not.toBeNull();
      render(<SyncCentre />);
      const remove = await screen.findByTestId('sync-profile-unconfirmed-discard');
      const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
      await act(async () => fireEvent.press(remove));
      // round 5 (5): asked once more, saying it is gone for good if the server does not have it
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).not.toBeNull();
      const [title, body, buttons] = alert.mock.calls[0] as [string, string, RN.AlertButton[]];
      expect([title, body]).toEqual([i18n.t('sync.unconfirmed.removeTitle'), i18n.t('sync.unconfirmed.removeProfile')]);
      await act(async () => buttons.find((b) => b.style === 'destructive')!.onPress!());
      expect(confirm).not.toHaveBeenCalled();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
      await waitFor(() => expect(useApp.getState()).toMatchObject({ profileConfirmQueued: false, needsProfileConfirm: true }));
      expect(await kv.getItem(KEYS.needsProfileConfirm)).toBe('1');
      await kv.setItem(KEYS.needsProfileConfirm, '0'); // nothing of this reaches the tests after it
    });
    it('round 5 (7): removed offline → the confirmation screen comes back at the next refresh online', async () => {
      const t0 = Date.now() - 24 * 3_600_000;
      const notConfirmed = await me(false);
      await queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', correction: { fields: ['designation'], note: null }, idempotencyKey: 'pk-7', unknownSince: t0 });
      useApp.setState({ needsProfileConfirm: false, profileConfirmQueued: true, online: false });
      const meSpy = jest.spyOn(api, 'me');
      await actions.discardProfileCorrection();
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
      expect(useApp.getState().needsProfileConfirm).toBe(false); // not known yet
      meSpy.mockResolvedValue(notConfirmed);
      await actions.flushProfileConfirm(); // still offline: nothing read
      expect(useApp.getState().needsProfileConfirm).toBe(false);
      useApp.setState({ online: true });
      await actions.flushProfileConfirm(); // the next refresh online
      expect(meSpy).toHaveBeenCalled();
      expect(useApp.getState().needsProfileConfirm).toBe(true);
      expect(await kv.getItem(KEYS.needsProfileConfirm)).toBe('1');
      expect(await kv.getItem(KEYS.profileRecheck)).toBeNull();
      await kv.setItem(KEYS.needsProfileConfirm, '0'); // nothing of this reaches the tests after it
    });
    it('third review of 12f7f38 (9): a confirmation without a correction is not asked about (a repeat sets the same state)', async () => {
      const t0 = Date.parse('2026-12-24T06:00:00.000Z');
      jest.spyOn(Date, 'now').mockReturnValue(t0 + 30 * 3_600_000);
      await queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', idempotencyKey: 'pk-6', unknownSince: t0 });
      useApp.setState({ needsProfileConfirm: false, profileConfirmQueued: true });
      const confirm = jest.spyOn(api, 'confirmProfile').mockRejectedValue(unknown(true));
      await actions.flushProfileConfirm();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(await actions.unconfirmedProfileCorrection()).toBeNull();
    });
    it('third review of 12f7f38 (9): a comment that could not be confirmed says so, with "Send again" and "Remove from phone"', async () => {
      const retry = jest.spyOn(actions, 'retryTaskComment').mockResolvedValue(undefined);
      const discard = jest.spyOn(actions, 'discardTaskComment').mockResolvedValue(undefined);
      const c = { id: 'c-u', taskId: 't-1', body: 'Reached the site', createdAt: '2026-12-23T05:00:00.000Z', state: 'UNCONFIRMED' as const, errorCode: null, errorDetails: null, sentAt: null, unknownSince: 1 };
      render(<WaitingComments comments={[c]} />);
      expect(await screen.findByTestId('task-comment-state-c-u')).toHaveTextContent(i18n.t('sync.unconfirmed.title'));
      expect(screen.getByTestId('task-comment-unconfirmed-c-u')).toHaveTextContent(i18n.t('sync.unconfirmed.comment'));
      fireEvent.press(screen.getByTestId('task-comment-resend-c-u'));
      expect(retry).toHaveBeenCalledWith('c-u');
      const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
      fireEvent.press(screen.getByTestId('task-comment-discard-c-u'));
      // round 5 (5): asked once more; only "Remove from phone" in that question removes it
      expect(discard).not.toHaveBeenCalled();
      const [title, body, buttons] = alert.mock.calls[0] as [string, string, RN.AlertButton[]];
      expect([title, body]).toEqual([i18n.t('sync.unconfirmed.removeTitle'), i18n.t('sync.unconfirmed.removeComment')]);
      buttons.find((b) => b.style === 'cancel')?.onPress?.();
      expect(discard).not.toHaveBeenCalled();
      buttons.find((b) => b.style === 'destructive')!.onPress!();
      expect(discard).toHaveBeenCalledWith('c-u');
    });
    it('round 5 (8): a file the server could not confirm after many tries has a note in the Sync centre', async () => {
      const f = (id: string, tries: number) => ({ id, purpose: 'VISIT_PHOTO' as const, parentType: 'visit', parentId: 'v1', ownerEntityId: 'v1', localUri: `file:///${id}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), fileName: null, capturedAt: null, lat: null, lng: null, status: 'PENDING_UPLOAD' as const, attempts: tries, lastError: 'INTERNAL_ERROR', nextAttemptAt: 0, serverStatus: null, unconfirmedTries: tries, createdAt: 1, updatedAt: 1 });
      jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([f('many', 5), f('few', 4)]);
      const counts = useApp.getState().fileCounts;
      useApp.setState({ fileCounts: { pending: 2, failed: 0, missing: 0, held: 0 } });
      try {
        render(<SyncCentre />);
        expect(await screen.findByTestId('sync-file-many-unconfirmed')).toHaveTextContent(i18n.t('files.unconfirmed', { count: 5 }));
        expect(screen.queryByTestId('sync-file-few-unconfirmed')).toBeNull();
      } finally {
        useApp.setState({ fileCounts: counts });
      }
    });
    it('round 5 (5): later comments of the task say why they wait; other tasks\' comments do not', async () => {
      jest.spyOn(repos.fieldRecords, 'get').mockResolvedValue(null);
      const base = { errorCode: null, errorDetails: null, sentAt: null, unknownSince: null };
      const list = [
        { ...base, id: 'u1', taskId: 't-1', body: 'first', createdAt: '2026-12-23T05:00:00.000Z', state: 'UNCONFIRMED' as const, unknownSince: 1 },
        { ...base, id: 'w1', taskId: 't-1', body: 'second', createdAt: '2026-12-23T06:00:00.000Z', state: 'WAITING' as const },
        { ...base, id: 'w2', taskId: 't-2', body: 'other', createdAt: '2026-12-23T06:00:00.000Z', state: 'WAITING' as const },
      ];
      render(<WaitingComments comments={list} />);
      expect(await screen.findByTestId('task-comment-waits-w1')).toHaveTextContent(i18n.t('sync.unconfirmed.waitsBehind'));
      expect(screen.queryByTestId('task-comment-waits-w2')).toBeNull();
      expect(screen.queryByTestId('task-comment-waits-u1')).toBeNull();
    });
    it('online, the first attempt answers RESULT_UNKNOWN (not retryable): queued with the same key, not an error', async () => {
      await unqueue(KEYS.pendingProfileConfirm);
      const confirm = jest.spyOn(api, 'confirmProfile').mockRejectedValue(unknown(false));
      await expect(actions.confirmProfile({ name: 'Ravi K' })).resolves.toBe('QUEUED');
      const key = confirm.mock.calls[0]![1];
      expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ name: 'Ravi K', idempotencyKey: key });
      await unqueue(KEYS.pendingProfileConfirm);
    });
  });

  describe('tracking consent', () => {
    const body = { disclosureVersion: 'v2', policyHash: 'h-1' };
    const queue = () => queueAs(KEYS.pendingTrackingConsent, { ...body, idempotencyKey: 'ck-1' });
    const config = async (accepted: boolean) => {
      const base = await trackingOn();
      return { ...base, consent: { ...base.consent, ...body, accepted } };
    };
    it('ALREADY_SAVED: done — removed, remembered, the configuration read again', async () => {
      await queue();
      useApp.setState({ consentQueued: true });
      jest.spyOn(api, 'trackingConsent').mockRejectedValue(saved());
      await actions.flushTrackingConsent();
      expect(await queuedEntry(KEYS.pendingTrackingConsent)).toBeNull();
      expect(useApp.getState().consentQueued).toBe(false);
      expect(await actions.lastAcceptedConsent()).toMatchObject(body);
    });
    it('RESULT_UNKNOWN: never dropped; not retryable → kept unless the server has exactly this consent', async () => {
      await queue();
      useApp.setState({ consentQueued: true });
      const send = jest.spyOn(api, 'trackingConsent').mockRejectedValue(unknown(true));
      await actions.flushTrackingConsent();
      expect(await queuedEntry(KEYS.pendingTrackingConsent)).toMatchObject({ idempotencyKey: 'ck-1' });
      send.mockRejectedValue(unknown(false));
      const cfg = jest.spyOn(api, 'trackingConfig').mockResolvedValue(await config(false));
      await actions.flushTrackingConsent();
      expect(await queuedEntry(KEYS.pendingTrackingConsent)).toMatchObject({ idempotencyKey: 'ck-1' });
      expect(useApp.getState().consentQueued).toBe(true);
      cfg.mockResolvedValue(await config(true));
      await actions.flushTrackingConsent();
      expect(await queuedEntry(KEYS.pendingTrackingConsent)).toBeNull();
    });
  });

  describe('location disclosure', () => {
    const queue = () => queueAs(KEYS.pendingLocationDisclosure, { accepted: true, textVersion: 'v1', idempotencyKey: 'dk-1' });
    it('ALREADY_SAVED: done; RESULT_UNKNOWN not retryable: kept until the server shows it accepted', async () => {
      await queue();
      useApp.setState({ disclosureQueued: true });
      const send = jest.spyOn(api, 'acceptLocationDisclosure').mockRejectedValue(unknown(false));
      const boot = await api.bootstrap();
      const bootSpy = jest.spyOn(api, 'bootstrap').mockResolvedValue({ ...boot, mustAcceptLocationDisclosure: true });
      await actions.flushLocationDisclosure();
      expect(await queuedEntry(KEYS.pendingLocationDisclosure)).toMatchObject({ idempotencyKey: 'dk-1' });
      expect(useApp.getState().disclosureQueued).toBe(true);
      bootSpy.mockResolvedValue({ ...boot, mustAcceptLocationDisclosure: false });
      await actions.flushLocationDisclosure();
      expect(await queuedEntry(KEYS.pendingLocationDisclosure)).toBeNull();
      await queue();
      send.mockRejectedValue(saved());
      await actions.flushLocationDisclosure();
      expect(await queuedEntry(KEYS.pendingLocationDisclosure)).toBeNull();
      expect(useApp.getState().disclosureQueued).toBe(false);
    });
  });
});

describe('Android report 1, seen once: the break card said "Saved on this phone" 4 s after it was sent', () => {
  it('the screens re-read as soon as the push is done, not only after files, comments, GPS and definitions', async () => {
    useApp.setState({ online: false });
    await actions.attendanceCheckIn(LOC, null);
    let release: () => void = () => undefined;
    const slowTail = new Promise<void>((r) => (release = r));
    const gps = jest.spyOn(actions, 'uploadGps').mockImplementation(async () => {
      await slowTail;
      return undefined as never;
    });
    const before = useApp.getState().dataVersion;
    useApp.setState({ online: true });
    const run = actions.syncNow(true);
    for (let i = 0; i < 200 && !gps.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(gps).toHaveBeenCalled(); // the run is in its slow tail
    expect((await ops()).filter((o) => o.status !== 'SYNCED')).toEqual([]);
    expect(useApp.getState().dataVersion).toBeGreaterThan(before); // already re-read
    release();
    await run;
  });
});

describe('Android report 1 K8: uploads follow the server\'s uploadEveryMinutes', () => {
  it('a Live policy (every minute) reaches the buffer\'s state, where the app and the background task read it', async () => {
    const base = await trackingOn();
    jest.spyOn(api, 'trackingConfig').mockResolvedValue({ ...base, mode: 'LIVE', liveSeconds: 60, uploadEveryMinutes: 1 });
    useApp.setState({ online: true });
    await actions.refreshTrackingConfig();
    expect((await trackingStore().getState()).uploadEveryMs).toBe(60_000);
    jest.spyOn(api, 'trackingConfig').mockResolvedValue({ ...base, mode: 'PERIODIC', uploadEveryMinutes: 15 });
    await actions.refreshTrackingConfig();
    expect((await trackingStore().getState()).uploadEveryMs).toBe(15 * 60_000);
  });
});

describe('review of 7eb7d14 (5): the tracking window closes before the check-out is saved', () => {
  it('when the check-out is written, the window is already inactive (a kill in between records nothing more)', async () => {
    await trackingOn();
    await actions.attendanceCheckIn(LOC);
    await actions.syncTracking();
    expect((await loadTrackingWindow()).active).toBe(true);
    const seen: boolean[] = [];
    const real = engine.enqueue.bind(engine);
    const spy = jest.spyOn(engine, 'enqueue').mockImplementation(async (input) => {
      if (input.payload?.checkOut === true) seen.push((await loadTrackingWindow()).active);
      return real(input);
    });
    await actions.attendanceCheckOut(LOC);
    spy.mockRestore();
    expect(seen).toEqual([false]);
    expect((await ops()).filter((o) => o.payload.checkOut === true)).toHaveLength(1);
  });
  it('a check-out whose save fails leaves the day open and the window decided again (active)', async () => {
    await trackingOn();
    await actions.attendanceCheckIn(LOC);
    await actions.syncTracking();
    const spy = jest.spyOn(engine, 'enqueue').mockRejectedValueOnce(new Error('disk full'));
    await expect(actions.attendanceCheckOut(LOC)).rejects.toThrow('disk full');
    spy.mockRestore();
    expect((await actions.workingDay()).day?.checkOutAt ?? null).toBeNull();
    expect((await loadTrackingWindow()).active).toBe(true);
  });
  it('second review (3): the database cannot be opened for the check-out → the window is decided again too', async () => {
    await trackingOn();
    await actions.attendanceCheckIn(LOC);
    await actions.syncTracking();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const database = require('../core/db/database') as typeof import('../core/db/database');
    const real = database.getDb;
    let armed = true;
    const spy = jest.spyOn(database, 'getDb').mockImplementation(async () => {
      // the first opening after the window was closed for the check-out fails
      if (armed && !(await loadTrackingWindow()).active) {
        armed = false;
        throw new Error('database locked');
      }
      return real();
    });
    try {
      await expect(actions.attendanceCheckOut(LOC)).rejects.toThrow('database locked');
    } finally {
      spy.mockRestore();
    }
    expect(armed).toBe(false);
    expect((await actions.workingDay()).day?.checkOutAt ?? null).toBeNull();
    expect((await loadTrackingWindow()).active).toBe(true);
  });
});

describe('G5 the small Sync points', () => {
  const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
  const selected = (k: string) => screen.getByTestId(`sync-tab-${k}`).props.accessibilityState?.selected;

  it('B1 the Sync screen opens the tab it is asked for (Attendance asks for Issues)', async () => {
    useLocalSearchParams.mockReturnValue({ tab: 'failed' });
    try {
      render(<SyncCentre />);
      await screen.findByTestId('sync-screen');
      expect(selected('failed')).toBe(true);
      expect(selected('queue')).toBe(false);
    } finally {
      useLocalSearchParams.mockReturnValue({});
    }
  });

  /** Today checked in (sent), then a check-out the server refuses because of a simulated position. */
  async function refusedCheckOut() {
    await actions.attendanceCheckIn(LOC);
    await checkInEarlier(60);
    server();
    await sync();
    useApp.setState({ online: false });
    await actions.attendanceCheckOut(LOC);
    server((op) =>
      op.entity === 'attendance' && op.payload.checkOut === true
        ? ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'FORBIDDEN', message: 'Simulated position', details: { reason: 'MOCK_LOCATION', permanent: true } } } as unknown as PushResult)
        : null,
    );
    await sync();
    const out = (await ops()).find((o) => o.entity === 'attendance' && o.payload.checkOut === true)!;
    expect([out.status, out.lastErrorCode]).toEqual(['FAILED', 'FORBIDDEN']);
    return out;
  }

  it('B2 a check-out refused for another reason offers "Ask for a correction" with its time', async () => {
    const out = await refusedCheckOut();
    const outAt = String(out.localChange?.checkOutAt ?? out.clientTime);
    await issuesTab();
    const card = await waitFor(() => {
      const c = cardWith('op-request-correction');
      expect(c).toHaveLength(1);
      return c[0]!;
    });
    expect(within(card).getByTestId('discard-op')).toBeTruthy();
    await act(async () => fireEvent.press(within(card).getByTestId('op-request-correction')));
    const zone = orgTimeZone(useApp.getState().bootstrap, useApp.getState().me);
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/(app)/attendance/correction/new',
      params: { date: todayStr(), kind: 'MISSED_CHECK_OUT', out: zonedParts(outAt, zone)!.time, outAt },
    });
  });

  it('B2 …and says a request already waiting instead of asking twice', async () => {
    const out = await refusedCheckOut();
    await actions.requestCorrection({ date: todayStr(), kind: 'MISSED_CHECK_OUT', requestedCheckOutAt: String(out.localChange?.checkOutAt ?? out.clientTime), reasonCode: 'FORGOT_CHECK_IN' });
    await issuesTab();
    await waitFor(() => expect(cardWith('op-correction-waiting').length).toBeGreaterThan(0));
    expect(cardWith('op-request-correction')).toHaveLength(0);
  });

  it('review of 7eb7d14 (8): a rejected request for the missed check-out is said on the card, with the reason', async () => {
    const out = await refusedCheckOut();
    const corr = await actions.requestCorrection({ date: todayStr(), kind: 'MISSED_CHECK_OUT', requestedCheckOutAt: String(out.localChange?.checkOutAt ?? out.clientTime), reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    await AsyncStorage.setItem(MOCK_DECIDE_CORRECTION_KEY, JSON.stringify([{ id: corr, status: 'REJECTED', comment: 'No visit that evening' }]));
    await sync();
    await actions.myCorrections();
    await issuesTab();
    const text = await screen.findByTestId('op-correction-rejected', {}, { timeout: 8000 });
    expect(text).toHaveTextContent(tr('sync.checkOutCorrectionRejected', { date: formatDate(todayStr(), 'en') }));
    expect(screen.getByTestId('op-correction-reason')).toHaveTextContent(tr('sync.correctionReason', { comment: 'No visit that evening' }));
    // the window is still open: the person may ask again
    expect(cardWith('op-request-correction')).toHaveLength(1);
  });
  it('review of 7eb7d14 (8, dead end): rejected and the window closed — no button, the reason and who can still help', async () => {
    const out = await refusedCheckOut();
    const old = new Date(Date.parse(`${todayStr()}T12:00:00Z`) - 40 * 86_400_000).toISOString().slice(0, 10);
    await (await getDb()).runAsync('UPDATE attendance SET date = ? WHERE id = ?', [old, out.entityId]);
    await repos.fieldRecords.put({ entity: 'attendance_correction', id: 'corr-old', dataset: 'corrections', version: 2, record: { id: 'corr-old', date: old, kind: 'MISSED_CHECK_OUT', requested: { checkOutAt: String(out.localChange?.checkOutAt) }, status: 'REJECTED', decidedByName: 'Asha', decisionComment: 'Too late', createdAt: new Date().toISOString(), version: 2 } });
    useApp.setState({ online: false });
    await issuesTab();
    const when = formatDate(old, 'en');
    expect(await screen.findByTestId('op-correction-rejected', {}, { timeout: 8000 })).toHaveTextContent(tr('sync.checkOutCorrectionRejectedClosed', { date: when }));
    expect(screen.getByTestId('op-correction-reason')).toHaveTextContent(tr('sync.correctionReasonBy', { name: 'Asha', comment: 'Too late' }));
    expect(screen.getByTestId('op-correction-closed-help')).toHaveTextContent(tr('sync.correctionClosedHelp', { date: when }));
    expect(cardWith('op-request-correction')).toHaveLength(0);
  });

  it('B4 the check-in card of a day whose server has an earlier check-out says so (not "until a correction gives the day its check-out")', async () => {
    const { date } = await earlierOnServer(false);
    await issuesTab();
    const text = await screen.findByTestId('op-check-in-keeps-check-out', {}, { timeout: 8000 });
    expect(text).toHaveTextContent(tr('sync.checkInServerHasEarlierCheckOut', { date: formatDate(date, 'en') }));
  });

  it('B5 the Breaks card no longer says tracking continues once the day is checked out', () => {
    const state: BreakState = { onBreakSince: null, minutes: 0, history: [], pending: false };
    const noop = () => undefined;
    const { rerender } = render(<BreaksCard state={state} canAct busy={false} onStart={noop} onEnd={noop} />);
    expect(screen.getByTestId('attendance-break-continues')).toBeTruthy();
    rerender(<BreaksCard state={state} canAct={false} checkedOut busy={false} onStart={noop} onEnd={noop} />);
    expect(screen.queryByTestId('attendance-break-continues')).toBeNull();
  });

  it('(1) a second "keep the server\'s check-out" after the first removed it says it was already removed', async () => {
    const { ci, serverOut, phoneOut } = await earlierOnServer(false);
    useApp.setState({ online: true });
    expect(await actions.keepServerCheckOut(ci.operationId, { serverOut, phoneOut })).toBe('REMOVED');
    expect(await actions.keepServerCheckOut(ci.operationId, { serverOut, phoneOut })).toBe('GONE');
    useApp.setState({ online: false });
    expect(await actions.keepServerCheckOut(ci.operationId, { serverOut, phoneOut })).toBe('GONE');
  });

  it('(2) the check-out itself is never removed by the ordinary Remove (action), nor offered while the day states load', async () => {
    const { out } = await earlierOnServer(false);
    useApp.setState({ online: true });
    expect(await actions.discardUnsendableOp(out.operationId)).toBeNull();
    const still = (await ops()).find((o) => o.operationId === out.operationId)!;
    expect(still.status).not.toBe('SYNCED');
    // the screen while correctionWaits is still being read: no Remove on any attendance card
    jest.spyOn(actions, 'correctionWaits').mockReturnValue(new Promise(() => undefined) as never);
    await issuesTab();
    await waitFor(() => expect(screen.getAllByTestId('op-FAILED').length).toBeGreaterThan(0));
    expect(screen.queryAllByTestId('discard-op')).toHaveLength(0);
  });

  it('(4) night shift: the card names the date with each time when the times are not on the day\'s date', async () => {
    const r = await earlierOnServer(false);
    // the phone's check-out after midnight (the next day on the organization's clock)
    const nextDay = new Date(Date.parse(`${r.date}T20:30:00.000Z`)).toISOString(); // 02:00 IST the day after
    const real = actions.correctionWaits.bind(actions);
    jest.spyOn(actions, 'correctionWaits').mockImplementation(async (o) => {
      const w = await real(o);
      return { ...w, earlier: { ...w.earlier, [r.ci.operationId]: { serverOut: r.serverOut, phoneOut: nextDay } } };
    });
    await issuesTab();
    const text = await screen.findByTestId('op-server-has-earlier-check-out', {}, { timeout: 8000 });
    expect(text).toHaveTextContent(tr('sync.serverHasEarlierCheckOut', { date: formatDate(r.date, 'en'), serverTime: formatTime(r.serverOut, 'en'), phoneTime: formatDateTime(nextDay, 'en') }));
  });

  it('a rejection shows on a card already open after the next sync, without switching tabs', async () => {
    const date = await markedToday();
    await actions.attendanceCheckIn(LOC);
    const inAt = await checkInEarlier(60);
    server();
    await sync();
    const corr = await actions.requestCorrection({ date, kind: 'WRONG_TIME', requestedCheckInAt: inAt, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    const read = jest.spyOn(actions, 'refreshCorrections');
    await issuesTab();
    await screen.findByTestId('op-correction-waiting', {}, { timeout: 8000 });
    // the card's own read when it opened is over (so it is not what shows the decision)
    await waitFor(() => expect(read).toHaveBeenCalled());
    await act(async () => void (await Promise.all(read.mock.results.map((r) => r.value))));
    await decide(corr, 'REJECTED');
    await act(async () => sync());
    expect(await screen.findByTestId('op-correction-rejected', {}, { timeout: 8000 })).toHaveTextContent(tr('sync.correctionRejected', { date: formatDate(date, 'en') }));
  });
});
