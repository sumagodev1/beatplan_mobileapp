/**
 * Review of e7b22d3 (4): two equal comments ("ok", "ok") on one task — one entry of the thread stands for one comment
 * only; an entry that carries a client id (server P11-K38) is compared by it and nothing else. The comment's id is a
 * UUID made at the tap and the same on every repetition; the released server refuses unknown fields, so the id is
 * prepared, not sent yet.
 */
import { ApiError } from '../core/api/types';
import { CommentQueue, findInThread, type ThreadEntry } from '../core/mine/commentQueue';
import { SEND_COMMENT_CLIENT_ID } from '../core/mine/api';
import type { QueuedComment } from '../core/mine/reads';

const unknown = () => new ApiError('INTERNAL_ERROR', 'Result unknown', false, { reason: 'RESULT_UNKNOWN' }, 503);

/** A phone and a server; `lose(key)` says which sends reach the server but whose answer is lost / fails. */
function world(lose: (key: string, nth: number) => 'SAVED_ANSWER_LOST' | 'NOT_SAVED' | null) {
  const rows = new Map<string, Record<string, unknown>>();
  let n = 0;
  let now = Date.parse('2026-12-24T04:00:00Z');
  const server: ThreadEntry[] = [];
  const keys: string[] = [];
  const q = new CommentQueue({
    list: async () => [...rows].map(([id, record]) => ({ id, record })),
    put: async (r) => void rows.set(r.id, r.record),
    remove: async (id) => void rows.delete(id),
    uuid: () => `k${++n}`,
    now: () => now,
    send: async (_t, body, key) => {
      keys.push(key);
      const how = lose(key, keys.filter((k) => k === key).length);
      if (how === 'NOT_SAVED') throw new ApiError('NETWORK_ERROR', 'x', true);
      server.push({ id: `h${server.length + 1}`, kind: 'COMMENT', comment: body, actorUserId: 'u1', source: 'MOBILE', at: new Date(now).toISOString() });
      if (how === 'SAVED_ANSWER_LOST') throw unknown();
    },
    readThread: async () => server,
    myUserId: () => 'u1',
  });
  return { q, server, keys, tick: (ms: number) => void (now += ms) };
}
const states = async (q: CommentQueue) => (await q.all()).sort((a, b) => a.id.localeCompare(b.id)).map((c) => c.state);

describe('review of e7b22d3 (4): "ok", "ok"', () => {
  it.each([5 * 60_000, 5 * 3_600_000])('the first saved, the second lost (written %i ms apart): the second is asked about, not counted as sent', async (gap) => {
    const w = world((key) => (key === 'k2' ? 'NOT_SAVED' : null));
    await w.q.add('t', 'ok');
    w.tick(gap);
    await w.q.add('t', 'ok');
    w.tick(3_600_000);
    await w.q.flush(() => true);
    w.tick(60 * 3_600_000);
    await w.q.flush(() => true);
    expect(w.server).toHaveLength(1);
    expect(await states(w.q)).toEqual(['SENT', 'UNCONFIRMED']);
  });

  it('the answer of the first lost, the second never reached the server: the first takes the one entry, the second is asked about', async () => {
    const w = world((key) => (key === 'k1' ? 'SAVED_ANSWER_LOST' : key === 'k2' ? 'NOT_SAVED' : null));
    await w.q.add('t', 'ok');
    await w.q.add('t', 'ok');
    await w.q.flush(() => true); // k1: answer lost; k2 waits behind it (order per task)
    w.tick(60 * 3_600_000);
    await w.q.flush(() => true); // k1 found as h1; k2 goes now and is lost on the way
    w.tick(60 * 3_600_000);
    await w.q.flush(() => true); // k2: the only entry with its text is k1's
    expect(w.server).toHaveLength(1);
    const all = await w.q.all();
    expect(all.map((c) => [c.id, c.state, c.serverEntryId ?? null]).sort()).toEqual([
      ['k1', 'SENT', 'h1'],
      ['k2', 'UNCONFIRMED', null],
    ]);
  });

  it('both reached the server, both answers lost: each is found as its own entry', async () => {
    const w = world(() => 'SAVED_ANSWER_LOST');
    await w.q.add('t', 'ok');
    await w.q.add('t', 'ok');
    await w.q.flush(() => true);
    w.tick(60 * 3_600_000);
    await w.q.flush(() => true);
    w.tick(60 * 3_600_000);
    await w.q.flush(() => true);
    expect(w.server).toHaveLength(2);
    expect((await w.q.all()).map((c) => c.serverEntryId).sort()).toEqual(['h1', 'h2']);
    expect(await states(w.q)).toEqual(['SENT', 'SENT']);
  });

  it('the sent copy is kept while an equal comment still waits to be looked up', async () => {
    const w = world((key) => (key === 'k2' ? 'NOT_SAVED' : null));
    await w.q.add('t', 'ok');
    await w.q.add('t', 'ok');
    await w.q.flush(() => true);
    await w.q.forgetSent(['k1']); // the thread was read again
    expect((await w.q.all()).map((c) => c.id).sort()).toEqual(['k1', 'k2']);
    w.tick(60 * 3_600_000);
    await w.q.flush(() => true);
    expect(await states(w.q)).toEqual(['SENT', 'UNCONFIRMED']);
  });
});

