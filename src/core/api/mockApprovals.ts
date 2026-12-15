/**
 * Mock approvals server + published forms (PHASE6_CONTRACT §3/§5, mirrored as strictly as the contract allows —
 * a permissive mock hides bugs, Phase 5 lesson):
 *  - inbox / detail need module `approvals` (403 MODULE_NOT_ENABLED) and `approval.inbox.view` (403 FORBIDDEN);
 *    a request is visible only to the approvers of its current step (mine) or their delegates (delegated);
 *  - actions need `approval.request.act`; idempotent on operationId (same result, `replayed: true`, nothing applied
 *    twice); stale `version` or a request that is no longer pending → 409 CONFLICT with details.request (server wins);
 *    reject / return without a comment → 400 VALIDATION_FAILED { field: 'comment' }; not an approver → 404 NOT_FOUND;
 *    self-approval → 403 SELF_APPROVAL_FORBIDDEN;
 *  - ANY mode: one approval moves to the next step (or APPROVED after the last); ALL mode: every approver.
 * State persists in the key-value store so kill → reopen → sync behaves like a real server.
 */
import { ApiError } from './types';
import type { KeyValue } from './mockApi';
import type { PublishedForm } from './contracts';
import type { ApprovalAction, ApprovalActionBody, ApprovalDetail, ApprovalSummary, InboxBox } from '../approvals';

const STATE_KEY = 'mock-approvals-state-v1';

type Step = { order: number; mode: 'ANY' | 'ALL'; approverIds: string[]; decided: Record<string, string>; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'WAITING'; dueAt: string | null };
type MockRequest = {
  id: string; version: number; status: string; entityKey: string; entityLabels: Record<string, string>; recordId: string; recordTitle: string;
  transitionKey: string; transitionLabels: Record<string, string>; requesterId: string; requestedAt: string; amount: number | null; currency: string | null;
  record: { data: Record<string, unknown>; formKey: string | null; formVersion: number | null; stateKey: string; stateLabels: Record<string, string> };
  steps: Step[];
  history: { id: string; action: string; actorId: string; comment: string | null; at: string; stepOrder: number | null; onBehalfOfId?: string | null }[];
};
type State = { requests: Record<string, MockRequest>; processed: Record<string, { body: unknown }>; delegations: { fromId: string; toId: string }[] };

const NAMES: Record<string, string> = { 'u-1': 'Rahul Patil', 'u-2': 'Sneha Kulkarni', 'u-3': 'Org Admin', 'u-4': 'Amit Deshmukh' };
const person = (id: string | null | undefined) => (id ? { id, name: NAMES[id] ?? id } : null);
const ASSET = { en: 'Asset', hi: 'संपत्ति', mr: 'मालमत्ता' };

/** Published "asset" form (exit criterion entity): the approval detail renders the record with it. */
export const DEMO_FORMS: Record<string, PublishedForm> = {
  asset: {
    key: 'asset',
    version: 1,
    labels: ASSET,
    purpose: 'custom',
    entityKey: 'asset',
    schema: {
      schemaVersion: 1,
      fields: [
        { key: 'assetTag', type: 'text', labels: { en: 'Asset tag', hi: 'संपत्ति टैग', mr: 'मालमत्ता टॅग' }, required: true },
        { key: 'category', type: 'dropdown', labels: { en: 'Category', hi: 'श्रेणी', mr: 'श्रेणी' }, options: [
          { value: 'LAPTOP', labels: { en: 'Laptop', hi: 'लैपटॉप', mr: 'लॅपटॉप' } },
          { value: 'FRIDGE', labels: { en: 'Display fridge', hi: 'डिस्प्ले फ्रिज', mr: 'डिस्प्ले फ्रिज' } },
        ] },
        { key: 'amount', type: 'currency', labels: { en: 'Amount', hi: 'राशि', mr: 'रक्कम' }, min: 0, ui: { currency: 'INR' } },
        { key: 'qty', type: 'number', labels: { en: 'Quantity', hi: 'मात्रा', mr: 'प्रमाण' }, min: 1 },
        { key: 'total', type: 'calculated', labels: { en: 'Total', hi: 'कुल', mr: 'एकूण' }, expression: { '*': [{ var: 'amount' }, { var: 'qty' }] } },
        { key: 'customerCategory', type: 'dropdown', labels: { en: '{{customer}} category', hi: '{{customer}} श्रेणी', mr: '{{customer}} श्रेणी' }, options: 'master:customer_category' },
        { key: 'notes', type: 'longtext', labels: { en: 'Notes', hi: 'टिप्पणी', mr: 'नोंद' } },
        { key: 'photo', type: 'photo', labels: { en: 'Photo', hi: 'फोटो', mr: 'फोटो' } },
      ],
    },
  },
};

