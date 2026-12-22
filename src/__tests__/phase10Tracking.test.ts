/**
 * PHASE10 §2.2 / §11.4 — GPS buffer (cap + dropped count, idempotent batches re-sent with the same id, never deleted
 * before the answer), the tracker decision (consent, open day, field-work step, days / hours, modes), the background
 * config and the mock server's batch endpoint.
 */
import { createMockFieldwork } from '../core/api/mockFieldwork';
import type { TrackingConfig } from '../core/fieldwork/contract';
import type { BackgroundSample } from '../core/native/types';
import { BATCH_MAX, GpsBuffer, MemorySampleStore, UPLOAD_AT, UPLOAD_EVERY_MS, wireSample, type BatchWire } from '../core/tracking/buffer';
import { backgroundConfigFor, nextWindowEdge, trackingDecision } from '../core/tracking/tracker';

const sample = (i: number, over: Partial<BackgroundSample> = {}): BackgroundSample => ({
  t: new Date(Date.parse('2026-12-22T04:00:00Z') + i * 1000).toISOString(), lat: 19.99 + i * 1e-5, lng: 73.78, acc: 12, speed: 1, heading: 90, isMock: false, battery: 80, provider: 'mock', ...over,
});
let ids = 0;
const mk = (cap?: number) => {
  const store = new MemorySampleStore();
  let now = Date.parse('2026-12-22T05:00:00Z');
  const buf = new GpsBuffer(store, { uuid: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`, now: () => now, cap });
  return { store, buf, tick: (ms: number) => (now += ms) };
};
const ok = (b: BatchWire) => Promise.resolve({ received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null });

describe('GPS buffer', () => {
  it('keeps valid samples only; over the cap drops the oldest and reports the count once', async () => {
    const { store, buf } = mk(5);
    expect(await buf.add([sample(1), sample(2, { lat: 200 }), sample(3, { t: 'nope' })])).toBe(1);
    await buf.add([2, 3, 4, 5, 6, 7].map((i) => sample(i)));
    expect(await store.count()).toBe(5);
    expect((await buf.counts()).droppedPending).toBe(2);
    expect((await store.oldest(1))[0]!.t).toBe(sample(3).t);
    const sent: BatchWire[] = [];
    await buf.upload(async (b) => (sent.push(b), ok(b)), 'mock');
    expect(sent[0]!.meta).toEqual({ provider: 'mock', droppedOnDevice: 2 });
    expect((await buf.counts()).droppedPending).toBe(0);
  });

  it('splits into ≤ 500 samples per batch, deletes only after the answer', async () => {
    const { store, buf } = mk();
    await buf.add(Array.from({ length: 1200 }, (_, i) => sample(i)));
    const sizes: number[] = [];
    const r = await buf.upload(async (b) => (sizes.push(b.samples.length), ok(b)), 'expo');
    expect(sizes).toEqual([BATCH_MAX, BATCH_MAX, 200]);
    expect(r).toMatchObject({ sent: 1200, batches: 3, stoppedBy: null });
    expect(await store.count()).toBe(0);
    expect((await buf.counts()).lastResult).toMatchObject({ stored: 200 });
  });

  it('a network failure keeps the batch; the retry sends the SAME batchId and samples (server dedups)', async () => {
    const { store, buf } = mk();
    await buf.add([1, 2, 3].map((i) => sample(i)));
    const seen: string[] = [];
    const r1 = await buf.upload(async (b) => {
      seen.push(b.batchId);
      throw Object.assign(new Error('offline'), { code: 'NETWORK_ERROR' });
    }, 'mock');
    expect(r1.sent).toBe(0);
    expect(await store.count()).toBe(3);
    await buf.add([sample(4)]); // new samples wait for the next batch
    const batches: BatchWire[] = [];
    await buf.upload(async (b) => (batches.push(b), ok(b)), 'mock');
    expect(batches[0]!.batchId).toBe(seen[0]);
    expect(batches[0]!.samples).toHaveLength(3);
    expect(batches[1]!.samples).toHaveLength(1);
    expect(await store.count()).toBe(0);
  });

  it('a 4xx refusal (malformed) drops that batch and continues; 5xx / 429 stop and keep it', async () => {
    const { store, buf } = mk();
    await buf.add([1, 2].map((i) => sample(i)));
    await buf.upload(async () => {
      throw Object.assign(new Error('busy'), { status: 503 });
    }, 'mock');
    expect(await store.count()).toBe(2);
    await buf.upload(async () => {
      throw Object.assign(new Error('bad'), { status: 400 });
    }, 'mock');
    expect(await store.count()).toBe(0);
  });

  it('due: at 200 samples, after 15 minutes, or never sent', async () => {
    const { buf, tick } = mk();
    expect(await buf.due()).toBe(false);
    await buf.add([sample(1)]);
    expect(await buf.due()).toBe(true); // never sent
    await buf.upload(ok, 'mock');
    await buf.add([sample(2)]);
    expect(await buf.due()).toBe(false);
    tick(UPLOAD_EVERY_MS);
    expect(await buf.due()).toBe(true);
    await buf.upload(ok, 'mock');
    await buf.add(Array.from({ length: UPLOAD_AT }, (_, i) => sample(10 + i)));
    expect(await buf.due()).toBe(true);
  });

  it('wire rows: unknown accuracy → 9999, out-of-range optional values omitted, mock flagged', () => {
    expect(wireSample(sample(1, { acc: null, speed: -1, heading: 400, battery: 130, isMock: true }))).toEqual({ recordedAt: sample(1).t, lat: sample(1).lat, lng: 73.78, accuracyM: 9999, isMock: true });
    expect(wireSample(sample(1))).toMatchObject({ accuracyM: 12, speedMps: 1, headingDeg: 90, batteryPct: 80 });
  });
});

const CONFIG: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 10, liveSeconds: 30, accuracyThresholdM: 100, trackingDays: 'MON_SAT', trackingStart: '09:00', trackingEnd: '19:00',
  workWindowOnly: true, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const OPEN = { checkInAt: '2026-12-22T03:30:00Z', checkOutAt: null, fieldWorkStartedAt: null };
// Tue 22 Dec 2026, 10:30 in Asia/Kolkata.
const at = (iso = '2026-12-22T05:00:00Z') => ({ startFieldWorkStep: false, now: new Date(iso), timeZone: 'Asia/Kolkata' });

describe('tracker decision', () => {
  it.each([
    ['runs on an open day inside hours', CONFIG, OPEN, at(), { run: true, mode: 'PERIODIC' }],
    ['no config', null, OPEN, at(), { run: false, reason: 'NO_CONFIG' }],
    ['CHECKIN_ONLY is not background', { ...CONFIG, mode: 'CHECKIN_ONLY' }, OPEN, at(), { run: false, reason: 'MODE_DISABLED' }],
    ['consent missing', { ...CONFIG, consent: { ...CONFIG.consent, accepted: false } }, OPEN, at(), { run: false, reason: 'CONSENT_REQUIRED' }],
    ['not checked in', CONFIG, null, at(), { run: false, reason: 'NOT_CHECKED_IN' }],
    ['checked out', CONFIG, { ...OPEN, checkOutAt: '2026-12-22T04:00:00Z' }, at(), { run: false, reason: 'CHECKED_OUT' }],
    ['field-work step waits for the start', CONFIG, OPEN, { ...at(), startFieldWorkStep: true }, { run: false, reason: 'FIELD_WORK_NOT_STARTED' }],
    ['field-work started', CONFIG, { ...OPEN, fieldWorkStartedAt: '2026-12-22T04:00:00Z' }, { ...at(), startFieldWorkStep: true }, { run: true, mode: 'PERIODIC' }],
    ['before hours (08:00 IST)', CONFIG, OPEN, at('2026-12-22T02:30:00Z'), { run: false, reason: 'OUTSIDE_HOURS' }],
    ['Sunday on MON_SAT', CONFIG, OPEN, at('2026-12-27T05:00:00Z'), { run: false, reason: 'NOT_TRACKING_DAY' }],
    ['WORK_DAYS: the server decides the calendar', { ...CONFIG, trackingDays: 'WORK_DAYS' }, OPEN, at('2026-12-27T05:00:00Z'), { run: true, mode: 'PERIODIC' }],
    ['hours ignored when not workWindowOnly', { ...CONFIG, workWindowOnly: false }, OPEN, at('2026-12-22T02:30:00Z'), { run: true, mode: 'PERIODIC' }],
    ['LIVE mode', { ...CONFIG, mode: 'LIVE' }, OPEN, at(), { run: true, mode: 'LIVE' }],
  ] as const)('%s', (_n, config, day, opts, want) => {
    expect(trackingDecision(config as TrackingConfig | null, day, opts)).toEqual(want);
  });

  it('background config: periodic minutes / live seconds; next window edge', () => {
    expect(backgroundConfigFor(CONFIG, 'PERIODIC', { title: 'T', body: 'B' })).toEqual({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, notificationTitle: 'T', notificationBody: 'B' });
    expect(backgroundConfigFor(CONFIG, 'LIVE', { title: 'T', body: 'B' }).intervalSec).toBe(30);
    // 10:30 IST → next edge 19:00 IST = 8 h 30 min later.
    expect(nextWindowEdge(CONFIG, new Date('2026-12-22T05:00:00Z'), 'Asia/Kolkata')).toBe(Date.parse('2026-12-22T13:30:00Z'));
    expect(nextWindowEdge({ ...CONFIG, trackingStart: null }, new Date(), 'Asia/Kolkata')).toBeNull();
  });
});

describe('mock server batches', () => {
  it('idempotent by batchId; malformed refused', async () => {
    const mem = new Map<string, string>();
    const kv = { getItem: async (k: string) => mem.get(k) ?? null, setItem: async (k: string, v: string) => void mem.set(k, v), removeItem: async (k: string) => void mem.delete(k) };
    const m = createMockFieldwork({
      kv: kv as never, now: () => Date.now(), today: () => '2026-12-22', user: async () => ({ id: 'u-1', name: 'D', permissions: [] }),
      modules: async () => ['gps_tracking'], disclosureVersion: async () => 'v1', acceptPhase4Disclosure: async () => undefined, gpsPolicy: () => ({ mode: 'PERIODIC' }),
    });
    const body = { batchId: '00000000-0000-4000-8000-000000000001', deviceTime: new Date().toISOString(), samples: [wireSample(sample(1))] };
    expect((await m.trackingBatch(body)).stored).toBe(1);
    expect((await m.trackingBatch(body)).stored).toBe(0);
    await expect(m.trackingBatch({ ...body, batchId: 'x' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