describe('review of e7b22d3 (4): the client id', () => {
  const c = (more: Partial<QueuedComment> = {}): QueuedComment => ({ id: '6f1c1b9e-0000-4000-8000-000000000001', taskId: 't', body: 'ok', createdAt: '2026-12-24T04:00:00.000Z', state: 'WAITING', errorCode: null, errorDetails: null, sentAt: null, unknownSince: 1, ...more });
  const e = (more: Partial<ThreadEntry> = {}): ThreadEntry => ({ id: 'h1', kind: 'COMMENT', comment: 'ok', actorUserId: 'u1', source: 'MOBILE', at: '2026-12-24T04:00:01.000Z', ...more });
  it('an entry with the comment id is it, whatever else it says', () => {
    expect(findInThread([e({ clientId: c().id, comment: 'edited', at: '2026-12-01T00:00:00.000Z' })], c(), [c()], 'u1')).toBe('h1');
  });
  it('an entry with another id is never it, even with the same text', () => {
    expect(findInThread([e({ clientId: '6f1c1b9e-0000-4000-8000-000000000002' })], c(), [c()], 'u1')).toBeNull();
  });
  it('the id is prepared, not sent: the released server refuses unknown fields', () => {
    expect(SEND_COMMENT_CLIENT_ID).toBe(false);
  });
});

describe('sent in the order written, whatever the clock and the ids say', () => {
  function queue(rows: Map<string, Record<string, unknown>>) {
    const clock = { now: Date.parse('2026-12-30T04:00:00Z'), fail: false };
    const sent: string[] = [];
    let n = 100;
    const q = new CommentQueue({
      list: async () => [...rows].sort(([a], [b]) => a.localeCompare(b)).map(([id, record]) => ({ id, record })),
      put: async (r) => void rows.set(r.id, r.record),
      remove: async (id) => void rows.delete(id),
      uuid: () => `k${--n}`, // the later comment has the smaller id
      now: () => clock.now,
      send: async (_t, body) => {
        if (clock.fail) throw unknown();
        sent.push(body);
      },
    });
    return { q, clock, sent };
  }

  it('three within one millisecond, also after the first was tried and rewritten', async () => {
    const { q, clock, sent } = queue(new Map());
    await Promise.all(['one', 'two', 'three'].map((b) => q.add('t', b)));
    expect((await q.all()).map((c) => c.body)).toEqual(['one', 'two', 'three']);
    clock.fail = true;
    await q.flush(() => true);
    clock.fail = false;
    await q.flush(() => true);
    expect(sent).toEqual(['one', 'two', 'three']);
  });

  it('the clock set back in between; a comment of an older build (without a number) goes first', async () => {
    const old = { taskId: 't', body: 'old build', createdAt: '2026-12-30T03:00:00.000Z', state: 'WAITING', errorCode: null, errorDetails: null, sentAt: null };
    const { q, clock, sent } = queue(new Map([['k0', old]]));
    await q.add('t', 'one');
    clock.now -= 5 * 3_600_000;
    await q.add('t', 'two');
    await q.flush(() => true);
    expect(sent).toEqual(['old build', 'one', 'two']);
  });
});
