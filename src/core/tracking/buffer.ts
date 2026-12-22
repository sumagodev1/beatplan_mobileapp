/**
 * PHASE10 §2.2 / §11.4 — the GPS buffer: background samples kept in the encrypted DB (`gps_samples`) and uploaded as
 * idempotent batches (`POST /mobile/tracking/batches { batchId, deviceTime, samples ≤ 500, meta }`).
 *
 * - Capped at 20 000 samples; the oldest are dropped first and the count is reported once as `meta.droppedOnDevice`.
 * - A batch is formed once (its id and sample ids saved as "in flight") and re-sent with the SAME batchId until the
 *   server answers; samples are deleted only after the answer (the server dedups by batchId), never before.
 * - The phone pre-filters nothing about work hours: the server is the judge (M.2 #22).
 */
import type { BackgroundSample } from '../native/types';

export const BUFFER_CAP = 20_000;
export const BATCH_MAX = 500;
/** Upload when this many samples wait (besides the 15-minute timer, reconnect and app foreground). */
export const UPLOAD_AT = 200;
export const UPLOAD_EVERY_MS = 15 * 60_000;

export type StoredSample = BackgroundSample & { id: number };
export type InFlight = { batchId: string; ids: number[]; dropped: number };

export interface SampleStore {
  append(samples: readonly BackgroundSample[]): Promise<void>;
  count(): Promise<number>;
  /** Oldest first. */
  oldest(limit: number): Promise<StoredSample[]>;
  byIds(ids: readonly number[]): Promise<StoredSample[]>;
  remove(ids: readonly number[]): Promise<void>;
  /** Drops the oldest `n` samples not in `keep`; returns how many were dropped. */
  dropOldest(n: number, keep: readonly number[]): Promise<number>;
  /** Small key/value state (in-flight batch, dropped counter, last upload). */
  getState(): Promise<BufferState>;
  setState(s: BufferState): Promise<void>;
  /** Samples recorded since an ISO time, oldest first (own map / timeline). */
  since(iso: string, limit: number): Promise<StoredSample[]>;
}
export type BufferState = { inFlight: InFlight | null; droppedPending: number; lastSentAt: number | null; lastResult: BatchAnswer | null };
export const EMPTY_STATE: BufferState = { inFlight: null, droppedPending: 0, lastSentAt: null, lastResult: null };

export type BatchWire = {
  batchId: string;
  deviceTime: string;
  samples: { recordedAt: string; lat: number; lng: number; accuracyM: number; speedMps?: number; headingDeg?: number; batteryPct?: number; isMock?: boolean }[];
  meta?: { droppedOnDevice?: number; provider?: BackgroundSample['provider'] };
};
export type BatchAnswer = { received: number; stored: number; active: boolean; inactiveReason: string | null };

/** One stored sample → its wire row (accuracy unknown → 9 999 m: the server's accuracy filter decides). */
export function wireSample(s: BackgroundSample): BatchWire['samples'][number] {
  return {
    recordedAt: s.t,
    lat: s.lat,
    lng: s.lng,
    accuracyM: s.acc != null && Number.isFinite(s.acc) && s.acc >= 0 ? s.acc : 9999,
    ...(s.speed != null && s.speed >= 0 ? { speedMps: s.speed } : {}),
    ...(s.heading != null && s.heading >= 0 && s.heading < 360 ? { headingDeg: s.heading } : {}),
    ...(s.battery != null && s.battery >= 0 && s.battery <= 100 ? { batteryPct: Math.round(s.battery) } : {}),
    ...(s.isMock ? { isMock: true } : {}),
  };
}

const valid = (s: BackgroundSample) => Number.isFinite(s.lat) && Number.isFinite(s.lng) && Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180 && !Number.isNaN(Date.parse(s.t));

export class GpsBuffer {
  constructor(
    private readonly store: SampleStore,
    private readonly deps: { uuid: () => string; now: () => number; cap?: number },
  ) {}

  /** Keeps valid samples; over the cap the oldest (never the in-flight batch) are dropped and counted. */
  async add(samples: readonly BackgroundSample[]): Promise<number> {
    const ok = samples.filter(valid);
    if (!ok.length) return 0;
    await this.store.append(ok);
    const cap = this.deps.cap ?? BUFFER_CAP;
    const over = (await this.store.count()) - cap;
    if (over > 0) {
      const st = await this.store.getState();
      const dropped = await this.store.dropOldest(over, st.inFlight?.ids ?? []);
      await this.store.setState({ ...st, droppedPending: st.droppedPending + dropped });
    }
    return ok.length;
  }

