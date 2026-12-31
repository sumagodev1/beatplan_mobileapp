/**
 * Review H5 (headless delivery), M6 (window end with JS paused), M13 (only a missing permission stops tracking),
 * M14 ("tracking paused" notification) — the OS task's sink in core/tracking/sink.ts.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deliverError, deliverSamples, onBackgroundSamples, resetBackgroundHub, setDefaultSampleSink, takeOverflowed } from '../core/native/backgroundHub';
import { createMockAdapters, type MockAdapters, type MockPush } from '../core/native/mocks';
import { native, setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample } from '../core/native/types';
import { MemorySampleStore, type SampleStore } from '../core/tracking/buffer';
import { configureTrackingSink, handleLocationError, loadTrackingWindow, persistSamples, saveTrackingWindow, splitByWindow, trackingBuffer, TRACKING_WINDOW_KEY } from '../core/tracking/sink';
import { recordingBegins, recordingUntil, trackingDecision, trackingUntil } from '../core/tracking/tracker';
import type { TrackingConfig } from '../core/fieldwork/contract';

jest.mock('../core/db/database', () => ({ getDb: jest.fn(async () => Promise.reject(new Error('not in this test'))) }));

const sample = (iso: string): BackgroundSample => ({ t: iso, lat: 19.9, lng: 73.7, acc: 10, speed: null, heading: null, isMock: false, battery: 50, provider: 'expo' });
const T0 = Date.parse('2026-12-23T08:00:00Z');
let store: MemorySampleStore;
let mocks: MockAdapters;
const BG = { mode: 'PERIODIC' as const, intervalSec: 600, distanceFilterM: 0, accuracy: 'BALANCED' as const, notificationTitle: 't', notificationBody: 'b' };

beforeEach(async () => {
  resetBackgroundHub();
  await AsyncStorage.clear();
  store = new MemorySampleStore();
  configureTrackingSink({ store, uuid: () => `id-${Math.random()}` });
  mocks = createMockAdapters({});
  setNativeAdapters(mocks);
  await mocks.background.start(BG);
});
afterAll(() => {
  setNativeAdapters(null);
  configureTrackingSink({ store: null });
});

describe('headless delivery (H5)', () => {
  it('the task module sends samples straight to the GPS buffer when no screen / listener exists', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    jest.isolateModules(() => require('../core/tracking/task'));
    // The isolated copy registered its sink on ITS hub; use the same wiring on ours.
    setDefaultSampleSink(async (s) => void (await persistSamples(s)));
    await saveTrackingWindow({ active: true, until: null });
    await deliverSamples([sample('2026-12-23T08:00:00Z'), sample('2026-12-23T08:10:00Z')]);
    expect(await store.count()).toBe(2);
  });

  it('task.ts registers the sink at module load (before the OS can deliver anything)', () => {
    let registered: unknown = null;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const hub = require('../core/native/backgroundHub') as typeof import('../core/native/backgroundHub');
      const spy = jest.spyOn(hub, 'setDefaultSampleSink');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../core/tracking/task');
      registered = spy.mock.calls[0]?.[0] ?? null;
    });
    expect(typeof registered).toBe('function');
  });

  it('if the buffer cannot be written, samples wait in memory for the app; overflow is counted, not lost silently', async () => {
    setDefaultSampleSink(async () => {
      throw new Error('locked');
    });
    await deliverSamples(Array.from({ length: 2100 }, (_, i) => sample(new Date(T0 + i * 1000).toISOString())));
    expect(takeOverflowed()).toBe(100);
    const got: BackgroundSample[][] = [];
    onBackgroundSamples((s) => void got.push(s));
    expect(got[0]).toHaveLength(2000);
  });

  it('with a listener (app open) the listener gets them, not the default sink', async () => {
    const sink = jest.fn(async () => undefined);
    setDefaultSampleSink(sink);
    const cb = jest.fn();
    onBackgroundSamples(cb);
    await deliverSamples([sample('2026-12-23T08:00:00Z')]);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(sink).not.toHaveBeenCalled();
  });
});

describe('window end while JS was paused (M6)', () => {
  it('samples after the window end are not stored, and the OS updates are stopped by the delivery itself', async () => {
    await saveTrackingWindow({ active: true, until: Date.parse('2026-12-23T13:30:00Z') });
    const r = await persistSamples([sample('2026-12-23T13:20:00Z'), sample('2026-12-23T13:40:00Z')], Date.parse('2026-12-23T13:41:00Z'));
    expect(r).toEqual({ stored: 1, windowEnded: true });
    expect((await store.oldest(10)).map((s) => s.t)).toEqual(['2026-12-23T13:20:00Z']);
    expect((await mocks.background.status()).running).toBe(false);
    expect(await loadTrackingWindow()).toMatchObject({ active: false });
  });

  it('inside the window: stored, tracker keeps running', async () => {
    await saveTrackingWindow({ active: true, until: T0 + 3_600_000 });
    expect(await persistSamples([sample(new Date(T0).toISOString())], T0 + 60_000)).toEqual({ stored: 1, windowEnded: false });
    expect((await mocks.background.status()).running).toBe(true);
  });

  it('tracker stopped by the app (check-out / logout): a late OS delivery stores nothing and stops it', async () => {
    await saveTrackingWindow({ active: false, until: null });
    expect(await persistSamples([sample(new Date(T0).toISOString())], T0)).toEqual({ stored: 0, windowEnded: true });
    expect(await store.count()).toBe(0);
    expect((await mocks.background.status()).running).toBe(false);
  });

  it('simulator H2: nothing saved (wiped by logout / revoke, or never decided) → not tracking: nothing stored, OS updates stopped', async () => {
    await AsyncStorage.removeItem(TRACKING_WINDOW_KEY);
    expect(splitByWindow([sample('2026-12-23T23:59:00Z')], await loadTrackingWindow()).inside).toHaveLength(0);
    const stop = jest.spyOn(native().background, 'stop');
    expect(await persistSamples([sample('2026-12-23T08:00:00Z')])).toEqual({ stored: 0, windowEnded: true });
    expect(stop).toHaveBeenCalled();
  });

  it('trackingUntil: the working-hours end, else the organization\'s midnight', () => {
    const cfg = { trackingStart: '09:00', trackingEnd: '19:00' } as TrackingConfig;
    // 10:30 IST → 19:00 IST = 13:30Z
    expect(trackingUntil(cfg, new Date('2026-12-23T05:00:00Z'), 'Asia/Kolkata')).toBe(Date.parse('2026-12-23T13:30:00Z'));
    // no hours → midnight IST = 18:30Z
    expect(trackingUntil({ trackingStart: null, trackingEnd: null } as unknown as TrackingConfig, new Date('2026-12-23T05:00:00Z'), 'Asia/Kolkata')).toBe(Date.parse('2026-12-23T18:30:00Z'));
  });
});

describe('until when an open day may be recorded without the app (night shift)', () => {
  const ist = (s: string) => Date.parse(`${s}:00+05:30`);
  const cfg = (more: Partial<TrackingConfig>) => ({ mode: 'LIVE', trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null, workWindowOnly: true, consent: { required: false, accepted: true }, ...more }) as TrackingConfig;
  const day = { checkInAt: '2026-12-22T17:00:00Z', checkOutAt: null, fieldWorkStartedAt: null };
  // 22 December 2026 is a Tuesday, 25 a Friday
  it.each([
    ['hours 22:00-06:00: over midnight, to their end', { trackingStart: '22:00', trackingEnd: '06:00' }, '2026-12-22T23:10', '2026-12-23T06:00', true],
    ['no hours: over one midnight, not for days', {}, '2026-12-22T23:10', '2026-12-24T00:00', false],
    ['hours 09:00-18:00 that do not limit recording: their edges end nothing', { trackingStart: '09:00', trackingEnd: '18:00', workWindowOnly: false }, '2026-12-22T17:10', '2026-12-24T00:00', false],
    ['hours 09:00-18:00: their end', { trackingStart: '09:00', trackingEnd: '18:00' }, '2026-12-22T17:10', '2026-12-22T18:00', true],
    ['the next day is no tracking day: midnight', { trackingDays: 'MON_FRI' }, '2026-12-25T23:10', '2026-12-26T00:00', true],
    ['night hours into a day that is no tracking day: midnight', { trackingStart: '22:00', trackingEnd: '06:00', trackingDays: 'MON_FRI' }, '2026-12-25T23:10', '2026-12-26T00:00', true],
  ] as const)('%s', (_n, more, now, until, over) => {
    expect(recordingUntil(cfg(more), day, { startFieldWorkStep: false, now: new Date(ist(now) + 25_300), timeZone: 'Asia/Kolkata' })).toEqual({ until: ist(until), over });
  });
});

describe('the server says that this date is no tracking day (weekly off, holiday; WORK_DAYS)', () => {
  const ist = (s: string) => Date.parse(`${s}:00+05:30`);
  const said = { mode: 'LIVE', trackingDays: 'WORK_DAYS', trackingStart: null, trackingEnd: null, workWindowOnly: true, consent: { required: false, accepted: true }, active: false, inactiveReason: 'NOT_TRACKING_DAY', serverTime: new Date(ist('2026-12-27T00:20')).toISOString() } as unknown as TrackingConfig;
  const day = { checkInAt: new Date(ist('2026-12-26T22:00')).toISOString(), checkOutAt: null, fieldWorkStartedAt: null };
  const opts = (t: string) => ({ startFieldWorkStep: false, now: new Date(ist(t)), timeZone: 'Asia/Kolkata' });
  it('for all of that date and for no other', () => {
    expect(trackingDecision(said, day, opts('2026-12-26T23:50'))).toMatchObject({ run: true });
    expect(trackingDecision(said, day, opts('2026-12-27T00:30'))).toEqual({ run: false, reason: 'NOT_TRACKING_DAY' });
    expect(trackingDecision(said, day, opts('2026-12-27T23:59'))).toEqual({ run: false, reason: 'NOT_TRACKING_DAY' });
    expect(trackingDecision(said, day, opts('2026-12-28T00:01'))).toMatchObject({ run: true });
  });
  it('checked in on that evening, a server that judges by the calendar date: recording begins at midnight', () => {
    expect(recordingBegins(said, { ...day, checkInAt: new Date(ist('2026-12-27T22:00')).toISOString() }, opts('2026-12-27T22:01'))?.at).toBe(ist('2026-12-28T00:00'));
  });
});

describe('a shift counts as one day (P11-B182; 26 December 2026 is a Saturday, the 27th the weekly off)', () => {
  const ist = (s: string) => Date.parse(`${s}:00+05:30`);
  const iso = (s: string) => new Date(ist(s)).toISOString();
  const NIGHT = { workWindowOnly: true, trackingStart: '22:00', trackingEnd: '06:00' };
  const NONE = { workWindowOnly: false, trackingStart: '09:00', trackingEnd: '19:00' };
  const cfg = (more: object) => ({ mode: 'LIVE', trackingDays: 'MON_SAT', consent: { required: false, accepted: true }, decidedBy: { date: '2026-12-26', trackingDay: true, until: null }, ...more }) as unknown as TrackingConfig;
  const SAT = { date: '2026-12-26', checkInAt: iso('2026-12-26T21:50'), checkOutAt: null };
  const SUN = { date: '2026-12-27', checkInAt: iso('2026-12-27T21:50'), checkOutAt: null };
  const opts = (t: string) => ({ startFieldWorkStep: false, now: new Date(ist(t)), timeZone: 'Asia/Kolkata' });
  const run = (c: TrackingConfig, day: typeof SAT, t: string) => {
    const d = trackingDecision(c, day, opts(t));
    return d.run || d.reason;
  };
  const sunday = { trackingDays: 'WORK_DAYS', active: false, inactiveReason: 'NOT_TRACKING_DAY', serverTime: iso('2026-12-27T21:55'), decidedBy: { date: '2026-12-27', trackingDay: false, until: iso('2026-12-28T06:10') } };
  const closes = { decidedBy: { date: '2026-12-26', trackingDay: true, until: iso('2026-12-27T06:10') } };
  it.each([
    ['hours over midnight, the evening', cfg(NIGHT), SAT, '2026-12-26T23:00', true],
    ['… after midnight, the day off', cfg(NIGHT), SAT, '2026-12-27T02:00', true],
    ['… after the hours', cfg(NIGHT), SAT, '2026-12-27T06:30', 'NOT_TRACKING_DAY'],
    ['… the next evening, check-out forgotten', cfg(NIGHT), SAT, '2026-12-27T22:30', 'NOT_TRACKING_DAY'],
    ['… an older day left open opens no second night', cfg(NIGHT), { ...SAT, date: '2026-12-25' }, '2026-12-27T02:00', 'NOT_TRACKING_DAY'],
    ['… checked in on the day off itself, after midnight', cfg(NIGHT), { ...SUN, checkInAt: iso('2026-12-27T01:00') }, '2026-12-27T02:00', 'NOT_TRACKING_DAY'],
    ['… checked in on the day off, dated the day before: not without the word of the server', cfg(NIGHT), { ...SAT, checkInAt: iso('2026-12-27T00:20') }, '2026-12-27T02:00', 'NOT_TRACKING_DAY'],
    ['… the server takes it (the late check-in of the running shift)', cfg({ ...NIGHT, ...closes }), { ...SAT, checkInAt: iso('2026-12-27T00:20') }, '2026-12-27T02:00', true],
    ['… the server judges by the calendar date', cfg({ ...NIGHT, decidedBy: undefined }), SAT, '2026-12-27T02:00', 'NOT_TRACKING_DAY'],
    ['… the date of the attendance day is not known', cfg(NIGHT), { ...SAT, date: undefined as never }, '2026-12-27T02:00', 'NOT_TRACKING_DAY'],
    ['the day off into a working day', cfg(NIGHT), SUN, '2026-12-28T02:00', 'NOT_TRACKING_DAY'],
    ['… by the word of the server', cfg({ ...NIGHT, ...sunday }), SUN, '2026-12-28T02:00', 'NOT_TRACKING_DAY'],
    ['… without hours', cfg({ ...NONE, ...sunday }), SUN, '2026-12-28T02:00', 'NOT_TRACKING_DAY'],
    ['… and the shift of the working day itself', cfg({ ...NIGHT, ...sunday }), { ...SUN, date: '2026-12-28', checkInAt: iso('2026-12-28T21:50') }, '2026-12-28T22:30', true],
    ['no hours, after midnight, the server has said until when', cfg({ ...NONE, ...closes }), SAT, '2026-12-27T02:00', true],
    ['… and later', cfg({ ...NONE, ...closes }), SAT, '2026-12-27T06:11', 'NOT_CHECKED_IN'],
    ['… also when the phone does not know that it is a day off', cfg({ ...NONE, ...closes, trackingDays: 'WORK_DAYS' }), SAT, '2026-12-27T12:00', 'NOT_CHECKED_IN'],
    ['… and with night hours, the next evening', cfg({ ...NIGHT, ...closes, trackingDays: 'WORK_DAYS' }), SAT, '2026-12-27T22:30', 'NOT_CHECKED_IN'],
    ['… on the day itself too', cfg({ ...NONE, decidedBy: { date: '2026-12-26', trackingDay: true, until: iso('2026-12-26T22:00') } }), { ...SAT, checkInAt: iso('2026-12-26T09:00') }, '2026-12-26T22:30', 'NOT_CHECKED_IN'],
    ['… a closing before the check-in is of an older day', cfg({ ...NONE, decidedBy: { date: '2026-12-26', trackingDay: true, until: iso('2026-12-25T22:00') } }), SAT, '2026-12-26T22:30', true],
    ['the shift was closed on the web at 01:00, the settings read at 01:15 name the day off', cfg({ ...NIGHT, trackingDays: 'WORK_DAYS', active: false, inactiveReason: 'NOT_TRACKING_DAY', serverTime: iso('2026-12-27T01:15'), decidedBy: { date: '2026-12-27', trackingDay: false, until: null } }), SAT, '2026-12-27T01:30', 'NOT_TRACKING_DAY'],
    ['… it has not said it', cfg(NONE), SAT, '2026-12-27T02:00', 'NOT_TRACKING_DAY'],
    ['… it said it of another day', cfg({ ...NONE, decidedBy: { ...closes.decidedBy, date: '2026-12-25' } }), SAT, '2026-12-27T02:00', 'NOT_TRACKING_DAY'],
  ] as const)('%s', (_n, c, day, t, expected) => expect(run(c, day as never, t)).toBe(expected));
  // Saturday and Sunday off, the row is Friday's, the check-in was made on Saturday evening
  const saturdayOff = { active: false, inactiveReason: 'NOT_TRACKING_DAY', serverTime: iso('2026-12-26T20:05'), decidedBy: { date: '2026-12-26', trackingDay: false, until: null } };
  const FRI = { date: '2026-12-25', checkInAt: iso('2026-12-26T20:00'), checkOutAt: null };
  it.each([
    ['no hours', NONE, '2026-12-26T21:00'], ['no hours', NONE, '2026-12-27T00:30'], ['no hours', NONE, '2026-12-27T03:30'],
    ['hours over midnight', NIGHT, '2026-12-26T23:00'], ['hours over midnight', NIGHT, '2026-12-27T00:30'],
  ] as const)('two days off in a row, a check-in of the first dated the day before, %s, without a network: nothing (%s %s)', (_n, hours, t) => {
    for (const trackingDays of ['WORK_DAYS', 'MON_FRI']) expect(run(cfg({ ...hours, ...saturdayOff, trackingDays }), FRI as never, t)).toBe('NOT_TRACKING_DAY');
    // with a network: the server's word of Sunday
    const sundayOff = { ...saturdayOff, serverTime: iso('2026-12-27T00:05'), decidedBy: { date: '2026-12-27', trackingDay: false, until: null } };
    if (t > '2026-12-27') expect(run(cfg({ ...hours, ...sundayOff, trackingDays: 'WORK_DAYS' }), FRI as never, t)).toBe('NOT_TRACKING_DAY');
  });
  // P11-M130: checked in on Sunday at 00:20 without a network, dated Saturday; its shift ends at 06:00
  const LATE = { date: '2026-12-26', checkInAt: iso('2026-12-27T00:20'), checkOutAt: null, shiftEnd: ist('2026-12-27T06:00') };
  const readAt = (t: string) => ({ trackingDays: 'WORK_DAYS', active: false, inactiveReason: 'NOT_TRACKING_DAY', serverTime: iso(t), decidedBy: { date: '2026-12-27', trackingDay: false, until: null } });
  it.each([
    ['MON_SAT, read on Saturday', { trackingDays: 'MON_SAT' }], ['WORK_DAYS, read on Saturday', { trackingDays: 'WORK_DAYS' }], ['read on Sunday before the check-in', readAt('2026-12-27T00:05')],
  ])('a check-in after midnight for the shift that still runs records until the shift ends: %s', (n, more) => {
    for (const hours of [NIGHT, NONE]) {
      const c = cfg({ ...hours, ...more });
      expect(run(c, LATE as never, '2026-12-27T00:21')).toBe(true);
      expect(run(c, LATE as never, '2026-12-27T05:59')).toBe(true);
      // also where the phone does not know yet that Sunday is off (WORK_DAYS, read on Saturday)
      expect(run(c, LATE as never, '2026-12-27T06:01')).toBe('NOT_CHECKED_IN');
      expect(recordingUntil(c, LATE, opts('2026-12-27T00:21'))).toEqual({ until: ist('2026-12-27T06:00'), over: true });
      // the server names a later closing of that day by itself: until then
      expect(run(cfg({ ...NONE, ...closes }), LATE as never, '2026-12-27T06:05')).toBe(true);
      // the server has seen the check-in and still says no; the end of the shift is not known
      expect(run(cfg({ ...hours, ...readAt('2026-12-27T01:00') }), LATE as never, '2026-12-27T01:01')).toBe('NOT_TRACKING_DAY');
      if (n !== 'WORK_DAYS, read on Saturday') expect(run(c, { ...LATE, shiftEnd: null } as never, '2026-12-27T00:21')).toBe('NOT_TRACKING_DAY');
    }
  });
  it('was it read before the check-in: by the phone\'s clock while the check-in waits, by the server\'s once it is there', () => {
    const c = (askedAt: string, serverTime: string) => cfg({ ...NIGHT, ...readAt(serverTime), askedAt: ist(askedAt) });
    const at = (config: TrackingConfig, unsent: boolean) => run(config, { ...LATE, unsent } as never, '2026-12-27T00:30');
    // the phone is ten minutes behind: asked at 00:15, answered at 00:25 by the server's clock, checked in at 00:20
    expect(at(c('2026-12-27T00:15', '2026-12-27T00:25'), true)).toBe(true);
    expect(at(c('2026-12-27T00:21', '2026-12-27T00:31'), true)).toBe('NOT_TRACKING_DAY');
    expect(at(c('2026-12-27T00:15', '2026-12-27T00:25'), false)).toBe('NOT_TRACKING_DAY');
    // settings kept by an older version have no time of the phone
    expect(at(cfg({ ...NIGHT, ...readAt('2026-12-27T00:05') }), true)).toBe(true);
  });
  it('until when: the end of the hours; without hours the automatic closing, else midnight', () => {
    const until = (c: TrackingConfig) => recordingUntil(c, SAT, opts('2026-12-26T23:10'));
    expect(until(cfg(NIGHT))).toEqual({ until: ist('2026-12-27T06:00'), over: true });
    expect(until(cfg({ ...NONE, ...closes }))).toEqual({ until: ist('2026-12-27T06:10'), over: true });
    expect(until(cfg(NONE))).toEqual({ until: ist('2026-12-27T00:00'), over: true });
    // a day shift without hours, check-out forgotten: at its own closing, also without a network
    const own = cfg({ ...NONE, trackingDays: 'ALL_DAYS', decidedBy: { date: '2026-12-26', trackingDay: true, until: iso('2026-12-26T23:30') } });
    expect(until(own)).toEqual({ until: ist('2026-12-26T23:30'), over: true });
  });
  it('the evening of a weekly off: nothing begins at midnight', () => {
    for (const hours of [NIGHT, NONE]) expect(recordingBegins(cfg({ ...hours, ...sunday }), SUN, opts('2026-12-27T21:56'))).toBeNull();
  });
});

describe('the night the clocks change (review of a53b7b5)', () => {
  const cfg = (more: object) => ({ mode: 'LIVE', trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null, workWindowOnly: true, consent: { required: false, accepted: true }, ...more }) as never;
  const until = (now: string, timeZone: string, more: object = {}) =>
    new Date(recordingUntil(cfg(more), { checkInAt: '2026-01-01T00:00:00Z', checkOutAt: null }, { startFieldWorkStep: false, now: new Date(now), timeZone }).until!).toISOString();
  it('Berlin, 29 March 2026 (02:00 becomes 03:00) and 25 October (03:00 becomes 02:00)', () => {
    expect(until('2026-03-28T10:42:00Z', 'Europe/Berlin')).toBe('2026-03-29T22:00:00.000Z');
    expect(until('2026-03-28T21:30:00Z', 'Europe/Berlin', { trackingStart: '22:00', trackingEnd: '06:00' })).toBe('2026-03-29T04:00:00.000Z');
    expect(until('2026-10-24T20:30:00Z', 'Europe/Berlin', { trackingStart: '22:00', trackingEnd: '06:00' })).toBe('2026-10-25T05:00:00.000Z');
  });
  it('Cairo, 24 April 2026: midnight itself is skipped, the date still changes', () => {
    expect(until('2026-04-23T10:00:00Z', 'Africa/Cairo')).toBe('2026-04-24T21:00:00.000Z');
  });
});

describe('checked in before the hours: when recording begins (P11-M124)', () => {
  const ist = (s: string) => Date.parse(`${s}:00+05:30`);
  const cfg = (more: Partial<TrackingConfig>) => ({ mode: 'LIVE', trackingDays: 'ALL_DAYS', trackingStart: '09:00', trackingEnd: '18:00', workWindowOnly: true, consent: { required: false, accepted: true }, ...more }) as TrackingConfig;
  const at = (checkIn: string, now: string, more: Partial<TrackingConfig> = {}, day: object = {}, step = false) =>
    recordingBegins(cfg(more), { checkInAt: new Date(ist(checkIn)).toISOString(), checkOutAt: null, fieldWorkStartedAt: null, ...day } as never, { startFieldWorkStep: step, now: new Date(ist(now)), timeZone: 'Asia/Kolkata' });
  it('08:45 for 09:00-18:00, and 21:40 for 22:00-06:00', () => {
    expect(at('2026-12-22T08:45', '2026-12-22T08:46')).toEqual({ at: ist('2026-12-22T09:00'), until: ist('2026-12-22T18:00') });
    expect(at('2026-12-22T21:40', '2026-12-22T21:41', { trackingStart: '22:00', trackingEnd: '06:00' })).toEqual({ at: ist('2026-12-22T22:00'), until: ist('2026-12-23T06:00') });
  });
  it.each([
    ['it runs already', at('2026-12-22T08:45', '2026-12-22T09:30')],
    ['check-out forgotten: not the next morning', at('2026-12-22T08:45', '2026-12-22T18:05')],
    ['Saturday 17:30, check-out forgotten: not on Sunday morning', at('2026-12-26T17:30', '2026-12-26T19:01', { trackingDays: 'WORK_DAYS', trackingEnd: '19:00' })],
    ['work on a day off from 10:00, no hours: not at midnight', at('2026-12-27T10:00', '2026-12-27T10:01', { trackingDays: 'MON_FRI', workWindowOnly: false })],
    ['the same by the word of the server', at('2026-12-27T10:00', '2026-12-27T10:20', { trackingDays: 'WORK_DAYS', workWindowOnly: false, inactiveReason: 'NOT_TRACKING_DAY', serverTime: new Date(ist('2026-12-27T10:15')).toISOString() } as never)],
    ['checked out', at('2026-12-22T08:45', '2026-12-22T08:50', {}, { checkOutAt: '2026-12-22T03:18:00Z' })],
    ['not checked in', at('2026-12-22T08:45', '2026-12-22T08:50', {}, { checkInAt: null })],
    ['field work not started', at('2026-12-22T08:45', '2026-12-22T08:50', {}, {}, true)],
    ['no tracking day (Sunday)', at('2026-12-27T08:45', '2026-12-27T08:50', { trackingDays: 'MON_FRI' })],
    ['consent missing', at('2026-12-22T08:45', '2026-12-22T08:50', { consent: { required: true, accepted: false } as never })],
  ])('nothing to wait for: %s', (_n, r) => expect(r).toBeNull());
});

describe('location errors (M13 / M14)', () => {
  it('a temporary error with location still allowed does not stop tracking', async () => {
    expect(await handleLocationError()).toBe(false);
    expect((await mocks.background.status()).running).toBe(true);
    expect((mocks.push as MockPush).local).toHaveLength(0);
  });

  it('permission gone: tracking stops and a local "tracking paused" notification opens the permission centre', async () => {
    mocks.permissions.answer.location = { state: 'denied', canAskAgain: false };
    await mocks.permissions.request('location');
    expect(await handleLocationError()).toBe(true);
    expect((await mocks.background.status()).running).toBe(false);
    const local = (mocks.push as MockPush).local;
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({ body: expect.stringMatching(/tracking paused/i), data: { eventCode: 'TRACKING_PAUSED', route: 'permissions' } });
  });

  it('headless: an error with no listener goes to the error sink', () => {
    const errSink = jest.fn();
    setDefaultSampleSink(async () => undefined, errSink);
    deliverError('kCLErrorDenied');
    expect(errSink).toHaveBeenCalledWith('kCLErrorDenied');
  });
});

describe('buffer shared by app and task', () => {
  it('one buffer instance for both (no two upload loops)', () => {
    expect(trackingBuffer()).toBe(trackingBuffer());
    const other: SampleStore = new MemorySampleStore();
    configureTrackingSink({ store: other });
    expect(trackingBuffer()).toBe(trackingBuffer());
  });
});
