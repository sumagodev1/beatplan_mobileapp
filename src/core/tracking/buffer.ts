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

export type StoredSample = BackgroundSample & { id: number; sentAt?: number | null };
export type InFlight = { batchId: string; ids: number[]; dropped: number };
/** Sent samples stay on the phone this long for the own day map (review M15), then they are pruned. */
export const KEEP_SENT_MS = 36 * 3_600_000;

export interface SampleStore {
  append(samples: readonly BackgroundSample[]): Promise<void>;
  /** Samples not sent yet (recorded before `before`, an ISO time, when given). */
  count(before?: string): Promise<number>;
  /** Oldest unsent first (recorded before `before`, an ISO time, when given). */
  oldest(limit: number, before?: string): Promise<StoredSample[]>;
  byIds(ids: readonly number[]): Promise<StoredSample[]>;
  /** Deletes samples (refused as invalid; never sent ones the server has). */
  remove(ids: readonly number[]): Promise<void>;
  /** The server has these: kept for the own map until `pruneSent`, never sent again. */
  markSent(ids: readonly number[], at: number): Promise<void>;
  /** Deletes sent samples sent before `before`. */
  pruneSent(before: number): Promise<number>;
  /** Drops the oldest `n` UNSENT samples not in `keep`; returns how many were dropped. */
  dropOldest(n: number, keep: readonly number[]): Promise<number>;
  /** Small key/value state (in-flight batch, dropped counter, last upload). */
  getState(): Promise<BufferState>;
  setState(s: BufferState): Promise<void>;
  /** The newest `limit` samples recorded since an ISO time (sent or not), oldest first (own map / timeline). */
  since(iso: string, limit: number): Promise<StoredSample[]>;
}
export type BufferState = {
  inFlight: InFlight | null;
  /** Dropped since the last accepted batch — reported to the server as meta.droppedOnDevice. */
  droppedPending: number;
  /** Every sample ever dropped on this phone for this session (cap, refused as invalid) — shown to the person. */
  droppedTotal: number;
  lastSentAt: number | null;
  lastResult: BatchAnswer | null;
  /** Why the last upload stopped (error code / HTTP status), null after a good one. */
  lastError: string | null;
  /** P10-S8: after a failed upload (offline, server down) the next try waits until then (no try on every point). */
  retryAt?: number | null;
  /** Failed uploads in a row (the pause doubles: 2, 4, 8, 15 minutes). */
  failures?: number;
  /**
   * Simulator round 3 T2: tracking ended (check-out, end of tracking hours, stop): everything waiting goes now, in
   * batches until none is left — also from the background and after a restart; cleared when the buffer is empty.
   */
  flush?: boolean;
  /**
   * Simulator round 4 H1: points recorded from `from` (the time of a check-in still waiting on the phone) are kept
   * until the server accepted that check-in — sent before it, the server counts them outside the working day and
   * stores none. `since` = when the hold began; after HOLD_MAX_MS the points go anyway (never wait for ever).
   */
  hold?: { from: string; since: number } | null;
  /** Simulator round 4 H1: when the server last STORED points (an answer with `stored` > 0) — "sent" means accepted. */
  lastAcceptedAt?: number | null;
};
export const EMPTY_STATE: BufferState = { inFlight: null, droppedPending: 0, droppedTotal: 0, lastSentAt: null, lastResult: null, lastError: null, retryAt: null, failures: 0 };
/** P10-S8: the first pause after a failed upload; doubles up to UPLOAD_EVERY_MS. */
export const RETRY_FIRST_MS = 2 * 60_000;
/** Simulator round 4 H1: the longest points wait for their check-in to be accepted (then the server decides). */
export const HOLD_MAX_MS = 48 * 3_600_000;
/** The ISO time before which points may go now (undefined = no hold, all may go). */
export function sendableBefore(st: Pick<BufferState, 'hold'>, now: number): string | undefined {
  const h = st.hold;
  return h && now - h.since < HOLD_MAX_MS ? h.from : undefined;
}
export const retryPauseMs = (failures: number) => Math.min(UPLOAD_EVERY_MS, RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1));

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
    accuracyM: s.acc != null && Number.isFinite(s.acc) && s.acc >= 0 ? Math.min(s.acc, 100_000) : 9999,
    ...(s.speed != null && s.speed >= 0 && s.speed <= 1000 ? { speedMps: s.speed } : {}),
    ...(s.heading != null && s.heading >= 0 && s.heading < 360 ? { headingDeg: s.heading } : {}),
    ...(s.battery != null && s.battery >= 0 && s.battery <= 100 ? { batteryPct: Math.round(s.battery) } : {}),
    ...(s.isMock ? { isMock: true } : {}),
  };
}

