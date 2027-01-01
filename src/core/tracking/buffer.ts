/**
 * PHASE10 §2.2 / §11.4 — the GPS buffer: background samples kept in the encrypted DB (`gps_samples`) and uploaded as
 * idempotent batches (`POST /mobile/tracking/batches { batchId, deviceTime, samples ≤ 500, meta }`).
 *
 * - Capped at 20 000 samples; the oldest are dropped first and the count is reported once as `meta.droppedOnDevice`.
 * - A batch is formed once (its id and sample ids saved as "in flight") and re-sent with the SAME batchId until the
 *   server answers; samples are deleted only after the answer (the server dedups by batchId), never before.
 * - The phone pre-filters nothing about work hours: the server is the judge (M.2 #22).
 */
import { isAlreadySaved } from '../api/types';
import type { BackgroundSample } from '../native/types';

export const BUFFER_CAP = 20_000;
export const BATCH_MAX = 500;
/** Upload when this many samples wait (besides the 15-minute timer, reconnect and app foreground). */
export const UPLOAD_AT = 200;
export const UPLOAD_EVERY_MS = 15 * 60_000;

export type StoredSample = BackgroundSample & { id: number; sentAt?: number | null };
/** `renewed`: this id replaced one the server refused for other content (round 10) — one try, then on. */
export type InFlight = { batchId: string; ids: number[]; dropped: number; renewed?: boolean };
/** Sent samples stay on the phone this long for the own day map (review M15), then they are pruned. */
export const KEEP_SENT_MS = 36 * 3_600_000;

/**
 * Code review H1 #6: a stretch of recorded times whose points are not sent now (`until` null: open-ended).
 * Phase 11 (gaps of 47f1fda, 2): `afterId` — only points stored after that one (an off-duty time starts with the
 * newest point at the check-out, so a clock set back just before it never takes working points with it).
 * Review of 7eb7d14 (3): `untilId` — and only points stored up to that one (the next check-in's newest point), so a
 * clock that was ahead at that check-in never takes the new day's points with it. A point is in the range only when
 * its time AND its place in the store both say so: in doubt it is kept and the server decides.
 * `keep` — an off-duty range with an end that is only a guess (a time on another clock, an op of an older build): its
 * points are not sent while it lasts, and never deleted; when it ends they go up and the server keeps what is in its day.
 */
export type SampleRange = { from: string; until: string | null; afterId?: number | null; untilId?: number | null; keep?: boolean };
export const inRange = (t: string, r: SampleRange) => t >= r.from && (r.until === null || t < r.until);
/** A stored point in a range: its time, its id after `afterId` and up to `untilId` when the range has them. */
export const sampleInRange = (s: { t: string; id: number }, r: SampleRange) =>
  inRange(s.t, r) && (r.afterId == null || s.id > r.afterId) && (r.untilId == null || s.id <= r.untilId);

export interface SampleStore {
  append(samples: readonly BackgroundSample[]): Promise<void>;
  /** Samples not sent yet (outside the `held` ranges, when given). */
  count(held?: readonly SampleRange[]): Promise<number>;
  /** Oldest unsent first (outside the `held` ranges, when given). */
  oldest(limit: number, held?: readonly SampleRange[]): Promise<StoredSample[]>;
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
  /** Phase 11: deletes the UNSENT samples in any of the ranges (one statement); returns how many. */
  /** Round 10: never the ids in `keep` (the batch under way). */
  removeInRanges(ranges: readonly SampleRange[], keep?: readonly number[]): Promise<number>;
  /** Phase 11: the id of the newest stored sample (sent or not), null when there is none. */
  newestId(): Promise<number | null>;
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
  /** Builds before code review H1 #6 (one hold from the oldest waiting check-in): read as no hold, replaced by `holds`. */
  hold?: { from: string; since: number } | null;
  /**
   * Code review H1 #6: the days whose points stay on the phone — sent before the server has the day's check-in, they
   * are counted outside the working day and stored nowhere. One range per day (its check-in to its check-out), held
   * while the check-in waits on the phone, or was refused in a way a correction fixes and that correction is possible or
   * pending; each ends by itself at `expiresAt` (the server's retention after the check-in: older points are dropped
   * there anyway). Kept with the buffer state: survives an app kill.
   */
  holds?: HeldDay[] | null;
  /** Simulator round 4 H1: when the server last STORED points (an answer with `stored` > 0) — "sent" means accepted. */
  lastAcceptedAt?: number | null;
  /**
   * Simulator round 8 T1: times the person was not at work by this phone — after a check-out still on the phone (until
   * the next check-in, if any). Points in them are deleted and never sent (also by the background task, from the state).
   */
  offDuty?: SampleRange[] | null;
  /**
   * Android report 1 K8: the server's `uploadEveryMinutes` (Live: 1) as ms — kept in the state so the background task
   * follows it too. Absent: UPLOAD_EVERY_MS.
   */
  uploadEveryMs?: number | null;
  /**
   * P11-M142 / M145: the server took this phone for another person's; nobody asks again before then, neither the app
   * nor the background. Kept with the points, so the wait outlasts a restart of the process.
   */
  otherPersonUntil?: number | null;
};
/** K8: the server's upload interval in ms, bounded to 1 … 15 minutes; null when it names none. */
export function uploadEveryMsOf(minutes: unknown): number | null {
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? Math.min(UPLOAD_EVERY_MS, Math.max(60_000, Math.round(minutes * 60_000))) : null;
}
/**
 * Does a wait of at most 15 minutes still hold? One that ends further away than that was stored before the phone's clock
 * was set back: it is over (one question too early, never a longer wait).
 */