function seed(now: number): State {
  const iso = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();
  const due = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  const req = (id: string, title: string, amount: number, steps: Step[], requesterId = 'u-1', minsAgo = 90): MockRequest => ({
    id, version: 1, status: 'PENDING', entityKey: 'asset', entityLabels: ASSET, recordId: `rec-${id}`, recordTitle: title,
    transitionKey: 'submit', transitionLabels: { en: 'Submit', hi: 'जमा करें', mr: 'सादर करा' }, requesterId, requestedAt: iso(minsAgo),
    amount, currency: 'INR',
    record: { data: { assetTag: title.split(' ').pop(), category: 'LAPTOP', amount, qty: 1, customerCategory: 'A', notes: 'Needed for the new territory.' }, formKey: 'asset', formVersion: 1, stateKey: 'PENDING_APPROVAL', stateLabels: { en: 'Pending approval', hi: 'अनुमोदन लंबित', mr: 'मंजुरी प्रलंबित' } },
    steps,
    history: [{ id: `${id}-h1`, action: 'SUBMITTED', actorId: requesterId, comment: null, at: iso(minsAgo), stepOrder: null }],
  });
  const step = (order: number, approverIds: string[], mode: 'ANY' | 'ALL' = 'ANY', status: Step['status'] = 'PENDING'): Step => ({ order, mode, approverIds, decided: {}, status, dueAt: status === 'PENDING' ? due(24) : null });
  const requests = [
    req('apr-1001', 'Laptop LP-0042', 7500, [step(1, ['u-2']), step(2, ['u-3'], 'ANY', 'WAITING')]),
    req('apr-1002', 'Display fridge FR-0107', 18000, [step(1, ['u-2'])], 'u-1', 300),
    req('apr-1003', 'Laptop LP-0051', 6200, [step(1, ['u-4'])], 'u-4', 45), // delegated u-4 → u-2
    req('apr-1004', 'Display fridge FR-0200', 25000, [step(1, ['u-3', 'u-2'], 'ALL')], 'u-1', 20),
  ];
  return { requests: Object.fromEntries(requests.map((r) => [r.id, r])), processed: {}, delegations: [{ fromId: 'u-4', toId: 'u-2' }] };
}

const current = (r: MockRequest) => r.steps.find((s) => s.status === 'PENDING') ?? null;

function boxOf(r: MockRequest, userId: string, s: State): InboxBox | null {
  const st = current(r);
  if (r.status !== 'PENDING' || !st) return null;
  if (st.approverIds.includes(userId) && !st.decided[userId]) return 'mine';
  if (s.delegations.some((d) => d.toId === userId && st.approverIds.includes(d.fromId) && !st.decided[d.fromId])) return 'delegated';
  return null;
}
/** Approver the caller acts as (self, or the delegator). */
function actingFor(r: MockRequest, userId: string, s: State): string | null {
  const st = current(r);
  if (!st) return null;
  if (st.approverIds.includes(userId) && !st.decided[userId]) return userId;
  return s.delegations.find((d) => d.toId === userId && st.approverIds.includes(d.fromId) && !st.decided[d.fromId])?.fromId ?? null;
}

