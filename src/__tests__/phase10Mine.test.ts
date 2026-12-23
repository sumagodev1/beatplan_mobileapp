/**
 * PHASE10 §11.9.2 / §11.9.3 — data behind the customer page, the task thread and my form submissions: the comment
 * queue (same key on every resend, refusals kept), merging without doubles, page shapes, live paths, the mock server.
 */
import { createLiveMineApi } from '../core/mine/api';
import { CommentQueue, SENT_KEEP_MS, type CommentQueueDeps } from '../core/mine/commentQueue';
import { commentsOf, linksExpired, localSubmission, mergeSubmissions, mySubmissionSchema, parseSubmissionPage } from '../core/mine/reads';
import { createMockApi } from '../core/api/mockApi';
import { MOCK_REVOKED_PERMISSIONS_KEY } from '../core/api/mockAuth';
import { demoBeats } from '../core/api/mockData';
import { MOCK_OWN_PLAN_CANCEL_KEY, MOCK_WEEK_PLAN_GONE_KEY } from '../core/api/mockPlanning';
import { MOCK_SURVEY_FORM } from '../core/api/mockEntities';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { ApiError, type ErrorCode } from '../core/api/types';

const net = () => new ApiError('NETWORK_ERROR', 'x', true);

describe('comment queue', () => {
  function setup(send: CommentQueueDeps['send'], at?: () => number) {
    const rows = new Map<string, Record<string, unknown>>();
    let n = 0;
    let clock = 0;
    const q = new CommentQueue({
      list: async () => [...rows].map(([id, record]) => ({ id, record })),
      put: async (r) => void rows.set(r.id, r.record),
      remove: async (id) => void rows.delete(id),
      send, uuid: () => `k${++n}`, now: at ?? (() => (clock += 1000)),
    });
    return { q, rows };
  }
  const yes = () => true;

  it('sends in the order written; a lost answer is sent again with the same key', async () => {
    const calls: string[] = [];
    let lost = true;
    const { q } = setup(async (task, body, key) => {
      calls.push(`${task}:${body}:${key}`);
      if (lost) throw net();
    });
    await q.add('t1', 'one');
    await q.add('t2', 'two');
    expect(await q.flush(yes)).toEqual([]);
    expect((await q.unsent()).map((c) => c.state)).toEqual(['WAITING', 'WAITING']);
    lost = false;
    expect(await q.flush(yes)).toEqual(['t1', 't2']);
    expect(calls).toEqual(['t1:one:k1', 't1:one:k1', 't2:two:k2']);
    expect(await q.unsent()).toEqual([]);
  });
  it('a refusal stays with its reason, does not hold back the next one, and can be retried or removed', async () => {
    let refuse = true;
    const { q, rows } = setup(async (task) => {
      if (task === 'gone' && refuse) throw new ApiError('NOT_FOUND', 'x', false, { reason: 'R' });
    });
    await q.add('gone', 'a');
    await q.add('ok', 'b');
    await q.flush(yes);
    expect(await q.unsent()).toMatchObject([{ id: 'k1', state: 'FAILED', errorCode: 'NOT_FOUND', errorDetails: { reason: 'R' } }]);
    refuse = false;
    await q.retry('k1');
    await q.discard('k1'); // waiting again: may be on its way, so it is not removed
    expect(rows.has('k1')).toBe(true);
    await q.flush(yes);
    expect(await q.unsent()).toEqual([]);
  });
  it('a module or subscription that is off keeps the comment waiting', async () => {
    const { q } = setup(async () => { throw new ApiError('MODULE_NOT_ENABLED', 'x', false); });
    await q.add('t', 'a');
    await q.flush(yes);
    expect(await q.unsent()).toMatchObject([{ state: 'WAITING' }]);
  });
  it.each([
    ['FORCE_UPDATE_REQUIRED'], ['MAINTENANCE_BLOCKED'], ['TENANT_SUSPENDED'], ['SUBSCRIPTION_EXPIRED'], ['DEVICE_REVOKED'], ['DEVICE_NOT_ALLOWED'],
    ['CHANNEL_NOT_ALLOWED'], ['TOKEN_EXPIRED'], ['UNAUTHENTICATED'], ['ACCOUNT_INACTIVE'], ['ACCOUNT_LOCKED'], ['RATE_LIMITED'], ['TIMEOUT'],
    ['FORBIDDEN', { permission: 'portal.mobile.access' }],
  ] as [ErrorCode, unknown?][])('%s stops the run: all comments wait and go later without Retry', async (code, details = undefined) => {
    let blocked = true;
    const send = jest.fn(async () => {
      if (blocked) throw new ApiError(code, 'x', false, details, 403);
    });
    const { q } = setup(send);
    await q.add('t1', 'a');
    await q.add('t2', 'b');
    expect(await q.flush(yes)).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await q.unsent()).toMatchObject([{ state: 'WAITING', errorCode: null }, { state: 'WAITING', errorCode: null }]);
    blocked = false;
    await q.flush(yes);
    expect(await q.unsent()).toEqual([]);
  });
  it('FORBIDDEN on the task itself is still a refusal of that comment', async () => {
    const { q } = setup(async () => { throw new ApiError('FORBIDDEN', 'x', false, { permission: 'task.record.view' }); });
    await q.add('t', 'a');
    await q.flush(yes);
    expect(await q.unsent()).toMatchObject([{ state: 'FAILED', errorCode: 'FORBIDDEN' }]);
  });
  it.each([
    ['a 5xx', new ApiError('INTERNAL_ERROR', 'x', true, undefined, 500)],
    ['a 5xx without a body', new ApiError('NETWORK_ERROR', 'x', true, undefined, 502)],
    ['a retryable conflict', new ApiError('CONFLICT', 'x', true, undefined, 409)],
    ['an unreadable answer', new TypeError('x')],
  ])('%s holds back only its own task, in order', async (_n, error) => {
    const sent: string[] = [];
    const { q } = setup(async (task, body) => {
      if (body === 'bad') throw error;
      sent.push(`${task}:${body}`);
    });
    await q.add('t1', 'bad');
    await q.add('t2', 'b');
    await q.add('t1', 'after bad');
    await q.add('t3', 'c');
    expect(await q.flush(yes)).toEqual(['t2', 't3']);
    expect(sent).toEqual(['t2:b', 't3:c']);
    expect(await q.unsent()).toMatchObject([{ body: 'bad', state: 'WAITING' }, { body: 'after bad', state: 'WAITING' }]);
  });
  it('nothing is sent or written once the session ended', async () => {
    let live = true;
    const send = jest.fn(async () => { live = false; });
    const { q, rows } = setup(send);
    await q.add('t', 'a');
    await q.add('t', 'b');
    await q.flush(() => live);
    expect(send).toHaveBeenCalledTimes(1);
    expect([...rows.values()].map((r) => r.state)).toEqual(['WAITING', 'WAITING']);
  });
  it('a sent copy goes by age even when its thread is never opened again; unsent ones stay', async () => {
    let clock = 1;
    let refuse = false;
    const { q } = setup(async () => {
      if (refuse) throw new ApiError('NOT_FOUND', 'x', false);
    }, () => clock);
    await q.add('t', 'sent');
    await q.flush(yes);
    refuse = true;
    await q.add('t', 'refused');
    clock += SENT_KEEP_MS;
    await q.flush(yes);
    expect(await q.all()).toHaveLength(2);
    clock += 1;
    await q.flush(() => false); // a session that ended deletes nothing either
    expect(await q.all()).toHaveLength(2);
    await q.flush(yes);
    expect(await q.all()).toMatchObject([{ body: 'refused', state: 'FAILED' }]);
  });
  it('two runs at once send each comment once', async () => {
    const send = jest.fn(async () => undefined);
    const { q } = setup(send);
    await q.add('t', 'a');
    await Promise.all([q.flush(yes), q.flush(yes)]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('reads', () => {
  const sub = (id: string, at: string, over = {}) => mySubmissionSchema.parse({ id, formKey: 'f', formVersion: 1, data: {}, createdAt: at, ...over });
  it('submissions: the server copy wins, phone-only ones are added, newest first', () => {
    const waiting = { item: sub('b', '2026-12-03T00:00:00Z'), sync: 'QUEUED' };
    const out = mergeSubmissions([sub('a', '2026-12-02T00:00:00Z', { operationId: 'op-a' }), sub('c', '2026-12-01T00:00:00Z')], [{ item: sub('a', '2026-12-02T00:00:00Z'), sync: 'QUEUED' }, { item: sub('op-a', ''), sync: null }, waiting]);
    expect(out.map((x) => [x.item.id, x.sync])).toEqual([['b', 'QUEUED'], ['a', null], ['c', null]]);
  });
  it('a stored submission reads with the values as filled in or the server record', () => {
    expect(localSubmission({ formKey: 'f', values: { a: 1 }, createdAt: 'x' }, 'id1')).toMatchObject({ id: 'id1', data: { a: 1 } });
    expect(localSubmission({ id: 'id1', formKey: 'f', values: { a: 1 }, data: { a: 2 } }, 'id1')).toMatchObject({ data: { a: 2 } });
    expect(localSubmission({}, 'id1')).toBeNull();
  });
  it('page: cursor in the body or in the envelope; unreadable rows are left out', () => {
    const row = { id: 'a', formKey: 'f' };
    expect(parseSubmissionPage({ data: [row, { x: 1 }], nextCursor: 'n', hasMore: true }, null)).toMatchObject({ items: [{ id: 'a' }], nextCursor: 'n' });
    expect(parseSubmissionPage([row], { nextCursor: 'n', hasMore: true })).toMatchObject({ items: [{ id: 'a' }], nextCursor: 'n' });
    expect(parseSubmissionPage({ data: [row], nextCursor: 'n', hasMore: false }, null).nextCursor).toBeNull();
  });
  it('comments of a history, oldest first; expired links', () => {
    const h = (id: string, kind: string, at: string, comment: string | null) => ({ id, kind, at, comment, actorName: null });
    expect(commentsOf([h('2', 'COMMENT', '2026-02', 'b'), h('x', 'TRANSITION', '2026-01', 'n'), h('1', 'COMMENT', '2026-01', 'a'), h('3', 'COMMENT', '2026-03', ' ')]).map((c) => c.id)).toEqual(['1', '2']);
    expect(linksExpired([{ expiresAt: null }, { expiresAt: 'nonsense' }], 1)).toBe(false);
    expect(linksExpired([{ expiresAt: '2020-01-01T00:00:00Z' }], Date.now())).toBe(true);
  });
});

it('live paths, limits and the idempotency key', async () => {
  const request = jest.fn(async (path: string, _opts?: unknown): Promise<unknown> => (path.includes('submissions') ? { data: { data: [], nextCursor: null, hasMore: false }, pagination: null } : { items: [], nextCursor: null }));
  const api = createLiveMineApi({ request } as never);
  await api.customerPhotos('c/1');
  await api.customerTimeline('c1', 'cur');
  await api.taskComment('t1', 'hi', 'key-1');
  await api.mySubmissions();
  expect(request.mock.calls).toEqual([
    ['/mobile/customers/c%2F1/photos'],
    ['/mobile/customers/c1/timeline', { query: { cursor: 'cur', limit: 20 } }],
    ['/mobile/tasks/t1/comments', { method: 'POST', body: { body: 'hi' }, idempotencyKey: 'key-1' }],
    ['/mobile/forms/submissions', { query: { cursor: undefined, limit: 20 }, envelope: true }],
  ]);
});

describe('mock server', () => {
  const TASK = '00000000-0000-4000-9000-000000000002';
  async function server(login = '9876543210', m = new Map<string, string>()) {
    const kv = { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
    const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-23', latencyMs: 0 });
    await api.passwordLogin('DEMO', login, 'Demo@1234');
    await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? '1' }, 'd');
    return { api, kv, m };
  }
  it('comments: thread, replayed key, a task that is not mine', async () => {
    const { api } = await server();
    expect(commentsOf((await api.taskThread(TASK)).history)).toHaveLength(1);
    await api.taskComment(TASK, 'On my way', 'k1');
    await api.taskComment(TASK, 'On my way', 'k1');
    expect(commentsOf((await api.taskThread(TASK)).history).map((c) => c.body)).toEqual(['Customer asked to come after 4 pm', 'On my way']);
    await expect(api.taskComment('nope', 'x', 'k2')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('customer: photos and activity; no permission and unknown customer', async () => {
    const { api, kv } = await server();
    expect((await api.customerPhotos('c-1'))[0]).toMatchObject({ purpose: 'CUSTOMER_PHOTO' });
    await expect(api.customerPhotos('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(['customer.record.view']));
    await expect(api.customerTimeline('c-1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('§11.9.7 own plan: a customer of someone else is refused; a system cancel comes as a tombstone with the reason and tells me', async () => {
    const { api, kv, m } = await server();
    await api.syncPull('customers', null);
    const [key, raw] = [...m].find(([, v]) => v.includes('"records"') && v.includes('"customer"'))!;
    const state = JSON.parse(raw) as { records: { customer: Record<string, Record<string, unknown>> } };
    const onBeat = new Set(demoBeats().flatMap((b) => b.customerIds));
    const free = Object.keys(state.records.customer).filter((id) => !onBeat.has(id));
    const id = free[0] ?? 'c-x';
    state.records.customer[id] = { ...Object.values(state.records.customer)[0]!, id, assignedUserId: 'u-9' };
    m.set(key, JSON.stringify(state));
    const { api: again } = await server('9876543210', m);
    const body = (customerId: string) => ({ date: '2026-12-29', items: [{ itemType: 'VISIT' as const, customerId }], submit: false });
    await expect(again.createDayPlan(body(id), 'k1')).rejects.toMatchObject({ details: [{ path: 'items.0.customerId', code: 'NOT_FOUND' }] });
    const { plan } = await again.createDayPlan(body(demoBeats()[0]!.customerIds[0]!), 'k2');
    const first = await again.syncPull('plans', null);
    const row = first.changes.find((c) => c.id === plan.id)!;
    expect(row.record).toMatchObject({ canDecide: false, origin: 'OWN', ownPlan: true, actions: [] });
    await kv.setItem(MOCK_OWN_PLAN_CANCEL_KEY, 'NON_WORKING_DAY');
    const next = await again.syncPull('plans', first.nextCursor);
    expect(next.changes.find((c) => c.id === plan.id)).toMatchObject({ deleted: true, cancellation: { reason: 'NON_WORKING_DAY', kind: 'DAY', date: '2026-12-29', weekPlanId: null } });
    expect((await again.notifications({ status: 'all' })).items[0]).toMatchObject({ templateKey: 'plan.cancelled', link: { route: 'plans', params: { id: plan.id } } });
  });
  it('§11.9.7 a rejected weekly plan leaves the pull with the reason', async () => {
    const { api, kv } = await server();
    const first = await api.syncPull('plans', null);
    const week = first.changes.find((c) => c.record?.kind === 'WEEK')!;
    await kv.setItem(MOCK_WEEK_PLAN_GONE_KEY, JSON.stringify({ status: 'REJECTED', reason: 'Too few stops' }));
    const next = await api.syncPull('plans', first.nextCursor);
    expect(next.changes.find((c) => c.id === week.id)).toMatchObject({ deleted: true, cancellation: { status: 'REJECTED', reason: 'Too few stops', kind: 'WEEK', date: week.record!.periodStart, weekPlanId: null } });
  });
  it('a form sent through sync is in my submissions under the id of the phone', async () => {
    const { api } = await server();
    expect((await api.mySubmissions()).items).toEqual([]);
    const { results } = await api.syncPush([{ operationId: 'op-1', entity: 'form_submission', entityId: 'sub-1', op: 'CREATE', payload: { formKey: MOCK_SURVEY_FORM.key, formVersion: 1, values: { visitedAt: '2026-12-23T05:00:00Z', shelf: ['ph-1'] } }, baseVersion: null, clientTime: '2026-12-23T05:00:00Z' }]);
    expect(results[0]).toMatchObject({ status: 'ACCEPTED' });
    expect((await api.mySubmissions()).items).toMatchObject([{ id: 'sub-1', formKey: MOCK_SURVEY_FORM.key, formLabels: MOCK_SURVEY_FORM.labels }]);
  });
});
