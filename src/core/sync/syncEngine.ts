import { backoffDelayMs } from './backoff';
import { DATASET_MODULE, ENTITY_MODULE, isModuleEnabled, type ModuleSet } from '../modules';
import { DEPENDENCY_REFUSED, handedOverSeen, isAcceptedStatus, isHeldOp, MODULE_NOT_ENABLED, permanentRefusal, PHASE9_PULL_DATASETS, SUBSCRIPTION_EXPIRED } from './types';
import type {
  PullChange,
  CursorStore,
  LocalApplier,
  NewOperation,
  OutboxOperation,
  OutboxStore,
  PullDataset,
  PushResult,
  SyncCounts,
  SyncReport,
  SyncTransport,
} from './types';

export type SyncEngineDeps = {
  store: OutboxStore;
  transport: SyncTransport;
  applier: LocalApplier;
  cursors: CursorStore;
  uuid: () => string;
  now?: () => number;
  jitter?: () => number;
  batchSize?: number;
  datasets?: PullDataset[];
  /** Called when the server says this binary must be updated / is under maintenance. */
  onBlocked?: (code: string) => void;
  /**
   * Enabled modules from the current bootstrap (PHASE3_CONTRACT §4); null/undefined = unknown. Datasets of a
   * disabled module are not pulled, and ops waiting for a module are re-queued once it is enabled again.
   */
  modules?: () => ModuleSet;
  /**
   * Organization subscription active (bootstrap `tenant.subscriptionActive`; missing = true, older server).
   * Ops held by SUBSCRIPTION_EXPIRED are released only while this is true.
   */
  subscriptionActive?: () => boolean;
  /**
   * A pull answered 403 MODULE_NOT_ENABLED, or a push op came back BLOCKED_BY_POLICY / MODULE_NOT_ENABLED:
   * the app hides the module and tells the user (no session end).
   */
  onModuleDisabled?: (moduleKey: string) => void;
  /**
   * Simulator re-test (1): a FAILED op no resend or fix on the phone can turn into an acceptance; ops depending on it
   * are marked DEPENDENCY_REFUSED instead of waiting silently. Default: permanent FORBIDDEN reasons only (refusals with
   * their own way out — duplicate sheet, evidence to add — keep their dependents waiting).
   */
  isFinalRefusal?: (op: OutboxOperation) => boolean;
  /**
   * Simulator round 4 H1: a CREATE the server refused because it cannot use its id (DUPLICATE without a reason — e.g.
   * a check-in an older build sent with the id of the server's row of the day) is given a NEW id before the next push,
   * once: every unsent op of that record moves to the new id (their order and dependencies kept), the CREATE goes
   * again, and `onRekey` moves the phone's own rows in the SAME transaction. Its error code stays (details
   * `{ rekeyed, from }`), so a second DUPLICATE is marked `repeated` and nothing is tried again.
   */
  rekeyOnDuplicate?: (op: OutboxOperation) => boolean;
  onRekey?: (entity: string, fromId: string, toId: string) => Promise<void>;
  /**
   * Simulator round 3 T3: after "Keep server copy", the later waiting changes of the record that make no sense against
   * the server's copy as it is now (a break end without its break). Returns their operation ids, oldest first; they are
   * closed quietly (resolution OBSOLETE) and reported to `onObsolete` so the phone can say so.
   */
  obsoleteAfterServerWin?: (server: Record<string, unknown>, followers: readonly OutboxOperation[]) => readonly string[];
  onObsolete?: (ops: readonly OutboxOperation[]) => void;
  /**
   * The server said SUBSCRIPTION_EXPIRED (push result or pull 403) before the bootstrap knew: the app marks the
   * subscription inactive until the next bootstrap refresh says otherwise (no session end).
   */
  onSubscriptionInactive?: () => void;
  /**
   * PHASE4: may the current bootstrap read this dataset (its any-of gate)? Unknown permission set → true (the server
   * enforces). A dataset that is not allowed any more is emptied (rows with unsynced work stay) and its cursor reset,
   * so data the user may no longer see does not stay readable offline (least privilege).
   */
  datasetAllowed?: (dataset: PullDataset) => boolean;
  /**
   * PHASE4: is this 403 FORBIDDEN about the app itself (route-level `portal.mobile.access`) rather than one dataset?
   * Then the run stops (the app ends the session; unsynced work stays) instead of emptying a dataset.
   */
  isSessionForbidden?: (details: Record<string, unknown> | undefined) => boolean;
  /**
   * PHASE5: the server answered `resetRequired` (the user's scope_version changed — e.g. moved in the hierarchy tree,
   * role or scope changed). The dataset is re-pulled from scratch here; the app also refreshes the bootstrap so the
   * position and scope it shows follow the server.
   */
  onResetRequired?: (dataset: PullDataset) => void;
  /**
   * Runs `fn` as ONE local database transaction (all or nothing). Used for multi-step outbox changes that must never be
   * seen half-done (duplicate resolution: close, repoint, re-key, local rows). Missing → `fn` runs as is (tests).
   * `fn` must not open a transaction of its own.
   */
  transaction?: <T>(fn: () => Promise<T>) => Promise<T>;
  /**
   * PHASE9 §10.2: datasets an older server may not know yet (Phase 9 `tasks`, `expenses`, `leave`). A pull of one of
   * them answered 400 VALIDATION_FAILED whose issues name the `dataset` parameter (review M8: any other validation
   * error, e.g. a bad cursor, fails the run as usual) is skipped for this run (listed in skippedDatasets) instead of
   * failing the whole sync. Default: the Phase 9 datasets.
   */
  optionalDatasets?: readonly PullDataset[];
  /**
   * Code review H1 #1: another op this one must not overtake although it does not depend on it — e.g. a visit check-in
   * made on this phone waits for the day's check-in that is still on the phone (its `dependsOn` is the visit's own
   * CREATE). The op waits while that op is unsent and may still be accepted (queued, sending, on hold, in conflict, or
   * refused in a way a resend / re-key may fix); once it is accepted, refused for good or removed, this op goes and the
   * server decides. Returns the operationId waited for, or null.
   */
  alsoWaitsFor?: (op: OutboxOperation, all: readonly OutboxOperation[]) => string | null;
  /**
   * Code review H1 #1: a FAILED op whose refusal may still be lifted by itself (ATTENDANCE_REQUIRED: the day gets its
   * check-in later) holds the later ops of its record: they are not sent (they would only be refused — e.g. a completion
   * INVALID_TRANSITION) but marked DEPENDENCY_REFUSED on it, and go again with it when it is queued again.
   */
  holdsFollowers?: (op: OutboxOperation) => boolean;
};

/**
 * Code review H1 #1: error detail keys kept when an op is refused again (an automatic resend is made once per cause:
 * `retriedFor` names the cause it was made for).
 */
const STICKY_DETAILS = ['retriedFor'] as const;
function withSticky(op: OutboxOperation, details: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  const prev = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  const keep = Object.fromEntries(STICKY_DETAILS.filter((k) => prev[k] !== undefined).map((k) => [k, prev[k]]));
  if (!Object.keys(keep).length) return details ?? null;
  return { ...(details ?? {}), ...keep };
}

/** Every dataset the phone pulls, in order (masters / terminology first: other records refer to them). */
export const DEFAULT_DATASETS: readonly PullDataset[] = ['masters', 'terminology', 'customers', 'visits', 'attendance', 'beats', 'plans', ...PHASE9_PULL_DATASETS];
/**
 * "This server does not have the dataset": 400 VALIDATION_FAILED with an issue on the `dataset` query parameter
 * (details = the issue list, or `{ issues }`). Review M8: nothing else is read as an older server.
 */
export function isUnknownDataset(code: string, details: unknown): boolean {
  if (code !== 'VALIDATION_FAILED') return false;
  const list = Array.isArray(details) ? details : (details as { issues?: unknown } | null | undefined)?.issues;
  if (!Array.isArray(list)) return false;
  return list.some((i) => {
    const path = (i as { path?: unknown } | null)?.path;
    return path === 'dataset' || path === 'query.dataset' || (Array.isArray(path) && path[path.length - 1] === 'dataset');
  });
}

