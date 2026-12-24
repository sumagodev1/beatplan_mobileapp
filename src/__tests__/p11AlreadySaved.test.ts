/**
 * Backend b2e4d64 / 58f69c9 (P11-K25..K27), the phone's queues:
 *  - 409 CONFLICT reason ALREADY_SAVED (retryable false): the first attempt with this key was saved → done, never refused;
 *  - 503 INTERNAL_ERROR reason RESULT_UNKNOWN: not known whether it was saved → never dropped or refused: retryable →
 *    the same key again; otherwise the server's state decides.
 * Comment queue, upload queue and GPS batches here; profile confirmation, tracking consent and the location disclosure
 * in p11Gaps (they need the app).
 */
import i18n from '../i18n';
import { ApiError } from '../core/api/types';
import { describeError } from '../core/api/errorText';
import { createHttpClient, type HttpContext } from '../core/api/http';
import { CommentQueue } from '../core/mine/commentQueue';
import { FileUploadQueue, MemoryFileRefStore, type FileTransport } from '../core/fieldwork/files';
import { GpsBuffer, MemorySampleStore, type BatchWire } from '../core/tracking/buffer';
import type { BackgroundSample } from '../core/native/types';

const saved = () => new ApiError('CONFLICT', 'Already saved', false, { reason: 'ALREADY_SAVED' }, 409);
const unknown = (retryable: boolean) => new ApiError('INTERNAL_ERROR', 'Result unknown', retryable, { reason: 'RESULT_UNKNOWN' }, 503);