export const waitHolds = (until: number | null | undefined, now: number): until is number => typeof until === 'number' && now < until && until - now <= UPLOAD_EVERY_MS;
export const EMPTY_STATE: BufferState = { inFlight: null, droppedPending: 0, droppedTotal: 0, lastSentAt: null, lastResult: null, lastError: null, retryAt: null, failures: 0 };
/** P10-S8: the first pause after a failed upload; doubles up to UPLOAD_EVERY_MS. */
export const RETRY_FIRST_MS = 2 * 60_000;
/** Code review H1 #6: why a day's points are held — its check-in waits on the phone, or a correction is possible / pending. */
export type HeldDay = SampleRange & { date: string; reason: 'CHECK_IN' | 'CORRECTION'; expiresAt: number };
/** The server's retention of raw points when its config does not say (gps.rawRetentionDays, default 90). */
export const DEFAULT_RETENTION_DAYS = 90;
/** At most this many days are held (the newest); points of older days go (the buffer cap bounds the points too). */
export const MAX_HELD_DAYS = 62;
/** The holds in force at `now` (expired ones end by themselves). */
export function activeHolds(st: Pick<BufferState, 'holds'>, now: number): HeldDay[] {
  return (st.holds ?? []).filter((h) => h.expiresAt > now);
}
/** Round 8 T1: what an upload leaves out — the held days and the off-duty times. */
function notToSend(st: Pick<BufferState, 'holds' | 'offDuty'>, now: number): SampleRange[] {
  return [...activeHolds(st, now), ...(st.offDuty ?? [])];
}
export const retryPauseMs = (failures: number) => Math.min(UPLOAD_EVERY_MS, RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1));

export type BatchWire = {
  batchId: string;
  deviceTime: string;
  samples: { recordedAt: string; lat: number; lng: number; accuracyM: number; speedMps?: number; headingDeg?: number; batteryPct?: number; isMock?: boolean }[];
  meta?: { droppedOnDevice?: number; provider?: BackgroundSample['provider'] };
  /** "Do not send my route to Google", still waiting on this phone (tracking/routeSharing.ts). */
  routeSharingNo?: { textVersion?: string; answeredAt?: string };
  /** P11-C82: the person these points belong to; only to a server with FOR_USER_ID. */
  forUserId?: string;
};
/** `dayOff`: the server judged by a date that is no tracking day (P11-B182), whatever the reason it names. */
export type BatchAnswer = { received: number; stored: number; active: boolean; inactiveReason: string | null; dayOff?: boolean };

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

