/**
 * Simulator round 4 H1.4 — the phone said "sent" while the server stored 0 of 5 points (sent before the check-in was
 * accepted: the server counts them `dropped.outsideWorkWindow`). Points recorded from a check-in still on the phone
 * wait for it (per day, up to the server's retention — code review H1 #6); "accepted" is said only of an answer that stored points; the TASK_ERROR the
 * tracker once held was iOS's CLError 0 (location unknown) read as "no code".
 */
import type { BackgroundSample } from '../core/native/types';
import { activeHolds, GpsBuffer, MAX_HELD_DAYS, MemorySampleStore, UPLOAD_EVERY_MS, type BatchAnswer, type BatchWire, type HeldDay } from '../core/tracking/buffer';
import { taskErrorCode } from '../core/tracking/samples';

const T0 = Date.parse('2026-12-22T04:00:00Z');
const sample = (min: number): BackgroundSample => ({ t: new Date(T0 + min * 60_000).toISOString(), lat: 19.99, lng: 73.78 + min / 1e4, acc: 10, speed: null, heading: null, isMock: false, battery: 80, provider: 'mock' });
const CHECK_IN = new Date(T0 + 10 * 60_000).toISOString();
const DAY_MS = 86_400_000;
/** Code review H1 #6: one held day from the check-in, open-ended, kept up to the retention (here 2 days). */
const hold = (from = CHECK_IN, extra: Partial<HeldDay> = {}): HeldDay => ({ date: from.slice(0, 10), from, until: null, reason: 'CHECK_IN', expiresAt: Date.parse(from) + 2 * DAY_MS, ...extra });
function mk() {
  const store = new MemorySampleStore();
  let now = T0 + 60 * 60_000;
  let n = 0;
  const buf = new GpsBuffer(store, { uuid: () => `b-${++n}`, now: () => now });
  const sent: BatchWire[] = [];
  const answer = (stored: (b: BatchWire) => number) => async (b: BatchWire): Promise<BatchAnswer> => {
    sent.push(b);
    const s = stored(b);
    return { received: b.samples.length, stored: s, active: s > 0, inactiveReason: s > 0 ? null : 'NOT_CHECKED_IN' };
  };
  return { store, buf, sent, answer, tick: (ms: number) => (now += ms), at: () => now };
}
const times = (b: BatchWire) => b.samples.map((s) => s.recordedAt);

describe('points wait for the check-in to be accepted', () => {
  it('held points are not sent (nor counted as due); earlier ones go; once the check-in is accepted all go', async () => {
    const { buf, store, sent, answer } = mk();
    await buf.add([5, 8, 12, 15, 20].map(sample));
    await buf.setHolds([hold()]);
    expect(await buf.counts()).toMatchObject({ waiting: 5, held: 3 });
    expect(await buf.due()).toBe(true); // the two before the check-in
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent.map(times)).toEqual([[sample(5).t, sample(8).t]]);
    expect(await store.count()).toBe(3);
    // nothing else is due while the rest waits, even long after
    expect(await buf.due()).toBe(false);
    // the check-in is accepted: the hold ends, the 3 points go
    await buf.setHolds([]);
    expect(await buf.due()).toBe(true);
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent.map(times)[1]).toEqual([sample(12).t, sample(15).t, sample(20).t]);
    expect(await buf.counts()).toMatchObject({ waiting: 0, held: 0 });
  });

  it('a hold ends by itself at its expiry (the check-in time + the server retention): the points go then', async () => {
    const { buf, sent, answer, tick, at } = mk();
    await buf.add([12, 15].map(sample));
    await buf.setHolds([hold()]);
    expect(await buf.due()).toBe(false);
    const expires = Date.parse(CHECK_IN) + 2 * DAY_MS;
    tick(expires - at() - 1);
    expect(await buf.due()).toBe(false);
    expect(activeHolds({ holds: [hold()] }, expires - 1)).toHaveLength(1);
    expect(activeHolds({ holds: [hold()] }, expires)).toHaveLength(0);
    tick(1);
    expect(await buf.due()).toBe(true);
    await buf.upload(answer(() => 0), 'mock');
    expect(sent).toHaveLength(1);
    expect((await buf.counts()).held).toBe(0);
  });

  it('per day: a later day accepted sends its points while the earlier day (closed range) stays held', async () => {
    const { buf, sent, answer } = mk();
    await buf.add([5, 12, 15, 40, 45].map(sample));
    const out = new Date(T0 + 30 * 60_000).toISOString();
    await buf.setHolds([hold(CHECK_IN, { until: out, reason: 'CORRECTION' })]);
    expect(await buf.counts()).toMatchObject({ waiting: 5, held: 2, heldForCorrection: 2 });
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent.map(times)).toEqual([[sample(5).t, sample(40).t, sample(45).t]]);
    expect(await buf.counts()).toMatchObject({ waiting: 2, held: 2, heldForCorrection: 2 });
  });

  it('bounded: at most MAX_HELD_DAYS days (the newest), and the holds survive a restart (kept with the buffer state)', async () => {
    const { buf, store } = mk();
    const days = Array.from({ length: MAX_HELD_DAYS + 5 }, (_, i) => hold(new Date(T0 - i * DAY_MS).toISOString(), { expiresAt: T0 + 10 * DAY_MS }));
    await buf.setHolds(days);
    const kept = (await store.getState()).holds!;
    expect(kept).toHaveLength(MAX_HELD_DAYS);
    expect(kept.at(-1)!.from).toBe(days[0]!.from);
    // a new buffer over the same store (app killed and started again) holds the same days
    const again = new GpsBuffer(store, { uuid: () => 'x', now: () => T0 });
    await again.add([sample(0)]);
    expect((await again.counts()).held).toBe(1);
  });

  it('a flush at the end of tracking ends once everything not held went (code review re-check P3); the held points go once the hold ends', async () => {
    const { buf, store, sent, answer } = mk();
    await buf.add([5, 12].map(sample));
    await buf.setHolds([hold()]);
    await buf.requestFlush();
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent).toHaveLength(1);
    expect((await store.getState()).flush).toBe(false);
    await buf.setHolds([]);
    expect(await buf.due()).toBe(true);
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent).toHaveLength(2);
  });
  it('a flush asked for with only held points waiting is not stored (nothing to send)', async () => {
    const { buf, store } = mk();
    await buf.add([12].map(sample));
    await buf.setHolds([hold()]);
    await buf.requestFlush();
    expect((await store.getState()).flush).toBeFalsy();
  });
});

