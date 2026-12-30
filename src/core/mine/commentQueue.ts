/**
 * Task comments written on the phone (PHASE10 §11.9.3). The server takes comments on their own route, not through sync
 * push, so they wait in their own small queue in the encrypted database (wiped with the rest of the session):
 *  - saved before any network call; the id is the Idempotency-Key, so a resend never doubles a comment;
 *  - sent in the order written after each sync; a connection, app, session or organization problem leaves all waiting;
 *  - a server fault on one comment holds back only the later comments of the same task;
 *  - a refusal stays visible as failed, with its reason, until the person retries or removes it;
 *  - one that has only got RESULT_UNKNOWN for about a day (the server forgets its key after 24 h) is no longer sent by
 *    itself: UNCONFIRMED, "Could not be confirmed yet", until the person sends it again or removes it. Before that the
 *    task's thread is read once (round 6, 6): the comment is in it → it was saved (SENT), nobody is asked. An entry
 *    with the comment's client id is it (P11-K38); without ids, one entry of the thread stands for one comment only.
 */
import { ApiError, isAlreadySaved, isResultUnknown, RESULT_UNKNOWN_ASK_AFTER_MS, type ErrorCode } from '../api/types';
import { isMobileAccessForbidden } from '../authz';
import { HELD_CODES } from '../sync/types';
import { inOrderWritten, queuedCommentSchema, type QueuedComment } from './reads';

export const COMMENT_QUEUE = 'task_comment_queue';

type Row = { entity: string; id: string; dataset: string; version: number | null; record: Record<string, unknown> };
/** A sent comment is in the server's thread; its copy here only bridges the time until that thread is read again. */
export const SENT_KEEP_MS = 7 * 86_400_000;
export type CommentQueueDeps = {
  list(): Promise<{ id: string; record: Record<string, unknown> }[]>;
  put(row: Row): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  send(taskId: string, body: string, key: string): Promise<unknown>;
  /**
   * Round 6 (6): the task's thread as the server has it now (throws when it cannot be read). Optional: without it a
   * comment is asked about as before.
   */
  readThread?(taskId: string): Promise<readonly ThreadEntry[]>;
  /** The signed-in person (the author of the comments on this phone). */
  myUserId?(): string | null;
  uuid(): string;
  now(): number;
};

/**
 * Answers about the app, the session, the organization or the connection, not about one comment: every comment would
 * get the same answer, so all of them keep waiting (review 2 no. 7). They go by themselves with the first sync after
 * the update, the maintenance, the new sign-in or the restored access.
 */
const STOP_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'FORCE_UPDATE_REQUIRED', 'MAINTENANCE_BLOCKED', 'UNAUTHENTICATED', 'TOKEN_EXPIRED', 'ACCOUNT_INACTIVE', 'ACCOUNT_LOCKED',
  'TENANT_SUSPENDED', 'CHANNEL_NOT_ALLOWED', 'DEVICE_NOT_ALLOWED', 'DEVICE_REVOKED', 'RATE_LIMITED', 'TIMEOUT',
  'PERSON_MISMATCH', // P11-C82: somebody else is signed in at the server: all of them wait for their own person
]);
type Answer = 'STOP' | 'SKIP_TASK' | 'REFUSED' | 'SAVED';
/** May the server have saved it? RESULT_UNKNOWN, a timeout, a lost connection or an answer we could not read. */
function unclearResult(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true;
  return isResultUnknown(e) || e.code === 'TIMEOUT' || e.code === 'NETWORK_ERROR';
}
function answerOf(e: unknown): Answer {
  if (!(e instanceof ApiError)) return 'SKIP_TASK';
  // backend b2e4d64: the first attempt with this key (the comment id) was saved — sent, not refused
  if (isAlreadySaved(e)) return 'SAVED';
  // backend 58f69c9: not known whether it was saved — it keeps waiting and goes again with the same key (the server's
  // key then answers it), never marked refused
  if (isResultUnknown(e)) return 'SKIP_TASK';
  if (STOP_CODES.has(e.code) || HELD_CODES.includes(e.code) || isMobileAccessForbidden(e.code, e.details)) return 'STOP';
  // NETWORK_ERROR with a status is a 5xx without our error body: the server was reached and failed on this request.
  if (e.code === 'NETWORK_ERROR' && !e.status) return 'STOP';
  return e.retryable || e.code === 'NETWORK_ERROR' ? 'SKIP_TASK' : 'REFUSED';
}

