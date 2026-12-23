/**
 * PHASE6_CONTRACT §11.6 on the phone: decisions are online-only (F.7) and read errors as error.code + details.reason;
 * the mock approvals server mirrors the shipped contract (boxes, visibility, action check order, replay, ALL / ANY,
 * delegates, version rules); decisions queued by builds before 2026-12-16 are taken out of the outbox with a note.
 */
import { planApprovalRows } from '../core/plans';
import {
  actionBody, approvalCountSchema, approvalErrorReason, canTake, conflictStatus, decisionFailure, historyShowsDecision, inboxBoxOf, legacyNoteOf, migrateLegacyDecisions,
  parseApprovalDetail, parseInboxPage, reasonError, type LegacyDecisionNote,
} from '../core/approvals';
import { createMockApprovals, mockDecideElsewhere } from '../core/api/mockApprovals';
import { ApiError } from '../core/api/types';
import { describeError, validationIssues } from '../core/api/errorText';
import i18n from '../i18n';
import { approverReasonText, roleLabelFrom } from '../ui/approvals';
import { SyncEngine } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { OutboxOperation } from '../core/sync/types';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';

function memoryKv() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v), m };
}
const ACT = ['approval.inbox.view', 'approval.request.act'];

function server(initial: { id: string; permissions: string[] } = { id: 'u-2', permissions: ACT }, modules = ['approvals']) {
  const kv = memoryKv();
  let user = initial;
  const s = createMockApprovals({ kv, now: () => Date.parse('2026-12-16T09:00:00Z'), user: async () => user, modules: async () => modules });
  return { s, kv, as: (u: { id: string; permissions: string[] }) => (user = u) };
}
const err = (code: string, details?: unknown, status = 409) => new ApiError(code as never, 'x', false, details, status);

describe('wire parsing (§11.6 shapes)', () => {
  const item = {
    id: 'r1', title: 'Laptop', entityKey: 'asset', recordId: 'rec1', action: 'submit', fromState: 'DRAFT', toState: 'APPROVED', status: 'PENDING',
    requester: { id: 'u-1', name: 'Rahul' }, ruleKey: 'asset_purchase', step: { index: 0, count: 2, mode: 'ANY', dueAt: null, overdue: false },
    mine: { via: 'DELEGATED', delegatedFrom: { id: 'u-4', name: 'Amit' } }, version: 3, createdAt: '2026-12-16T08:00:00Z', updatedAt: '2026-12-16T08:00:00Z',
  };
  it('inbox page: array data, malformed items dropped (never the whole list)', () => {
    const page = parseInboxPage([item, { nope: true }, { ...item, id: 'r2', step: 'broken', mine: 7 }]);
    expect(page.items.map((i) => i.id)).toEqual(['r1', 'r2']);
    expect(page.dropped).toBe(1);
    expect(page.items[1]!.step).toEqual({ index: 0, count: 0, mode: 'ANY', dueAt: null, overdue: false });
    expect(page.items[1]!.mine).toBeNull();
  });
  it('detail: can flags decide the buttons; inbox item alone → my pending part', () => {
    const d = parseApprovalDetail({ ...item, can: { approve: true, reject: false, return: true, delegate: false, comment: true, cancel: false } });
    expect(canTake(d, d, 'APPROVE')).toBe(true);
    expect(canTake(d, d, 'REJECT')).toBe(false);
    expect(canTake(d, null, 'REJECT')).toBe(true);
    expect(canTake({ ...d, mine: null }, null, 'APPROVE')).toBe(false);
    expect(canTake({ ...d, status: 'APPROVED' }, d, 'APPROVE')).toBe(false);
    expect(d.record).toBeNull();
    expect(d.can.delegate).toBe(false);
  });
  it('detail record.dataSource: missing (older server) → LIVE; known values kept; unknown newer value → HIDDEN', () => {
    const rec = { id: 'rec1', entityKey: 'asset', title: 'Laptop', data: { a: 1 }, stateKey: null, version: 1, formKey: 'asset', formVersion: 1 };
    expect(parseApprovalDetail({ ...item, record: rec }).record!.dataSource).toBe('LIVE');
    expect(parseApprovalDetail({ ...item, record: { ...rec, dataSource: 'SNAPSHOT' } }).record!.dataSource).toBe('SNAPSHOT');
    expect(parseApprovalDetail({ ...item, record: { ...rec, dataSource: 'HIDDEN', data: {} } }).record).toMatchObject({ dataSource: 'HIDDEN', data: {} });
    expect(parseApprovalDetail({ ...item, record: { ...rec, dataSource: 'REDACTED_V2' } }).record!.dataSource).toBe('HIDDEN');
  });
  it('action body: { action, operationId, version, comment? } — comment left out when empty (server: no null)', () => {
    expect(actionBody('APPROVE', 'op', 3, '  ')).toEqual({ action: 'APPROVE', operationId: 'op', version: 3 });
    expect(actionBody('REJECT', 'op', 3, ' Budget ')).toEqual({ action: 'REJECT', operationId: 'op', version: 3, comment: 'Budget' });
    expect(reasonError('RETURN', ' ')).toBe('REQUIRED');
    expect(reasonError('APPROVE', '')).toBeNull();
    expect(reasonError('APPROVE', 'x'.repeat(2001))).toBe('TOO_LONG');
  });
});

