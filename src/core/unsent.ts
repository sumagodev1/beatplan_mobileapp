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
 * When: with the existing heartbeat and push only — no request of its own. A heartbeat carries the numbers when they
 * differ from the last ones the server took (the first time after a sign-in always, 0 included); unchanged numbers are
 * left out (the server keeps the last ones with their time). Before a sign-out, while the session is still valid, one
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

const same = (a: UnsentWork, b: UnsentWork) => a.operations === b.operations && a.files === b.files && a.oldestAt === b.oldestAt;

/**
 * Which heartbeat carries the numbers: the first after a sign-in, then only a change. `confirm` after the server took
 * them (a heartbeat that failed sends them again next time); `reset` at every sign-in and sign-out.
 */
export function createUnsentReporter() {
  let taken: UnsentWork | null = null;
  return {
    /** The numbers to send now, or undefined when the server already has these. */
    next(now: UnsentWork): UnsentWork | undefined {
      return taken && same(taken, now) ? undefined : now;
    },
    confirm(sent: UnsentWork) {
      taken = sent;
    },
    reset() {
      taken = null;
    },
  };
}