describe('the words', () => {
  it('ALREADY_SAVED reads as done; RESULT_UNKNOWN says whether trying again is safe (en, hi, mr)', () => {
    expect(describeError(saved())).toEqual({ key: 'errors.alreadySaved' });
    expect(describeError(unknown(true))).toEqual({ key: 'errors.resultUnknown' });
    expect(describeError(unknown(false))).toEqual({ key: 'errors.resultUnknownCheck' });
    for (const k of ['errors.alreadySaved', 'errors.resultUnknown', 'errors.resultUnknownCheck'])
      for (const lng of ['en', 'hi', 'mr']) expect(i18n.t(k, { lng })).not.toBe(k);
    // an ordinary conflict is not "already saved"
    expect(describeError(new ApiError('CONFLICT', 'x', false, undefined, 409))).not.toEqual({ key: 'errors.alreadySaved' });
  });
  it('http: an ALREADY_SAVED answer tells the app to read the current state', async () => {
    const onAlreadySaved = jest.fn();
    const ctx: HttpContext = {
      baseUrl: 'https://api', platform: 'android', appVersion: '1.0.0', buildNumber: 7, getOrgCode: () => 'DEMO', getDeviceId: () => 'dev-1', getAccessToken: () => 'tok',
      refresh: async () => ({ rejected: true, code: 'UNAUTHENTICATED' }), onBlocked: jest.fn(), uuid: () => 'req-1', onAlreadySaved,
      fetchImpl: (async () => ({ status: 409, json: async () => ({ success: false, error: { code: 'CONFLICT', message: 'saved', retryable: false, details: { reason: 'ALREADY_SAVED' } }, meta: {} }) })) as unknown as typeof fetch,
    };
    await expect(createHttpClient(ctx).request('/mobile/x', { method: 'POST', idempotencyKey: 'k1' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(onAlreadySaved).toHaveBeenCalledWith('/mobile/x');
  });
});

describe('comment queue', () => {
  let clock = 0;
  function setup(send: (task: string, body: string, key: string) => Promise<unknown>) {
    const rows = new Map<string, Record<string, unknown>>();
    let n = 0;
    clock = Date.parse('2026-12-24T06:00:00Z');
    const q = new CommentQueue({
      list: async () => [...rows].map(([id, record]) => ({ id, record })),
      put: async (r) => void rows.set(r.id, r.record),
      remove: async (id) => void rows.delete(id),
      send, uuid: () => `k${++n}`, now: () => (clock += 1000),
    });
    return q;
  }
  it('third review of 12f7f38 (9): only RESULT_UNKNOWN for about a day → "could not be confirmed", never sent again by itself', async () => {
    const sent: string[] = [];
    let answer: ApiError | null = unknown(false);
    const q = setup(async (_t, body) => {
      sent.push(body);
      if (answer) throw answer;
    });
    await q.add('t1', 'one');
    await q.add('t1', 'two');
    await q.add('t2', 'other task');
    answer = unknown(false);
    await q.flush(yes);
    expect(sent).toEqual(['one', 'other task']); // 'two' waits behind 'one' of its task
    sent.length = 0;
    clock += 22 * 3_600_000;
    answer = unknown(true);
    await q.flush(yes);
    expect(sent).toEqual(['one', 'other task']); // still within the server's memory of the key: sent again
    sent.length = 0;
    clock += 2 * 3_600_000; // about a day since the first unknown answer
    const touched = await q.flush(yes);
    expect(sent).toEqual([]); // nothing posted a second time without a question
    expect(touched.sort()).toEqual(['t1', 't2']);
    const byBody = Object.fromEntries((await q.all()).map((c) => [c.body, c.state]));
    expect(byBody).toEqual({ one: 'UNCONFIRMED', two: 'WAITING', 'other task': 'UNCONFIRMED' });
    expect((await q.unsent()).length).toBe(3); // still counts as work on the phone
    await q.flush(yes);
    expect(sent).toEqual([]);
    // the person decides: send 'one' again (then 'two' follows), remove 'other task'
    answer = null;
    const one = (await q.all()).find((c) => c.body === 'one')!;
    const other = (await q.all()).find((c) => c.body === 'other task')!;
    await q.retry(one.id);
    await q.discard(other.id);
    await q.flush(yes);
    expect(sent).toEqual(['one', 'two']);
    expect((await q.all()).map((c) => [c.body, c.state])).toEqual([['one', 'SENT'], ['two', 'SENT']]);
  });
  it.each([
    ['a timeout', new ApiError('TIMEOUT', 'x', true)],
    ['a lost connection', new ApiError('NETWORK_ERROR', 'x', true)],
  ])('round 5 (4): %s on Friday, then a weekend → asked, not posted a second time', async (_n, first) => {
    const keys: string[] = [];
    let fail: ApiError | null = first;
    const q = setup(async (_t, _b, key) => {
      keys.push(key);
      if (fail) throw fail;
    });
    await q.add('t1', 'one');
    await q.flush(yes);
    expect(keys).toHaveLength(1);
    clock += 60 * 3_600_000;
    fail = null;
    await q.flush(yes);
    expect(keys).toHaveLength(1); // the server may have forgotten the key: no second post without a question
    expect((await q.all()).map((c) => c.state)).toEqual(['UNCONFIRMED']);
  });
  it('round 5 (4): a clear refusal or a busy server (nothing saved) starts no clock', async () => {
    let fail: ApiError | null = new ApiError('INTERNAL_ERROR', 'busy', true, { reason: 'SERVER_BUSY' }, 503);
    const q = setup(async () => {
      if (fail) throw fail;
    });
    await q.add('t1', 'one');
    await q.flush(yes);
    clock += 60 * 3_600_000;
    fail = null;
    await q.flush(yes);
    expect((await q.all()).map((c) => c.state)).toEqual(['SENT']);
  });
  it('third review of 12f7f38 (9): an answer after the unknown ones within the day — no question', async () => {
    let answer: ApiError | null = unknown(false);
    const q = setup(async () => {
      if (answer) throw answer;
    });
    await q.add('t1', 'one');
    await q.flush(yes);
    clock += 20 * 3_600_000;
    answer = saved();
    await q.flush(yes);
    clock += 10 * 3_600_000;
    await q.flush(yes);
    expect((await q.all()).map((c) => c.state)).toEqual(['SENT']);
  });
  const yes = () => true;
  it('ALREADY_SAVED: sent (not failed), and the task is reported so its thread is read again', async () => {
    const q = setup(async () => Promise.reject(saved()));
    await q.add('t1', 'one');
    expect(await q.flush(yes)).toEqual(['t1']);
    expect((await q.all()).map((c) => c.state)).toEqual(['SENT']);
  });
  it('RESULT_UNKNOWN (retryable or not): keeps waiting and goes again with the same key; never failed', async () => {
    const keys: string[] = [];
    let answer: ApiError | null = unknown(false);
    const q = setup(async (_t, _b, key) => {
      keys.push(key);
      if (answer) throw answer;
    });
    await q.add('t1', 'one');
    await q.flush(yes);
    expect((await q.unsent()).map((c) => c.state)).toEqual(['WAITING']);
    answer = unknown(true);
    await q.flush(yes);
    expect((await q.unsent()).map((c) => c.state)).toEqual(['WAITING']);
    answer = null;
    await q.flush(yes);
    expect(keys).toEqual(['k1', 'k1', 'k1']);
    expect(await q.unsent()).toEqual([]);
  });
});

describe('upload queue', () => {
  const file = (id: string) => ({ id, purpose: 'TASK_EVIDENCE' as const, localUri: `file:///${id}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), parentType: null, parentId: null });
  /** The server's row exists from the presign on (PENDING_UPLOAD); only a complete that was saved makes it READY. */
  function setup(presign: () => Promise<unknown>, complete: () => Promise<{ status: string }>, onServer: () => string | null) {
    const store = new MemoryFileRefStore();
    const calls = { keys: [] as string[], puts: 0, completes: 0 };
    const t = {
      presign: async (_b: unknown, key: string) => {
        calls.keys.push(key);
        return presign();
      },
      put: async () => void calls.puts++,
      complete: async () => {
        calls.completes++;
        return complete();
      },
      get: async () => {
        const s = onServer();
        if (!s) throw new ApiError('NOT_FOUND', 'x', false, undefined, 404);
        return { status: s };
      },
    } as unknown as FileTransport;
    const q = new FileUploadQueue({ store, transport: t, parentSynced: async () => true, uuid: () => 'u', now: () => 1_000, jitter: () => 1 });
    return { store, q, calls };
  }
  const ticket = async () => ({ url: 'mock://x', headers: {}, status: 'PENDING_UPLOAD' });
  it('ALREADY_SAVED at complete: the server has the file READY → uploaded, not failed', async () => {
    const { store, q } = setup(ticket, () => Promise.reject(saved()), () => 'READY');
    await q.add(file('f1'));
    expect((await q.run({ force: true })).uploaded).toBe(1);
    expect((await store.get('f1'))?.status).toBe('UPLOADED');
  });
  it('third review (1): RESULT_UNKNOWN at complete, the server row only PENDING_UPLOAD → not uploaded; next time PUT again under a new key', async () => {
    let answer: ApiError | null = unknown(false);
    const { store, q, calls } = setup(ticket, () => (answer ? Promise.reject(answer) : Promise.resolve({ status: 'READY' })), () => 'PENDING_UPLOAD');
    await q.add(file('f2'));
    const r = await q.run({ force: true });
    expect(r).toMatchObject({ uploaded: 0, failed: 0 });
    expect((await store.get('f2'))?.status).toBe('PENDING_UPLOAD');
    answer = null;
    // the staging object is gone after a rolled-back complete: the photo is sent again, not only complete
    expect((await q.run({ force: true })).uploaded).toBe(1);
    expect(calls.puts).toBe(2);
    expect(calls.completes).toBe(2);
    expect(new Set(calls.keys).size).toBe(2);
  });
  it('round 5 (8): every try the server could not confirm is counted on the file; other failures are not', async () => {
    let answer: ApiError = unknown(false);
    const { store, q } = setup(ticket, () => Promise.reject(answer), () => 'PENDING_UPLOAD');
    await q.add(file('f5'));
    for (let i = 0; i < 5; i++) await q.run({ force: true });
    expect((await store.get('f5'))?.unconfirmedTries).toBe(5);
    answer = new ApiError('NETWORK_ERROR', 'x', true);
    await q.run({ force: true });
    expect((await store.get('f5'))?.unconfirmedTries).toBe(5);
    expect((await store.get('f5'))?.status).toBe('PENDING_UPLOAD');
  });
  it('third review (1): ALREADY_SAVED / RESULT_UNKNOWN at the presign with the row PENDING_UPLOAD → waits, never UPLOADED', async () => {
    for (const err of [saved(), unknown(true)]) {
      let fail = true;
      const { store, q, calls } = setup(() => (fail ? Promise.reject(err) : ticket()), async () => ({ status: 'READY' }), () => 'PENDING_UPLOAD');
      await q.add(file('f3'));
      await q.run({ force: true });
      expect((await store.get('f3'))?.status).toBe('PENDING_UPLOAD');
      fail = false;
      await q.run({ force: true });
      expect((await store.get('f3'))?.status).toBe('UPLOADED');
      expect(calls.puts).toBe(1);
      expect(new Set(calls.keys).size).toBe(2);
    }
  });
});

describe('GPS batches', () => {
  const sample = (i: number): BackgroundSample => ({ t: new Date(Date.parse('2026-12-24T04:00:00Z') + i * 1000).toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: 1, heading: 90, isMock: false, battery: 80, provider: 'mock' });
  const mk = () => {
    const store = new MemorySampleStore();
    let n = 0;
    return { store, buf: new GpsBuffer(store, { uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, now: () => Date.parse('2026-12-24T05:00:00Z') }) };
  };
  it('ALREADY_SAVED for a batch: its samples count as sent (not sent again for ever)', async () => {
    const { buf } = mk();
    await buf.add([sample(1), sample(2)]);
    const r = await buf.upload(async () => Promise.reject(saved()), 'mock');
    expect(r.stoppedBy).toBeNull();
    expect((await buf.counts()).waiting).toBe(0);
  });
  it('RESULT_UNKNOWN: the samples stay and go again under the same batch id', async () => {
    const { buf } = mk();
    await buf.add([sample(1)]);
    const ids: string[] = [];
    let fail = true;
    const send = async (b: BatchWire) => {
      ids.push(b.batchId);
      if (fail) throw unknown(false);
      return { received: 1, stored: 1, active: true, inactiveReason: null };
    };
    await buf.upload(send, 'mock');
    expect((await buf.counts()).waiting).toBe(1);
    fail = false;
    await buf.clearPause();
    await buf.upload(send, 'mock');
    expect(ids[0]).toBe(ids[1]);
    expect((await buf.counts()).waiting).toBe(0);
  });
});