/** PHASE7_CONTRACT §4: the server suspects a duplicate customer (error details carry { candidates }). */
export const DUPLICATE_SUSPECTED = 'DUPLICATE_SUSPECTED';

/**
 * Review M2: an op's `dependsOn` names an op that is not in the outbox (e.g. a re-key interrupted by an older build).
 * It is never treated as satisfied: the op stops as an issue; "Retry" then sends it without the missing dependency.
 */
export const DEPENDENCY_MISSING = 'DEPENDENCY_MISSING';

/** Refusals that a re-send cannot fix by itself (the user must act): never re-queued automatically. */
const NEEDS_USER = new Set([DUPLICATE_SUSPECTED, 'EVIDENCE_REQUIRED']);

/** Error codes of a push result / pull failure while a module / the subscription is off (see HELD_CODES). */
export { MODULE_NOT_ENABLED, SUBSCRIPTION_EXPIRED };

/** Thrown by transports when the whole request failed (network down, 5xx, timeout). */
export class TransportError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = true,
    /** Server error details (e.g. FORBIDDEN { permission }). */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}

/** The server's waiting time of a temporary fault (details.retryAfterSeconds), seconds; null without one. */
/** The longest wait before an op is tried again after a busy answer (Retry-After and its spread together). */
const MAX_RETRY_WAIT_MS = 15 * 60_000;

function retryAfterOf(details: unknown): number | null {
  const v = details && typeof details === 'object' ? (details as { retryAfterSeconds?: unknown }).retryAfterSeconds : null;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, 15 * 60) : null;
}

/** Statuses of an earlier op of the same record that make later ops of that record wait. */
const WAITS_FOR = new Set<string>(['QUEUED', 'SYNCING', 'BLOCKED_BY_POLICY', 'CONFLICT']);
/** Security audit 3 V1: entities whose conflict answer leaves the record out exactly when the caller may not read it now. */
const NOT_READABLE_WITHOUT_RECORD = new Set<string>(['customer', 'visit', 'attendance']);

const BLOCKING_CODES = new Set(['FORCE_UPDATE_REQUIRED', 'MAINTENANCE_BLOCKED', 'DEVICE_REVOKED', 'UNAUTHENTICATED']);

/**
 * Outbox-based sync engine.
 * Guarantees:
 *  - Every local mutation is persisted in the outbox BEFORE any network call (no data loss on kill).
 *  - Each op has a client UUID; server is idempotent on it, so retries after crash never duplicate.
 *  - Ops push in seq order; an op whose dependency is not yet SYNCED waits.
 *  - Failed / conflicting ops stay visible; nothing is silently discarded.
 *  - Only one sync runs at a time (single flight).
 */
const noop = () => undefined;
/** Review H7: SYNCED ops younger than this are kept (history), older ones pruned beyond the newest 500. */
export const SYNCED_KEEP_MS = 7 * 86_400_000;

/** Does `value` contain the id `id` anywhere (any depth, any key)? Local ids are UUIDs, so a match is a reference. */
export function refersTo(value: unknown, id: string): boolean {
  if (value === id) return true;
  if (Array.isArray(value)) return value.some((v) => refersTo(v, id));
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).some((v) => refersTo(v, id));
  return false;
}
/** `value` with every occurrence of `fromId` replaced by `toId` (any depth). */
export function replaceRefs(value: unknown, fromId: string, toId: string): unknown {
  if (value === fromId) return toId;
  if (Array.isArray(value)) return value.map((v) => replaceRefs(v, fromId, toId));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, replaceRefs(v, fromId, toId)]));
  return value;
}

const pausedReport = (): SyncReport => ({ pushed: 0, accepted: 0, conflicts: 0, failed: 0, retrying: 0, pulled: 0, blocked: 0, skipped: 'PAUSED' });

export class SyncEngine {
  /** The run syncNow callers join: executing, or scheduled behind an exclusive section. */
  private running: Promise<SyncReport> | null = null;
  /** The run actually executing (push / pull in progress). */
  private activeRun: Promise<SyncReport> | null = null;
  /** Tail of the exclusive sections (see exclusive()); null when none is pending or running. */
  private held: Promise<void> | null = null;
  private paused = false;
  private readonly now: () => number;
  private readonly batchSize: number;
  private listeners = new Set<() => void>();