/** Round 6 (6): how far the server's clock may be behind the phone's when a comment is looked for in its thread. */
export const THREAD_CLOCK_SKEW_MS = 10 * 60_000;
export type ThreadEntry = { id: string; kind: string; comment: string | null; actorUserId?: string | null; source?: string | null; clientId?: string | null; at: string };
/**
 * Round 6 (6) / review of e7b22d3 (4): the entry of the task's thread that is this comment, or null.
 *  - An entry that carries a client id (server P11-K38) is compared by it and nothing else: the comment's id.
 *  - Entries without one are told by what they say: a COMMENT with the same text, by this person (when the thread
 *    names the author), from the phone (when it names the source), saved after the comment was written (allowing for
 *    the server's clock) — and one entry stands for one comment only: entries another comment on the phone was found
 *    as are not used, and each comment of the same task with the same text already sent (its entry not known) takes
 *    one of them. Only an entry left over is this comment. ("ok", "ok": the first sent, the second lost → the one
 *    entry is the first one's; the second is asked about.)
 */
export function findInThread(history: readonly ThreadEntry[], c: QueuedComment, phone: readonly QueuedComment[], myUserId: string | null): string | null {
  const comments = history.filter((h) => h.kind === 'COMMENT');
  const byId = comments.find((h) => !!h.clientId && h.clientId === c.id);
  if (byId) return byId.id;
  const since = Date.parse(c.createdAt) - THREAD_CLOCK_SKEW_MS;
  const body = c.body.trim();
  const others = phone.filter((o) => o.id !== c.id);
  const taken = new Set(others.map((o) => o.serverEntryId).filter((x): x is string => !!x));
  const candidates = comments.filter(
    (h) =>
      !h.clientId &&
      !taken.has(h.id) &&
      (h.comment ?? '').trim() === body &&
      (h.actorUserId == null || myUserId == null || h.actorUserId === myUserId) &&
      (h.source == null || h.source === 'MOBILE') &&
      !(Date.parse(h.at) < since),
  );
  const sentTwins = others.filter((o) => o.taskId === c.taskId && o.state === 'SENT' && !o.serverEntryId && o.body.trim() === body).length;
  if (candidates.length <= sentTwins) return null;
  return [...candidates].sort((a, b) => b.at.localeCompare(a.at))[0]!.id; // the newest left over
}

export class CommentQueue {
  private tail: Promise<void> = Promise.resolve();
  private adding: Promise<void> = Promise.resolve();
  constructor(private readonly deps: CommentQueueDeps) {}

  /** Everything on the phone, oldest first. */
  async all(): Promise<QueuedComment[]> {
    const out: QueuedComment[] = [];
    for (const r of await this.deps.list()) {
      const p = queuedCommentSchema.safeParse(r.record);
      if (p.success) out.push({ ...p.data, id: r.id });
    }
    return out.sort(inOrderWritten);
  }
  async unsent(): Promise<QueuedComment[]> {
    return (await this.all()).filter((c) => c.state !== 'SENT');
  }
  private write({ id, ...record }: QueuedComment) {
    return this.deps.put({ entity: COMMENT_QUEUE, id, dataset: COMMENT_QUEUE, version: null, record });
  }
  /** One after the other: each comment gets the next number. */
  add(taskId: string, body: string): Promise<void> {
    const run = this.adding.then(() => this.addNext(taskId, body));
    this.adding = run.catch(() => undefined);
    return run;
  }
  private async addNext(taskId: string, body: string): Promise<void> {
    const no = Math.max(0, ...(await this.all()).map((c) => c.no ?? 0)) + 1;
    await this.write({ no, id: this.deps.uuid(), taskId, body, createdAt: new Date(this.deps.now()).toISOString(), state: 'WAITING', errorCode: null, errorDetails: null, sentAt: null, unknownSince: null });
  }
  /** A refused one, or one that could not be confirmed (the person chose to send it again: it may then show twice). */
  async retry(id: string): Promise<void> {
    const c = (await this.all()).find((x) => x.id === id);
    if (c?.state === 'FAILED' || c?.state === 'UNCONFIRMED') await this.write({ ...c, state: 'WAITING', errorCode: null, errorDetails: null, unknownSince: null });
  }
  /** Only a refused or unconfirmed comment can be removed: a waiting one may already be on its way. */
  async discard(id: string): Promise<void> {
    const c = (await this.all()).find((x) => x.id === id);
    if (c?.state === 'FAILED' || c?.state === 'UNCONFIRMED') await this.deps.remove(id);
  }
  /**
   * The server's thread was read again: comments sent before that read began are in it now. Review of e7b22d3 (4): a
   * sent copy stays while a comment of its task with the same text still waits to be looked up (it says which thread
   * entry is already taken).
   */
  async forgetSent(ids: readonly string[]): Promise<void> {
    const all = await this.all();
    const pending = all.filter((c) => c.state === 'WAITING' && c.unknownSince != null);
    for (const id of ids) {
      const c = all.find((x) => x.id === id);
      if (c && pending.some((p) => p.taskId === c.taskId && p.body.trim() === c.body.trim())) continue;
      await this.deps.remove(id);
    }
  }