describe('error mapping: error.code CONFLICT / FORBIDDEN + details.reason', () => {
  it.each([
    ['CONFLICT', { reason: 'ALREADY_DECIDED', status: 'APPROVED', currentVersion: 4 }, 'ALREADY_DECIDED', 'STALE'],
    ['CONFLICT', { reason: 'REQUEST_CHANGED', currentVersion: 4 }, 'REQUEST_CHANGED', 'STALE'],
    ['CONFLICT', { reason: 'OPERATION_ID_REUSED' }, 'OPERATION_ID_REUSED', 'REFUSED'],
    ['CONFLICT', { reason: 'NO_APPROVER', ruleKey: 'r' }, 'NO_APPROVER', 'REFUSED'],
    ['FORBIDDEN', { reason: 'NOT_APPROVER' }, 'NOT_APPROVER', 'REFUSED'],
    ['FORBIDDEN', { reason: 'SELF_APPROVAL_FORBIDDEN' }, 'SELF_APPROVAL_FORBIDDEN', 'REFUSED'],
    ['FORBIDDEN', { reason: 'NOT_REQUESTER' }, 'NOT_REQUESTER', 'REFUSED'],
    ['FORBIDDEN', { permission: 'approval.request.act' }, null, 'REFUSED'],
    ['CONFLICT', { reason: 'VERSION_CONFLICT' }, null, 'REFUSED'],
    // A reason under the wrong code is not an approvals reason.
    ['FORBIDDEN', { reason: 'ALREADY_DECIDED' }, null, 'REFUSED'],
    // The guessed pre-contract codes are gone.
    ['APPROVAL_ALREADY_DECIDED', undefined, null, 'REFUSED'],
  ] as const)('%s %j → reason %s, %s', (code, details, reason, failure) => {
    const e = err(code, details, code === 'FORBIDDEN' ? 403 : 409);
    expect(approvalErrorReason(e)).toBe(reason);
    expect(decisionFailure(e)).toBe(failure);
  });
  it('no answer → RETRY (network, timeout, 5xx, rate limit, non-API error)', () => {
    expect(decisionFailure(new ApiError('NETWORK_ERROR', 'x', true))).toBe('RETRY');
    expect(decisionFailure(new ApiError('TIMEOUT', 'x', true))).toBe('RETRY');
    expect(decisionFailure(new ApiError('INTERNAL_ERROR', 'x', true, undefined, 503))).toBe('RETRY');
    expect(decisionFailure(new ApiError('RATE_LIMITED', 'x', true, undefined, 429))).toBe('RETRY');
    expect(decisionFailure(new Error('socket'))).toBe('RETRY');
  });
  it('conflict status from details.status', () => {
    expect(conflictStatus(err('CONFLICT', { reason: 'ALREADY_DECIDED', status: 'REJECTED' }))).toBe('REJECTED');
    expect(conflictStatus(err('CONFLICT', { reason: 'REQUEST_CHANGED' }))).toBeNull();
  });
  it('user text: errors.approval.<REASON> (+ out-of-scope variant), translated in en / hi / mr', () => {
    expect(describeError(err('CONFLICT', { reason: 'ALREADY_DECIDED' }))).toEqual({ key: 'errors.approval.ALREADY_DECIDED' });
    expect(describeError(err('FORBIDDEN', { reason: 'NOT_APPROVER', scope: 'OUT_OF_SCOPE' }, 403))).toEqual({ key: 'errors.approval.NOT_APPROVER_OUT_OF_SCOPE' });
    expect(describeError(err('FORBIDDEN', { permission: 'approval.request.act' }, 403))).toEqual({ key: 'errors.FORBIDDEN_permission' });
    const keys = ['ALREADY_DECIDED', 'REQUEST_CHANGED', 'OPERATION_ID_REUSED', 'NO_APPROVER', 'NOT_APPROVER', 'NOT_APPROVER_OUT_OF_SCOPE', 'SELF_APPROVAL_FORBIDDEN', 'NOT_REQUESTER'];
    for (const dict of [en, hi, mr]) {
      const approval = (dict.errors as unknown as { approval: Record<string, string> }).approval;
      for (const k of keys) expect(approval[k]).toBeTruthy();
      expect((dict.errors as Record<string, unknown>).APPROVAL_ALREADY_DECIDED).toBeUndefined();
    }
  });
});

