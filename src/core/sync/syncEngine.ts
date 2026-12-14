import { backoffDelayMs } from './backoff';
import type {
  CursorStore,
  LocalApplier,
  NewOperation,
  OutboxOperation,
  OutboxStore,
  PullDataset,
  PushResult,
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
};

/** Thrown by transports when the whole request failed (network down, 5xx, timeout). */
export class TransportError extends Error {
  constructor(public readonly code: string, message: string, public readonly retryable = true) {
    super(message);
    this.name = 'TransportError';
  }
}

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
export class SyncEngine {
  private running: Promise<SyncReport> | null = null;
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
    if (n) this.emit();
    return n;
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
      clientTime: new Date(t).toISOString(),
      createdAt: t,
      updatedAt: t,
      resolution: null,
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
    if (this.paused) return Promise.resolve({ pushed: 0, accepted: 0, conflicts: 0, failed: 0, retrying: 0, pulled: 0, skipped: 'PAUSED' });
    this.running = this.run(opts).finally(() => {
      this.running = null;
      this.emit();
    });
    return this.running;
  }

  private async run(opts: { force?: boolean; pull?: boolean }): Promise<SyncReport> {
    const report: SyncReport = { pushed: 0, accepted: 0, conflicts: 0, failed: 0, retrying: 0, pulled: 0 };
    try {
      await this.pushAll(report, opts.force ?? false);
      if (opts.pull !== false) await this.pullAll(report);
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

  private async pushAll(report: SyncReport, force: boolean) {
    // Loop batches until nothing pushable remains (bounded to avoid infinite loops).
    for (let guard = 0; guard < 100; guard++) {
      const queued = await this.deps.store.listQueued();
      const t = this.now();
      const ready: OutboxOperation[] = [];
      for (const op of queued) {
        if (!force && op.nextAttemptAt > t) continue;
        if (op.dependsOn) {
          const dep = await this.deps.store.get(op.dependsOn);
          if (dep && dep.status !== 'SYNCED') continue;
        }
        // Keep per-entity order: never push a later op for an entity while an earlier one is not done.
        if (ready.some((r) => r.entityId === op.entityId)) continue;
        ready.push(op);
        if (ready.length >= this.batchSize) break;
      }
      if (ready.length === 0) return;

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
            payload: o.payload,
            baseVersion: o.baseVersion,
            clientTime: o.clientTime,
          })),
        );
      } catch (e) {
        // Whole batch failed (offline / server down): back to QUEUED with backoff. Nothing lost.
        const err = e as TransportError;
        for (const op of ready) await this.scheduleRetry(op, err.code ?? 'NETWORK_ERROR', err.message);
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

  private async applyResult(op: OutboxOperation, r: PushResult, report: SyncReport) {
    const t = this.now();
    switch (r.status) {
      case 'ACCEPTED':
      case 'DUPLICATE_ALREADY_PROCESSED':
        await this.deps.applier.onAccepted(op, r);
        await this.rebaseFollowers(op, r.serverVersion);
        await this.deps.store.update(op.operationId, {
          status: 'SYNCED',
          attempts: op.attempts + 1,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: t,
        });
        report.accepted++;
        return;
      case 'CONFLICT':
        await this.deps.store.update(op.operationId, {
          status: 'CONFLICT',
          attempts: op.attempts + 1,
          serverRecord: r.serverRecord ?? null,
          lastErrorCode: 'CONFLICT',
          lastErrorMessage: r.error?.message ?? null,
          updatedAt: t,
        });
        report.conflicts++;
        return;
      case 'REJECTED':
        await this.deps.store.update(op.operationId, {
          status: 'FAILED',
          attempts: op.attempts + 1,
          lastErrorCode: r.error?.code ?? 'VALIDATION_FAILED',
          lastErrorMessage: r.error?.message ?? null,
          updatedAt: t,
        });
        report.failed++;
        return;
      case 'BLOCKED_BY_POLICY':
        await this.deps.store.update(op.operationId, {
          status: 'BLOCKED_BY_POLICY',
          attempts: op.attempts + 1,
          lastErrorCode: r.error?.code ?? 'BLOCKED_BY_POLICY',
          lastErrorMessage: r.error?.message ?? null,
          updatedAt: t,
        });
        report.failed++;
        return;
      case 'RETRYABLE_FAILURE':
      default:
        await this.scheduleRetry(op, r.error?.code ?? 'RETRYABLE_FAILURE', r.error?.message);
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
    for (const f of queued) {
      if (f.entityId === op.entityId && f.seq > op.seq) {
        await this.deps.store.update(f.operationId, { baseVersion: serverVersion });
        return; // only the immediate follower; it rebases the next one when accepted
      }
    }
  }

  listOperations(): Promise<OutboxOperation[]> {
    return this.deps.store.listAll();
  }

  private async scheduleRetry(op: OutboxOperation, code: string, message?: string) {
    const attempts = op.attempts + 1;
    await this.deps.store.update(op.operationId, {
      status: 'QUEUED',
      attempts,
      lastErrorCode: code,
      lastErrorMessage: message ?? null,
      nextAttemptAt: this.now() + backoffDelayMs(attempts, { jitter: this.deps.jitter }),
      updatedAt: this.now(),
    });
  }

  private async pullAll(report: SyncReport) {
    const datasets = this.deps.datasets ?? ['masters', 'terminology', 'customers', 'visits', 'attendance'];
    for (const ds of datasets) {
      let cursor = await this.deps.cursors.get(ds);
      for (let page = 0; page < 200; page++) {
        const res = await this.deps.transport.pull(ds, cursor);
        if (res.resetRequired) {
          await this.deps.applier.resetDataset(ds);
          await this.deps.cursors.set(ds, null);
          cursor = null;
          if (page > 0) break; // avoid reset loops
          continue;
        }
        if (res.changes.length) await this.deps.applier.applyChanges(ds, res.changes);
        report.pulled += res.changes.length;
        cursor = res.nextCursor;
        await this.deps.cursors.set(ds, cursor);
        if (!res.hasMore) break;
      }
    }
  }

  /** User taps "Retry" on a FAILED / BLOCKED item. */
  async retry(operationId: string): Promise<void> {
    const op = await this.deps.store.get(operationId);
    if (!op || !['FAILED', 'BLOCKED_BY_POLICY', 'QUEUED'].includes(op.status)) return;
    await this.deps.store.update(operationId, { status: 'QUEUED', nextAttemptAt: 0, updatedAt: this.now() });
    this.emit();
  }

  /**
   * Conflict Manager decision.
   *  - KEEP_SERVER: local record replaced by the server copy; op closed as SERVER_WON.
   *  - KEEP_MINE: a NEW operation (new id) re-applies my change on top of the server version.
   */
  async resolveConflict(operationId: string, choice: 'KEEP_SERVER' | 'KEEP_MINE'): Promise<OutboxOperation | null> {
    const op = await this.deps.store.get(operationId);
    if (!op || op.status !== 'CONFLICT') return null;
    const server = op.serverRecord ?? null;
    const serverVersion = typeof server?.version === 'number' ? server.version : null;
    if (choice === 'KEEP_SERVER') {
      if (server) await this.deps.applier.applyServerRecord(op.entity, server);
      await this.deps.store.update(operationId, { status: 'SYNCED', resolution: 'SERVER_WON', updatedAt: this.now() });
      this.emit();
      return null;
    }
    await this.deps.store.update(operationId, { status: 'SYNCED', resolution: 'SUPERSEDED', updatedAt: this.now() });
    return this.enqueue({
      entity: op.entity,
      entityId: op.entityId,
      op: op.op === 'CREATE' ? 'UPDATE' : op.op,
      action: op.action,
      payload: op.payload,
      baseVersion: serverVersion,
    });
  }

  async counts(): Promise<Record<'pending' | 'failed' | 'conflicts', number>> {
    const all = await this.deps.store.listAll();
    return {
      pending: all.filter((o) => o.status === 'QUEUED' || o.status === 'SYNCING').length,
      failed: all.filter((o) => o.status === 'FAILED' || o.status === 'BLOCKED_BY_POLICY').length,
      conflicts: all.filter((o) => o.status === 'CONFLICT').length,
    };
  }
}