/** Round 10: 409 CONFLICT, not retryable and not ALREADY_SAVED — the batch id was already used for other content. */
const isOtherContent = (e: unknown) => {
  const x = e as { code?: unknown; retryable?: unknown } | null;
  return !!x && statusOf(e) === 409 && x.code === 'CONFLICT' && x.retryable !== true && !isAlreadySaved(e);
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

  /**
   * `held` = waiting points kept on the phone (all held days); `heldForCorrection` = those of days waiting for a
   * correction (the rest wait for a check-in still on the phone) — the tracking card says which.
   */
  async counts(): Promise<{ waiting: number; held: number; heldForCorrection: number; lastSentAt: number | null; lastAcceptedAt: number | null; droppedPending: number; droppedTotal: number; lastResult: BatchAnswer | null; lastError: string | null }> {
    const [waiting, st] = await Promise.all([this.store.count(), this.store.getState()]);
    const holds = activeHolds(st, this.deps.now());
    const held = !holds.length || !waiting ? 0 : waiting - (await this.store.count(holds));
    const forCorrection = holds.filter((h) => h.reason === 'CORRECTION');
    const heldForCorrection = !forCorrection.length || !held ? 0 : waiting - (await this.store.count(forCorrection));
    return { waiting, held, heldForCorrection, lastSentAt: st.lastSentAt, lastAcceptedAt: st.lastAcceptedAt ?? null, droppedPending: st.droppedPending, droppedTotal: st.droppedTotal, lastResult: st.lastResult, lastError: st.lastError };
  }

  /**
   * Code review H1 #6: the days whose points stay on the phone now (empty: none). Bounded to the newest MAX_HELD_DAYS;
   * stored only when it changed.
   */
  async setHolds(days: readonly HeldDay[]): Promise<void> {
    const next = [...days].sort((a, b) => (a.from < b.from ? 1 : -1)).slice(0, MAX_HELD_DAYS).reverse();
    await this.withState(async (st) => {
      if (JSON.stringify(st.holds ?? []) === JSON.stringify(next) && !st.hold) return { out: null };
      return { next: { ...st, hold: null, holds: next }, out: null };
    });
  }

  /**
   * Simulator round 8 T1: the off-duty times now (after a check-out still on the phone). Points recorded in them, not
   * sent yet, are deleted now; the ranges are kept with the state so no upload (foreground or background) sends one.
   * Review of 7eb7d14 (3, 4): only a range whose both ends are sure is deleted; one with `keep` is only held.
   */
  async setOffDuty(ranges: readonly SampleRange[]): Promise<number> {
    const next = [...ranges].sort((a, b) => (a.from < b.from ? -1 : 1));
    const sure = next.filter((r) => !r.keep);
    return this.withState(async (st) => {
      // Phase 11 (gaps of 47f1fda, 3): one DELETE in the store, no points loaded
      // Round 10: the batch under way is left unchanged (its answer may have been lost; the same batchId with fewer
      // samples is 409 for other content). The server drops its points outside the work window by itself.
      const removed = sure.length ? await this.store.removeInRanges(sure, st.inFlight?.ids ?? []) : 0;
      const same = JSON.stringify(st.offDuty ?? []) === JSON.stringify(next);
      return same ? { out: removed } : { next: { ...st, offDuty: next }, out: removed };
    });
  }



  /** Phase 11: the newest stored point's id (kept with a check-out: later points are the ones after it). */
  async newestId(): Promise<number | null> {
    return this.store.newestId();
  }

  /**
   * Should an upload run now? PHASE10 §2.2: at 200 waiting points or the server's interval (default 15 minutes; K8) after the last upload (the first point
   * of a day goes at once) — except during the pause after a failed upload (P10-S8).
   * Simulator round 3 T2: also when the oldest waiting point is 15 minutes old (the OS handed over a held batch just
   * after an upload: those points do not wait another round), and when tracking ended (`flush`).
   */
  async due(): Promise<boolean> {
    const st = await this.store.getState();
    const now = this.deps.now();
    const held = notToSend(st, now);
    const waiting = await this.store.count(held);
    if (!waiting) return false;
    if (waitHolds(st.retryAt, now)) return false;
    // Android report 1 K8: the server's interval (Live mode: every minute), else 15 minutes
    const every = st.uploadEveryMs ?? UPLOAD_EVERY_MS;
    if (st.flush || waiting >= UPLOAD_AT || st.lastSentAt === null || st.lastSentAt > now || now - st.lastSentAt >= every) return true;
    const oldest = Date.parse((await this.store.oldest(1, held))[0]?.t ?? '');
    return Number.isFinite(oldest) && now - oldest >= every;
  }

  /** The days held now (code review H1 #6). */
  async holds(): Promise<HeldDay[]> {
    return activeHolds(await this.store.getState(), this.deps.now());
  }

  /** Simulator round 3 T2: tracking ended — send everything waiting at the next chance (see `flush`). Held points do not count. */
  async requestFlush(): Promise<void> {
    if (!(await this.store.count(activeHolds(await this.store.getState(), this.deps.now())))) return;
    await this.withState(async (st) => ({ next: { ...st, flush: true }, out: null }));
  }

  /** K8: follow the server's upload interval (null: the default 15 minutes). */
  async setUploadEvery(minutes: unknown): Promise<void> {
    const ms = uploadEveryMsOf(minutes);
    await this.withState(async (st) => ((st.uploadEveryMs ?? null) === ms ? { out: null } : { next: { ...st, uploadEveryMs: ms }, out: null }));
  }

  /** P11-M142: until when nobody asks again after PERSON_MISMATCH (null: no wait, or it is over). */
  async otherPersonUntil(): Promise<number | null> {
    const until = (await this.store.getState()).otherPersonUntil;
    return waitHolds(until, this.deps.now()) ? until : null;
  }
  async otherPerson(): Promise<boolean> {
    return (await this.otherPersonUntil()) !== null;
  }
  async pauseForOtherPerson(): Promise<void> {
    await this.withState(async (st) => ({ next: { ...st, otherPersonUntil: this.deps.now() + UPLOAD_EVERY_MS }, out: null }));
  }
  /** The server took the person again, the person asked, or the session ended: the wait is over. */
  async askPersonAgain(): Promise<void> {
    await this.withState(async (st) => (st.otherPersonUntil ? { next: { ...st, otherPersonUntil: null }, out: null } : { out: null }));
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

  /** Settles when no upload runs (either way). */
  async whenIdle(): Promise<void> {
    await this.running?.then(() => undefined, () => undefined);
  }

  private async uploadOnce(send: (b: BatchWire) => Promise<BatchAnswer>, provider: BackgroundSample['provider'], maxBatches: number): Promise<UploadResult> {
    let sent = 0;
    let batches = 0;
    let dropped = 0;
    for (let i = 0; i < maxBatches; i++) {
      let flight = await this.withState<InFlight | null>(async (st) => {
        if (st.inFlight) return { out: st.inFlight };
        const next = await this.store.oldest(BATCH_MAX, notToSend(st, this.deps.now()));
        if (!next.length) return { out: null };
        const f: InFlight = { batchId: this.deps.uuid(), ids: next.map((s) => s.id), dropped: st.droppedPending };
        return { next: { ...st, inFlight: f, droppedPending: 0 }, out: f };
      });
      if (!flight) {
        // Nothing left to send: a flush asked for at the end of tracking is done. Code review re-check P3: held points
        // (they go later, when their day is on the server) do not keep it on — else every new point went on its own.
        await this.withState(async (st) => (st.flush && !(await this.store.count(notToSend(st, this.deps.now()))) ? { next: { ...st, flush: false }, out: null } : { out: null }));
        break;
      }
      let rows = await this.store.byIds(flight.ids);
      if (rows.length !== flight.ids.length) {
        // Round 10: its points changed on the phone since it was formed — other content goes under a new id.
        const ids = rows.map((r) => r.id);
        flight = { ...flight, batchId: this.deps.uuid(), ids, renewed: false };
        const f = flight;
        await this.withState(async (st) => ({ next: { ...st, inFlight: f }, out: null }));
        rows = await this.store.byIds(ids);
      }
      const body: BatchWire = {
        batchId: flight.batchId,
        deviceTime: new Date(this.deps.now()).toISOString(),
        samples: rows.map(wireSample),
        meta: { provider, ...(flight.dropped ? { droppedOnDevice: flight.dropped } : {}) },
      };
      try {
        // backend b2e4d64: a batch the server already saved under this batch id counts as sent (it never refuses it)
        const answer = rows.length ? await send(body).catch((e: unknown) => (isAlreadySaved(e) ? null : Promise.reject(e))) : null;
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
        if (isOtherContent(e)) {
          // Round 10: this batch id was used for other content (a key the server keeps for 24 h). It must never hold
          // up the newer points: a new id, one try at once; refused again — released, so the next upload forms it
          // under a new id again (nothing is lost, nothing waits for the old key).
          if (!flight.renewed) {
            const f: InFlight = { ...flight, batchId: this.deps.uuid(), renewed: true };
            await this.withState(async (st) => ({ next: { ...st, inFlight: f }, out: null }));
            continue;
          }
          await this.withState(async (st) => {
            const failures = (st.failures ?? 0) + 1;
            return { next: { ...st, inFlight: null, droppedPending: st.droppedPending + flight!.dropped, lastError: codeOf(e), failures, retryAt: this.deps.now() + retryPauseMs(failures) }, out: null };
          });
          return { sent, batches, dropped, stoppedBy: e };
        }
        // Kept with the SAME batch id; the next try waits (P10-S8: no try on every point while offline).
        await this.withState(async (st) => {
          // P11-C82: somebody else is signed in at the server. Nothing is wrong with the points or the connection: no
          // pause, so they go as soon as their own person is there.
          if (codeOf(e) === 'PERSON_MISMATCH') return { next: { ...st, lastError: codeOf(e) }, out: null };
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
  private unsent(held?: readonly SampleRange[]) {
    return this.rows.filter((r) => r.sentAt == null && !(held ?? []).some((h) => sampleInRange(r, h)));
  }
  async append(samples: readonly BackgroundSample[]) {
    for (const s of samples) this.rows.push({ ...s, id: ++this.seq, sentAt: null });
  }
  async count(held?: readonly SampleRange[]) {
    return this.unsent(held).length;
  }
  async oldest(limit: number, held?: readonly SampleRange[]) {
    return this.unsent(held).slice(0, limit);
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
  async removeInRanges(ranges: readonly SampleRange[], keep: readonly number[] = []) {
    const n = this.rows.length;
    const k = new Set(keep);
    this.rows = this.rows.filter((r) => k.has(r.id) || !(r.sentAt == null && ranges.some((x) => sampleInRange(r, x))));
    return n - this.rows.length;
  }
  async newestId() {
    return this.seq || null;
  }
}