  constructor(private readonly deps: SyncEngineDeps) {
    this.now = deps.now ?? Date.now;
    this.batchSize = deps.batchSize ?? 50;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  async recoverAfterRestart(): Promise<number> {
    const n = await this.deps.store.resetInFlight();
    const fixed = await this.atomically(() => this.releaseCircles());
    if (n || fixed) this.emit();
    return n;
  }

  /**
   * Code review 3 A: builds before the fix answered "Keep mine" by queueing the re-sent change at the END of the queue
   * and pointing a later edit at it, so with two or more later edits the record's ops waited for each other in a
   * circle (all QUEUED, nothing sent, no message). Found at start: such a record's ops get back the order the person
   * made them in — a re-sent change takes the queue place of the change it re-sends (found through the SUPERSEDED copy
   * kept in history: same record, action and payload) — and the waits between ops of the same record go (the queue
   * order keeps them in order). Payloads, times and every other record are not touched. Returns the records fixed.
   */
  private async releaseCircles(): Promise<number> {
    const all = await this.deps.store.listAll();
    const open = all.filter((o) => o.status !== 'SYNCED');
    const byId = new Map(open.map((o) => [o.operationId, o]));
    const broken = new Set<string>();
    for (const o of open) {
      const dep = o.dependsOn ? byId.get(o.dependsOn) : undefined;
      if (dep && dep.entityId === o.entityId && dep.seq > o.seq) broken.add(o.entityId);
    }
    if (!broken.size) return 0;
    const superseded = all.filter((o) => o.status === 'SYNCED' && o.resolution === 'SUPERSEDED').sort((a, b) => b.seq - a.seq);
    const same = (a: OutboxOperation, b: OutboxOperation) =>
      a.entityId === b.entityId && (a.action ?? null) === (b.action ?? null) && JSON.stringify(a.payload) === JSON.stringify(b.payload);
    const used = new Set<string>();
    // The queue place the person's change had: the place of the change it re-sends (through any number of re-sends).
    const placeOf = (o: OutboxOperation): number => {
      const s = superseded.find((x) => x.seq < o.seq && !used.has(x.operationId) && same(x, o));
      if (!s) return o.seq;
      used.add(s.operationId);
      return placeOf(s);
    };
    const places = new Map<string, number>();
    const t = this.now();
    for (const entityId of broken) {
      const ops = open.filter((o) => o.entityId === entityId).sort((a, b) => b.seq - a.seq); // newest re-send claims first
      const keyed = ops.map((o) => ({ o, key: placeOf(o) })).sort((a, b) => a.key - b.key || a.o.seq - b.o.seq);
      const seqs = ops.map((o) => o.seq).sort((a, b) => a - b);
      keyed.forEach(({ o }, i) => {
        if (o.seq !== seqs[i]) places.set(o.operationId, seqs[i]!);
      });
      for (const o of ops) {
        const dep = o.dependsOn ? byId.get(o.dependsOn) : undefined;
        if (dep && dep.entityId === entityId) await this.deps.store.update(o.operationId, { dependsOn: null, updatedAt: t });
      }
    }
    if (places.size && this.deps.store.reorder) await this.deps.store.reorder(places);
    return broken.size;
  }

  /** Record a local mutation. Call inside the same flow that writes the local row. */
  async enqueue(input: NewOperation): Promise<OutboxOperation> {
    const t = this.now();
    const op: OutboxOperation = {
      operationId: this.deps.uuid(),
      seq: await this.deps.store.nextSeq(),
      entity: input.entity,
      entityId: input.entityId,
      op: input.op,
      action: input.action ?? null,
      payload: input.payload,
      baseVersion: input.baseVersion,
      dependsOn: input.dependsOn ?? null,
      status: 'QUEUED',
      attempts: 0,
      nextAttemptAt: 0,
      clientTime: input.clientTime ?? new Date(t).toISOString(),
      createdAt: t,
      updatedAt: t,
      resolution: null,
      localChange: input.localChange ?? null,
    };
    await this.deps.store.insert(op);
    this.emit();
    return op;
  }

  isRunning() {
    return this.running !== null;
  }

  /** Session ending / device wipe: no new runs start until resume(). A run in flight finishes (or fails) on its own. */
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
  isPaused() {
    return this.paused;
  }
  /** Resolves when no run is in flight, or after timeoutMs (whichever comes first). Never rejects. */
  async whenIdle(timeoutMs: number): Promise<boolean> {
    const run = this.running;
    if (!run) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), timeoutMs);
    });
    try {
      return await Promise.race([run.then(() => true, () => true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Push then pull. Safe to call often (on reconnect, on foreground, after enqueue, on timer). */
  syncNow(opts: { force?: boolean; pull?: boolean } = {}): Promise<SyncReport> {
    if (this.running) return this.running;
    if (this.paused) return Promise.resolve(pausedReport());
    const gate = this.held;
    const start = (): Promise<SyncReport> => {
      if (this.paused) return Promise.resolve(pausedReport());
      const run = this.run(opts);
      this.activeRun = run;
      return run.finally(() => {
        if (this.activeRun === run) this.activeRun = null;
      });
    };
    // An exclusive section (bootstrap refresh forgetting datasets, …) is pending: the run starts right after it.
    this.running = (gate ? gate.then(start) : start()).finally(() => {
      this.running = null;
      this.emit();
    });
    return this.running;
  }

  /**
   * Review L13: run `fn` while no push / pull is in flight — e.g. a bootstrap refresh that forgets datasets the user
   * may not read any more, triggered by a pull's resetRequired in the middle of a run. Waits for the run in flight
   * (never deadlocks with it: the run does not wait for exclusive sections), holds back new runs until `fn` settles
   * (they start right after, none is dropped), and runs one section at a time in call order.
   * `fn` must not await syncNow() itself (that run waits for the section); fire-and-forget is fine.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.held;
    const section = (async () => {
      if (prev) await prev;
      while (this.activeRun) await this.activeRun.then(noop, noop);
      return fn();
    })();
    const done = section.then(noop, noop);
    this.held = done;
    void done.then(() => {
      if (this.held === done) this.held = null;
    });
    return section;
  }

  private async run(opts: { force?: boolean; pull?: boolean }): Promise<SyncReport> {
    const report: SyncReport = { pushed: 0, accepted: 0, conflicts: 0, failed: 0, retrying: 0, pulled: 0, blocked: 0 };
    try {
      await this.releaseHeld();
      await this.pushAll(report, opts.force ?? false);
      if (opts.pull !== false) await this.pullAll(report);
      // Review H7: old SYNCED history goes (7 days, beyond the newest 500, nothing depends on it).
      await this.deps.store.pruneSynced?.(this.now() - SYNCED_KEEP_MS).catch(() => 0);
    } catch (e) {
      const err = e as TransportError;
      report.error = err.code ?? 'UNKNOWN';
      if (BLOCKING_CODES.has(err.code)) {
        report.skipped = 'BLOCKED';
        this.deps.onBlocked?.(err.code);
      }
    }
    return report;
  }

  /**
   * Simulator re-test (1), before each push: a policy block kept by an older build for a permanent FORBIDDEN reason
   * becomes the refusal it is; an op marked DEPENDENCY_REFUSED whose dependency is queued again (Retry) waits again.
   */
  private async settleRefusals() {
    const all = await this.deps.store.listAll();
    const byId = new Map(all.map((o) => [o.operationId, o]));
    const t = this.now();
    let changed = false;
    for (const o of all) {
      if (o.op === 'CREATE' && (o.status === 'FAILED' || o.status === 'QUEUED') && this.deps.rekeyOnDuplicate?.(o)) {
        if (await this.rekeyRecord(o, t)) changed = true;
      } else if (o.status === 'BLOCKED_BY_POLICY' && permanentRefusal(o.lastErrorCode, o.lastErrorDetails)) {
        await this.deps.store.update(o.operationId, { status: 'FAILED', updatedAt: t });
        changed = true;
      }
    }
    // Simulator round 4 H1: a whole chain waiting on a dependency queued again goes again in ONE pass (a break end on
    // its break start on the check-in…), so the record's changes keep their order — never a check-out before the
    // break end it followed. Repeated until nothing more is released; `byId` follows what was released.
    const fresh = await this.deps.store.listAll();
    for (const o of fresh) byId.set(o.operationId, o);
    for (let again = true; again; ) {
      again = false;
      for (const o of byId.values()) {
        if (!(o.status === 'FAILED' && o.lastErrorCode === DEPENDENCY_REFUSED && o.dependsOn)) continue;
        // An old SYNCED dependency may be outside the history window of listAll (review H7): read it directly.
        const dep = byId.get(o.dependsOn) ?? (await this.deps.store.get(o.dependsOn));
        if (dep && (dep.status === 'QUEUED' || dep.status === 'SYNCING' || (dep.status === 'SYNCED' && dep.resolution !== 'DISCARDED'))) {
          const patch = { status: 'QUEUED' as const, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: withSticky(o, null), nextAttemptAt: 0, updatedAt: t };
          await this.deps.store.update(o.operationId, patch);
          byId.set(o.operationId, { ...o, ...patch });
          changed = again = true;
        }
      }
    }
    if (changed) this.emit();
  }

  /**
   * See `rekeyOnDuplicate`: one transaction (outbox + the phone's rows). Code review H1 #7: the outbox is read again
   * INSIDE the transaction — a check-out / break saved between the run's first read and this transaction moves with the
   * check-in (never left on the old id). Returns false when the check-in is no longer one to re-key (changed meanwhile).
   */
  private async rekeyRecord(create: OutboxOperation, t: number): Promise<boolean> {
    const tx = this.deps.transaction ?? (<R>(f: () => Promise<R>) => f());
    const fromId = create.entityId;
    const toId = this.deps.uuid();
    return tx(async () => {
      const all = await this.deps.store.listAll();
      const now = all.find((o) => o.operationId === create.operationId);
      if (!now || now.entityId !== fromId || !(now.status === 'FAILED' || now.status === 'QUEUED') || !this.deps.rekeyOnDuplicate?.(now)) return false;
      for (const o of all) {
        if (o.entity !== create.entity || o.entityId !== fromId || o.status === 'SYNCED' || o.status === 'SYNCING') continue;
        const patch: Partial<OutboxOperation> = { entityId: toId, updatedAt: t };
        if (o.operationId === create.operationId) {
          Object.assign(patch, {
            payload: { ...o.payload, ...('id' in o.payload ? { id: toId } : {}) },
            status: 'QUEUED',
            nextAttemptAt: 0,
            lastErrorDetails: { rekeyed: true, from: fromId },
          });
        }
        await this.deps.store.update(o.operationId, patch);
      }
      await this.deps.onRekey?.(create.entity, fromId, toId);
      return true;
    });
  }

  /** Ops that wait (directly or through a chain) on `operationId` and were not sent: removed together with it. */
  async dependentsOf(operationId: string): Promise<OutboxOperation[]> {
    const all = await this.deps.store.listAll();
    const out: OutboxOperation[] = [];
    const ids = new Set([operationId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const o of all) {
        if (o.dependsOn && ids.has(o.dependsOn) && !ids.has(o.operationId) && o.status !== 'SYNCED' && o.status !== 'SYNCING') {
          ids.add(o.operationId);
          out.push(o);
          grew = true;
        }
      }
    }
    return out;
  }

  private async pushAll(report: SyncReport, force: boolean) {
    // Loop batches until nothing pushable remains (bounded to avoid infinite loops).
    await this.settleRefusals();
    for (let guard = 0; guard < 100; guard++) {
      const queued = await this.deps.store.listQueued();
      const t = this.now();
      const ready: OutboxOperation[] = [];
      // Per-record order across the WHOLE outbox: a later op of a record never overtakes an earlier one that is
      // still queued (e.g. in backoff), in flight, blocked or in conflict. FAILED does not hold others back.
      const earliestOpen = new Map<string, OutboxOperation>();
      const everything = await this.deps.store.listAll();
      const byIdAll = new Map(everything.map((o) => [o.operationId, o]));
      // Code review H1 #1: the earliest FAILED op of each record that holds the record's later ops (holdsFollowers).
      const holding = new Map<string, OutboxOperation>();
      for (const o of everything) {
        if (o.status !== 'FAILED' || !this.deps.holdsFollowers?.(o)) continue;
        const cur = holding.get(o.entityId);
        if (!cur || o.seq < cur.seq) holding.set(o.entityId, o);
      }
      for (const o of everything) {
        if (!WAITS_FOR.has(o.status)) continue;
        const cur = earliestOpen.get(o.entityId);
        if (!cur || o.seq < cur.seq) earliestOpen.set(o.entityId, o);
      }
      let heldNow = 0;
      // Simulator round 4 H1: ops refused in this pass because what they wait for was refused for good — the next
      // ops of the same record are looked at again at once (not one per sync run: a check-out left "waiting").
      let refusedNow = 0;
      for (const op of queued) {
        const prev = earliestOpen.get(op.entityId);
        if (prev && prev.seq < op.seq && prev.dependsOn !== op.operationId) {
          // Behind an op on hold: hold this one too (same reason, not sent, released together, in order).
          if (isHeldOp(prev)) {
            await this.deps.store.update(op.operationId, {
              status: 'BLOCKED_BY_POLICY', lastErrorCode: prev.lastErrorCode, lastErrorMessage: prev.lastErrorMessage ?? null, updatedAt: t,
            });
            heldNow++;
          }
          continue;
        }
        const holder = holding.get(op.entityId);
        if (holder && holder.seq < op.seq) {
          // Code review H1 #1: behind a refusal that may still be lifted (the day's check-in): not sent, waits on it.
          await this.deps.store.update(op.operationId, {
            status: 'FAILED', dependsOn: holder.operationId, lastErrorCode: DEPENDENCY_REFUSED, lastErrorMessage: 'The change this one waits for was refused',
            lastErrorDetails: withSticky(op, { dependsOn: holder.operationId, refusedCode: holder.lastErrorCode ?? null }), updatedAt: t,
          });
          report.failed++;
          refusedNow++;
          this.emit();
          continue;
        }
        if (!force && op.nextAttemptAt > t) continue;
        const also = this.deps.alsoWaitsFor?.(op, everything);
        if (also) {
          const w = byIdAll.get(also) ?? (await this.deps.store.get(also));
          if (w && w.status !== 'SYNCED' && !(w.status === 'FAILED' && this.finalRefusal(w))) continue;
        }
        if (op.dependsOn) {
          const dep = await this.deps.store.get(op.dependsOn);
          if (!dep) {
            // Review M2: a missing dependency is NOT satisfied (the op could overtake its CREATE): visible issue.
            await this.deps.store.update(op.operationId, {
              status: 'FAILED', lastErrorCode: DEPENDENCY_MISSING, lastErrorMessage: 'The change this one waits for is not on this phone', lastErrorDetails: { dependsOn: op.dependsOn }, updatedAt: t,
            });
            report.failed++;
            this.emit();
            continue;
          }
          const final = dep.status === 'FAILED' && this.finalRefusal(dep);
          if (final || (dep.status === 'SYNCED' && dep.resolution === 'DISCARDED')) {
            // Simulator re-test (1): the change this one builds on was refused / removed — never stuck QUEUED silently.
            await this.deps.store.update(op.operationId, {
              status: 'FAILED', lastErrorCode: DEPENDENCY_REFUSED, lastErrorMessage: 'The change this one waits for was refused',
              lastErrorDetails: { dependsOn: op.dependsOn, refusedCode: dep.lastErrorCode ?? null }, updatedAt: t,
            });
            report.failed++;
            refusedNow++;
            this.emit();
            continue;
          }
          if (dep.status !== 'SYNCED') continue;
        }
        // Keep per-entity order: never push a later op for an entity while an earlier one is not done.
        if (ready.some((r) => r.entityId === op.entityId)) continue;
        ready.push(op);
        if (ready.length >= this.batchSize) break;
      }
      if (heldNow) {
        report.blocked += heldNow;
        this.emit();
      }
      if (ready.length === 0) {
        if (refusedNow) continue;
        return;
      }

      for (const op of ready) await this.deps.store.update(op.operationId, { status: 'SYNCING', updatedAt: t });
      this.emit();

      let results: PushResult[];
      try {
        results = await this.deps.transport.push(
          ready.map((o) => ({
            operationId: o.operationId,
            entity: o.entity,
            entityId: o.entityId,
            op: o.op,
            action: o.action ?? null,
            payload: wirePayload(o),
            baseVersion: o.baseVersion,
            clientTime: o.clientTime,
          })),
          // PHASE9 §3.2: the phone's clock at send time; the server corrects clientTime by the measured skew.
          { deviceTime: new Date(this.now()).toISOString() },
        );
      } catch (e) {
        // Whole batch failed (offline / server down): back to QUEUED with backoff. Nothing lost.
        const err = e as TransportError;
        for (const op of ready) {
          // P11-C82: refused whole because somebody else is signed in at the server — it waits as it was, same id, no pause
          if (err.code === 'PERSON_MISMATCH') await this.deps.store.update(op.operationId, { status: 'QUEUED', updatedAt: this.now() });
          else await this.scheduleRetry(op, err.code ?? 'NETWORK_ERROR', err.message, retryAfterOf(err.details));
        }
        report.retrying += ready.length;
        throw e;
      }

      const byId = new Map(results.map((r) => [r.operationId, r]));
      for (const op of ready) {
        report.pushed++;
        const r = byId.get(op.operationId);
        if (!r) {
          await this.scheduleRetry(op, 'UNKNOWN', 'No result returned for operation');
          report.retrying++;
          continue;
        }
        await this.applyResult(op, r, report);
      }
      this.emit();
    }
  }

  private finalRefusal(o: OutboxOperation): boolean {
    return (this.deps.isFinalRefusal ?? ((x: OutboxOperation) => permanentRefusal(x.lastErrorCode, x.lastErrorDetails)))(o);
  }

  private async applyResult(op: OutboxOperation, r: PushResult, report: SyncReport) {
    const t = this.now();
    // PHASE7 §4: a suspected duplicate is never "server wins" nor a silent failure, whatever status carries it
    // (REJECTED or CONFLICT): it waits under Issues for the user's choice (use existing / create with a reason).
    if (r.error?.code === DUPLICATE_SUSPECTED && !isAcceptedStatus(r.status)) {
      await this.deps.store.update(op.operationId, {
        status: 'FAILED',
        attempts: op.attempts + 1,
        serverRecord: null,
        lastErrorCode: DUPLICATE_SUSPECTED,
        lastErrorMessage: r.error.message ?? null,
        lastErrorDetails: r.error.details ?? null,
        updatedAt: t,
      });
      report.failed++;
      return;
    }
    if (isAcceptedStatus(r.status)) {
      await this.deps.applier.onAccepted(op, r);
      await this.rebaseFollowers(op, r.serverVersion);
      await this.deps.store.update(op.operationId, {
        status: 'SYNCED',
        attempts: op.attempts + 1,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastErrorDetails: null,
        updatedAt: t,
      });
      report.accepted++;
      return;
    }
    switch (r.status) {
      case 'CONFLICT':
        // Review M12: a CONFLICT the server marks permanent with no server copy to choose (RECORD_LOCKED …) cannot be
        // resolved by "keep mine": it is a refusal (no Retry), shown with its reason.
        if (!r.serverRecord && permanentRefusal(r.error?.code ?? 'CONFLICT', r.error?.details)) {
          await this.deps.store.update(op.operationId, {
            status: 'FAILED', attempts: op.attempts + 1, lastErrorCode: r.error?.code ?? 'CONFLICT', lastErrorMessage: r.error?.message ?? null, lastErrorDetails: r.error?.details ?? null, updatedAt: t,
          });
          report.failed++;
          return;
        }
        // Security audit 3 V1 (backend a0aae49): a conflict on a customer / visit / attendance day comes WITHOUT the record
        // when the person may no longer read it (left their scope). Nothing to choose from and nothing they can change:
        // settled quietly (server wins); the pull's tombstone or reset takes the phone's copy.
        if (!r.serverRecord && NOT_READABLE_WITHOUT_RECORD.has(op.entity)) {
          await this.deps.store.update(op.operationId, {
            status: 'SYNCED', resolution: 'SERVER_WON', attempts: op.attempts + 1, lastErrorCode: 'CONFLICT', lastErrorMessage: r.error?.message ?? null, lastErrorDetails: null, updatedAt: t,
          });
          await this.deps.applier.forgetRecord?.(op.entity, op.entityId);
          return;
        }
        await this.deps.store.update(op.operationId, {
          status: 'CONFLICT',
          attempts: op.attempts + 1,
          serverRecord: r.serverRecord ?? null,
          lastErrorCode: 'CONFLICT',
          lastErrorMessage: r.error?.message ?? null,
          lastErrorDetails: null,
          updatedAt: t,
        });
        report.conflicts++;
        return;
      case 'REJECTED': {
        const code = r.error?.code ?? 'VALIDATION_FAILED';
        // Simulator round 4 H1: refused DUPLICATE again after the user (or the one automatic resend) sent it again —
        // marked, so the phone stops offering Retry (refusals.ts checkInFinal: never a loop).
        const again = code === 'DUPLICATE' && op.lastErrorCode === 'DUPLICATE';
        await this.deps.store.update(op.operationId, {
          status: 'FAILED',
          attempts: op.attempts + 1,
          lastErrorCode: code,
          lastErrorMessage: r.error?.message ?? null,
          lastErrorDetails: withSticky(op, again ? { ...(r.error?.details ?? {}), repeated: true } : (r.error?.details ?? null)),
          updatedAt: t,
        });
        report.failed++;
        return;
      }
      case 'BLOCKED_BY_POLICY': {
        // Simulator re-test (1): FORBIDDEN for a reason a resend can never meet (ATTENDANCE_REQUIRED …) is a refusal.
        if (permanentRefusal(r.error?.code, r.error?.details)) {
          await this.deps.store.update(op.operationId, {
            status: 'FAILED', attempts: op.attempts + 1, lastErrorCode: r.error!.code, lastErrorMessage: r.error?.message ?? null, lastErrorDetails: withSticky(op, r.error?.details), updatedAt: t,
          });
          report.failed++;
          return;
        }
        // Not failed and never dropped: the server did NOT record the op (PHASE3_CONTRACT §4), so the phone keeps it
        // with the same operationId. MODULE_NOT_ENABLED / SUBSCRIPTION_EXPIRED are "on hold" until a bootstrap
        // refresh turns the module / subscription back on (releaseHeld); other policy blocks wait for a manual retry.
        const code = r.error?.code ?? 'BLOCKED_BY_POLICY';
        await this.deps.store.update(op.operationId, {
          status: 'BLOCKED_BY_POLICY',
          attempts: op.attempts + 1,
          lastErrorCode: code,
          lastErrorMessage: r.error?.message ?? null,
          // FORBIDDEN { permission } / { reason: LOCATION_DISCLOSURE }: shown under Issues, released when allowed.
          lastErrorDetails: r.error?.details ?? null,
          updatedAt: t,
        });
        report.blocked++;
        // The server knew before our bootstrap did: apply it now so the op is not re-sent on every run.
        if (code === MODULE_NOT_ENABLED) this.deps.onModuleDisabled?.(ENTITY_MODULE[op.entity]);
        else if (code === SUBSCRIPTION_EXPIRED) this.deps.onSubscriptionInactive?.();
        return;
      }
      case 'RETRYABLE_FAILURE':
      default:
        await this.scheduleRetry(op, r.error?.code ?? 'RETRYABLE_FAILURE', r.error?.message, retryAfterOf(r.error?.details));
        report.retrying++;
    }
  }

  /**
   * Later local edits of the same record were made on top of this op, so once the server
   * accepts it they must carry the new server version (otherwise they would self-conflict).
   */
  private async rebaseFollowers(op: OutboxOperation, serverVersion: number | undefined) {
    if (serverVersion === undefined) return;
    const queued = await this.deps.store.listQueued();
    const waiting = queued.find((f) => f.entityId === op.entityId && f.dependsOn === op.operationId);
    if (waiting) {
      await this.deps.store.update(waiting.operationId, { baseVersion: serverVersion });
      return;
    }
    for (const f of queued) {
      if (f.entityId === op.entityId && f.seq > op.seq) {
        await this.deps.store.update(f.operationId, { baseVersion: serverVersion });
        return; // only the immediate follower; it rebases the next one when accepted
      }
    }
  }

  /**
   * Takes operations out of the outbox for good (e.g. a kind of op this build no longer sends: approval decisions of
   * builds before 2026-12-16). Callers keep what the user must still see. Run inside exclusive() so no push is in
   * flight. Returns the removed operations.
   */
  async dropOperations(match: (op: OutboxOperation) => boolean): Promise<OutboxOperation[]> {
    const gone = (await this.deps.store.listAll()).filter(match);
    for (const op of gone) await this.deps.store.remove(op.operationId);
    if (gone.length) this.emit();
    return gone;
  }

  listOperations(): Promise<OutboxOperation[]> {
    return this.deps.store.listAll();
  }

  /** Ops of one record not on the server yet, oldest first (indexed when the store supports it — review L8). */
  async unsyncedOpsFor(entityId: string): Promise<OutboxOperation[]> {
    if (this.deps.store.listUnsyncedFor) return this.deps.store.listUnsyncedFor(entityId);
    return (await this.deps.store.listAll()).filter((o) => o.entityId === entityId && o.status !== 'SYNCED');
  }

  /**
   * Back to the queue with the same operationId (the server is idempotent). Backend eebae7e: when the server says how
   * long to wait (Retry-After of a busy server), that time plus a random spread of up to as much again — phones that
   * met the same busy moment do not all come back at once; otherwise the usual exponential backoff.
   */
  private async scheduleRetry(op: OutboxOperation, code: string, message?: string, retryAfterSeconds?: number | null) {
    const attempts = op.attempts + 1;
    const jitter = this.deps.jitter ?? Math.random;
    // Third review of 12f7f38 (4): at most 15 minutes in all, the random spread included — the spread lies between the
    // server's wait and twice it, as far as the 15 minutes leave room.
    const asked = retryAfterSeconds && retryAfterSeconds > 0 ? Math.min(retryAfterSeconds * 1000, MAX_RETRY_WAIT_MS) : null;
    const wait = asked !== null ? Math.round(asked + Math.min(asked, MAX_RETRY_WAIT_MS - asked) * jitter()) : backoffDelayMs(attempts, { jitter: this.deps.jitter });
    await this.deps.store.update(op.operationId, {
      status: 'QUEUED',
      attempts,
      lastErrorCode: code,
      lastErrorMessage: message ?? null,
      lastErrorDetails: withSticky(op, null),
      nextAttemptAt: this.now() + wait,
      updatedAt: this.now(),
    });
  }

  /**
   * Held ops go back to the queue (same operationId: the server is idempotent) once the bootstrap allows them:
   *  - MODULE_NOT_ENABLED: the module is listed again. Unknown module set → keeps waiting (manual retry possible).
   *  - SUBSCRIPTION_EXPIRED: the subscription is active again (missing flag = active) and, when the module set is
   *    known, the op's module is enabled.
   */
  async releaseHeld(): Promise<number> {
    const modules = this.deps.modules?.();
    const subscriptionActive = this.deps.subscriptionActive?.() ?? true;
    const all = await this.deps.store.listAll();
    let n = 0;
    for (const op of all) {
      if (!isHeldOp(op)) continue;
      const moduleKey = ENTITY_MODULE[op.entity];
      const release =
        op.lastErrorCode === MODULE_NOT_ENABLED
          ? Array.isArray(modules) && isModuleEnabled(modules, moduleKey)
          : subscriptionActive && isModuleEnabled(modules, moduleKey);
      if (!release) continue;
      await this.deps.store.update(op.operationId, { status: 'QUEUED', nextAttemptAt: 0, updatedAt: this.now() });
      n++;
    }
    if (n) this.emit();
    return n;
  }

  private async pullAll(report: SyncReport) {
    const datasets = this.deps.datasets ?? DEFAULT_DATASETS;
    const optional = new Set<PullDataset>(this.deps.optionalDatasets ?? PHASE9_PULL_DATASETS);
    for (const ds of datasets) {
      const moduleKey = DATASET_MODULE[ds];
      // Disabled module: its data is not pulled at all (the server would answer 403 MODULE_NOT_ENABLED).
      if (moduleKey && !isModuleEnabled(this.deps.modules?.(), moduleKey)) {
        (report.skippedDatasets ??= []).push(ds);
        continue;
      }
      let cursor = await this.deps.cursors.get(ds);
      // PHASE4 M4: the role lost the permission to read this dataset (bootstrap refresh): forget what was downloaded.
      if (this.deps.datasetAllowed && !this.deps.datasetAllowed(ds)) {
        if (cursor !== null) await this.forgetDataset(ds);
        (report.skippedDatasets ??= []).push(ds);
        continue;
      }
      let resets = 0;
      for (let page = 0; page < 200; page++) {
        let res;
        try {
          res = await this.deps.transport.pull(ds, cursor);
        } catch (e) {
          // 403 MODULE_NOT_ENABLED for one dataset: stop pulling that module only; the rest of the sync goes on.
          const err = e as TransportError;
          const code = err.code;
          if (code === MODULE_NOT_ENABLED) {
            (report.skippedDatasets ??= []).push(ds);
            if (moduleKey) this.deps.onModuleDisabled?.(moduleKey);
            break;
          }
          // 403 SUBSCRIPTION_EXPIRED (module check while the subscription is not active): skip, keep the session.
          if (code === SUBSCRIPTION_EXPIRED) {
            (report.skippedDatasets ??= []).push(ds);
            this.deps.onSubscriptionInactive?.();
            break;
          }
          // 403 FORBIDDEN for the dataset (PHASE4: the role may not read it any more): skip it, forget what was
          // downloaded (rows with unsynced work stay) and start from scratch if it is given back. A FORBIDDEN about
          // the app itself (portal.mobile.access) is not about this dataset: stop the run, keep everything.
          // PHASE9: an older server does not know a Phase 9 dataset yet: skip it, keep the rest of the run.
          if (optional.has(ds) && isUnknownDataset(code, err.details)) {
            (report.skippedDatasets ??= []).push(ds);
            break;
          }
          if (code === 'FORBIDDEN' && !this.deps.isSessionForbidden?.(err.details)) {
            (report.skippedDatasets ??= []).push(ds);
            await this.forgetDataset(ds);
            break;
          }
          throw e;
        }
        if (res.resetRequired) {
          this.deps.onResetRequired?.(ds);
          // Code review 3 D: rows stay until the full pull completes (then the unseen ones go).
          if (this.deps.applier.beginReset) await this.deps.applier.beginReset(ds);
          else await this.deps.applier.resetDataset(ds);
          await this.deps.cursors.set(ds, null);
          cursor = null;
          // L5: a reset in the middle of paging (scope changed between pages) starts once more from scratch instead
          // of leaving the dataset empty until the next run; a second reset in the same run stops (no loop).
          if (++resets > 1) break;
          continue;
        }
        if (res.changes.length) {
          await this.deps.applier.applyChanges(ds, res.changes);
          await this.refreshConflicts(res.changes);
        }
        report.pulled += res.changes.length;
        cursor = res.nextCursor;
        await this.deps.cursors.set(ds, cursor);
        if (!res.hasMore) {
          await this.deps.applier.finishReset?.(ds);
          await this.deps.applier.afterPull?.(ds);
          break;
        }
      }
    }
  }

  /**
   * Forget a dataset the user may no longer read: local rows go (rows with unsynced ops stay, they are the user's
   * own work) and the cursor is reset, so a later grant pulls everything again.
   */
  async forgetDataset(ds: PullDataset): Promise<void> {
    await this.deps.applier.resetDataset(ds);
    await this.deps.cursors.set(ds, null);
    this.emit();
  }

  /** The next pull of `ds` starts from the beginning (a full pull: the server's copy of every record comes again). */
  async refetchDataset(ds: PullDataset): Promise<void> {
    await this.deps.cursors.set(ds, null);
  }

  /** User taps "Retry" on a FAILED / BLOCKED item. */
  async retry(operationId: string): Promise<void> {
    const op = await this.deps.store.get(operationId);
    if (!op || !['FAILED', 'BLOCKED_BY_POLICY', 'QUEUED'].includes(op.status)) return;
    // A suspected duplicate needs the user's choice (resolveDuplicate); a plain retry would be refused again.
    if (op.lastErrorCode === DUPLICATE_SUSPECTED) return;
    // The user chose to send an op whose dependency is gone (DEPENDENCY_MISSING): it no longer waits for it.
    const patch: Partial<OutboxOperation> = op.lastErrorCode === DEPENDENCY_MISSING ? { dependsOn: null } : {};
    await this.deps.store.update(operationId, { ...patch, status: 'QUEUED', nextAttemptAt: 0, updatedAt: this.now() });
    this.emit();
  }

  /**
   * Code review 3 B1: a record the server never had (its CREATE refused, or later saves refused NOT_FOUND) is saved
   * again as a fresh CREATE. Its unsent operations close as SUPERSEDED (kept in history) and what waited on them waits
   * on nothing. No lock or transaction of its own: the caller runs it in the SAME transaction that queues the new
   * CREATE, after the new operation was built and checked, so a refused check never closes anything.
   */
  async closeForRecreate(ops: readonly OutboxOperation[], replacement: string | null = null): Promise<void> {
    const t = this.now();
    const ids = new Set(ops.filter((o) => o.status !== 'SYNCED' && o.status !== 'SYNCING').map((o) => o.operationId));
    for (const id of ids) await this.deps.store.update(id, { status: 'SYNCED', resolution: 'SUPERSEDED', updatedAt: t });
    // What waited on them waits on the replacement (a next day's check-in on the new check-out), else on nothing.
    for (const o of await this.deps.store.listAll()) if (o.dependsOn && ids.has(o.dependsOn) && o.status !== 'SYNCED') await this.deps.store.update(o.operationId, { dependsOn: replacement, updatedAt: t });
    if (ids.size) this.emit();
  }

  /**
   * Sim run 2 part 2 N5: a record that changed again on the server while its conflict waits. The pull does not write it
   * over the local copy (local work is kept), so the conflict takes the newer server copy: the card compares with it,
   * Discard shows it and Keep mine builds on its version. Nothing else changes (the cursor moves on as usual).
   * Review of c2b11e8 (C1): the same version counts too — whoever loses the right to positions gets the same record
   * again without them, and Discard must not write the exact copy back. A copy that says nothing new is not written.
   */
  private async refreshConflicts(changes: readonly PullChange[]): Promise<void> {
    const waiting = (await this.deps.store.listAll()).filter((o) => o.status === 'CONFLICT' && o.serverRecord);
    if (!waiting.length) return;
    const t = this.now();
    for (const ch of changes) {
      if (ch.deleted || !ch.record) continue;
      for (const o of waiting) {
        if (o.entity !== ch.entity || o.entityId !== ch.id) continue;
        const had = typeof o.serverRecord?.version === 'number' ? o.serverRecord.version : -1;
        if (ch.version < had) continue;
        const serverRecord = { ...ch.record, id: ch.id, version: ch.version };
        if (ch.version === had && JSON.stringify(serverRecord) === JSON.stringify(o.serverRecord)) continue;
        await this.deps.store.update(o.operationId, { serverRecord, updatedAt: t });
        o.serverRecord = serverRecord;
      }
    }
  }

  /**
   * Conflict Manager decision, ONE answer for the record (code review 3 A): runs under the sync lock as one transaction
   * (an app killed in between keeps the conflict as it was, or the whole answer).
   *  - KEEP_SERVER (Discard): the conflicting change closes as SERVER_WON; the phone shows the server's copy with every
   *    later queued change of the record re-applied on top, each with the local change it made when queued (F); the
   *    first of them builds on the server version.
   *  - KEEP_MINE: my change goes again on top of the server version under a NEW operation id (the server remembers the
   *    conflict under the old one) in the SAME queue place, so the record's later edits still follow it in the order
   *    they were made (each rebased on the one before when it is accepted) and what waited on it (the next day's
   *    check-in) still does. It keeps the moment the person made it (Sim run 2 C2: the server stamps check-out /
   *    completion times from clientTime). The old operation stays in history, closed as SUPERSEDED.
   */
  resolveConflict(operationId: string, choice: 'KEEP_SERVER' | 'KEEP_MINE'): Promise<OutboxOperation | null> {
    return this.atomically(async () => {
      const op = await this.deps.store.get(operationId);
      if (!op || op.status !== 'CONFLICT') return null;
      const server = op.serverRecord ?? null;
      const serverVersion = typeof server?.version === 'number' ? server.version : null;
      const t = this.now();
      // Later offline edits of the same record (they waited behind this conflict), oldest first.
      const followers = (await this.deps.store.listAll())
        .filter((o) => o.entityId === op.entityId && o.seq > op.seq && WAITS_FOR.has(o.status) && o.status !== 'CONFLICT')
        .sort((a, b) => a.seq - b.seq);
      if (choice === 'KEEP_SERVER') {
        // T3: the later changes are judged against the server's copy as it is now: those that no longer make sense
        // close quietly; every other one builds on the server's version (a refusal of one never makes the next a
        // second conflict).
        const gone = new Set(server ? (this.deps.obsoleteAfterServerWin?.(server, followers) ?? []) : []);
        const live = followers.filter((f) => !gone.has(f.operationId));
        const closed = followers.filter((f) => gone.has(f.operationId));
        if (server) {
          let shown: Record<string, unknown> = { ...server };
          for (const f of live) shown = overlay(shown, localChangeOf(f));
          await this.deps.applier.applyServerRecord(op.entity, { ...shown, id: server.id, version: server.version });
        }
        await this.deps.store.update(operationId, { status: 'SYNCED', resolution: 'SERVER_WON', updatedAt: t });
        for (const f of closed) await this.deps.store.update(f.operationId, { status: 'SYNCED', resolution: 'OBSOLETE', updatedAt: t });
        if (serverVersion !== null) for (const f of live) if (f.baseVersion !== null) await this.deps.store.update(f.operationId, { baseVersion: serverVersion, updatedAt: t });
        if (closed.length) this.deps.onObsolete?.(closed);
        return null;
      }
      const newId = this.deps.uuid();
      await this.deps.store.rekey(operationId, newId);
      await this.deps.store.update(newId, {
        op: op.op === 'CREATE' ? 'UPDATE' : op.op,
        baseVersion: serverVersion,
        status: 'QUEUED',
        attempts: 0,
        nextAttemptAt: 0,
        serverRecord: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastErrorDetails: null,
        resolution: null,
        updatedAt: t,
      });
      // History: the old operation, closed (a SYNCED copy at the end of the queue never holds anything back).
      await this.deps.store.insert({ ...op, seq: await this.deps.store.nextSeq(), dependsOn: null, status: 'SYNCED', resolution: 'SUPERSEDED', updatedAt: t });
      return this.deps.store.get(newId);
    });
  }

  /**
   * PHASE7 §4 — the user's answer to a server DUPLICATE_SUSPECTED (op FAILED with that code):
   *  - CREATE_WITH_REASON: the same op goes again with `duplicateOverride { reason, candidateIds }` under a NEW
   *    operationId (the server remembers the refusal under the old one), keeping its place in the queue.
   *  - USE_EXISTING: the op is closed (USED_EXISTING). Later ops of the same local record are closed too — the user
   *    confirmed in the sheet that those later edits are discarded (review M1). Work that referenced the local record
   *    (`payload.customerId`, `dependsOn` the closed op — e.g. an unplanned visit) is repointed to the existing id and
   *    re-keyed (new operationIds: the server may remember a refusal under the old ones); refused ones are re-queued,
   *    with refused followers of the same records (review H2). `local` updates the phone's rows (visits, the local
   *    copy) in the SAME transaction.
   * The whole answer runs under the sync lock (no push / pull in flight, none starts) and as ONE transaction (review
   * M2). Returns the op as it is now, or null when it is not a pending duplicate.
   */
  resolveDuplicate(
    operationId: string,
    choice: { kind: 'CREATE_WITH_REASON'; reason: string; candidateIds?: string[] } | { kind: 'USE_EXISTING'; existingId: string },
    local?: (op: OutboxOperation, existingId: string) => Promise<void>,
  ): Promise<OutboxOperation | null> {
    return this.atomically(async () => {
      const op = await this.deps.store.get(operationId);
      if (!op || op.status !== 'FAILED' || op.lastErrorCode !== DUPLICATE_SUSPECTED) return null;
      const t = this.now();
      if (choice.kind === 'CREATE_WITH_REASON') {
        const newId = this.deps.uuid();
        await this.deps.store.rekey(operationId, newId);
        const override = { reason: choice.reason, ...(choice.candidateIds?.length ? { candidateIds: choice.candidateIds } : {}) };
        await this.deps.store.update(newId, {
          payload: { ...op.payload, duplicateOverride: override },
          status: 'QUEUED',
          nextAttemptAt: 0,
          lastErrorCode: null,
          lastErrorMessage: null,
          lastErrorDetails: null,
          updatedAt: t,
        });
        return this.deps.store.get(newId);
      }
      await this.deps.store.update(operationId, { status: 'SYNCED', resolution: 'USED_EXISTING', serverRecord: { existingId: choice.existingId }, updatedAt: t });
      const closed = new Set([operationId]);
      for (const o of await this.deps.store.listAll()) {
        if (o.entityId === op.entityId && o.seq > op.seq && o.status !== 'SYNCED') {
          await this.deps.store.update(o.operationId, { status: 'SYNCED', resolution: 'USED_EXISTING', updatedAt: t });
          closed.add(o.operationId);
        }
      }
      if (op.entity === 'customer') await this.repointLocked(op.entityId, choice.existingId, closed);
      if (local) await local(op, choice.existingId);
      return this.deps.store.get(operationId);
    });
  }

  /**
   * Code review H1 #1: refused ops go back to the queue with the given patches (their order / waits), as ONE transaction
   * under the sync lock, each under a NEW operationId; what waited on them follows the new ids. The server records only
   * the operations it applied (a refused one is judged again when sent again), so the new id is not needed for it — it
   * is harmless and keeps the resend apart from the refusal in the server's log. An op that is no longer FAILED (changed meanwhile) is left as it is. Returns how
   * many changed.
   */
  async requeue(plan: readonly { operationId: string; patch: Partial<OutboxOperation> }[]): Promise<number> {
    if (!plan.length) return 0;
    const t = this.now();
    return this.atomically(async () => {
      const ids = new Map<string, string>();
      for (const r of plan) {
        const cur = await this.deps.store.get(r.operationId);
        if (!cur || cur.status !== 'FAILED' || ids.has(r.operationId)) continue;
        const newId = this.deps.uuid();
        await this.deps.store.rekey(r.operationId, newId);
        ids.set(r.operationId, newId);
      }
      for (const r of plan) {
        const newId = ids.get(r.operationId);
        if (!newId) continue;
        const patch = { ...r.patch, attempts: 0, updatedAt: t };
        if (patch.dependsOn) patch.dependsOn = ids.get(patch.dependsOn) ?? patch.dependsOn;
        await this.deps.store.update(newId, patch);
      }
      return ids.size;
    });
  }

  /** `fn` under the sync lock (exclusive) and as one transaction; listeners are told once it is done. */
  private async atomically<T>(fn: () => Promise<T>): Promise<T> {
    const tx = this.deps.transaction ?? (<R>(f: () => Promise<R>) => f());
    try {
      return await this.exclusive(() => tx(fn));
    } finally {
      this.emit();
    }
  }

  /**
   * PHASE7 §11.7.4 — the user added what a refused op lacked (EVIDENCE_REQUIRED `details.missing`: a comment, the GPS
   * position): the same op goes again with `patch` merged into its payload under a NEW operationId (the server
   * remembers the refusal under the old one), keeping its place in the queue. Returns the op as it is now, or null when
   * it is not a refused (FAILED) op.
   */
  resubmitWithPayload(
    operationId: string,
    patch: Record<string, unknown>,
    opts: {
      /** Simulator round 5 H3: the payload is replaced, not merged (a completion entered again). */
      replace?: boolean;
      /** A new recorded time (a completion refused as too short is made again now). */
      clientTime?: string;
      localChange?: Record<string, unknown> | null;
      /** Local writes that go with it, in the same transaction (the visit's copy, its evidence files). */
      alongside?: (op: OutboxOperation) => Promise<void>;
    } = {},
  ): Promise<OutboxOperation | null> {
    return this.atomically(async () => {
      const op = await this.deps.store.get(operationId);
      if (!op || op.status !== 'FAILED') return null;
      const newId = this.deps.uuid();
      await this.deps.store.rekey(operationId, newId);
      await this.deps.store.update(newId, {
        payload: opts.replace ? { ...patch } : { ...op.payload, ...patch },
        status: 'QUEUED',
        ...(opts.replace ? { attempts: 0 } : {}),
        nextAttemptAt: 0,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastErrorDetails: null,
        ...(opts.clientTime ? { clientTime: opts.clientTime } : {}),
        ...(opts.localChange !== undefined ? { localChange: opts.localChange } : {}),
        updatedAt: this.now(),
      });
      const next = await this.deps.store.get(newId);
      if (next && opts.alongside) await opts.alongside(next);
      return next;
    });
  }

  /**
   * Repoint unsynced ops that reference a local customer the user replaced with an existing one (payload.customerId),
   * re-keyed and re-queued (see resolveDuplicate). Runs under the sync lock as one transaction. Returns how many
   * ops changed.
   */
  repointCustomer(fromId: string, toId: string): Promise<number> {
    return this.atomically(() => this.repointLocked(fromId, toId, new Set()));
  }

  private async repointLocked(fromId: string, toId: string, closedIds: ReadonlySet<string>): Promise<number> {
    const t = this.now();
    const all = await this.deps.store.listAll();
    const dependents = all.filter(
      (o) => o.status !== 'SYNCED' && o.entityId !== fromId && (refersTo(o.payload, fromId) || (!!o.dependsOn && closedIds.has(o.dependsOn))),
    );
    const touched = new Set(dependents.map((o) => o.entityId));
    // Refused followers of those records (e.g. a check-in refused because the visit did not exist yet) go again too.
    const followers = all.filter(
      (o) => o.status === 'FAILED' && touched.has(o.entityId) && !dependents.includes(o) && !NEEDS_USER.has(o.lastErrorCode ?? '') &&
        dependents.some((d) => d.entityId === o.entityId && d.seq < o.seq),
    );
    for (const o of [...dependents, ...followers]) {
      const newId = this.deps.uuid();
      await this.deps.store.rekey(o.operationId, newId);
      const patch: Partial<OutboxOperation> = { updatedAt: t };
      // Review M2: every reference, nested too (expense items[].customerId, a form's context.customerId, lookups).
      if (refersTo(o.payload, fromId)) patch.payload = replaceRefs(o.payload, fromId, toId) as OutboxOperation['payload'];
      // The dependency was the closed local CREATE: the existing customer is on the server, nothing to wait for.
      if (o.dependsOn && closedIds.has(o.dependsOn)) patch.dependsOn = null;
      if (o.status === 'FAILED' && !NEEDS_USER.has(o.lastErrorCode ?? '')) {
        Object.assign(patch, { status: 'QUEUED', nextAttemptAt: 0, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null });
      }
      await this.deps.store.update(newId, patch);
    }
    return dependents.length + followers.length;
  }

  /**
   * Review M3: the user removes an op that can never be sent (e.g. its customer left their scope) from the phone. It is
   * closed (SYNCED, resolution DISCARDED) with its payload kept, so it stops counting as unsynced work; `log` records
   * it in the local operation log in the same transaction. Only ops `allowed` says yes to. Returns the closed op.
   */
  discard(operationId: string, allowed: (op: OutboxOperation) => boolean, log?: (op: OutboxOperation) => Promise<void>): Promise<OutboxOperation | null> {
    return this.atomically(async () => {
      const op = await this.deps.store.get(operationId);
      if (!op || op.status === 'SYNCED' || op.status === 'SYNCING' || !allowed(op)) return null;
      await this.deps.store.update(operationId, { status: 'SYNCED', resolution: 'DISCARDED', updatedAt: this.now() });
      if (log) await log(op);
      return this.deps.store.get(operationId);
    });
  }

  /**
   * `held` = kept on the phone until a module / the subscription is back (not an issue, never red);
   * `blocked` = other policy blocks (an issue). Both are still unsynced work.
   */
  async counts(): Promise<SyncCounts> {
    const all = await this.deps.store.listAll();
    const held = all.filter(isHeldOp).length;
    return {
      pending: all.filter((o) => o.status === 'QUEUED' || o.status === 'SYNCING').length,
      // P11-C49: handed-over work the person has seen waits only for its files — not an issue any more
      failed: all.filter((o) => o.status === 'FAILED' && !handedOverSeen(o)).length,
      conflicts: all.filter((o) => o.status === 'CONFLICT').length,
      blocked: all.filter((o) => o.status === 'BLOCKED_BY_POLICY').length - held,
      held,
    };
  }
}

/**
 * Payload as the server contract expects it. Check-outs queued by builds before the contract fix sent
 * `checkOutAt` without `checkOut: true` and were rejected; upgrade them on the way out so they sync.
 */
export function wirePayload(o: { entity: string; op: string; payload: Record<string, unknown> }): Record<string, unknown> {
  const p = o.payload;
  if (o.entity !== 'attendance' || o.op !== 'UPDATE' || p.checkOut === true) return p;
  const { checkOutAt: _drop, ...rest } = p;
  void _drop;
  return { ...rest, checkOut: true };
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * Sim run 2 part 2 M4: a queued change laid over the server's copy. A nested object (a record's `data`, custom fields)
 * is merged per field like the server does (null clears that field), never replaced by the few fields one edit sent.
 */
function overlay(base: Record<string, unknown>, change: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(change)) {
    if (plain(v) && plain(base[k])) {
      const merged: Record<string, unknown> = { ...base[k] };
      for (const [fk, fv] of Object.entries(v)) {
        if (fv === null) delete merged[fk];
        else merged[fk] = fv;
      }
      out[k] = merged;
    } else out[k] = v;
  }
  return out;
}

/** Code review 3 F: what an op changed on the phone when it was queued (older ops: an UPDATE's payload). */
function localChangeOf(op: OutboxOperation): Record<string, unknown> {
  if (op.localChange) return op.localChange;
  return op.op === 'UPDATE' ? op.payload : {};
}
