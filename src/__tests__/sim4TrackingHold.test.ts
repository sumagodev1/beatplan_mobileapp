/**
 * Simulator round 4 H1.4 — the phone said "sent" while the server stored 0 of 5 points (sent before the check-in was
 * accepted: the server counts them `dropped.outsideWorkWindow`). Points recorded from a check-in still on the phone
 * wait for it (with a limit, HOLD_MAX_MS); "accepted" is said only of an answer that stored points; the TASK_ERROR the
 * tracker once held was iOS's CLError 0 (location unknown) read as "no code".
 */
import type { BackgroundSample } from '../core/native/types';
import { GpsBuffer, HOLD_MAX_MS, MemorySampleStore, sendableBefore, UPLOAD_EVERY_MS, type BatchAnswer, type BatchWire } from '../core/tracking/buffer';
import { taskErrorCode } from '../core/tracking/samples';

const T0 = Date.parse('2026-12-22T04:00:00Z');
const sample = (min: number): BackgroundSample => ({ t: new Date(T0 + min * 60_000).toISOString(), lat: 19.99, lng: 73.78 + min / 1e4, acc: 10, speed: null, heading: null, isMock: false, battery: 80, provider: 'mock' });
const CHECK_IN = new Date(T0 + 10 * 60_000).toISOString();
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
    await buf.setHold(CHECK_IN);
    expect(await buf.counts()).toMatchObject({ waiting: 5, held: 3 });
    expect(await buf.due()).toBe(true); // the two before the check-in
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent.map(times)).toEqual([[sample(5).t, sample(8).t]]);
    expect(await store.count()).toBe(3);
    // nothing else is due while the rest waits, even long after
    expect(await buf.due()).toBe(false);
    // the check-in is accepted: the hold ends, the 3 points go
    await buf.setHold(null);
    expect(await buf.due()).toBe(true);
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent.map(times)[1]).toEqual([sample(12).t, sample(15).t, sample(20).t]);
    expect(await buf.counts()).toMatchObject({ waiting: 0, held: 0 });
  });

  it('the hold never lasts for ever: after HOLD_MAX_MS the points go (the server decides)', async () => {
    const { buf, sent, answer, tick } = mk();
    await buf.add([12, 15].map(sample));
    await buf.setHold(CHECK_IN);
    expect(await buf.due()).toBe(false);
    tick(HOLD_MAX_MS - 1);
    expect(await buf.due()).toBe(false);
    tick(1);
    expect(sendableBefore({ hold: { from: CHECK_IN, since: 0 } }, HOLD_MAX_MS - 1)).toBe(CHECK_IN);
    expect(sendableBefore({ hold: { from: CHECK_IN, since: 0 } }, HOLD_MAX_MS)).toBeUndefined();
    expect(await buf.due()).toBe(true);
    await buf.upload(answer(() => 0), 'mock');
    expect(sent).toHaveLength(1);
    // the same hold again does not restart its clock
    await buf.setHold(CHECK_IN);
    expect((await buf.counts()).held).toBe(0);
  });

  it('a flush at the end of tracking stays asked for while points are held (they go once the hold ends)', async () => {
    const { buf, store, sent, answer } = mk();
    await buf.add([5, 12].map(sample));
    await buf.setHold(CHECK_IN);
    await buf.requestFlush();
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect(sent).toHaveLength(1);
    expect((await store.getState()).flush).toBe(true);
    await buf.setHold(null);
    expect(await buf.due()).toBe(true);
    await buf.upload(answer((b) => b.samples.length), 'mock');
    expect((await store.getState()).flush).toBe(false);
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