describe('§11.8 review fixes: escalation to FALLBACK, one VALIDATION_FAILED shape', () => {
  it('ESCALATED params.to FALLBACK (was ORG_ADMIN) reads as the fallback approvers in en / hi / mr; FALLBACK_ORG_ADMIN too', async () => {
    for (const [lng, dict] of [['en', en], ['hi', hi], ['mr', mr]] as const) {
      await i18n.changeLanguage(lng);
      const t = i18n.t.bind(i18n);
      const fallback = (dict.approvals.escalateTo as Record<string, string>).FALLBACK;
      expect(fallback).toBeTruthy();
      expect(approverReasonText(t, { code: 'ESCALATED', params: { to: 'FALLBACK' } })).toBe(t('approvals.approverReason.ESCALATED', { to: fallback }));
      expect(approverReasonText(t, { code: 'ESCALATED', params: { to: 'FALLBACK' } })).not.toContain('FALLBACK');
      expect(approverReasonText(t, { code: 'FALLBACK_ORG_ADMIN', params: {} })).toBe(dict.approvals.approverReason.FALLBACK_ORG_ADMIN);
    }
    await i18n.changeLanguage('en');
  });

  it('validationIssues: details are [{ path, code, params? }]; malformed entries and other shapes give nothing', () => {
    const v = (details: unknown) => new ApiError('VALIDATION_FAILED', 'x', false, details, 400);
    expect(validationIssues(v([{ path: 'comment', code: 'REQUIRED' }, { path: 'amount', code: 'READ_ONLY', params: { reason: 'APPROVED' } }]))).toEqual([
      { path: 'comment', code: 'REQUIRED' },
      { path: 'amount', code: 'READ_ONLY', params: { reason: 'APPROVED' } },
    ]);
    expect(validationIssues(v([{ path: 'x', message: 'old shape' }, null, 'str', { path: 'f.city', code: 'TYPE', params: [1] }]))).toEqual([{ path: 'f.city', code: 'TYPE' }]);
    expect(validationIssues(v({ fields: { email: 'invalid' } }))).toEqual([]);
    expect(validationIssues(err('CONFLICT', [{ path: 'a', code: 'B' }]))).toEqual([]);
    expect(validationIssues(new Error('x'))).toEqual([]);
  });
});

