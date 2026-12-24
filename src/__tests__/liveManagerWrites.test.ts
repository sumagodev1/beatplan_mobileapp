/**
 * The live routes a manager / planner writes through (core/team/api.ts and the approvals / plan parts of liveApi.ts),
 * down to `fetch`: a wrong method, path or Idempotency-Key here would decide twice, or decide on another record.
 */
import { createHttpClient } from '../core/api/http';
import { createLiveApi } from '../core/api/liveApi';
import type { BeatplanApi } from '../core/api/contracts';
import { ApiError } from '../core/api/types';
import { decisionFailure } from '../core/approvals';

type Sent = { method: string; url: string; key: string | undefined; body: unknown };
const BASE = 'https://api/v1';

function server(status: number, payload: unknown) {
  const sent: Sent[] = [];
  const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
    sent.push({
      method: init.method ?? 'GET', url: url.replace(BASE, '').replace(/\?$/, ''), key: (init.headers as Record<string, string>)['Idempotency-Key'],
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    return { status, json: async () => payload } as unknown as Response;
  });
  const http = createHttpClient({
    baseUrl: BASE, platform: 'android', appVersion: '1.0.0', buildNumber: 7, getOrgCode: () => 'DEMO', getDeviceId: () => 'dev-1', getAccessToken: () => 'tok',
    refresh: async () => ({ rejected: true, code: 'UNAUTHENTICATED' }), onBlocked: jest.fn(), uuid: () => 'request-id', fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { api: createLiveApi(http, () => 'a-new-key'), sent };
}
const ok = (data: unknown, pagination?: unknown) => server(200, { success: true, data, ...(pagination ? { pagination } : {}), meta: {} });
const refused = (status: number, code: string, details?: unknown, retryable = false) => server(status, { success: false, error: { code, message: 'no', retryable, details }, meta: {} });

const K = 'op-1';
/** An id that would leave its place in the path when it is not encoded. */
const ID = 'a/b?c';
const E = 'a%2Fb%3Fc';
const plan = { id: 'p1', kind: 'DAY', periodStart: '2026-12-23', periodEnd: '2026-12-23', status: 'DRAFT', version: 1 };
const delegation = { id: 'g1', from: { id: 'u1', name: 'A' }, to: { id: 'u2', name: 'B' }, startsOn: '2026-12-23', endsOn: '2026-12-24', entityKeys: ['leave'], reason: 'Leave', status: 'ACTIVE' };

type Write = [name: string, call: (api: BeatplanApi, body: never) => Promise<unknown>, path: string, body: object, answer: unknown];
const WRITES: Write[] = [
  ['exceptionAction', (a, b) => a.exceptionAction(ID, b, K), `/mobile/exceptions/${E}/actions`, { version: 3, action: 'RESCHEDULE', date: '2026-12-24', reason: 'SHOP_CLOSED' }, { id: 'x1' }],
  ['createReplanning', (a, b) => a.createReplanning(b, K), '/mobile/replanning-events', { userId: 'u1', fromDate: '2026-12-23', toDate: '2026-12-24', reason: 'SICK' }, { id: 'r1' }],
  ['replanningTransition', (a, b) => a.replanningTransition(ID, b, K), `/mobile/replanning-events/${E}/transitions`, { action: 'close', version: 2 }, { id: 'r1' }],
  ['createTeamTask', (a, b) => a.createTeamTask(b, K), '/mobile/tasks', { title: 'T', categoryCode: 'C', dueAt: '2026-12-24T10:00:00Z', assignees: { userIds: ['u1'] } }, { ids: ['t1'] }],
  ['reassignTeamTask', (a, b) => a.reassignTeamTask(ID, b, K), `/mobile/tasks/${E}/reassign`, { version: 1, userId: 'u2', reason: 'On leave' }, { id: 't1' }],
  ['teamTaskTransition', (a, b) => a.teamTaskTransition(ID, b, K), `/mobile/tasks/${E}/transitions`, { action: 'cancel', version: 1, comment: 'Not needed' }, { id: 't1' }],
  ['teamTaskComment', (a, b) => a.teamTaskComment(ID, b, K), `/mobile/tasks/${E}/comments`, { body: 'Hello' }, { id: 't1' }],
  ['approvalsBulk', (a, b) => a.approvalsBulk(b, K), '/approvals/bulk', { action: 'APPROVE', items: [{ requestId: 'q1', version: 1, operationId: 'row-1' }] }, { results: [] }],
  ['createDelegation', (a, b) => a.createDelegation(b, K), '/approvals/delegations', { toUserId: 'u2', startsOn: '2026-12-23', endsOn: '2026-12-24', entityKeys: ['leave'], reason: 'Leave' }, delegation],
  ['approvalAction', (a, b) => a.approvalAction(ID, b), `/approvals/requests/${E}/actions`, { action: 'REJECT', operationId: K, version: 4, comment: 'Too late' }, { requestId: 'q1', action: 'REJECT', status: 'REJECTED' }],
  ['planChangeRequest', (a, b) => a.planChangeRequest(ID, b, K), `/mobile/plans/${E}/change-requests`, { reason: 'Road closed', changes: [] }, { id: 'c1' }],
  ['planTransition', (a, b) => a.planTransition(ID, b, K), `/mobile/plans/${E}/transitions`, { action: 'submit', version: 1 }, plan],
  ['createDayPlan', (a, b) => a.createDayPlan(b, K), '/mobile/plans/day', { date: '2026-12-23', items: [] }, plan],
  ['editDayPlan', (a, b) => a.editDayPlan(ID, b, K), `/mobile/plans/${E}/edit`, { version: 1, items: [] }, plan],
];

describe.each(WRITES)('%s', (_name, call, path, body, answer) => {
  it('one POST to its own route, the body as given, the key of this attempt', async () => {
    const { api, sent } = ok(answer);
    await call(api, body as never);
    await call(api, body as never); // the retry of a lost answer: the same key, so the server replays it
    expect(sent).toEqual([1, 2].map(() => ({ method: 'POST', url: path, key: K, body })));
  });
  it('a refusal reaches the screen with its code, status and details; it is sent once', async () => {
    const { api, sent } = refused(409, 'CONFLICT', { reason: 'REQUEST_CHANGED' });
    const e = await call(api, body as never).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ code: 'CONFLICT', status: 409, retryable: false, details: { reason: 'REQUEST_CHANGED' } });
    expect(sent).toHaveLength(1);
  });
});