describe('"accepted" only when the server stored points', () => {
  it('an answer that stored 0 of 5 is the last answer, not the last acceptance', async () => {
    const { buf, answer, tick, at } = mk();
    await buf.add([1, 2, 3, 4, 5].map(sample));
    await buf.upload(answer(() => 0), 'mock');
    let c = await buf.counts();
    expect(c.lastSentAt).not.toBeNull();
    expect(c.lastAcceptedAt).toBeNull();
    expect(c.lastResult).toMatchObject({ received: 5, stored: 0, inactiveReason: 'NOT_CHECKED_IN' });
    tick(UPLOAD_EVERY_MS);
    await buf.add([30].map(sample));
    await buf.upload(answer((b) => b.samples.length), 'mock');
    c = await buf.counts();
    expect(c.lastAcceptedAt).toBe(at());
    expect(c.lastResult).toMatchObject({ received: 1, stored: 1 });
  });
});

describe('TASK_ERROR (simulator round 4, first run)', () => {
  it('iOS CLError 0 (location unknown, a temporary state) has its own name — it was read as "no code"', () => {
    expect(taskErrorCode({ code: 0 })).toBe('LOCATION_UNKNOWN');
    expect(taskErrorCode({ code: 1 })).toBe('kCLErrorDenied');
    expect(taskErrorCode({ code: 'E_X' })).toBe('E_X');
    expect(taskErrorCode({})).toBe('TASK_ERROR');
    expect(taskErrorCode(null)).toBe('TASK_ERROR');
  });
});

/** Code review H1 re-check P3 (the reviewer's scratchpad/r5/run.ts part A, on the real buffer). */
describe('re-check P3: a held day never makes every new point an upload of its own', () => {
  async function uploadsIn60Minutes(withHeldDay: boolean) {
    const H = 3_600_000;
    const store = new MemorySampleStore();
    let now = T0 + 10 * H;
    let n = 0;
    let uploads = 0;
    const buf = new GpsBuffer(store, { uuid: () => `b${++n}`, now: () => now });
    const send = async (b: BatchWire): Promise<BatchAnswer> => {
      uploads++;
      return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null };
    };
    await buf.add([T0 + H, T0 + 2 * H].map((t) => ({ ...sample(0), t: new Date(t).toISOString() })));
    if (withHeldDay) await buf.setHolds([{ date: '2026-12-22', from: new Date(T0).toISOString(), until: new Date(T0 + 9 * H).toISOString(), reason: 'CORRECTION', expiresAt: T0 + 90 * DAY_MS }]);
    await buf.requestFlush(); // tracking ended
    await buf.upload(send, 'mock');
    uploads = 0;
    now = T0 + 24 * H;
    for (let i = 0; i < 60; i++) {
      now += 60_000;
      await buf.add([{ ...sample(0), t: new Date(now).toISOString() }]);
      if (await buf.due()) await buf.upload(send, 'mock');
    }
    return { uploads, flush: (await store.getState()).flush };
  }
  it('60 one-minute points in an hour: as many uploads with a held day as without (4: the first point, then every 15 minutes)', async () => {
    const without = await uploadsIn60Minutes(false);
    const held = await uploadsIn60Minutes(true);
    expect(without.uploads).toBe(4);
    expect(held.uploads).toBe(without.uploads);
    expect(held.flush).toBeFalsy();
  });
});