const valid = (s: BackgroundSample) => Number.isFinite(s.lat) && Number.isFinite(s.lng) && Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180 && !Number.isNaN(Date.parse(s.t));

/**
 * Review H3: the ONLY answers that say "this batch's content will never be accepted" (validation / too large). The
 * batch is split in halves to find the bad sample; a single refused sample is dropped and counted. Every other answer
 * (403 consent / module / subscription / device, 401, 409 in progress, 426 update, 429, 5xx, network) stops the
 * upload and keeps the batch for later with the SAME batchId.
 */
export const REFUSED_CONTENT = new Set([400, 413, 422]);
const statusOf = (e: unknown) => (e as { status?: number } | null)?.status;
const codeOf = (e: unknown) => {
  const c = (e as { code?: unknown } | null)?.code;
  if (typeof c === 'string') return c;
  const st = statusOf(e);
  return typeof st === 'number' ? `HTTP_${st}` : 'NETWORK_ERROR';
};

export type UploadResult = { sent: number; batches: number; dropped: number; stoppedBy: unknown };

export class GpsBuffer {
  private running: Promise<UploadResult> | null = null;
  private stateLock: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: SampleStore,
    private readonly deps: { uuid: () => string; now: () => number; cap?: number },
  ) {}

  /** Review M10: every read-modify-write of the state goes through one queue (add / upload never overwrite each other). */
  private withState<T>(fn: (st: BufferState) => Promise<{ next?: BufferState; out: T }>): Promise<T> {
    const run = this.stateLock.then(async () => {
      const { next, out } = await fn(await this.store.getState());
      if (next) await this.store.setState(next);
      return out;
    });
    this.stateLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Keeps valid samples; over the cap the oldest unsent (never the in-flight batch) are dropped and counted. */
  async add(samples: readonly BackgroundSample[]): Promise<number> {
    const ok = samples.filter(valid);
    const invalid = samples.length - ok.length;
    if (ok.length) await this.store.append(ok);
    const cap = this.deps.cap ?? BUFFER_CAP;
    await this.withState(async (st) => {
      const over = (await this.store.count()) - cap;
      const dropped = invalid + (over > 0 ? await this.store.dropOldest(over, st.inFlight?.ids ?? []) : 0);
      return dropped ? { next: { ...st, droppedPending: st.droppedPending + dropped, droppedTotal: st.droppedTotal + dropped }, out: null } : { out: null };
    });
    return ok.length;
  }

  /** Samples lost before they reached the buffer (e.g. the OS hand-over overflowed): counted like the cap. */
  async countDropped(n: number): Promise<void> {
    if (n <= 0) return;
    await this.withState(async (st) => ({ next: { ...st, droppedPending: st.droppedPending + n, droppedTotal: st.droppedTotal + n }, out: null }));
  }

  async counts(): Promise<{ waiting: number; held: number; lastSentAt: number | null; lastAcceptedAt: number | null; droppedPending: number; droppedTotal: number; lastResult: BatchAnswer | null; lastError: string | null }> {
    const [waiting, st] = await Promise.all([this.store.count(), this.store.getState()]);
    const before = sendableBefore(st, this.deps.now());
    const held = before === undefined || !waiting ? 0 : waiting - (await this.store.count(before));
    return { waiting, held, lastSentAt: st.lastSentAt, lastAcceptedAt: st.lastAcceptedAt ?? null, droppedPending: st.droppedPending, droppedTotal: st.droppedTotal, lastResult: st.lastResult, lastError: st.lastError };
  }

  /**
   * Simulator round 4 H1: keep points recorded from `from` (a check-in waiting to be accepted) on the phone; null ends
   * the hold (the check-in was accepted, or there is none). The hold's start is kept while `from` stays the same.
   */
  async setHold(from: string | null): Promise<void> {
    await this.withState(async (st) => {
      if ((st.hold?.from ?? null) === from) return { out: null };
      return { next: { ...st, hold: from ? { from, since: this.deps.now() } : null }, out: null };
    });
  }

  /**
   * Should an upload run now? PHASE10 §2.2: at 200 waiting points or 15 minutes after the last upload (the first point
   * of a day goes at once) — except during the pause after a failed upload (P10-S8).
   * Simulator round 3 T2: also when the oldest waiting point is 15 minutes old (the OS handed over a held batch just
   * after an upload: those points do not wait another round), and when tracking ended (`flush`).
   */
  async due(): Promise<boolean> {
    const st = await this.store.getState();
    const now = this.deps.now();
    const before = sendableBefore(st, now);
    const waiting = await this.store.count(before);
    if (!waiting) return false;
    if (typeof st.retryAt === 'number' && now < st.retryAt) return false;
    if (st.flush || waiting >= UPLOAD_AT || st.lastSentAt === null || now - st.lastSentAt >= UPLOAD_EVERY_MS) return true;
    const oldest = Date.parse((await this.store.oldest(1, before))[0]?.t ?? '');
    return Number.isFinite(oldest) && now - oldest >= UPLOAD_EVERY_MS;
  }

  /** Simulator round 3 T2: tracking ended — send everything waiting at the next chance (see `flush`). */
  async requestFlush(): Promise<void> {
    if (!(await this.store.count())) return;
    await this.withState(async (st) => ({ next: { ...st, flush: true }, out: null }));
  }

  /** Back online (or the person tapped Send now): the pause after a failed upload ends. */
  async clearPause(): Promise<void> {
    await this.withState(async (st) => ({ next: { ...st, retryAt: null, failures: 0 }, out: null }));
  }

  /**
   * Sends every waiting sample in batches. `send` returns the server answer or throws. Review M10: one upload at a
   * time — a second call while one runs gets the same promise (no sample is sent under two batch ids).
   */
  upload(send: (b: BatchWire) => Promise<BatchAnswer>, provider: BackgroundSample['provider'], maxBatches = 40): Promise<UploadResult> {
    this.running ??= this.uploadOnce(send, provider, maxBatches).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async uploadOnce(send: (b: BatchWire) => Promise<BatchAnswer>, provider: BackgroundSample['provider'], maxBatches: number): Promise<UploadResult> {
    let sent = 0;
    let batches = 0;
    let dropped = 0;
    for (let i = 0; i < maxBatches; i++) {
      const flight = await this.withState(async (st) => {
        if (st.inFlight) return { out: st.inFlight };
        const next = await this.store.oldest(BATCH_MAX, sendableBefore(st, this.deps.now()));
        if (!next.length) return { out: null };
        const f: InFlight = { batchId: this.deps.uuid(), ids: next.map((s) => s.id), dropped: st.droppedPending };
        return { next: { ...st, inFlight: f, droppedPending: 0 }, out: f };
      });
      if (!flight) {
        // Nothing left: a flush asked for at the end of tracking is done (points kept for a check-in still go later).
        const left = await this.store.count();
        await this.withState(async (st) => (st.flush && !left ? { next: { ...st, flush: false }, out: null } : { out: null }));
        break;
      }
      const rows = await this.store.byIds(flight.ids);
      const body: BatchWire = {
        batchId: flight.batchId,
        deviceTime: new Date(this.deps.now()).toISOString(),
        samples: rows.map(wireSample),
        meta: { provider, ...(flight.dropped ? { droppedOnDevice: flight.dropped } : {}) },
      };
      try {
        const answer = rows.length ? await send(body) : null;
        const at = this.deps.now();
        await this.store.markSent(flight.ids, at);
        await this.withState(async (st) => ({
          next: { ...st, inFlight: null, lastSentAt: at, lastError: null, retryAt: null, failures: 0, ...(answer ? { lastResult: answer } : {}), ...(answer && answer.stored > 0 ? { lastAcceptedAt: at } : {}) },
          out: null,
        }));
        sent += rows.length;
        batches += 1;
      } catch (e) {
        const status = statusOf(e);
        if (typeof status === 'number' && REFUSED_CONTENT.has(status)) {
          if (flight.ids.length > 1) {
            // Split: the first half goes again under a NEW batch id (the server keeps its answer for the old one);
            // the second half is back in the queue. The count reported as dropped stays with the first half.
            const half = flight.ids.slice(0, Math.ceil(flight.ids.length / 2));
            await this.withState(async (st) => ({ next: { ...st, inFlight: { batchId: this.deps.uuid(), ids: half, dropped: flight.dropped } }, out: null }));
          } else {
            // One sample the server will never take: dropped, counted, reported with the next batch.
            await this.store.remove(flight.ids);
            dropped += flight.ids.length;
            await this.withState(async (st) => ({
              next: { ...st, inFlight: null, droppedPending: st.droppedPending + flight.dropped + flight.ids.length, droppedTotal: st.droppedTotal + flight.ids.length, lastError: codeOf(e) },
              out: null,
            }));
          }
          continue;
        }
        // Kept with the SAME batch id; the next try waits (P10-S8: no try on every point while offline).
        await this.withState(async (st) => {
          const failures = (st.failures ?? 0) + 1;
          return { next: { ...st, lastError: codeOf(e), failures, retryAt: this.deps.now() + retryPauseMs(failures) }, out: null };
        });
        return { sent, batches, dropped, stoppedBy: e };
      }
    }
    await this.store.pruneSent(this.deps.now() - KEEP_SENT_MS).catch(() => 0);
    return { sent, batches, dropped, stoppedBy: null };
  }
}

/** In-memory store (Jest, and the fallback when the DB is not open). */
export class MemorySampleStore implements SampleStore {
  rows: StoredSample[] = [];
  private seq = 0;
  private state: BufferState = { ...EMPTY_STATE };
  private unsent(before?: string) {
    const lim = before === undefined ? null : Date.parse(before);
    return this.rows.filter((r) => r.sentAt == null && (lim === null || Date.parse(r.t) < lim));
  }
  async append(samples: readonly BackgroundSample[]) {
    for (const s of samples) this.rows.push({ ...s, id: ++this.seq, sentAt: null });
  }
  async count(before?: string) {
    return this.unsent(before).length;
  }
  async oldest(limit: number, before?: string) {
    return this.unsent(before).slice(0, limit);
  }
  async byIds(ids: readonly number[]) {
    const set = new Set(ids);
    return this.rows.filter((r) => set.has(r.id));
  }
  async remove(ids: readonly number[]) {
    const set = new Set(ids);
    this.rows = this.rows.filter((r) => !set.has(r.id));
  }
  async markSent(ids: readonly number[], at: number) {
    const set = new Set(ids);
    this.rows = this.rows.map((r) => (set.has(r.id) ? { ...r, sentAt: at } : r));
  }
  async pruneSent(before: number) {
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => r.sentAt == null || r.sentAt >= before);
    return n - this.rows.length;
  }
  async dropOldest(n: number, keep: readonly number[]) {
    const k = new Set(keep);
    let dropped = 0;
    this.rows = this.rows.filter((r) => {
      if (dropped < n && r.sentAt == null && !k.has(r.id)) {
        dropped++;
        return false;
      }
      return true;
    });
    return dropped;
  }
  async getState() {
    return { ...EMPTY_STATE, ...this.state };
  }
  async setState(s: BufferState) {
    this.state = s;
  }
  async since(iso: string, limit: number) {
    return this.rows.filter((r) => r.t >= iso).slice(-limit);
  }
}