function summary(r: MockRequest, userId: string, s: State): ApprovalSummary {
  const st = current(r);
  const box = boxOf(r, userId, s);
  const via = box === 'delegated' ? actingFor(r, userId, s) : null;
  return {
    id: r.id, version: r.version, status: r.status, entityKey: r.entityKey, entityLabels: r.entityLabels, recordId: r.recordId, recordTitle: r.recordTitle,
    transitionKey: r.transitionKey, transitionLabels: r.transitionLabels, requester: person(r.requesterId), requestedAt: r.requestedAt, dueAt: st?.dueAt ?? null,
    stepOrder: st?.order ?? null, stepCount: r.steps.length, delegated: box === 'delegated', delegatedFrom: person(via), amount: r.amount, currency: r.currency,
    canAct: !!box && r.requesterId !== userId,
  };
}
function detail(r: MockRequest, userId: string, s: State): ApprovalDetail {
  return {
    ...summary(r, userId, s),
    record: { ...r.record },
    steps: r.steps.map((st) => ({ order: st.order, mode: st.mode, status: st.status, dueAt: st.dueAt, approvers: st.approverIds.map((id) => ({ id, name: NAMES[id] ?? id, decision: st.decided[id] ?? null })) })),
    history: r.history.map((h) => ({ id: h.id, action: h.action, actor: person(h.actorId), comment: h.comment, at: h.at, stepOrder: h.stepOrder, onBehalfOf: person(h.onBehalfOfId) })),
  };
}

const DECIDED: Record<ApprovalAction, string> = { APPROVE: 'APPROVED', REJECT: 'REJECTED', RETURN: 'RETURNED' };