describe('mock approvals server mirrors §11.6', () => {
  it('§11.10.3 inbox/count: the rows of box=mine', async () => {
    const { s } = server(undefined);
    const mine = (await s.inbox({ box: 'mine', status: 'PENDING', limit: 200 })).items;
    expect(approvalCountSchema.parse(await s.count())).toEqual({ mine: mine.length, delegated: mine.filter((i) => i.mine?.delegatedFrom).length, overdue: mine.filter((i) => i.step.overdue).length });
    expect(mine.length).toBeGreaterThan(0);
  });
  it('module off → 403 MODULE_NOT_ENABLED; inbox without approval.inbox.view → 403 FORBIDDEN { permission }', async () => {
    await expect(server(undefined, []).s.inbox({ box: 'mine' })).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED', status: 403 });
    await expect(server({ id: 'u-2', permissions: [] }).s.inbox({ box: 'mine' })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { permission: 'approval.inbox.view' } });
  });

  it('box=mine (approver or delegate, newest first) ⊇ box=delegated; status filter; keyset pages', async () => {
    const { s } = server();
    const mine = await s.inbox({ box: 'mine', status: 'PENDING' });
    expect(mine.items.map((i) => i.id)).toEqual(['apr-1007', 'apr-1004', 'apr-1006', 'apr-1003', 'apr-1001', 'apr-1002']); // apr-1006 / 1007: PHASE8 plan + plan_change core objects
    const delegated = await s.inbox({ box: 'delegated' });
    expect(delegated.items.map((i) => i.id)).toEqual(['apr-1003']);
    expect(delegated.items[0]!.mine).toEqual({ via: 'DELEGATED', delegatedFrom: { id: 'u-4', name: 'Amit Deshmukh' } });
    expect(mine.items.find((i) => i.id === 'apr-1004')).toMatchObject({ step: { index: 0, count: 1, mode: 'ALL' }, mine: { via: 'ROUTE', delegatedFrom: null } });
    const p1 = await s.inbox({ box: 'mine', limit: 3 });
    expect(p1.nextCursor).toBe('apr-1006');
    const p2 = await s.inbox({ box: 'mine', limit: 3, cursor: p1.nextCursor });
    expect(p2.items.map((i) => i.id)).toEqual(['apr-1003', 'apr-1001', 'apr-1002']);
    expect(p2.nextCursor).toBeNull();
    expect((await s.inbox({ box: 'mine', status: 'APPROVED' })).items).toEqual([]);
  });

  it('detail: requester / approvers only (else 404); record + form schema + steps with reasons + history + can', async () => {
    const t = server();
    const d = await t.s.request('apr-1003');
    expect(d.record).toMatchObject({ formKey: 'asset', formVersion: 1, entityKey: 'asset' });
    expect(d.form?.key).toBe('asset');
    expect(d.steps[0]!.approvers.map((a) => [a.userId, a.via, a.reason.code])).toEqual([['u-4', 'ROUTE', 'LEVELS_UP'], ['u-2', 'DELEGATED', 'DELEGATED']]);
    expect(d.history[0]).toMatchObject({ action: 'SUBMIT', stepIndex: null, actor: { id: 'u-1' } });
    expect(d.can).toEqual({ approve: true, reject: true, return: true, delegate: true, comment: true, cancel: false });
    t.as({ id: 'u-3', permissions: ACT });
    await expect(t.s.request('apr-1002')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    t.as({ id: 'u-1', permissions: [] });
    expect((await t.s.request('apr-1002')).can).toMatchObject({ approve: false, cancel: true });
  });

  it('detail dataSource (§11.8.4): LIVE for the current approver / requester; SNAPSHOT once decided; HIDDEN for a non-participant rule manager; REMOVED rows are not participants', async () => {
    const t = server();
    expect((await t.s.request('apr-1002')).record).toMatchObject({ dataSource: 'LIVE', data: expect.objectContaining({ assetTag: 'FR-0107' }) });
    t.as({ id: 'u-1', permissions: [] });
    expect((await t.s.request('apr-1002')).record!.dataSource).toBe('LIVE');
    t.as({ id: 'u-2', permissions: ACT });
    await t.s.act('apr-1002', { action: 'APPROVE', operationId: 'ds', version: 1 });
    const decided = await t.s.request('apr-1002');
    expect(decided.record).toMatchObject({ dataSource: 'SNAPSHOT', data: expect.objectContaining({ assetTag: 'FR-0107' }) });
    expect(decided.form?.schema).toBeTruthy();
    // Requester after the decision: SNAPSHOT too.
    t.as({ id: 'u-1', permissions: [] });
    expect((await t.s.request('apr-1002')).record!.dataSource).toBe('SNAPSHOT');
    // u-3 takes no part in apr-1002: 404 without approval.rule.manage, HIDDEN (no data, no schema, no decisions) with it.
    t.as({ id: 'u-3', permissions: ACT });
    await expect(t.s.request('apr-1002')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    t.as({ id: 'u-3', permissions: [...ACT, 'approval.rule.manage'] });
    const hidden = await t.s.request('apr-1002');
    expect(hidden.record).toMatchObject({ dataSource: 'HIDDEN', data: {} });
    expect(hidden.form?.schema ?? null).toBeNull();
    expect(hidden.can).toMatchObject({ approve: false, comment: false });
    // A REMOVED approver row (re-routed away) does not make u-4 a participant.
    const state = JSON.parse(t.kv.m.get('mock-approvals-state-v3')!) as { requests: Record<string, { steps: { approvers: { userId: string; status: string }[] }[] }> };
    for (const a of state.requests['apr-1003']!.steps[0]!.approvers) if (a.userId === 'u-4') a.status = 'REMOVED';
    t.kv.m.set('mock-approvals-state-v3', JSON.stringify(state));
    t.as({ id: 'u-4', permissions: ACT });
    await expect(t.s.request('apr-1003')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  it('PHASE8 core objects (plan, plan_change): always SNAPSHOT, no entity form, rows read by planApprovalRows', async () => {
    const t = server();
    const plan = await t.s.request('apr-1006');
    expect(plan).toMatchObject({ entityKey: 'plan', record: { dataSource: 'SNAPSHOT', data: { kind: 'WEEK', ownerUserId: 'u-1' } }, form: { schema: null } });
    expect(planApprovalRows(plan.entityKey, plan.record!.data)!.map((r) => r.key)).toEqual(['owner', 'kind', 'period', 'stops', 'days']);
    const change = await t.s.request('apr-1007');
    expect(change).toMatchObject({ entityKey: 'plan_change', record: { dataSource: 'SNAPSHOT', data: { planKind: 'DAY', added: 1, removed: 1, updated: 0 } } });
    expect(planApprovalRows(change.entityKey, change.record!.data)!.find((r) => r.key === 'reason')).toMatchObject({ type: 'text' });
    expect(planApprovalRows(change.entityKey, change.record!.data)!.find((r) => r.key === 'lines')).toMatchObject({ type: 'lines', more: 0, lines: [{ action: 'REMOVE', customer: 'Shree Ganesh Traders' }, { action: 'ADD', customer: 'Patil General Store' }] });
  });

  it('ANY step: approve moves to the next step (version + 1); replay = 201 replayed with the CURRENT status', async () => {
    const t = server();
    const r1 = await t.s.act('apr-1001', { action: 'APPROVE', operationId: 'o1', version: 1 });
    expect(r1).toEqual({ requestId: 'apr-1001', action: 'APPROVE', status: 'PENDING', stepIndex: 1, replayed: false, version: 2 });
    const again = await t.s.act('apr-1001', { action: 'APPROVE', operationId: 'o1', version: 1 });
    expect(again).toMatchObject({ replayed: true, version: 2, status: 'PENDING' });
    // Now waits for u-3 only: no longer in my inbox.
    expect((await t.s.inbox({ box: 'mine' })).items.map((i) => i.id)).not.toContain('apr-1001');
    t.as({ id: 'u-3', permissions: ACT });
    expect((await t.s.inbox({ box: 'mine' })).items.map((i) => i.id)).toContain('apr-1001');
    expect(await t.s.act('apr-1001', { action: 'APPROVE', operationId: 'o2', version: 2 })).toMatchObject({ status: 'APPROVED', version: 3 });
  });

  it('same operationId by another user / on another request → 409 CONFLICT OPERATION_ID_REUSED', async () => {
    const t = server();
    await t.s.act('apr-1002', { action: 'APPROVE', operationId: 'dup', version: 1 });
    await expect(t.s.act('apr-1001', { action: 'APPROVE', operationId: 'dup', version: 1 })).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'OPERATION_ID_REUSED' } });
  });

  it('decided → 409 ALREADY_DECIDED { status, currentVersion }; stale version → 409 REQUEST_CHANGED { currentVersion }', async () => {
    const t = server();
    await mockDecideElsewhere(t.kv, 'u-2', () => 0, 'apr-1002');
    await expect(t.s.act('apr-1002', { action: 'APPROVE', operationId: 'a', version: 1 })).rejects.toMatchObject({
      code: 'CONFLICT', status: 409, details: { reason: 'ALREADY_DECIDED', status: 'APPROVED', currentVersion: 2 },
    });
    await expect(t.s.act('apr-1001', { action: 'APPROVE', operationId: 'b', version: 7 })).rejects.toMatchObject({
      code: 'CONFLICT', details: { reason: 'REQUEST_CHANGED', currentVersion: 1 },
    });
  });

  it('reject / return need a comment → 400 VALIDATION_FAILED [{ path: comment, code: REQUIRED }]; reject decides', async () => {
    const t = server();
    await expect(t.s.act('apr-1002', { action: 'REJECT', operationId: 'r', version: 1 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED', status: 400, details: [{ path: 'comment', code: 'REQUIRED' }],
    });
    expect(await t.s.act('apr-1002', { action: 'REJECT', operationId: 'r', version: 1, comment: 'No budget' })).toMatchObject({ status: 'REJECTED', version: 2 });
    const d = await t.s.request('apr-1002');
    expect(d.history[0]).toMatchObject({ action: 'REJECT', comment: 'No budget', actor: { id: 'u-2' } });
    expect(d.can.approve).toBe(false);
  });

  it('own request → 403 SELF_APPROVAL_FORBIDDEN; no approval.request.act → 403 { permission }; not my turn → 403 NOT_APPROVER', async () => {
    const t = server();
    await expect(t.s.act('apr-1005', { action: 'APPROVE', operationId: 's', version: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'SELF_APPROVAL_FORBIDDEN' } });
    t.as({ id: 'u-2', permissions: ['approval.inbox.view'] });
    await expect(t.s.act('apr-1002', { action: 'APPROVE', operationId: 'p', version: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { permission: 'approval.request.act' } });
    t.as({ id: 'u-2', permissions: ACT });
    // ALL step: my approval does not change the version (still waiting for u-3), and I cannot decide twice.
    expect(await t.s.act('apr-1004', { action: 'APPROVE', operationId: 'all-1', version: 1 })).toMatchObject({ status: 'PENDING', stepIndex: 0, version: 1 });
    await expect(t.s.act('apr-1004', { action: 'APPROVE', operationId: 'all-2', version: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'NOT_APPROVER' } });
    t.as({ id: 'u-3', permissions: ACT });
    expect(await t.s.act('apr-1004', { action: 'APPROVE', operationId: 'all-3', version: 1 })).toMatchObject({ status: 'APPROVED', version: 2 });
  });

  it('a delegate decides for the principal (history onBehalfOf; the principal row is settled)', async () => {
    const t = server();
    expect(await t.s.act('apr-1003', { action: 'RETURN', operationId: 'd', version: 1, comment: 'Add the invoice' })).toMatchObject({ status: 'RETURNED' });
    const d = await t.s.request('apr-1003');
    expect(d.history[0]).toMatchObject({ action: 'RETURN', actor: { id: 'u-2' }, onBehalfOf: { id: 'u-4' } });
    expect(d.steps[0]!.approvers.map((a) => a.status)).toEqual(['SKIPPED', 'RETURNED']);
  });
});

describe('decisions queued by the previous build (offline outbox) — migration', () => {
  const legacy = (status: OutboxOperation['status'], id: string): OutboxOperation =>
    ({
      operationId: id, seq: 1, entity: 'approval', entityId: 'apr-1001', op: 'ACTION', action: 'REJECT', payload: { action: 'REJECT', comment: 'Too costly', name: 'Laptop LP-0042' },
      baseVersion: 1, status, attempts: 0, nextAttemptAt: 0, clientTime: '2026-12-15T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null,
    }) as unknown as OutboxOperation;

  const newEngine = (store: MemoryOutboxStore, pushed: unknown[]) =>
    new SyncEngine({
      store, cursors: new MemoryCursorStore(), uuid: () => 'v1',
      applier: { onAccepted: async () => undefined, applyChanges: async () => undefined, resetDataset: async () => undefined, applyServerRecord: async () => undefined },
      transport: { push: async (ops) => (pushed.push(...ops), ops.map((o) => ({ operationId: o.operationId, status: 'ACCEPTED' as const }))), pull: async () => ({ changes: [], nextCursor: '', hasMore: false, resetRequired: false }) },
    });
  const depsFor = (engine: SyncEngine, notes: { value: LegacyDecisionNote[] | null }, writeNotes?: (n: LegacyDecisionNote[]) => Promise<void>) => ({
    exclusive: <T,>(fn: () => Promise<T>) => engine.exclusive(fn),
    listOperations: () => engine.listOperations(),
    dropOperations: (m: (op: OutboxOperation) => boolean) => engine.dropOperations(m),
    readNotes: async () => notes.value,
    writeNotes: writeNotes ?? (async (n: LegacyDecisionNote[]) => void (notes.value = n)),
  });

  it('are kept as a visible note, THEN taken out of the outbox (never pushed); other ops stay', async () => {
    const store = new MemoryOutboxStore();
    await store.insert(legacy('QUEUED', 'l1'));
    await store.insert({ ...legacy('CONFLICT', 'l2'), seq: 2 });
    await store.insert({ ...legacy('SYNCED', 'l3'), seq: 3 });
    const pushed: unknown[] = [];
    const engine = newEngine(store, pushed);
    await engine.enqueue({ entity: 'visit', entityId: 'v-1', op: 'UPDATE', payload: { notes: 'x' }, baseVersion: 1 });
    const notes = { value: null as LegacyDecisionNote[] | null };
    await expect(migrateLegacyDecisions(depsFor(engine, notes))).resolves.toEqual({ noted: 2, dropped: 3 });
    expect(notes.value!.map((n) => n.operationId)).toEqual(['l1', 'l2']); // settled (SYNCED) rows: no note
    expect(notes.value![0]).toEqual({ operationId: 'l1', requestId: 'apr-1001', action: 'REJECT', title: 'Laptop LP-0042', comment: 'Too costly', decidedAt: '2026-12-15T10:00:00Z', status: 'QUEUED' });
    expect((await engine.listOperations()).map((o) => o.entity)).toEqual(['visit']);
    await engine.syncNow({ pull: false });
    expect(pushed).toEqual([expect.objectContaining({ entity: 'visit' })]);
  });

  it('review M1: a failing vault write drops NOTHING (the decision is never lost without a note)', async () => {
    const store = new MemoryOutboxStore();
    await store.insert(legacy('QUEUED', 'l1'));
    const engine = newEngine(store, []);
    const notes = { value: null as LegacyDecisionNote[] | null };
    const failing = depsFor(engine, notes, async () => {
      throw new Error('vault locked');
    });
    await expect(migrateLegacyDecisions(failing)).rejects.toThrow('vault locked');
    expect((await engine.listOperations()).map((o) => o.operationId)).toEqual(['l1']);
    expect(notes.value).toBeNull();
    // A failing READ must not be taken as "no notes" either (it would overwrite the earlier ones).
    await expect(migrateLegacyDecisions({ ...depsFor(engine, notes), readNotes: async () => { throw new Error('db busy'); } })).rejects.toThrow('db busy');
    expect((await engine.listOperations()).map((o) => o.operationId)).toEqual(['l1']);
    // Next start, vault fine: noted once and dropped.
    await expect(migrateLegacyDecisions(depsFor(engine, notes))).resolves.toEqual({ noted: 1, dropped: 1 });
    expect(notes.value!.map((n) => n.operationId)).toEqual(['l1']);
  });

  it('review M1: a crash between the note write and the drop is idempotent (notes de-duplicated by operationId)', async () => {
    const store = new MemoryOutboxStore();
    await store.insert(legacy('QUEUED', 'l1'));
    await store.insert({ ...legacy('QUEUED', 'l2'), seq: 2 });
    const engine = newEngine(store, []);
    // The previous run wrote the note of l1 (and an older note without an id), then died before dropping.
    const older: LegacyDecisionNote = { requestId: 'apr-9', action: 'APPROVE', title: null, comment: null, decidedAt: '2026-12-14T10:00:00Z', status: 'QUEUED' };
    const notes = { value: [older, legacyNoteOf(legacy('QUEUED', 'l1'))] as LegacyDecisionNote[] | null };
    await expect(migrateLegacyDecisions(depsFor(engine, notes))).resolves.toEqual({ noted: 1, dropped: 2 });
    expect(notes.value!.map((n) => n.operationId ?? n.requestId)).toEqual(['apr-9', 'l1', 'l2']);
    expect(await engine.listOperations()).toEqual([]);
    // Nothing left: a further run is a no-op.
    await expect(migrateLegacyDecisions(depsFor(engine, notes))).resolves.toEqual({ noted: 0, dropped: 0 });
  });
});

describe('review M8 / M2 / L7 helpers', () => {
  it('inbox box from the item itself (no second delegated fetch)', () => {
    expect(inboxBoxOf({ mine: { via: 'ROUTE', delegatedFrom: null } })).toBe('mine');
    expect(inboxBoxOf({ mine: { via: 'DELEGATED', delegatedFrom: { id: 'u-4', name: 'Neha' } } })).toBe('delegated');
    expect(inboxBoxOf({ mine: { via: 'DELEGATED', delegatedFrom: null } })).toBe('delegated');
    expect(inboxBoxOf({ mine: null })).toBe('mine');
  });

  it('historyShowsDecision: my decision with that action and reason only', () => {
    const h = (action: string, actor: string, comment: string | null) => ({ id: action + actor, action, stepIndex: 0, actor: { id: actor, name: actor }, onBehalfOf: null, comment, details: {}, createdAt: '' });
    const detail = { history: [h('SUBMIT', 'u-1', null), h('APPROVE', 'u-3', null), h('RETURN', 'u-2', 'Add invoice')] };
    expect(historyShowsDecision(detail, 'u-2', { action: 'RETURN', comment: ' Add invoice ' })).toMatchObject({ action: 'RETURN' });
    expect(historyShowsDecision(detail, 'u-2', { action: 'APPROVE', comment: '' })).toBeNull(); // someone else's
    expect(historyShowsDecision(detail, 'u-2', { action: 'RETURN', comment: 'other' })).toBeNull();
    expect(historyShowsDecision(null, 'u-2', { action: 'RETURN', comment: '' })).toBeNull();
  });

  it('L7: the approver reason names the role, never the raw key when a name is known', () => {
    const t = i18n.t.bind(i18n);
    const reason = { code: 'ROLE_AT_ANCESTOR', params: { roleKey: 'AREA_MANAGER', nodeName: 'Pune Area' } };
    const labels = roleLabelFrom([{ key: 'AREA_MANAGER', name: 'Area Manager' }]);
    expect(approverReasonText(t, reason, labels)).toContain('Area Manager');
    expect(approverReasonText(t, reason, labels)).not.toContain('AREA_MANAGER');
    // The server's roleName wins.
    expect(approverReasonText(t, { ...reason, params: { ...reason.params, roleName: 'Zonal Head' } }, labels)).toContain('Zonal Head');
  });
});
