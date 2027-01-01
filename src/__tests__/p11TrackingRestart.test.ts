/**
 * Phase 11 (emulator round on 230ef76): recording after a restart of the phone or an app update, and a day the server
 * closed while Android had ended the app. The receiver itself is Kotlin (modules/tracking-restart) and is proven on a
 * device; here: what the app tells it, the notice when it could not help, and the parts of Expo it depends on.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample, RecordingNotices } from '../core/native/types';
import { ApiError } from '../core/api/types';
import { MemorySampleStore, type BatchAnswer } from '../core/tracking/buffer';
import { clearHeadlessBlock, configureHeadless, deliverHeadless, type HeadlessDeps } from '../core/tracking/headless';
import { handledWaitMs } from '../core/tracking/readingPlan';
import { kv } from '../core/storage';
import { recordingUntil } from '../core/tracking/tracker';
import { configureTrackingSink, handleLocationError, loadTrackingWindow, noticeSwitchedOff, openTrackingWindow, saveOffText, saveReopenText, saveTrackingWindow, takeBackRecordingNotice, TRACKING_WINDOW_KEY } from '../core/tracking/sink';

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readFileSync } = require('fs') as { readFileSync(p: string, e: 'utf8'): string };
const root = `${__dirname}/../..`;

const HOUR = 3_600_000;
const OK: BatchAnswer = { received: 1, stored: 1, active: true, inactiveReason: null };
const CLOSED: BatchAnswer = { received: 1, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' };
let mocks: MockAdapters;
let store: MemorySampleStore;
let running: boolean;
let waits: number[];
let until: (number | null)[];
let answer: BatchAnswer;
let refusal: unknown;
let consent: (asked: unknown) => Promise<boolean>;
let noted: string[];
let waiting: () => Promise<boolean>;
let user: string | null;
let stopped: jest.SpyInstance;
let native: string[];

const deps = (): HeadlessDeps => ({
  now: () => Date.now(), isOnline: async () => true, signedInUser: async () => user, updateRequired: async () => false,
  provider: 'expo', send: async () => { if (refusal) throw refusal; return answer; }, attendanceWaiting: () => waiting(),
  consentWaiting: (asked) => consent(asked), noteSwitchedOff: async (off) => void noted.push(off),
});
const point = (): BackgroundSample => ({ t: new Date().toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: 0, heading: null, isMock: false, battery: 70, provider: 'expo' });
const deliver = async () => {
  await store.setState({ ...(await store.getState()), lastSentAt: Date.now() - 16 * 60_000 });
  return deliverHeadless([point()]);
};
const open = () => openTrackingWindow({ until: Date.now() + HOUR, userId: 'u-1', from: null });

beforeEach(async () => {
  await AsyncStorage.clear();
  store = new MemorySampleStore();
  configureTrackingSink({ store });
  running = true;
  waits = [];
  until = [];
  answer = OK;
  refusal = null;
  consent = async () => false;
  noted = [];
  waiting = async () => false;
  user = 'u-1';
  native = [];
  mocks = createMockAdapters();
  Object.assign(mocks.background, {
    setRestartUntil: async (u: number | null) => void until.push(u),
    serviceRunning: async (ms: number) => (waits.push(ms), running),
    setHandledNotice: async (x: RecordingNotices) => void native.push([x.title, x.body, x.waitMs / 60_000, x.off.title, x.off.body, x.permission, x.service.title, x.service.body].join('|')),
    noteHandled: async () => void native.push('handled'),
  });
  stopped = jest.spyOn(mocks.background, 'stop');
  setNativeAdapters(mocks);
  configureHeadless(deps());
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  setNativeAdapters(null);
  configureHeadless(null);
});

describe('what the phone may do by itself after a restart', () => {
  it('until the end of the open window; nothing once it is closed (check-out, sign-out, consent, hours)', async () => {
    await open();
    expect(until).toEqual([(await loadTrackingWindow()).until]);
    await saveTrackingWindow({ active: false, until: null });
    expect(until.at(-1)).toBeNull();
  });
  it('closed: forgotten before the window is saved, also when saving fails', async () => {
    await open();
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await saveTrackingWindow({ active: false, until: null });
    expect(until.at(-1)).toBeNull();
  });
  it('a window that could not be saved, or without an end, is never restored', async () => {
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await open();
    await openTrackingWindow({ until: null, userId: 'u-1', from: null });
    expect(until.filter((u) => u !== null)).toEqual([]);
  });
  it('no such module (iOS, older build): everything works as before', async () => {
    const plain = createMockAdapters();
    setNativeAdapters(plain);
    await open();
    expect((await loadTrackingWindow()).active).toBe(true);
    await deliver();
    expect(plain.push.local).toEqual([]);
  });
});

describe('the notice "Open the app"', () => {
  it('the service does not run: once, in the saved language; again only after it ran or the app was open', async () => {
    await saveReopenText({ title: 'T', body: 'ॲप उघडा' });
    await open();
    running = false;
    await deliver();
    await deliver();
    expect(mocks.push.local).toHaveLength(1);
    expect(mocks.push.local[0]).toMatchObject({ title: 'T', body: 'ॲप उघडा', data: { eventCode: 'TRACKING_REOPEN' } });
    expect(waits).toEqual([5000, 0]);
    running = true;
    await deliver();
    running = false;
    await deliver();
    expect(mocks.push.local).toHaveLength(2);
    await clearHeadlessBlock(); // the app was opened
    await deliver();
    expect(mocks.push.local).toHaveLength(3);
  });
  it('not when the service runs, or when that cannot be told', async () => {
    await open();
    await deliver();
    Object.assign(mocks.background, { serviceRunning: async () => { throw new Error('gone'); } });
    await deliver();
    expect(mocks.push.local).toEqual([]);
  });
  it.each([
    ['checked out / signed out: the window is closed', async () => saveTrackingWindow({ active: false, until: null })],
    ['the hours are over', async () => saveTrackingWindow({ active: true, until: Date.now() - 1, userId: 'u-1' })],
    ['nobody signed in', async () => void (user = null)],
    ['another person signed in', async () => void (user = 'u-2')],
    ['the server closed the day', async () => void (answer = CLOSED)],
    ['the day is closed while waiting for the service', async () => void Object.assign(mocks.background, { serviceRunning: async () => { await saveTrackingWindow({ active: false, until: null }); return false; } })],
  ])('not when %s', async (_n, arrange) => {
    await open();
    running = false;
    await arrange();
    await deliver();
    expect(mocks.push.local).toEqual([]);
  });
});

describe('the app is still closed: when its notice goes', () => {
  const seen = () => [...mocks.push.shown.values()];
  beforeEach(async () => {
    await saveReopenText({ title: 'T', body: 'open the app' });
    await open();
    running = false;
    await deliver();
    expect(seen()).toEqual(['open the app']);
  });
  it('the service came back by itself: gone; not a moment before', async () => {
    await deliver();
    expect(seen()).toHaveLength(1);
    running = true;
    await deliver();
    expect(seen()).toEqual([]);
  });
  it('after a restart of the app its own memory is empty: it still knows', async () => {
    let sink!: typeof import('../core/tracking/sink');
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      sink = require('../core/tracking/sink');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../core/native/registry').setNativeAdapters(mocks);
    });
    running = true;
    await sink.takeBackRecordingNotice('RUNS');
    expect(seen()).toEqual([]);
  });
  it('the server closed the day: gone', async () => {
    answer = CLOSED;
    await deliver();
    expect(seen()).toEqual([]);
  });
  it('the hours are over: gone', async () => {
    await saveTrackingWindow({ active: true, until: Date.now() - 1, userId: 'u-1', overAtEnd: true });
    await deliver();
    expect(seen()).toEqual([]);
  });
  it('a window of a build that did not note what comes after its end: the notice stays', async () => {
    await saveTrackingWindow({ active: true, until: Date.now() - 1, userId: 'u-1' });
    await deliver();
    expect(seen()).toEqual(['open the app']);
  });
  it('a consent is missing: that notice takes its place and stays with a late position', async () => {
    await saveOffText('T', { CONSENT_REQUIRED: 'agree', MODE_DISABLED: 'off' });
    refusal = new ApiError('CONSENT_REQUIRED', 'consent', false);
    await deliver();
    await deliver();
    expect(seen()).toEqual(['agree']);
  });
  it('a notice said while an older one is being taken away stays', async () => {
    let go!: (v: boolean) => void;
    Object.assign(mocks.background, { serviceRunning: () => new Promise<boolean>((r) => { go = r; }) });
    const old = takeBackRecordingNotice('RUNS');
    await new Promise((r) => setTimeout(r, 20));
    await saveTrackingWindow({ active: false, until: null, userId: 'u-1' });
    await noticeSwitchedOff('MODE_DISABLED');
    await open();
    go(true);
    await old;
    expect(seen()).toHaveLength(1);
  });
  it('one that could not be taken away is tried again', async () => {
    running = true;
    const dismiss = jest.spyOn(mocks.push, 'dismissLocal').mockRejectedValueOnce(new Error('busy'));
    await deliver();
    expect(seen()).toHaveLength(1);
    await deliver();
    expect(seen()).toEqual([]);
    await deliver();
    expect(dismiss).toHaveBeenCalledTimes(2); // nothing there any more: the system is not asked
  });
});

describe('one place for several reasons: the more important one stays (review of efd5a02)', () => {
  const seen = () => [...mocks.push.shown.values()];
  beforeEach(async () => {
    await saveReopenText({ title: 'T', body: 'open the app' });
    await saveOffText('T', { CONSENT_REQUIRED: 'agree', MODE_DISABLED: 'off' });
    await open();
    running = false;
  });
  const refuse = async (off: 'CONSENT_REQUIRED' | 'MODE_DISABLED' = 'CONSENT_REQUIRED') => {
    await saveTrackingWindow({ active: false, until: null, userId: 'u-1' });
    await noticeSwitchedOff(off);
  };
  it('the consent is refused while "open the app" is being written: "agree"', async () => {
    const real = kv.getJSON;
    const read = jest.spyOn(kv, 'getJSON').mockImplementation(async (k: string) => {
      if (k === 'tracking.reopenText') await refuse();
      return real.call(kv, k) as never;
    });
    try {
      await deliver();
    } finally { read.mockRestore(); }
    expect(seen()).toEqual(['agree']);
  });
  it('closed for another reason in that moment: nothing is said, and the next time it is said after all', async () => {
    const real = kv.getJSON;
    const read = jest.spyOn(kv, 'getJSON').mockImplementation(async (k: string) => {
      if (k === 'tracking.reopenText') await saveTrackingWindow({ active: false, until: null, userId: 'u-1' });
      return real.call(kv, k) as never;
    });
    try {
      await deliver();
    } finally { read.mockRestore(); }
    expect(seen()).toEqual([]);
    await open();
    await deliver();
    expect(seen()).toEqual(['open the app']);
  });
  it('"location is off" does not take the place of a missing consent; without one it is said', async () => {
    mocks.permissions.set('location', { state: 'denied', canAskAgain: false });
    await refuse();
    await handleLocationError();
    expect(seen()).toEqual(['agree']);
    await takeBackRecordingNotice('DAY_OVER');
    await handleLocationError();
    expect(seen()).toHaveLength(1);
    expect(seen()).not.toEqual(['agree']);
  });
  it('location allowed again takes only "location is off" away', async () => {
    mocks.permissions.set('location', { state: 'denied', canAskAgain: false });
    await handleLocationError();
    await takeBackRecordingNotice('ALLOWED');
    expect(seen()).toHaveLength(1); // not allowed yet
    mocks.permissions.set('location', { state: 'granted', canAskAgain: true });
    await takeBackRecordingNotice('ALLOWED');
    expect(seen()).toEqual([]);
    await refuse();
    await takeBackRecordingNotice('ALLOWED');
    expect(seen()).toEqual(['agree']);
  });
  it('the Android check after a restart has told the person already: the app does not say it a second time', async () => {
    Object.assign(mocks.background, { handledNoticeShown: async () => true });
    await deliver();
    expect(seen()).toEqual([]);
    const src = readFileSync(`${root}/modules/tracking-restart/android/src/main/java/com/sumago/beatplan/trackingrestart/HandledCheck.kt`, 'utf8');
    expect(src).toMatch(/private fun show\([\s\S]*?manager\.cancel\(APP_NOTICE, 0\)[\s\S]*?manager\.notify\(/);
    const id = (s: string, re: RegExp) => re.exec(s)?.[1];
    expect(id(src, /APP_NOTICE = "([^"]+)"/)).toBe(id(readFileSync(`${root}/src/core/tracking/sink.ts`, 'utf8'), /NOTICE_ID = '([^']+)'/));
  });
});

describe('night shift with the app closed', () => {
  const seen = () => [...mocks.push.shown.values()];
  const NOW = Date.parse('2026-12-22T23:10:00+05:30');
  const cfg = (more: object) => ({ mode: 'LIVE', trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null, workWindowOnly: true, consent: { required: false, accepted: true }, ...more }) as never;
  const day = { checkInAt: '2026-12-22T16:30:00Z', checkOutAt: null };
  let now = NOW;
  const start = async (more: object) => {
    now = NOW;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    await saveReopenText({ title: 'T', body: 'open the app' });
    const end = recordingUntil(cfg(more), day, { startFieldWorkStep: false, now: new Date(now), timeZone: 'Asia/Kolkata' });
    await openTrackingWindow({ until: end.until, overAtEnd: end.over, userId: 'u-1', from: null });
  };
  const at = async (time: string) => {
    now = Date.parse(`${time}:00+05:30`);
    await deliverHeadless([{ ...point(), t: new Date(now).toISOString() }]);
  };
  it.each([['no hours', {}], ['hours 22:00-06:00', { trackingStart: '22:00', trackingEnd: '06:00' }]])('%s: goes on over midnight, every position is kept, nobody is told', async (_n, more) => {
    await start(more);
    for (const t of ['2026-12-22T23:50', '2026-12-23T00:01', '2026-12-23T00:20', '2026-12-23T05:50']) await at(t);
    expect(await store.count()).toBe(0); // all of them were sent
    expect((await loadTrackingWindow()).active).toBe(true);
    expect([stopped.mock.calls.length, seen()]).toEqual([0, []]);
    expect(until.at(-1)).toBeGreaterThan(now); // also after a restart of the phone at night
  });
  it('the service is gone before midnight: "open the app" stays after it', async () => {
    await start({ trackingStart: '22:00', trackingEnd: '06:00' });
    running = false;
    await at('2026-12-22T23:50');
    await at('2026-12-23T00:10');
    expect(seen()).toEqual(['open the app']);
    await at('2026-12-23T06:01');
    expect(seen()).toEqual([]);
  });
  it('the hours end: recording stops, nobody is told', async () => {
    await start({ trackingStart: '22:00', trackingEnd: '06:00' });
    await at('2026-12-23T06:01');
    expect([(await loadTrackingWindow()).active, stopped.mock.calls.length > 0, seen()]).toEqual([false, true, []]);
  });
  it('a day left open without hours: after the second midnight it stops, and the person is told once', async () => {
    await start({});
    await at('2026-12-24T00:01');
    expect((await loadTrackingWindow()).active).toBe(false);
    expect(seen()).toEqual(['open the app']);
    await at('2026-12-24T00:05');
    expect(mocks.push.local).toHaveLength(1);
  });
  it('after midnight the weekly off: the server takes nothing any more (and never says that the day is closed): recording stops', async () => {
    await start({ trackingDays: 'WORK_DAYS' });
    await at('2026-12-22T23:50');
    answer = { received: 1, stored: 0, active: false, inactiveReason: 'NOT_TRACKING_DAY' };
    now = Date.parse('2026-12-23T00:20:00+05:30');
    await store.setState({ ...(await store.getState()), lastSentAt: now - 16 * 60_000 });
    await at('2026-12-23T00:20');
    expect([(await loadTrackingWindow()).active, stopped.mock.calls.length > 0, seen()]).toEqual([false, true, []]);
  });
  it('the night after a weekly off (P11-B182): the server names the hours, but the shift is of the day off: recording stops', async () => {
    await start({ trackingDays: 'WORK_DAYS' });
    await at('2026-12-22T23:50');
    answer = { received: 1, stored: 0, active: false, inactiveReason: 'OUTSIDE_HOURS', dayOff: true };
    now = Date.parse('2026-12-23T00:20:00+05:30');
    await store.setState({ ...(await store.getState()), lastSentAt: now - 16 * 60_000 });
    await at('2026-12-23T00:20');
    expect([(await loadTrackingWindow()).active, stopped.mock.calls.length > 0, seen()]).toEqual([false, true, []]);
  });
  describe('hours 22:00-06:00 into a weekly off, app closed (P11-M126)', () => {
    const begin = async () => {
      await start({});
      const night = cfg({ trackingDays: 'WORK_DAYS', trackingStart: '22:00', trackingEnd: '06:00', decidedBy: { date: '2026-12-22', trackingDay: true, until: null } });
      const end = recordingUntil(night, { ...day, date: '2026-12-22' }, { startFieldWorkStep: false, now: new Date(now), timeZone: 'Asia/Kolkata' });
      await openTrackingWindow({ until: end.until, overAtEnd: end.over, userId: 'u-1', from: null });
    };
    const due = async (time: string) => {
      await store.setState({ ...(await store.getState()), lastSentAt: Date.parse(`${time}:00+05:30`) - 16 * 60_000, retryAt: null });
      await at(time);
      return (await loadTrackingWindow()).active;
    };
    it('the server takes it: on to 06:00, then it stops and nobody is told', async () => {
      await begin();
      for (const t of ['2026-12-22T23:50', '2026-12-23T00:20', '2026-12-23T05:50']) expect(await due(t)).toBe(true);
      expect([await due('2026-12-23T06:01'), seen()]).toEqual([false, []]);
    });
    it('the server goes back to the old rule after midnight: it stops', async () => {
      await begin();
      expect(await due('2026-12-23T00:20')).toBe(true);
      answer = { received: 1, stored: 0, active: false, inactiveReason: 'NOT_TRACKING_DAY' };
      expect(await due('2026-12-23T01:20')).toBe(false);
    });
    it.each([[true, 'still waits on the phone: it goes on'], [false, 'does not wait: it stops']])('the server knows no shift and names the day off, the check-in (%s) %s', async (still, _n) => {
      await begin();
      waiting = async () => still;
      answer = { received: 1, stored: 0, active: false, inactiveReason: 'NOT_TRACKING_DAY', dayOff: true };
      expect(await due('2026-12-23T00:20')).toBe(still);
    });
  });
  it.each([['nobody is signed in', async () => void (user = null)], ['the server closed the day', async () => void (answer = CLOSED)]])('…but not when %s', async (_n, arrange) => {
    await start({});
    await at('2026-12-23T23:50');
    await store.append([{ ...point(), t: new Date(now).toISOString() }] as never);
    await store.setState({ ...(await store.getState()), lastSentAt: now - 16 * 60_000 });
    await arrange();
    await at('2026-12-24T00:01');
    expect(seen()).toEqual([]);
  });
});

describe('P11-M105: positions nobody handles after a restart (the check itself is Kotlin, HandledCheck.kt)', () => {
  it('the phone gets the words in the person\'s language and a wait longer than the interval', async () => {
    await saveReopenText({ title: 'T', body: 'ॲप उघडा' }, { waitMs: handledWaitMs(900), off: { title: 'O', body: 'o' }, permission: 'p', service: { title: 'S', body: 's' } });
    expect(native).toEqual(['T|ॲप उघडा|22.5|O|o|p|S|s']);
    expect([60, 300, 900, 3600].map((s) => handledWaitMs(s) / 60_000)).toEqual([15, 15, 22.5, 90]);
  });
  it('a stored delivery and one that is not due both count as handled; one that could not be stored does not', async () => {
    await openTrackingWindow({ until: Date.now() + HOUR, userId: 'u-1', from: null, everyMs: 15 * 60_000 });
    await deliver();
    await deliverHeadless([point()]);
    expect(native).toEqual(['handled', 'handled']);
    expect(store.rows).toHaveLength(1);
    await openTrackingWindow({ until: Date.now() + HOUR, userId: 'u-1', from: null });
    jest.spyOn(store, 'append').mockRejectedValue(new Error('locked'));
    await expect(deliverHeadless([point()])).rejects.toThrow('locked');
    expect(native).toHaveLength(2);
  });
  it('the check begins before the restoration, ends when the app runs or recording is off, not when the closed app notes "on"; only this app can call it', () => {
    const dir = `${root}/modules/tracking-restart/android`;
    const src = (f: string) => readFileSync(`${dir}/src/main/java/com/sumago/beatplan/trackingrestart/${f}.kt`, 'utf8');
    const receive = src('RestartReceiver');
    // without the permission nothing is restored, but the check has begun and says so
    const order = ['if (!wasRecording(app)) return', 'HandledCheck.begin(app,', 'if (!mayRecord(app)) return', 'ExpoLocationBridge.restoreTasksAsInFront(app)'].map((s) => receive.indexOf(s));
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const module = src('TrackingRestartModule');
    expect(module).toMatch(/AsyncFunction\("setRecordingUntil"\)[^}]*if \(until <= 0\.0\) HandledCheck\.end\(context, recording = false\)/);
    expect(module).toMatch(/AsyncFunction\("setNotice"\)[\s\S]*?HandledCheck\.appRuns\(context\)\s+\}/);
    // the service's words first: setNotice looks at once
    const js = readFileSync(`${root}/src/core/native/expo/backgroundLocation.ts`, 'utf8');
    expect(js.indexOf('await restart.setServiceNotice?.(')).toBeGreaterThan(0);
    expect(js.indexOf('await restart.setServiceNotice?.(')).toBeLessThan(js.indexOf('await restart.setNotice?.('));
    expect(module).toMatch(/AsyncFunction\("noteHandled"\)[^}]*HandledCheck\.handled\(context\)/);
    expect(readFileSync(`${dir}/src/main/AndroidManifest.xml`, 'utf8')).toContain('android:name=".HandledCheckReceiver" android:exported="false"');
    const gms = /play-services-location:([\d.]+)/;
    expect(gms.exec(readFileSync(`${dir}/build.gradle`, 'utf8'))![1]).toBe(gms.exec(readFileSync(`${root}/node_modules/expo-location/android/build.gradle`, 'utf8'))![1]);
    // the library reaches the app through expo-location: this module only compiles against it
    expect(readFileSync(`${dir}/build.gradle`, 'utf8')).toMatch(/^\s*compileOnly\('com\.google\.android\.gms:play-services-location:/m);
    expect(readFileSync(`${root}/node_modules/expo-location/android/build.gradle`, 'utf8')).toMatch(/^\s*api 'com\.google\.android\.gms:play-services-location:/m);
  });
});

describe('P11-C87: after an update the request for positions is made again (rules: CheckRulesTest.kt, run with the Android build)', () => {
  const android = `${root}/modules/tracking-restart/android`;
  it('a build that left no words uses the same ones in the phone\'s language', () => {
    for (const [dir, lng] of [['values', 'en'], ['values-hi', 'hi'], ['values-mr', 'mr']]) {
      const t = JSON.parse(readFileSync(`${root}/src/i18n/locales/${lng}.json`, 'utf8')) as { tracking: { reopen: string; notRecording: string; tapToOpen: string; reason: { PERMISSION: string } }; perm: { trackingPaused: string; trackingPausedBody: string } };
      const xml = readFileSync(`${android}/src/main/res/${dir}/strings.xml`, 'utf8');
      const words = { reopen: t.tracking.reopen, off_title: t.perm.trackingPaused, off_body: t.perm.trackingPausedBody, permission: t.tracking.reason.PERMISSION, service_title: t.tracking.notRecording, service_body: t.tracking.tapToOpen };
      // Android test 1fd44bb: the alert and the service's own notice stand side by side, so nothing is said twice
      for (const mine of [words.service_title, words.service_body]) for (const alert of [words.reopen, words.off_title, words.off_body, words.permission]) expect(alert).not.toContain(mine);
      for (const [name, text] of Object.entries(words)) expect(xml).toContain(`<string name="tracking_restart_${name}">${text}</string>`);
    }
  });
  it('location switched off or not allowed is watched from the start of the process (Expo finds the package by its import)', () => {
    const pkg = readFileSync(`${android}/src/main/java/com/sumago/beatplan/trackingrestart/TrackingRestartPackage.kt`, 'utf8');
    expect(pkg).toMatch(/^import expo\.modules\.core\.interfaces\.Package$/m);
    expect(pkg).toContain('HandledCheck.watch(application)');
  });
  it('the parts of Expo it asks through are there: new options make a new request, the service stays', () => {
    const nm = `${root}/node_modules`;
    const consumer = readFileSync(`${nm}/expo-location/android/src/main/java/expo/modules/location/taskConsumers/LocationTaskConsumer.kt`, 'utf8');
    expect(consumer).toMatch(/override fun setOptions\(options: Map<String, Any>\) \{[^}]*stopLocationUpdates\(\)\s+startLocationUpdates\(\)[^}]*maybeStartForegroundService\(\)/);
    expect(consumer).toMatch(/if \(!isForegrounded\) \{[^}]*return\s+\}/);
    // places mode is told from the request's own options (HandledCheck, CheckRules.byDistance)
    expect(readFileSync(`${nm}/expo-location/android/src/main/java/expo/modules/location/records/LocationArguments.kt`, 'utf8')).toContain('"distanceInterval" to distanceInterval');
    const tm = `${nm}/expo-task-manager/android/src/main/java/expo/modules/taskmanager`;
    const service = readFileSync(`${tm}/TaskService.java`, 'utf8');
    expect(service).toContain('SHARED_PREFERENCES_NAME = "TaskManagerModule"');
    expect(service).toContain('private TasksAndEventsRepository mTasksAndEventsRepository;');
    expect(readFileSync(`${tm}/repository/TasksAndEventsRepository.java`, 'utf8')).toContain('Map<String, TaskInterface> getTasks(String appScopeKey);');
    const mine = readFileSync(`${android}/src/main/java/com/sumago/beatplan/trackingrestart/RestartReceiver.kt`, 'utf8');
    const rules = readFileSync(`${android}/consumer-rules.pro`, 'utf8');
    for (const name of ['expo.modules.taskmanager.repository.TasksAndEventsRepository', 'expo.modules.location.taskConsumers.LocationTaskConsumer']) {
      expect(mine).toContain(name);
      expect(rules).toContain(name); // R8 leaves the name and the method
    }
    expect(readFileSync(`${tm}/Task.java`, 'utf8')).toMatch(/public TaskConsumerInterface getConsumer\(\)[\s\S]*public Map<String, Object> getOptions\(\)/);
  });
});

describe('Android has ended the app and the server closes the day', () => {
  it('nothing waits on the phone: recording stops, and does not come back after a restart', async () => {
    await open();
    answer = CLOSED;
    expect(await deliver()).toBe('DAY_CLOSED');
    expect((await loadTrackingWindow()).active).toBe(false);
    expect(stopped).toHaveBeenCalled();
    expect(until.at(-1)).toBeNull();
  });
  it.each<[string, () => void]>([
    ['a check-in (or start of field work) waits on the phone', () => void (waiting = async () => true)],
    ['the storage is locked and cannot say it', () => void (waiting = async () => { throw new Error('locked'); })],
    ['the server names another reason', () => void (answer = { ...CLOSED, inactiveReason: 'OUTSIDE_HOURS' })],
  ])('%s: recording goes on and the points stay', async (_n, arrange) => {
    await open();
    answer = CLOSED;
    arrange();
    expect(await deliver()).toBe('SENT');
    await deliver();
    expect((await loadTrackingWindow()).active).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
    expect(until.at(-1)).not.toBeNull();
  });
  it('a window opened while the answer was on its way stays open', async () => {
    await open();
    answer = CLOSED;
    waiting = async () => {
      const w = JSON.parse((await AsyncStorage.getItem(TRACKING_WINDOW_KEY))!);
      await AsyncStorage.setItem(TRACKING_WINDOW_KEY, JSON.stringify({ ...w, openedAt: w.openedAt + 1 }));
      return false;
    };
    await deliver();
    expect((await loadTrackingWindow()).active).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
  });
});

describe('P11-C85: the server takes no positions any more while the app is closed', () => {
  const ASKED = { disclosureVersion: 'v1', policyHash: 'h2' };
  const noConsent = () => new ApiError('CONSENT_REQUIRED', 'x', false, ASKED, 403);
  const off = (inactiveReason: string): BatchAnswer => ({ received: 1, stored: 0, active: false, inactiveReason });
  const goesOn = async () => {
    expect((await loadTrackingWindow()).active).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
    expect(until.at(-1)).not.toBeNull();
    expect(mocks.push.local).toEqual([]);
    expect(noted).toEqual([]);
  };
  beforeEach(async () => {
    await saveOffText('T', { CONSENT_REQUIRED: 'सहमती', MODE_DISABLED: 'बंद' });
    await open();
  });

  it.each<[string, () => void, string, string]>([
    ['403 for a missing consent', () => void (refusal = noConsent()), 'CONSENT_REQUIRED', 'सहमती'],
    ['inactive for a missing consent', () => void (answer = off('CONSENT_REQUIRED')), 'CONSENT_REQUIRED', 'सहमती'],
    ['inactive: switched off', () => void (answer = off('MODE_DISABLED')), 'MODE_DISABLED', 'बंद'],
  ])('%s: stopped, also after a restart of the phone; told once in the saved language', async (_n, arrange, why, words) => {
    arrange();
    expect(await deliver()).toBe('SWITCHED_OFF');
    expect((await loadTrackingWindow()).active).toBe(false);
    expect(stopped).toHaveBeenCalled();
    expect(until.at(-1)).toBeNull(); // the receiver brings nothing back
    expect(noted).toEqual([why]);
    const kept = store.rows.length;
    for (let i = 0; i < 3; i++) await deliver();
    expect(store.rows).toHaveLength(kept); // nothing new, and nothing of what was there is gone
    expect(mocks.push.local.map((n) => n.body)).toEqual([words]);
  });
  it('a refused position stays on the phone', async () => {
    refusal = noConsent();
    await deliver();
    expect(store.rows).toHaveLength(1);
  });
  it.each<[string, () => void]>([
    ['a consent given offline waits', () => void (consent = async () => true)],
    ['the storage is locked and cannot say it', () => void (consent = async () => { throw new Error('locked'); })],
  ])('%s: recording goes on; once it does not wait any more and the server still refuses, it stops', async (_n, arrange) => {
    refusal = noConsent();
    arrange();
    expect(await deliver()).toBe('FAILED');
    await goesOn();
    consent = async (asked) => (expect(asked).toEqual(ASKED), false);
    await store.setState({ ...(await store.getState()), retryAt: null } as never);
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 20 * 60_000);
    expect(await deliver()).toBe('SWITCHED_OFF');
    expect(mocks.push.local).toHaveLength(1);
  });
  it.each<[string, unknown]>([
    ['no network', new ApiError('NETWORK_ERROR', 'x', true)],
    ['a time-out', new ApiError('TIMEOUT', 'x', true)],
    ['a server fault', new ApiError('INTERNAL_ERROR', 'x', true, undefined, 500)],
    ['a gateway without a body', new ApiError('UNKNOWN', 'x', true, undefined, 502)],
    ['another 403', new ApiError('FORBIDDEN', 'x', false, undefined, 403)],
  ])('%s is no such refusal: recording goes on', async (_n, e) => {
    refusal = e;
    await deliver();
    await goesOn();
  });
  it('the day ended in the meantime: stopped as always, nobody is told', async () => {
    refusal = noConsent();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * HOUR);
    await deliver();
    expect((await loadTrackingWindow()).active).toBe(false);
    expect(mocks.push.local).toEqual([]);
    expect(noted).toEqual([]);
  });
  it('checked out, or opened again, while the answer was on its way: that decision stays', async () => {
    refusal = noConsent();
    consent = async () => (await saveTrackingWindow({ active: false, until: null }), false);
    expect(await deliver()).not.toBe('SWITCHED_OFF');
    consent = async () => {
      const w = JSON.parse((await AsyncStorage.getItem(TRACKING_WINDOW_KEY))!);
      await AsyncStorage.setItem(TRACKING_WINDOW_KEY, JSON.stringify({ ...w, openedAt: w.openedAt + 1 }));
      return false;
    };
    await open();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 20 * 60_000);
    await deliver();
    expect((await loadTrackingWindow()).active).toBe(true);
    expect(mocks.push.local).toEqual([]);
  });
});

describe('the parts of Expo the receiver depends on', () => {
  const nm = `${root}/node_modules`;
  const version = (p: string) => (JSON.parse(readFileSync(`${nm}/${p}/package.json`, 'utf8')) as { version: string }).version;
  const kotlin = readFileSync(`${root}/modules/tracking-restart/android/src/main/java/com/sumago/beatplan/trackingrestart/RestartReceiver.kt`, 'utf8');
  const loc = `${nm}/expo-location/android/src/main/java/expo/modules/location`;
  const tasks = readFileSync(`${nm}/expo-task-manager/android/src/main/java/expo/modules/taskmanager/TaskService.java`, 'utf8');

  // A new version: read LocationTaskConsumer.maybeStartForegroundService and TaskService's constructor again, try a
  // restart and an update on a device (GAPS "Recording after a restart"), then change the numbers here.
  it('the versions it was checked with', () => {
    expect({ location: version('expo-location'), tasks: version('expo-task-manager') }).toEqual({ location: '58.0.24', tasks: '58.0.17' });
  });
  it('the names it uses are there, and the service still starts only "in front"', () => {
    const consumer = readFileSync(`${loc}/taskConsumers/LocationTaskConsumer.kt`, 'utf8');
    expect(readFileSync(`${loc}/LocationHelpers.kt`, 'utf8')).toMatch(/^object AppForegroundedSingleton \{\s+var isForegrounded = false/m);
    expect(consumer).toContain('isForegrounded: Boolean = AppForegroundedSingleton.isForegrounded');
    expect(consumer).toMatch(/override fun didRegister\(task: TaskInterface\) \{[^}]*maybeStartForegroundService\(\)/);
    expect(readFileSync(`${loc}/services/LocationTaskService.kt`, 'utf8')).toMatch(/^package expo\.modules\.location\.services$/m);
    expect(tasks).toMatch(/public TaskService\(Context context\) \{[\s\S]{0,300}restoreTasks\(\);/);
    for (const name of ['expo.modules.location.AppForegroundedSingleton', 'setForegrounded', 'expo.modules.taskmanager.TaskService', 'expo.modules.location.services.LocationTaskService']) expect(kotlin).toContain(name);
  });
  it('the app is open already (a late broadcast): "in front" is read first and never taken away', () => {
    const body = kotlin.slice(kotlin.indexOf('fun restoreTasksAsInFront'), kotlin.indexOf('internal object Recording'));
    expect(body).toMatch(/val before = type\.getMethod\("isForegrounded"\)\.invoke\(front\) as Boolean/);
    // every write of the flag is behind "not in front before", and what goes back is what was there
    expect(body.match(/set\.invoke\([^)]*\)/g)).toEqual(['set.invoke(front, true)', 'set.invoke(front, before)']);
    expect(body.match(/if \(!before\) set\.invoke/g)).toHaveLength(2);
    expect(body.indexOf('val before')).toBeLessThan(body.indexOf('tasks.newInstance(context)'));
  });
  it('it runs before Expo\'s own receiver, and only once the phone is unlocked', () => {
    const own = readFileSync(`${root}/modules/tracking-restart/android/src/main/AndroidManifest.xml`, 'utf8');
    expect(own).toContain('android:priority="999"');
    expect(own).not.toMatch(/android:directBootAware|LOCKED_BOOT/);
    expect(readFileSync(`${nm}/expo-task-manager/android/src/main/AndroidManifest.xml`, 'utf8')).not.toContain('android:priority');
  });
});

it('P11-M124: the alarm for the beginning of the hours needs no permission, and comes back after a restart', () => {
  const dir = `${root}/modules/tracking-restart/android/src/main`;
  const src = (f: string) => readFileSync(`${dir}/java/com/sumago/beatplan/trackingrestart/${f}.kt`, 'utf8');
  const manifest = readFileSync(`${dir}/AndroidManifest.xml`, 'utf8');
  expect(manifest).toContain('<receiver android:name=".HoursBeginReceiver" android:exported="false" />');
  expect(manifest).not.toMatch(/EXACT_ALARM/);
  expect(src('HoursBegin')).toMatch(/setAndAllowWhileIdle\(AlarmManager\.RTC_WAKEUP/);
  expect(src('RestartReceiver')).toMatch(/HoursBegin\.restarted\(app\)[^]*?if \(!wasRecording\(app\)\) return/);
  expect(src('TrackingRestartModule')).toMatch(/AsyncFunction\("setHoursBegin"\)[^}]*HoursBegin\.set\(/);
});

describe('P11-M132: the notice about a missing consent and a restart of the phone', () => {
  it('is kept on the phone while it is shown, and only that one', async () => {
    const kept: ({ title: string; body: string } | null)[] = [];
    Object.assign(mocks.background, { setKeptNotice: async (n: { title: string; body: string } | null) => void kept.push(n) });
    await saveOffText('Beatplan', { CONSENT_REQUIRED: 'Please agree', MODE_DISABLED: 'Switched off' });
    await saveTrackingWindow({ active: false, until: null, userId: 'u-1' });
    await noticeSwitchedOff('CONSENT_REQUIRED');
    expect(kept).toEqual([{ title: 'Beatplan', body: 'Please agree' }]);
    await takeBackRecordingNotice('SIGNED_OUT');
    expect(kept.at(-1)).toBeNull();
    await noticeSwitchedOff('CONSENT_REQUIRED');
    await noticeSwitchedOff('MODE_DISABLED'); // takes its place
    expect(kept.at(-1)).toBeNull();
  });

  it('comes back from the receiver, before the look whether anything was recording', () => {
    const src = (f: string) => readFileSync(`${root}/modules/tracking-restart/android/src/main/java/com/sumago/beatplan/trackingrestart/${f}.kt`, 'utf8');
    expect(src('RestartReceiver')).toMatch(/KeptNotice\.restarted\(app\)\s+}\s+if \(!wasRecording\(app\)\) return/);
    expect(src('TrackingRestartModule')).toMatch(/AsyncFunction\("setKeptNotice"\)[^}]*KeptNotice\.drop\(context\) else KeptNotice\.keep\(/);
  });
});

it('P11-M133: the alarm that wakes the app hangs on the noted end of recording alone, and only wakes', () => {
  const dir = `${root}/modules/tracking-restart/android/src/main`;
  const src = (f: string) => readFileSync(`${dir}/java/com/sumago/beatplan/trackingrestart/${f}.kt`, 'utf8');
  const manifest = readFileSync(`${dir}/AndroidManifest.xml`, 'utf8');
  expect(manifest).toContain('<receiver android:name=".WakeReceiver" android:exported="false" />');
  expect(manifest.match(/<uses-permission/g)).toHaveLength(1); // RECEIVE_BOOT_COMPLETED, as before
  // every change of the end of recording, 0 included (check-out, sign-out, consent, switched off: see "restart until" above)
  expect(src('TrackingRestartModule')).toMatch(/Recording\.set\(context, until\.toLong\(\)\)\s+WakeAlarm\.follow\(context\)/);
  expect(src('RestartReceiver')).toMatch(/if \(!wasRecording\(app\)\) return\s+WakeAlarm\.follow\(app\)/);
  const wake = src('WakeAlarm').replace(/\/\*[^]*?\*\/|\/\/.*/g, '');
  expect(wake).toMatch(/setAndAllowWhileIdle\(AlarmManager\.ELAPSED_REALTIME_WAKEUP/);
  expect(wake).toMatch(/fun follow\(context: Context\) = try \{\s+set\(context\)\s+\} catch \(e: Throwable\)/); // recording is restored all the same
  expect(wake).not.toMatch(/ExpoLocationBridge|HandledCheck|startForegroundService|startService|Notification|LocationServices/);
});
