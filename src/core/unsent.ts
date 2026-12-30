/**
 * P11-C51: what is still on this phone and not on the server, reported to the office as numbers only (no titles, no
 * customers, no contents) — `unsent` of the device heartbeat and of the sync push (backend phase-11-back-handover
 * 56ee4c2, src/contracts/unsent.ts). Sent only to a server that lists `UNSENT_COUNTS` in `bootstrap.capabilities`; an
 * older server never sees the field.
 *
 * Counted: changes the server has not accepted (also those refused and waiting for the person's decision, task comments
 * and queued acceptances still to send), and files the server has not confirmed. In a push: without the changes of that
 * same push. NOT counted: half-filled drafts (never queued) and recorded positions (the tracker's own report).
 *
 * When: with the existing heartbeat and push only — no request of its own. Every heartbeat carries the numbers, zeros
 * included (the office sees when they were reported: "0, 3 minutes ago"). Counting stays cheap: the stores bump
 * `queueChanged()` on every write, and while nothing changed the last count is used again (recounted at the latest
 * after UNSENT_RECOUNT_MS, in case a write was not signalled). Before a sign-out, while the session is still valid, one
 * heartbeat carries the numbers that stay on the phone (0 when the sign-out deletes them).
 */
import type { SyncStatus } from './sync/types';

export type UnsentWork = { operations: number; files: number; oldestAt: string | null };
export const NOTHING_UNSENT: UnsentWork = { operations: 0, files: 0, oldestAt: null };
/** The server refuses (ignores) a value above this. */
const MAX = 1_000_000;

type Op = { operationId: string; status: SyncStatus; createdAt: number };
type File = { createdAt: number };
/** Changes kept outside the outbox (task comments, queued acceptances): how many, and the oldest time if known. */
type Extra = { count: number; oldest: number | null };

/**
 * The numbers. `ops`: the outbox (SYNCED ones and those handed over to the office are left out by the caller or here);
 * `files`: those not confirmed; `exclude`: operation ids of the push that carries the numbers.
 */
export function unsentOf(ops: readonly Op[], files: readonly File[], extras: readonly Extra[], exclude: ReadonlySet<string> = new Set()): UnsentWork {
  const waiting = ops.filter((o) => o.status !== 'SYNCED' && !exclude.has(o.operationId));
  const times = [...waiting.map((o) => o.createdAt), ...files.map((f) => f.createdAt), ...extras.flatMap((e) => (e.count > 0 && e.oldest !== null ? [e.oldest] : []))].filter(
    (t) => Number.isFinite(t) && t > 0,
  );
  const operations = waiting.length + extras.reduce((n, e) => n + Math.max(0, e.count), 0);
  const count = Math.min(MAX, operations);
  const fileCount = Math.min(MAX, files.length);
  return {
    operations: count,
    files: fileCount,
    oldestAt: count + fileCount > 0 && times.length ? new Date(Math.min(...times)).toISOString() : null,
  };
}

/** Writes to the outbox, the file references, the comment queue or the queued acceptances (any count may change). */
let version = 0;
export function queueChanged(): void {
  version++;
}
/** A count is used again for at most this long, even if no write was signalled. */
export const UNSENT_RECOUNT_MS = 10 * 60_000;

/**
 * The last count, used again while nothing was written. `count` reads the stores (null = a part could not be read: not
 * kept). The version is taken before reading, so a write during the count makes the next call count again.
 */
export function createUnsentCache(count: () => Promise<UnsentWork | null>, now: () => number = Date.now) {
  let last: { version: number; at: number; value: UnsentWork } | null = null;
  return {
    async get(): Promise<UnsentWork | null> {
      const t = now();
      if (last && last.version === version && t - last.at < UNSENT_RECOUNT_MS && t >= last.at) return last.value;
      const v = version;
      const value = await count();
      last = value ? { version: v, at: t, value } : null;
      return value;
    },
    reset() {
      last = null;
    },
  };
}