export function createMockApprovals(deps: {
  kv: KeyValue;
  now: () => number;
  user: () => Promise<{ id: string; permissions: string[] }>;
  modules: () => Promise<readonly string[]>;
}) {
  // Read from the store on every call: dev tools (mockDecideElsewhere) change the same state.
  let state: State | null = null;
  async function load(): Promise<State> {
    state = await loadState(deps.kv, deps.now);
    return state;
  }
  const save = () => deps.kv.setItem(STATE_KEY, JSON.stringify(state));

  async function guard(permission: string) {
    if (!(await deps.modules()).includes('approvals')) throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key: 'approvals', upgradeHint: true }, 403);
    const u = await deps.user();
    if (!u.permissions.includes(permission)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission }, 403);
    return u;
  }

  return {
    async inbox(box: InboxBox) {
      const u = await guard('approval.inbox.view');
      const s = await load();
      const items = Object.values(s.requests)
        .filter((r) => boxOf(r, u.id, s) === box)
        .sort((a, b) => (a.requestedAt < b.requestedAt ? -1 : 1))
        .map((r) => summary(r, u.id, s));
      return { items, nextCursor: null };
    },
    async request(id: string) {
      const u = await guard('approval.inbox.view');
      const s = await load();
      const r = s.requests[id];
      // Visible to current approvers / delegates and to anyone who already acted on it (history).
      if (!r || (!boxOf(r, u.id, s) && !r.history.some((h) => h.actorId === u.id))) throw new ApiError('NOT_FOUND', 'Approval request not found', false, undefined, 404);
      return detail(r, u.id, s);
    },
    async act(id: string, body: ApprovalActionBody) {
      const u = await guard('approval.request.act');
      const s = await load();
      const prior = s.processed[body.operationId];
      // Same operationId again (retry after a lost response / app kill): the first result, nothing applied twice.
      if (prior) return { ...(prior.body as { request: ApprovalSummary }), replayed: true };
      // Refusals are not recorded (like a refused sync op): the same operationId may succeed once allowed.
      const fail = (e: ApiError): never => {
        throw e;
      };
      const r = s.requests[id];
      if (!r) return fail(new ApiError('NOT_FOUND', 'Approval request not found', false, undefined, 404));
      if (!['APPROVE', 'REJECT', 'RETURN'].includes(body.action)) return fail(new ApiError('VALIDATION_FAILED', 'Unknown action', false, { field: 'action' }, 400));
      const comment = (body.comment ?? '').trim();
      if ((body.action === 'REJECT' || body.action === 'RETURN') && !comment) {
        return fail(new ApiError('VALIDATION_FAILED', 'A reason is required', false, { field: 'comment' }, 400));
      }
      if (r.status !== 'PENDING' || (body.version !== null && body.version !== r.version)) {
        // Server wins: the current request travels with the conflict.
        return fail(new ApiError('CONFLICT', 'The request was already decided or changed', false, { request: summary(r, u.id, s) }, 409));
      }
      if (r.requesterId === u.id) return fail(new ApiError('SELF_APPROVAL_FORBIDDEN', 'You cannot decide your own request', false, undefined, 403));
      const as = actingFor(r, u.id, s);
      if (!as) return fail(new ApiError('NOT_FOUND', 'Approval request not found', false, undefined, 404));
      const st = current(r)!;
      const at = new Date(deps.now()).toISOString();
      st.decided[as] = body.action;
      r.history.push({ id: `${r.id}-h${r.history.length + 1}`, action: DECIDED[body.action], actorId: u.id, comment: comment || null, at, stepOrder: st.order, onBehalfOfId: as === u.id ? null : as });
      if (body.action !== 'APPROVE') {
        st.status = DECIDED[body.action] as Step['status'];
        r.status = DECIDED[body.action]!;
      } else if (st.mode === 'ANY' || st.approverIds.every((a) => st.decided[a] === 'APPROVE')) {
        st.status = 'APPROVED';
        const next = r.steps.find((x) => x.status === 'WAITING');
        if (next) {
          next.status = 'PENDING';
          next.dueAt = new Date(deps.now() + 24 * 3_600_000).toISOString();
        } else r.status = 'APPROVED';
      }
      r.version += 1;
      const result = { request: summary(r, u.id, s) };
      s.processed[body.operationId] = { body: result };
      await save();
      return result;
    },
    async publishedForm(key: string): Promise<PublishedForm> {
      await deps.user();
      const f = DEMO_FORMS[key];
      if (!f) throw new ApiError('NOT_FOUND', 'Form not published', false, { key }, 404);
      return JSON.parse(JSON.stringify(f)) as PublishedForm;
    },
  };
}
export type MockApprovals = ReturnType<typeof createMockApprovals>;

async function loadState(kv: KeyValue, now: () => number): Promise<State> {
  const raw = await kv.getItem(STATE_KEY);
  if (raw) return JSON.parse(raw) as State;
  const s = seed(now());
  await kv.setItem(STATE_KEY, JSON.stringify(s));
  return s;
}

/** Dev tools (mock only): another approver decides the first pending request of `userId` (→ CONFLICT on the phone). */
export async function mockDecideElsewhere(kv: KeyValue, userId: string, now: () => number = Date.now, requestId?: string): Promise<string | null> {
  const s = await loadState(kv, now);
  const r = Object.values(s.requests).find((x) => (!requestId || x.id === requestId) && boxOf(x, userId, s));
  if (!r) return null;
  const st = current(r)!;
  st.status = 'APPROVED';
  r.status = 'APPROVED';
  r.version += 1;
  r.history.push({ id: `${r.id}-h${r.history.length + 1}`, action: 'APPROVED', actorId: 'u-3', comment: null, at: new Date(now()).toISOString(), stepOrder: st.order });
  await kv.setItem(STATE_KEY, JSON.stringify(s));
  return r.id;
}

/** Dev tools (mock only): fresh demo requests. */
export async function mockResetApprovals(kv: KeyValue, now: () => number = Date.now): Promise<void> {
  await kv.setItem(STATE_KEY, JSON.stringify(seed(now())));
}
export const MOCK_APPROVALS_STATE_KEY = STATE_KEY;