  /**
   * Send what waits. Runs one after the other; returns the tasks whose comments changed. `live` turns false when the
   * session that started the run ends: nothing more is sent or written then.
   */
  flush(live: () => boolean): Promise<string[]> {
    const run = this.tail.then(() => this.sendAll(live));
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }
  private async sendAll(live: () => boolean): Promise<string[]> {
    const touched = new Set<string>();
    const held = new Set<string>(); // tasks with a comment that could not go now: their later ones wait, in order
    const all = await this.all();
    const old = this.deps.now() - SENT_KEEP_MS;
    // Review 2 no. 23: threads nobody opens again would keep their sent copies for ever.
    if (live()) await this.forgetSent(all.filter((c) => c.state === 'SENT' && (c.sentAt ?? 0) < old).map((c) => c.id));
    for (const c of all.filter((x) => x.state === 'WAITING' || x.state === 'UNCONFIRMED')) {
      if (!live()) break;
      if (held.has(c.taskId)) continue;
      // Third review of 12f7f38 (9): waits for the person's decision; the later comments of its task wait behind it
      if (c.state === 'UNCONFIRMED') {
        held.add(c.taskId);
        continue;
      }
      if (c.unknownSince != null && this.deps.now() - c.unknownSince >= RESULT_UNKNOWN_ASK_AFTER_MS) {
        // Round 6 (6): before asking, the task's thread is read once: the comment is there → it was saved.
        let found: string | null = null;
        if (this.deps.readThread) {
          try {
            found = findInThread(await this.deps.readThread(c.taskId), c, await this.all(), this.deps.myUserId?.() ?? null);
          } catch (e) {
            // not readable now (connection, session, app): asked later, after a read that worked; a refusal to show
            // the thread cannot confirm it — asked now
            if (unclearResult(e) || answerOf(e) === 'STOP') {
              held.add(c.taskId);
              if (answerOf(e) === 'STOP') break;
              continue;
            }
          }
        }
        if (!live()) break;
        if (found) {
          await this.write({ ...c, state: 'SENT', sentAt: this.deps.now(), serverEntryId: found });
          touched.add(c.taskId);
          continue;
        }
        await this.write({ ...c, state: 'UNCONFIRMED' });
        touched.add(c.taskId);
        held.add(c.taskId);
        continue;
      }
      try {
        await this.deps.send(c.taskId, c.body, c.id);
      } catch (e) {
        // Round 5 (4): the 23 hours run from the first try whose result is unclear — RESULT_UNKNOWN, but also a timeout
        // or a lost connection (the request may have reached the server and been saved under this key).
        if (unclearResult(e) && live() && c.unknownSince == null) await this.write({ ...c, unknownSince: this.deps.now() });
        if (isResultUnknown(e) && live()) {
          held.add(c.taskId);
          continue;
        }
        const answer = answerOf(e);
        if (answer === 'SAVED' && live()) {
          // the task's thread is read again by the caller (touched), so the saved comment shows from the server
          await this.write({ ...c, state: 'SENT', sentAt: this.deps.now() });
          touched.add(c.taskId);
          continue;
        }
        if (answer === 'STOP' || !live()) break;
        if (answer === 'SKIP_TASK') {
          held.add(c.taskId);
          continue;
        }
        const err = e as ApiError;
        await this.write({ ...c, state: 'FAILED', errorCode: err.code, errorDetails: err.details && typeof err.details === 'object' && !Array.isArray(err.details) ? (err.details as Record<string, unknown>) : null });
        touched.add(c.taskId);
        continue;
      }
      if (!live()) break;
      await this.write({ ...c, state: 'SENT', sentAt: this.deps.now() });
      touched.add(c.taskId);
    }
    return [...touched];
  }
}