  async counts(): Promise<{ waiting: number; lastSentAt: number | null; droppedPending: number; lastResult: BatchAnswer | null }> {
    const [waiting, st] = await Promise.all([this.store.count(), this.store.getState()]);
    return { waiting, lastSentAt: st.lastSentAt, droppedPending: st.droppedPending, lastResult: st.lastResult };
  }

  /** Should an upload run now (count threshold or timer)? */
  async due(): Promise<boolean> {
    const { waiting, lastSentAt } = await this.counts();
    if (!waiting) return false;
    return waiting >= UPLOAD_AT || lastSentAt === null || this.deps.now() - lastSentAt >= UPLOAD_EVERY_MS;
  }

  /**
   * Sends every waiting sample in batches. `send` returns the server answer or throws (network / 5xx → stop, retry
   * later with the same batch; a 4xx refusal of a malformed batch drops it so the buffer never wedges).
   */
  async upload(send: (b: BatchWire) => Promise<BatchAnswer>, provider: BackgroundSample['provider'], maxBatches = 40): Promise<{ sent: number; batches: number; stoppedBy: unknown }> {
    let sent = 0;
    let batches = 0;
    for (let i = 0; i < maxBatches; i++) {
      let st = await this.store.getState();
      if (!st.inFlight) {
        const next = await this.store.oldest(BATCH_MAX);
        if (!next.length) break;
        st = { ...st, inFlight: { batchId: this.deps.uuid(), ids: next.map((s) => s.id), dropped: st.droppedPending }, droppedPending: 0 };
        await this.store.setState(st);
      }
      const flight = st.inFlight!;
      const rows = await this.store.byIds(flight.ids);
      const body: BatchWire = {
        batchId: flight.batchId,
        deviceTime: new Date(this.deps.now()).toISOString(),
        samples: rows.map(wireSample),
        meta: { provider, ...(flight.dropped ? { droppedOnDevice: flight.dropped } : {}) },
      };
      try {
        const answer = rows.length ? await send(body) : null;
        await this.store.remove(flight.ids);
        await this.store.setState({ ...(await this.store.getState()), inFlight: null, lastSentAt: this.deps.now(), ...(answer ? { lastResult: answer } : {}) });
        sent += rows.length;
        batches += 1;
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (typeof status === 'number' && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) {
          // The server will never take this batch (malformed): drop it, keep going.
          await this.store.remove(flight.ids);
          await this.store.setState({ ...(await this.store.getState()), inFlight: null });
          continue;
        }
        return { sent, batches, stoppedBy: e };
      }
    }
    return { sent, batches, stoppedBy: null };
  }
}

/** In-memory store (Jest, and the fallback when the DB is not open). */
export class MemorySampleStore implements SampleStore {
  rows: StoredSample[] = [];
  private seq = 0;
  private state: BufferState = { ...EMPTY_STATE };
  async append(samples: readonly BackgroundSample[]) {
    for (const s of samples) this.rows.push({ ...s, id: ++this.seq });
  }
  async count() {
    return this.rows.length;
  }
  async oldest(limit: number) {
    return this.rows.slice(0, limit);
  }
  async byIds(ids: readonly number[]) {
    const set = new Set(ids);
    return this.rows.filter((r) => set.has(r.id));
  }
  async remove(ids: readonly number[]) {
    const set = new Set(ids);
    this.rows = this.rows.filter((r) => !set.has(r.id));
  }
  async dropOldest(n: number, keep: readonly number[]) {
    const k = new Set(keep);
    let dropped = 0;
    this.rows = this.rows.filter((r) => {
      if (dropped < n && !k.has(r.id)) {
        dropped++;
        return false;
      }
      return true;
    });
    return dropped;
  }
  async getState() {
    return this.state;
  }
  async setState(s: BufferState) {
    this.state = s;
  }
  async since(iso: string, limit: number) {
    return this.rows.filter((r) => r.t >= iso).slice(0, limit);
  }
}
