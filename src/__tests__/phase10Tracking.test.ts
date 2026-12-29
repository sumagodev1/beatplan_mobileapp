/**
 * PHASE10 §2.2 / §11.4 — GPS buffer (cap + dropped count, idempotent batches re-sent with the same id, never deleted
 * before the answer), the tracker decision (consent, open day, field-work step, days / hours, modes), the background
 * config and the mock server's batch endpoint.
 */
import { createMockFieldwork } from '../core/api/mockFieldwork';
import type { TrackingConfig } from '../core/fieldwork/contract';
import type { BackgroundSample } from '../core/native/types';
import { BATCH_MAX, GpsBuffer, MemorySampleStore, UPLOAD_AT, UPLOAD_EVERY_MS, uploadEveryMsOf, wireSample, type BatchWire } from '../core/tracking/buffer';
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
    // 2 invalid samples + 2 over the cap: none is lost silently (review H3 / M10).
    expect((await buf.counts()).droppedPending).toBe(4);
    expect((await store.oldest(1))[0]!.t).toBe(sample(3).t);
    const sent: BatchWire[] = [];
    await buf.upload(async (b) => (sent.push(b), ok(b)), 'mock');
    expect(sent[0]!.meta).toEqual({ provider: 'mock', droppedOnDevice: 4 });
    expect((await buf.counts()).droppedPending).toBe(0);
    expect((await buf.counts()).droppedTotal).toBe(4);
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

  it.each([401, 403, 408, 409, 426, 429, 500, 503])('review H3: HTTP %i stops the upload and keeps the whole batch (same batchId next time)', async (status) => {
    const { store, buf } = mk();
    await buf.add(Array.from({ length: 700 }, (_, i) => sample(i)));
    const ids: string[] = [];
    const r = await buf.upload(async (b) => {
      ids.push(b.batchId);
      throw Object.assign(new Error('refused'), { status, code: status === 403 ? 'CONSENT_REQUIRED' : undefined });
    }, 'mock');
    expect(r).toMatchObject({ sent: 0, dropped: 0 });
    expect(ids).toHaveLength(1);
    expect(await store.count()).toBe(700);
    const c = await buf.counts();
    expect(c).toMatchObject({ droppedPending: 0, droppedTotal: 0, lastError: status === 403 ? 'CONSENT_REQUIRED' : `HTTP_${status}` });
    const again: string[] = [];
    await buf.upload(async (b) => (again.push(b.batchId), ok(b)), 'mock');
    expect(again[0]).toBe(ids[0]);
    expect(await store.count()).toBe(0);
    expect((await buf.counts()).lastError).toBeNull();
  });

  it.each([400, 413, 422])('review H3: HTTP %i splits the batch to find the bad sample; only it is dropped, counted and reported', async (status) => {
    const { store, buf } = mk();
    await buf.add(Array.from({ length: 9 }, (_, i) => sample(i)));
    const badT = sample(6).t;
    const accepted: string[] = [];
    const batchIds = new Set<string>();
    const bodies: BatchWire[] = [];
    const r = await buf.upload(async (b) => {
      bodies.push(b);
      expect(batchIds.has(b.batchId)).toBe(false); // a refused id is never re-used for other content
      batchIds.add(b.batchId);
      if (b.samples.some((x) => x.recordedAt === badT)) throw Object.assign(new Error('bad'), { status });
      accepted.push(...b.samples.map((x) => x.recordedAt));
      return ok(b);
    }, 'mock');
    expect(r.dropped).toBe(1);
    expect(accepted.sort()).toEqual(Array.from({ length: 9 }, (_, i) => sample(i).t).filter((t) => t !== badT).sort());
    expect(await store.count()).toBe(0);
    expect((await buf.counts()).droppedTotal).toBe(1);
    // The next batch after the drop reports it (once).
    const drop = bodies.findIndex((b) => b.samples.length === 1 && b.samples[0]!.recordedAt === badT);
    const reported = bodies.slice(drop + 1).filter((b) => b.meta?.droppedOnDevice);
    expect(reported.map((b) => b.meta!.droppedOnDevice)).toEqual([1]);
    expect((await buf.counts()).droppedPending).toBe(0);
  });

  it('review M10: two uploads at once share one run — no sample under two batch ids', async () => {
    const { buf } = mk();
    await buf.add(Array.from({ length: 600 }, (_, i) => sample(i)));
    const seen = new Map<string, string>();
    let calls = 0;
    const send = async (b: BatchWire) => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      for (const x of b.samples) {
        expect(seen.get(x.recordedAt) ?? b.batchId).toBe(b.batchId);
        seen.set(x.recordedAt, b.batchId);
      }
      return ok(b);
    };
    const [a, b2] = await Promise.all([buf.upload(send, 'mock'), buf.upload(send, 'mock')]);
    expect(a).toBe(b2);
    expect(calls).toBe(2);
    expect(seen.size).toBe(600);
  });

  it('review M10: samples dropped by the cap while a batch is in flight stay counted (the upload does not overwrite the count)', async () => {
    const { buf } = mk(3);
    await buf.add([1, 2, 3].map((i) => sample(i)));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const up = buf.upload(async (b) => {
      await gate;
      return ok(b);
    }, 'mock');
    await new Promise((r) => setTimeout(r, 0));
    await buf.add([4, 5].map((i) => sample(i)));
    expect((await buf.counts()).droppedPending).toBe(2); // the in-flight batch is never dropped; the newest go
    release();
    await up;
    expect(await buf.counts()).toMatchObject({ droppedPending: 2, droppedTotal: 2 });
    await buf.add([sample(6)]);
    const next: BatchWire[] = [];
    await buf.upload(async (b) => (next.push(b), ok(b)), 'mock');
    expect(next[0]!.meta).toEqual({ provider: 'mock', droppedOnDevice: 2 });
  });

  it('review M15: sent samples stay for the own map (not re-sent), and are pruned after 36 h', async () => {
    const { store, buf, tick } = mk();
    await buf.add([1, 2, 3].map((i) => sample(i)));
    await buf.upload(ok, 'mock');
    expect(await store.count()).toBe(0);
    expect(await store.since('2026-12-22T00:00:00Z', 100)).toHaveLength(3);
    let sends = 0;
    await buf.upload(async (b) => (sends++, ok(b)), 'mock');
    expect(sends).toBe(0);
    tick(37 * 3_600_000);
    await buf.add([sample(4)]);
    await buf.upload(ok, 'mock');
    expect((await store.since('2026-12-22T00:00:00Z', 100)).map((s) => s.t)).toEqual([sample(4).t]);
  });

  it('due: at 200 samples, after 15 minutes, or never sent', async () => {
    const { buf, tick } = mk();
    expect(await buf.due()).toBe(false);
    await buf.add([sample(1)]);
    expect(await buf.due()).toBe(true); // never sent
    await buf.upload(ok, 'mock');
    tick(60_000);
    await buf.add([sample(3660)]); // a fresh point (05:01, now) (simulator round 3 T2: a point waiting 15 minutes is due by its age)
    expect(await buf.due()).toBe(false);
    tick(UPLOAD_EVERY_MS);
    expect(await buf.due()).toBe(true);
    await buf.upload(ok, 'mock');
    await buf.add(Array.from({ length: UPLOAD_AT }, (_, i) => sample(10 + i)));
    expect(await buf.due()).toBe(true);
  });

  it('Android report 1 K8: Live mode follows the server\'s uploadEveryMinutes (1): a minute after the last upload is due', async () => {
    const { buf, tick } = mk();
    await buf.setUploadEvery(1);
    await buf.add([sample(1)]);
    await buf.upload(ok, 'mock');
    tick(30_000);
    await buf.add([sample(3630)]); // a fresh point
    expect(await buf.due()).toBe(false);
    tick(30_000);
    expect(await buf.due()).toBe(true); // 1 minute, not 15
    await buf.upload(ok, 'mock');
    // the value is kept in the buffer's state, where the background task reads it as well
    const again = new GpsBuffer((buf as unknown as { store: MemorySampleStore }).store, { uuid: () => 'x', now: () => Date.parse('2026-12-22T05:01:00Z') + 60_000 });
    await buf.add([sample(3700)]);
    expect(await again.due()).toBe(true);
    // bounded 1 … 15 minutes; nothing named → 15
    expect(uploadEveryMsOf(0.1)).toBe(60_000);
    expect(uploadEveryMsOf(60)).toBe(UPLOAD_EVERY_MS);
    expect(uploadEveryMsOf(null)).toBeNull();
    await buf.setUploadEvery(null);
    tick(2 * 60_000);
    await buf.upload(ok, 'mock');
    tick(60_000);
    await buf.add([sample(3900)]);
    expect(await buf.due()).toBe(false);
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
    expect(backgroundConfigFor(CONFIG, 'PERIODIC', { title: 'T', body: 'B' })).toEqual({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: 'T', notificationBody: 'B' });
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
