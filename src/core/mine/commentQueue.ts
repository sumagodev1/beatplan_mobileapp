/**
 * Task comments written on the phone (PHASE10 §11.9.3). The server takes comments on their own route, not through sync
 * push, so they wait in their own small queue in the encrypted database (wiped with the rest of the session):
 *  - saved before any network call; the id is the Idempotency-Key, so a resend never doubles a comment;
 *  - sent in the order written after each sync; a connection problem leaves the rest waiting;
 *  - a refusal stays visible as failed, with its reason, until the person retries or removes it.
 */
import { ApiError } from '../api/types';
import { HELD_CODES } from '../sync/types';
import { queuedCommentSchema, type QueuedComment } from './reads';

export const COMMENT_QUEUE = 'task_comment_queue';

type Row = { entity: string; id: string; dataset: string; version: number | null; record: Record<string, unknown> };
export type CommentQueueDeps = {
  list(): Promise<{ id: string; record: Record<string, unknown> }[]>;
  put(row: Row): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  send(taskId: string, body: string, key: string): Promise<unknown>;
  uuid(): string;
  now(): number;
};

const stays = (e: unknown) =>
  !(e instanceof ApiError) || e.retryable || e.code === 'NETWORK_ERROR' || e.code === 'UNAUTHENTICATED' || HELD_CODES.includes(e.code);

export class CommentQueue {
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly deps: CommentQueueDeps) {}

  /** Everything on the phone, oldest first. */
  async all(): Promise<QueuedComment[]> {
    const out: QueuedComment[] = [];
    for (const r of await this.deps.list()) {
      const p = queuedCommentSchema.safeParse(r.record);
      if (p.success) out.push({ ...p.data, id: r.id });
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async unsent(): Promise<QueuedComment[]> {
    return (await this.all()).filter((c) => c.state !== 'SENT');
  }
  private write({ id, ...record }: QueuedComment) {
    return this.deps.put({ entity: COMMENT_QUEUE, id, dataset: COMMENT_QUEUE, version: null, record });
  }
  async add(taskId: string, body: string): Promise<void> {
    await this.write({ id: this.deps.uuid(), taskId, body, createdAt: new Date(this.deps.now()).toISOString(), state: 'WAITING', errorCode: null, errorDetails: null, sentAt: null });
  }
  async retry(id: string): Promise<void> {
    const c = (await this.all()).find((x) => x.id === id);
    if (c?.state === 'FAILED') await this.write({ ...c, state: 'WAITING', errorCode: null, errorDetails: null });
  }
  /** Only a refused comment can be removed: a waiting one may already be on its way. */
  async discard(id: string): Promise<void> {
    const c = (await this.all()).find((x) => x.id === id);
    if (c?.state === 'FAILED') await this.deps.remove(id);
  }
  /** The server's thread was read again: comments sent before that read began are in it now. */
  async forgetSent(ids: readonly string[]): Promise<void> {
    for (const id of ids) await this.deps.remove(id);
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
    for (const c of (await this.all()).filter((x) => x.state === 'WAITING')) {
      if (!live()) break;
      try {
        await this.deps.send(c.taskId, c.body, c.id);
      } catch (e) {
        if (stays(e)) break;
        if (!live()) break;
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