describe('answers that cannot be read', () => {
  /** The write may have landed: a retryable error keeps the operation id for the next try; never a made-up record. */
  const strict = WRITES.filter(([n]) => !['createTeamTask', 'approvalsBulk', 'approvalAction', 'planChangeRequest'].includes(n));
  it.each(strict)('%s: a retryable error', async (_n, call, _p, body) => {
    await expect(call(ok({ unexpected: true }).api, body as never)).rejects.toMatchObject({ code: 'UNKNOWN', retryable: true });
  });
  it('approvalAction: an unreadable answer or a server error is tried again, a decided request is not', async () => {
    const act = (api: BeatplanApi) => api.approvalAction('q1', { action: 'APPROVE', operationId: K, version: 1 }).then(() => null, (x: unknown) => x);
    expect(decisionFailure(await act(ok(null).api))).toBe('RETRY');
    expect(decisionFailure(await act(refused(503, 'INTERNAL_ERROR', undefined, true).api))).toBe('RETRY');
    expect(decisionFailure(await act(refused(409, 'CONFLICT', { reason: 'ALREADY_DECIDED', status: 'APPROVED' }).api))).toBe('STALE');
    expect(decisionFailure(await act(refused(403, 'FORBIDDEN').api))).toBe('REFUSED');
  });
  it('approvalsBulk: a row without a clear yes is not shown as decided', async () => {
    const { api } = ok({ results: [{ requestId: 'q1', ok: true, status: 'APPROVED', error: null }, { requestId: 'q2', ok: 'yes' }, { requestId: 'q3', ok: false, error: { code: 'CONFLICT', reason: 'ALREADY_DECIDED' } }] });
    const { results } = await api.approvalsBulk({ action: 'APPROVE', items: [] }, K);
    expect(results.map((r) => [r.requestId, r.ok, r.error?.code ?? null, r.error?.reason ?? null])).toEqual([['q1', true, null, null], ['q2', false, null, null], ['q3', false, 'CONFLICT', 'ALREADY_DECIDED']]);
  });
  it('createTeamTask: ids from each answer shape (ids, tasks, one task), none from anything else', async () => {
    const ids = async (answer: unknown) => (await ok(answer).api.createTeamTask({} as never, K)).ids;
    expect(await ids({ ids: ['t1', 2, 't2'] })).toEqual(['t1', 't2']);
    expect(await ids({ tasks: [{ id: 't1' }, {}] })).toEqual(['t1']);
    expect(await ids({ id: 't1' })).toEqual(['t1']);
    expect(await ids(null)).toEqual([]);
  });
});

