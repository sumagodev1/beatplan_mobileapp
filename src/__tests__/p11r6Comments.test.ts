/**
 * Round 6 (6): a comment that has only had unclear answers for about a day is not asked about before the task's
 * thread was read once: when the comment is in it, it was saved — done, nobody is asked, nothing is posted twice.
 */
import { ApiError } from '../core/api/types';
import { CommentQueue, findInThread, THREAD_CLOCK_SKEW_MS, type ThreadEntry } from '../core/mine/commentQueue';
import type { QueuedComment } from '../core/mine/reads';

const unknown = () => new ApiError('INTERNAL_ERROR', 'Result unknown', false, { reason: 'RESULT_UNKNOWN' }, 503);
const yes = () => true;
const DAY = 24 * 3_600_000;

function setup(found?: (c: { body: string }) => Promise<boolean>) {
  const rows = new Map<string, Record<string, unknown>>();
  let n = 0;
  const clock = { now: Date.parse('2026-12-24T06:00:00Z') };
  const sent: string[] = [];
  let fail: ApiError | null = unknown();
  const lookups: string[] = [];
  const q = new CommentQueue({
    list: async () => [...rows].map(([id, record]) => ({ id, record })),
    put: async (r) => void rows.set(r.id, r.record),
    remove: async (id) => void rows.delete(id),
    send: async (_t, body) => {
      sent.push(body);
      if (fail) throw fail;
    },
    ...(found
      ? {
          // the thread holds the comment (as an entry the server wrote) when `found` says so
          readThread: async () => {
            const c = [...rows.values()].find((r) => r.state === 'WAITING' && r.unknownSince != null) as { body: string; createdAt: string } | undefined;
            if (!c) return [];
            lookups.push(c.body);
            return (await found(c)) ? [{ id: `h-${c.body}`, kind: 'COMMENT', comment: c.body, at: new Date(Date.parse(c.createdAt) + 1000).toISOString() }] : [];
          },
        }
      : {}),
    uuid: () => `k${++n}`,
    now: () => (clock.now += 1000),
  });
  return { q, clock, sent, lookups, answer: (e: ApiError | null) => (fail = e) };
}
const states = async (q: CommentQueue) => Object.fromEntries((await q.all()).map((c) => [c.body, c.state]));

describe('round 6 (6): before "could not be confirmed", the thread is read once', () => {
  it('the comment is in the thread: done (SENT), not asked, not posted again; read once', async () => {
    const t = setup(async () => true);
    await t.q.add('t1', 'one');
    await t.q.add('t1', 'two');
    await t.q.flush(yes);
    t.clock.now += DAY;
    t.answer(null);
    t.sent.length = 0;
    const touched = await t.q.flush(yes);
    expect(t.lookups).toEqual(['one']);
    expect(touched).toEqual(['t1']);
    expect(t.sent).toEqual(['two']); // the one behind it goes now; 'one' is not posted a second time
    expect(await states(t.q)).toEqual({ one: 'SENT', two: 'SENT' });
  });

  it('not in the thread: asked ("could not be confirmed") as before', async () => {
    const t = setup(async () => false);
    await t.q.add('t1', 'one');
    await t.q.flush(yes);
    t.clock.now += DAY;
    t.sent.length = 0;
    await t.q.flush(yes);
    expect(t.lookups).toEqual(['one']);
    expect(t.sent).toEqual([]);
    expect(await states(t.q)).toEqual({ one: 'UNCONFIRMED' });
    await t.q.flush(yes);
    expect(t.lookups).toEqual(['one']); // once: an unconfirmed comment waits for the person
  });

  it('the thread cannot be read now (connection): nothing asked, nothing sent; a later read that works decides', async () => {
    let read: () => Promise<boolean> = async () => {
      throw new ApiError('NETWORK_ERROR', 'x', true);
    };
    const t = setup(() => read());
    await t.q.add('t1', 'one');
    await t.q.flush(yes);
    t.clock.now += DAY;
    t.sent.length = 0;
    await t.q.flush(yes);
    expect(t.sent).toEqual([]);
    expect(await states(t.q)).toEqual({ one: 'WAITING' });
    read = async () => true;
    await t.q.flush(yes);
    expect(t.sent).toEqual([]);
    expect(await states(t.q)).toEqual({ one: 'SENT' });
  });

  it('a session or app answer stops the run; the thread refused (not retryable) cannot confirm it: asked', async () => {
    let read: () => Promise<boolean> = async () => {
      throw new ApiError('UNAUTHENTICATED', 'x', false);
    };
    const t = setup(() => read());
    await t.q.add('t1', 'one');
    await t.q.add('t2', 'other');
    await t.q.flush(yes);
    t.clock.now += DAY;
    await t.q.flush(yes);
    expect(t.lookups).toEqual(['one']); // stopped at the first
    expect(await states(t.q)).toEqual({ one: 'WAITING', other: 'WAITING' });
    read = async () => {
      throw new ApiError('FORBIDDEN', 'x', false);
    };
    await t.q.flush(yes);
    expect(await states(t.q)).toEqual({ one: 'UNCONFIRMED', other: 'UNCONFIRMED' });
  });
});

describe('round 6 (6): is the comment in the thread?', () => {
  const c: QueuedComment = { id: 'q-1', taskId: 't1', body: '  Shop closed, back at 4 ', createdAt: '2026-12-24T06:00:00.000Z', state: 'WAITING', errorCode: null, errorDetails: null, sentAt: null, unknownSince: 1 };
  const entry = (more: Partial<ThreadEntry> = {}): ThreadEntry => ({ id: 'h-1', kind: 'COMMENT', comment: 'Shop closed, back at 4', actorUserId: 'u-1', source: 'MOBILE', at: '2026-12-24T06:00:05.000Z', ...more });
  const threadHasComment = (h: ThreadEntry[], q: QueuedComment, me: string) => findInThread(h, q, [q], me) !== null;
  it('the same text by this person from the phone, saved after it was written', () => {
    expect(threadHasComment([entry()], c, 'u-1')).toBe(true);
    expect(threadHasComment([entry({ at: new Date(Date.parse(c.createdAt) - THREAD_CLOCK_SKEW_MS + 1000).toISOString() })], c, 'u-1')).toBe(true); // server clock a little behind
    expect(threadHasComment([entry({ actorUserId: undefined, source: undefined })], c, 'u-1')).toBe(true); // a thread that names neither
  });
  it('not: another text, another person, from the web, long before, or not a comment', () => {
    expect(threadHasComment([entry({ comment: 'Shop closed' })], c, 'u-1')).toBe(false);
    expect(threadHasComment([entry({ actorUserId: 'u-2' })], c, 'u-1')).toBe(false);
    expect(threadHasComment([entry({ source: 'WEB' })], c, 'u-1')).toBe(false);
    expect(threadHasComment([entry({ at: '2026-12-23T06:00:00.000Z' })], c, 'u-1')).toBe(false);
    expect(threadHasComment([entry({ kind: 'TRANSITION' })], c, 'u-1')).toBe(false);
    expect(threadHasComment([], c, 'u-1')).toBe(false);
  });
});