describe('reads: whose data, and which', () => {
  const url = async (answer: unknown, call: (api: BeatplanApi) => Promise<unknown>) => {
    const { api, sent } = ok(answer);
    await call(api);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'GET', key: undefined, body: undefined });
    return sent[0]!.url;
  };
  it('one person, one record, one day', async () => {
    expect(await url({ user: { id: 'u1' } }, (a) => a.teamMemberDay(ID, '2026-12-22'))).toBe(`/mobile/team/members/${E}/day?date=2026-12-22`);
    expect(await url({ user: { id: 'u1' } }, (a) => a.teamMemberDay('u1'))).toBe('/mobile/team/members/u1/day');
    expect(await url({}, (a) => a.trackingTimeline('u1', '2026-12-22'))).toBe('/mobile/tracking/timeline?userId=u1&date=2026-12-22');
    expect(await url({ id: 'x1' }, (a) => a.teamException(ID))).toBe(`/mobile/exceptions/${E}`);
    expect(await url({ id: 't1' }, (a) => a.teamTask(ID))).toBe(`/mobile/tasks/${E}`);
    expect(await url({ day: plan }, (a) => a.myDayPlan('2026-12-23'))).toBe('/mobile/plans?date=2026-12-23');
  });
  it('delegations: only my own; a broken row is left out, the others stay', async () => {
    const { api, sent } = ok([delegation, { id: 'broken' }]);
    expect((await api.approvalDelegations()).map((d) => d.id)).toEqual(['g1']);
    expect(sent[0]!.url).toBe('/approvals/delegations?who=mine');
  });
  it('no plan for the day is null, a failed read is an error (never "no plan")', async () => {
    await expect(ok({ day: null }).api.myDayPlan('2026-12-23')).resolves.toBeNull();
    await expect(refused(500, 'INTERNAL_ERROR', undefined, true).api.myDayPlan('2026-12-23')).rejects.toMatchObject({ status: 500, retryable: true });
  });
  it('inbox: waiting requests by default, every status on request; the cursor ends when the server says so', async () => {
    expect(await url([], (a) => a.approvalsInbox({ box: 'mine', limit: 20 }))).toBe('/approvals/inbox?box=mine&limit=20&status=PENDING');
    expect(await url([], (a) => a.approvalsInbox({ box: 'decided', limit: 100, status: null }))).toBe('/approvals/inbox?box=decided&limit=100');
    const more = ok([{ id: 'q1' }], { nextCursor: 'n', hasMore: true });
    await expect(more.api.approvalsInbox({ box: 'mine', cursor: 'c' })).resolves.toMatchObject({ items: [{ id: 'q1' }], nextCursor: 'n' });
    expect(more.sent[0]!.url).toContain('cursor=c');
    await expect(ok([], { nextCursor: 'n', hasMore: false }).api.approvalsInbox({ box: 'mine' })).resolves.toMatchObject({ nextCursor: null });
  });
  it('waiting count: an unreadable count is an error, not 0', async () => {
    await expect(ok({ mine: 3 }).api.approvalCount()).resolves.toEqual({ mine: 3, delegated: 0, overdue: 0 });
    await expect(ok({}).api.approvalCount()).rejects.toBeTruthy();
  });
});
