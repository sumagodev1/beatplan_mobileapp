/**
 * Mock approvals server + published forms, mirroring PHASE6_CONTRACT §11.6 as shipped (a permissive mock hides bugs,
 * Phase 5 lesson):
 *  - every route needs module `approvals` (403 MODULE_NOT_ENABLED);
 *  - GET inbox `box=mine` (default) = PENDING requests whose CURRENT step waits for me as approver or delegate,
 *    `box=delegated` = the subset where I am a delegate; both need `approval.inbox.view` (403 FORBIDDEN { permission });
 *    `status` filter, newest first, keyset `limit` / `cursor` → { items, nextCursor };
 *  - GET request (§11.8.4): participants = the requester and approvers (or delegates) whose row is not REMOVED; rule
 *    managers (`approval.rule.manage`) who are not participants see it without record data; others → 404 NOT_FOUND.
 *    `record.dataSource`: LIVE (pending, requester or current pending approver), SNAPSHOT (other participants: the
 *    record as submitted), HIDDEN (non-participant rule managers: `data` {}, no form schema);
 *  - POST actions, checked in the contract's order: same operationId by the same user on the same request → replayed
 *    with the CURRENT status, used elsewhere → 409 CONFLICT { reason: OPERATION_ID_REUSED }; 1 not visible (as GET) → 404;
 *    2 not PENDING → 409 CONFLICT { reason: ALREADY_DECIDED, status, currentVersion }; 3 stale version → 409 CONFLICT
 *    { reason: REQUEST_CHANGED, currentVersion }; 4 comment missing for REJECT / RETURN → 400 VALIDATION_FAILED
 *    [{ path: comment, code: REQUIRED }]; 6 requester → 403 FORBIDDEN { reason: SELF_APPROVAL_FORBIDDEN }, without
 *    `approval.request.act` → 403 FORBIDDEN { permission }, not a pending approver of the current step → 403 FORBIDDEN
 *    { reason: NOT_APPROVER };
 *  - outcomes: APPROVE on ANY (or the last missing principal of ALL; a delegate's approval counts for its principal)
 *    → next step or APPROVED; REJECT → REJECTED; RETURN → RETURNED. The version changes ONLY when the request moves to
 *    the next step or is decided. Result `ApprovalActionResult { requestId, action, status, stepIndex, replayed, version }`.
 * State persists in the key-value store so kill → reopen behaves like a real server.
 */
import { ApiError } from './types';
import type { KeyValue } from './mockApi';
import type { PublishedForm } from './contracts';
import { delegatedFrom } from '../approvals';
import type { ApprovalCount, ApprovalBox, ApprovalActionBody, ApprovalActionResult, ApprovalDetail, ApprovalSummary } from '../approvals';

const STATE_KEY = 'mock-approvals-state-v3';
/** PHASE8 §11.0 core objects: no entity record / form on the server — the detail shows the SNAPSHOT, form schema null. */
const CORE_ENTITIES = ['plan', 'plan_change', 'target', 'carry_forward'];

type ApproverRow = { userId: string; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'REMOVED' | 'SKIPPED'; via: 'ROUTE' | 'DELEGATED'; delegatedFrom: string | null; decidedAt: string | null };
type Step = {
  index: number; mode: 'ANY' | 'ALL'; status: 'WAITING' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'CANCELLED';
  startedAt: string | null; dueAt: string | null; principals: string[]; approvers: ApproverRow[];
};
type History = { id: string; action: string; stepIndex: number | null; actorId: string | null; onBehalfOfId: string | null; comment: string | null; createdAt: string };
type MockRequest = {
  id: string; version: number; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'CANCELLED'; title: string; entityKey: string; recordId: string;
  action: string; fromState: string | null; toState: string | null; requesterId: string; ruleKey: string; ruleVersion: number; comment: string | null;
  createdAt: string; updatedAt: string; decidedAt: string | null;
  record: { data: Record<string, unknown>; stateKey: string | null; version: number };
  /** The record as submitted (`approval_requests.record_snapshot`); older stored mock state has none → `record`. */
  snapshot?: { data: Record<string, unknown>; title: string };
  steps: Step[]; history: History[];
};
type State = {
  requests: Record<string, MockRequest>;
  /** operationId → who used it on which request. */
  operations: Record<string, { userId: string; requestId: string }>;
  delegations: { fromId: string; toId: string }[];
};

const NAMES: Record<string, string> = { 'u-1': 'Rahul Patil', 'u-2': 'Sneha Kulkarni', 'u-3': 'Org Admin', 'u-4': 'Amit Deshmukh' };
const person = (id: string | null | undefined) => (id ? { id, name: NAMES[id] ?? id } : null);
const ASSET = { en: 'Asset', hi: 'संपत्ति', mr: 'मालमत्ता' };
/** Labels of the demo asset workflow / rule (what the server resolves into the inbox item, PHASE7 §11.7.3). */
const MOCK_LABELS: { actions: Record<string, Record<string, string>>; states: Record<string, Record<string, string>>; rules: Record<string, Record<string, string>> } = {
  actions: { submit: { en: 'Submit for approval', hi: 'मंज़ूरी के लिए भेजें', mr: 'मंजुरीसाठी पाठवा' }, request: { en: 'Request change', hi: 'बदलाव का अनुरोध', mr: 'बदलाची विनंती' } },
  states: {
    DRAFT: { en: 'Draft', hi: 'मसौदा', mr: 'मसुदा' },
    APPROVED: { en: 'Approved', hi: 'स्वीकृत', mr: 'मंजूर' },
    SUBMITTED: { en: 'Submitted', hi: 'जमा किया', mr: 'सादर केले' },
    IN_PROGRESS: { en: 'In progress', hi: 'जारी', mr: 'सुरू आहे' },
  },
  rules: {
    asset_purchase: { en: 'Asset purchase', hi: 'संपत्ति ख़रीद', mr: 'मालमत्ता खरेदी' },
    plan_weekly_manager: { en: 'Weekly plan — manager', hi: 'साप्ताहिक प्लान — मैनेजर', mr: 'साप्ताहिक प्लॅन — व्यवस्थापक' },
    plan_change_manager: { en: 'Plan change — manager', hi: 'प्लान बदलाव — मैनेजर', mr: 'प्लॅन बदल — व्यवस्थापक' },
  },
};

/** Published "asset" form (exit criterion entity): the approval detail sends its schema with the record. */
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
  const step = (index: number, principals: string[], mode: 'ANY' | 'ALL' = 'ANY', started = index === 0): Step => ({
    index, mode, status: started ? 'PENDING' : 'WAITING', startedAt: started ? iso(60) : null, dueAt: started ? due(24) : null, principals,
    approvers: started ? principals.map((userId) => ({ userId, status: 'PENDING', via: 'ROUTE', delegatedFrom: null, decidedAt: null })) : [],
  });
  const req = (id: string, title: string, amount: number, steps: Step[], requesterId = 'u-1', minsAgo = 90): MockRequest => ({
    id, version: 1, status: 'PENDING', title, entityKey: 'asset', recordId: `rec-${id}`, action: 'submit', fromState: 'DRAFT', toState: 'APPROVED',
    requesterId, ruleKey: 'asset_purchase', ruleVersion: 1, comment: null, createdAt: iso(minsAgo), updatedAt: iso(minsAgo), decidedAt: null,
    record: { data: { assetTag: title.split(' ').pop(), category: 'LAPTOP', amount, qty: 1, customerCategory: 'A', notes: 'Needed for the new territory.' }, stateKey: 'PENDING_APPROVAL', version: 2 },
    snapshot: { data: { assetTag: title.split(' ').pop(), category: 'LAPTOP', amount, qty: 1, customerCategory: 'A', notes: 'Needed for the new territory.' }, title },
    steps,
    history: [{ id: `${id}-h1`, action: 'SUBMIT', stepIndex: null, actorId: requesterId, onBehalfOfId: null, comment: null, createdAt: iso(minsAgo) }],
  });
  const core = (id: string, entityKey: string, title: string, ruleKey: string, action: string, fromState: string, toState: string, data: Record<string, unknown>, minsAgo: number): MockRequest => ({
    ...req(id, title, 0, [step(0, ['u-2'])], 'u-1', minsAgo), entityKey, action, fromState, toState, ruleKey,
    record: { data, stateKey: null, version: 0 }, snapshot: { data, title },
  });
  const requests = [
    req('apr-1001', 'Laptop LP-0042', 7500, [step(0, ['u-2']), step(1, ['u-3'])]),
    req('apr-1002', 'Display fridge FR-0107', 18000, [step(0, ['u-2'])], 'u-1', 300),
    req('apr-1003', 'Laptop LP-0051', 6200, [step(0, ['u-4'])], 'u-1', 45), // u-4 delegated to u-2
    req('apr-1004', 'Display fridge FR-0200', 25000, [step(0, ['u-3', 'u-2'], 'ALL')], 'u-1', 20),
    req('apr-1005', 'Laptop LP-0060', 5400, [step(0, ['u-3'])], 'u-2', 10), // my own request
    // PHASE8 §11.0 core-object requests (rules plan_weekly_manager / plan_change_manager, 1 level up).
    core('apr-1006', 'plan', 'WEEK ' + iso(0).slice(0, 10), 'plan_weekly_manager', 'submit', 'DRAFT', 'SUBMITTED',
      {
        kind: 'WEEK', periodStart: iso(0).slice(0, 10), periodEnd: iso(-6 * 24 * 60).slice(0, 10), ownerUserId: 'u-1', nodeId: null,
        // §11.9 snapshot (review M11): person, stops and visits per day.
        ownerName: 'Rahul Patil', itemCount: 24, visitCount: 22,
        days: [0, 1, 2, 3, 4].map((d) => ({ date: iso(-d * 24 * 60).slice(0, 10), count: d < 2 ? 5 : 4 })).filter((x) => x.count > 0),
      }, 30),
    core('apr-1007', 'plan_change', 'DAY ' + iso(0).slice(0, 10), 'plan_change_manager', 'request', 'IN_PROGRESS', 'IN_PROGRESS',
      {
        planId: 'pl-day', planKind: 'DAY', ownerName: 'Rahul Patil', added: 1, removed: 1, updated: 0, reason: 'Shop shifted to Thursday market',
        lines: [
          { action: 'REMOVE', customerName: 'Shree Ganesh Traders', customerCode: 'OUT-PUN-0012', fromDate: iso(0).slice(0, 10), toDate: null },
          { action: 'ADD', customerName: 'Patil General Store', customerCode: 'OUT-PUN-0054', fromDate: null, toDate: iso(0).slice(0, 10) },
        ],
        lineCount: 2,
      }, 15),
  ];
  const delegations = [{ fromId: 'u-4', toId: 'u-2' }];
  // Delegate rows next to their principals on started steps (§11.6 "Delegations … add the delegate next to each approver").
  for (const r of requests) for (const st of r.steps) if (st.status === 'PENDING') addDelegates(st, delegations, r.requesterId);
  return { requests: Object.fromEntries(requests.map((r) => [r.id, r])), operations: {}, delegations };
}

function addDelegates(st: Step, delegations: State['delegations'], requesterId: string) {
  for (const d of delegations) {
    if (!st.principals.includes(d.fromId) || d.toId === requesterId) continue;
    if (st.approvers.some((a) => a.userId === d.toId && a.delegatedFrom === d.fromId)) continue;
    st.approvers.push({ userId: d.toId, status: 'PENDING', via: 'DELEGATED', delegatedFrom: d.fromId, decidedAt: null });
  }
}

const current = (r: MockRequest) => (r.status === 'PENDING' ? (r.steps.find((s) => s.status === 'PENDING') ?? null) : null);
/** My pending rows in the current step (as approver and / or delegate). */
const myPending = (r: MockRequest, userId: string) => current(r)?.approvers.filter((a) => a.userId === userId && a.status === 'PENDING') ?? [];

function boxes(r: MockRequest, userId: string): Set<ApprovalBox> {
  const rows = myPending(r, userId);
  const out = new Set<ApprovalBox>();
  if (rows.length) out.add('mine');
  if (rows.some((a) => a.via === 'DELEGATED')) out.add('delegated');
  // PHASE10 §4: my own requests, and the ones I decided (any status now).
  if (r.requesterId === userId) out.add('requested');
  if (r.history.some((h) => h.actorId === userId && (h.action === 'APPROVE' || h.action === 'REJECT' || h.action === 'RETURN'))) out.add('decided');
  return out;
}
/** Requester or an approver / delegate whose row was not REMOVED (re-routed away, revoked delegation). */
const participant = (r: MockRequest, userId: string) => r.requesterId === userId || r.steps.some((s) => s.approvers.some((a) => a.userId === userId && a.status !== 'REMOVED'));
const RULE_MANAGE = 'approval.rule.manage';
const visible = (r: MockRequest, userId: string, permissions: readonly string[]) => participant(r, userId) || permissions.includes(RULE_MANAGE);

function summary(r: MockRequest, userId: string): ApprovalSummary {
  const st = current(r) ?? r.steps.find((s) => s.status !== 'WAITING' && s.status !== 'APPROVED') ?? r.steps[r.steps.length - 1]!;
  const rows = myPending(r, userId);
  const mineRow = rows.find((a) => a.via === 'ROUTE') ?? rows[0];
  return {
    id: r.id, title: r.title, entityKey: r.entityKey, recordId: r.recordId, action: r.action, fromState: r.fromState, toState: r.toState, status: r.status,
    requester: person(r.requesterId)!, ruleKey: r.ruleKey,
    // PHASE7 §11.7.3: display labels resolved by the server ({} = none → the key is shown).
    entityLabels: r.entityKey === 'asset' ? ASSET : {},
    actionLabels: MOCK_LABELS.actions[r.action] ?? {},
    fromStateLabels: (r.fromState && MOCK_LABELS.states[r.fromState]) || {},
    toStateLabels: (r.toState && MOCK_LABELS.states[r.toState]) || {},
    ruleLabels: MOCK_LABELS.rules[r.ruleKey] ?? {},
    step: { index: st.index, count: r.steps.length, mode: st.mode, dueAt: st.dueAt, overdue: !!st.dueAt && st.status === 'PENDING' && Date.parse(st.dueAt) < Date.now() },
    mine: mineRow ? { via: mineRow.via, delegatedFrom: person(mineRow.delegatedFrom) } : null,
    version: r.version, createdAt: r.createdAt, updatedAt: r.updatedAt,
    ...inboxExtras(r),
  };
}

/** PHASE9 §11.9: period / amount / subject from the request's snapshot data (same rules as the server). */
function inboxExtras(r: MockRequest): Pick<ApprovalSummary, 'period' | 'amount' | 'subject' | 'facts' | 'titleParts'> {
  const d = (r.snapshot?.data ?? r.record.data) as Record<string, unknown>;
  const str = (k: string) => (typeof d[k] === 'string' && d[k] ? (d[k] as string) : null);
  const start = str('periodStart') ?? str('periodFrom') ?? str('fromDate') ?? str('date');
  const end = str('periodEnd') ?? str('periodTo') ?? str('toDate') ?? start;
  const total = typeof d.totalAmount === 'number' ? d.totalAmount : null;
  return {
    period: start && end ? { start, end, label: str('periodLabel') ?? (start === end ? start : `${start} – ${end}`) } : null,
    amount: total !== null ? { value: total, currency: str('currency') ?? 'INR' } : null,
    subject: person(r.requesterId) ?? null,
    // backend 115cb33 ApprovalFacts (same keys as the server)
    facts: {
      leaveTypeCode: r.entityKey === 'leave_request' ? str('typeCode') : null,
      from: str('fromDate') ?? str('periodFrom') ?? str('periodStart'),
      to: str('toDate') ?? str('periodTo') ?? str('periodEnd'),
      date: str('date'),
      days: typeof d.days === 'number' ? d.days : null,
      kindCode: r.entityKey === 'attendance_correction' ? str('kind') : null,
      reasonCode: str('reasonCode'), categoryCode: str('categoryCode'), purposeCode: str('purposeCode'), dueAt: str('dueAt'), number: str('number'),
    },
    // backend f7bdeee (same rule as the server)
    titleParts: {
      personName: person(r.requesterId)?.name ?? str('ownerName') ?? str('userName'),
      customerName: str('customerName') ?? (r.entityKey === 'customer_verification' ? str('name') : null),
      number: str('number'),
      periodKind: !start ? null : ((['DAY', 'WEEK', 'MONTH'] as const).find((k) => k === (str('kind') ?? str('planKind') ?? str('periodKind'))) ?? 'RANGE'),
      text: DERIVED_TITLE.has(r.entityKey) ? null : r.title || null,
    },
  };
}
const DERIVED_TITLE = new Set(['leave_request', 'attendance_correction', 'plan', 'plan_change', 'visit', 'carry_forward', 'target', 'customer_verification', 'expense_claim']);
/** Backend f7bdeee N4: the outlets of a plan request (the server reads the plan's items; the mock lists a few). */
function mockPlanStops(r: MockRequest): ApprovalDetail['planStops'] {
  if (r.entityKey !== 'plan') return null;
  const d = (r.snapshot?.data ?? r.record.data) as { periodStart?: string };
  const start = typeof d.periodStart === 'string' ? d.periodStart : null;
  const outlets = [['Shree Ganesh Traders', 'OUT-PUN-0012', 'Kothrud', 'Pune', 'ORDER'], ['Patil General Store', 'OUT-PUN-0054', 'Baner', 'Pune', 'COLLECTION'], ['Om Sai Kirana', 'OUT-PUN-0031', 'Aundh', 'Pune', null]] as const;
  return outlets.map(([customerName, customerCode, areaName, city, purposeCode], i) => ({
    itemId: `${r.id}-stop-${i + 1}`, date: start, sequence: i + 1, customerId: `c-${customerCode}`, customerName, customerCode, city, areaName, purposeCode,
    timeFrom: i === 0 ? '10:00' : null, timeTo: i === 0 ? '10:30' : null,
  }));
}

function detail(r: MockRequest, userId: string, permissions: string[]): ApprovalDetail {
  const mayDecide = r.status === 'PENDING' && r.requesterId !== userId && permissions.includes('approval.request.act') && myPending(r, userId).length > 0;
  const form = DEMO_FORMS[r.entityKey];
  const dataSource: 'LIVE' | 'SNAPSHOT' | 'HIDDEN' = !participant(r, userId)
    ? 'HIDDEN'
    : !CORE_ENTITIES.includes(r.entityKey) && r.status === 'PENDING' && (r.requesterId === userId || myPending(r, userId).length > 0)
      ? 'LIVE'
      : 'SNAPSHOT';
  const snap = r.snapshot ?? { data: r.record.data, title: r.title };
  const data = dataSource === 'LIVE' ? r.record.data : dataSource === 'SNAPSHOT' ? snap.data : {};
  return {
    ...summary(r, userId),
    ruleVersion: r.ruleVersion, comment: r.comment, decidedAt: r.decidedAt,
    planStops: participant(r, userId) ? mockPlanStops(r) : null,
    planStopsTruncated: false,
    record: {
      id: r.recordId, entityKey: r.entityKey, title: dataSource === 'LIVE' ? r.title : snap.title, dataSource, data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
      stateKey: r.record.stateKey, version: r.record.version, formKey: r.entityKey, formVersion: form?.version ?? 1,
    },
    form: CORE_ENTITIES.includes(r.entityKey)
      ? { key: r.entityKey, version: 0, schema: null }
      : form ? { key: form.key, version: form.version, schema: dataSource === 'HIDDEN' ? null : JSON.parse(JSON.stringify(form.schema)) } : null,
    workflow: CORE_ENTITIES.includes(r.entityKey) ? { key: 'plan', version: 1 } : { key: `${r.entityKey}_workflow`, version: 1 },
    steps: r.steps.map((st) => ({
      index: st.index, mode: st.mode, status: st.status, startedAt: st.startedAt, dueAt: st.dueAt, escalationLevel: 0,
      approvers: st.approvers.map((a) => ({
        userId: a.userId, name: NAMES[a.userId] ?? a.userId, status: a.status, via: a.via, delegatedFrom: person(a.delegatedFrom), decidedAt: a.decidedAt,
        reason: a.via === 'DELEGATED'
          ? { code: 'DELEGATED', params: { fromUserId: a.delegatedFrom } }
          : { code: 'LEVELS_UP', params: { levels: st.index + 1, depth: st.index + 1, nodeId: `node-${st.index + 1}`, nodeName: st.index ? 'West Region' : 'Pune Area' } },
      })),
    })),
    history: [...r.history].reverse().map((h) => ({
      id: h.id, action: h.action, stepIndex: h.stepIndex, actor: person(h.actorId), onBehalfOf: person(h.onBehalfOfId), comment: h.comment, details: {}, createdAt: h.createdAt,
    })),
    can: { approve: mayDecide, reject: mayDecide, return: mayDecide, delegate: mayDecide, comment: participant(r, userId) && r.status === 'PENDING', cancel: r.requesterId === userId && r.status === 'PENDING' },
  };
}

const DECIDED = { APPROVE: 'APPROVED', REJECT: 'REJECTED', RETURN: 'RETURNED' } as const;
const conflict = (reason: string, extra: Record<string, unknown>) => new ApiError('CONFLICT', 'The request changed', false, { reason, ...extra }, 409);
const forbidden = (details: Record<string, unknown>) => new ApiError('FORBIDDEN', 'Not allowed', false, details, 403);

export function createMockApprovals(deps: {
  kv: KeyValue;
  now: () => number;
  user: () => Promise<{ id: string; permissions: string[] }>;
  modules: () => Promise<readonly string[]>;
}) {
  // Read from the store on every call: dev tools (mockDecideElsewhere) change the same state.
  let state: State | null = null;
  const load = async () => (state = await loadState(deps.kv, deps.now));
  const save = () => deps.kv.setItem(STATE_KEY, JSON.stringify(state));

  async function moduleOn() {
    if (!(await deps.modules()).includes('approvals')) throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key: 'approvals', upgradeHint: true }, 403);
    return deps.user();
  }
  const result = (r: MockRequest, action: string, replayed: boolean): ApprovalActionResult => ({
    requestId: r.id, action, status: r.status, stepIndex: (current(r) ?? r.steps.find((s) => s.status !== 'APPROVED') ?? r.steps[r.steps.length - 1]!).index, replayed, version: r.version,
  });

  return {
    async inbox(params: { box?: ApprovalBox; status?: string; limit?: number; cursor?: string | null } = {}) {
      const u = await moduleOn();
      if (!u.permissions.includes('approval.inbox.view')) throw forbidden({ permission: 'approval.inbox.view' });
      const s = await load();
      const box = params.box ?? 'mine';
      const all = Object.values(s.requests)
        .filter((r) => boxes(r, u.id).has(box) && (!params.status || r.status === params.status))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1));
      const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
      const start = params.cursor ? Math.max(0, all.findIndex((r) => r.id === params.cursor) + 1) : 0;
      const page = all.slice(start, start + limit);
      const hasMore = start + limit < all.length;
      return { items: page.map((r) => summary(r, u.id)), nextCursor: hasMore ? page[page.length - 1]!.id : null };
    },
    async count(): Promise<ApprovalCount> {
      const { items } = await this.inbox({ box: 'mine', status: 'PENDING', limit: 200 });
      return { mine: items.length, delegated: items.filter((i) => delegatedFrom(i)).length, overdue: items.filter((i) => i.step.overdue).length };
    },
    async request(id: string) {
      const u = await moduleOn();
      const s = await load();
      const r = s.requests[id];
      if (!r || !visible(r, u.id, u.permissions)) throw new ApiError('NOT_FOUND', 'Approval request not found', false, undefined, 404);
      return detail(r, u.id, u.permissions);
    },
    async act(id: string, body: ApprovalActionBody): Promise<ApprovalActionResult> {
      const u = await moduleOn();
      const s = await load();
      const used = s.operations[body.operationId];
      if (used) {
        if (used.userId === u.id && used.requestId === id) return result(s.requests[id]!, body.action, true);
        throw conflict('OPERATION_ID_REUSED', {});
      }
      const r = s.requests[id];
      if (!r || !visible(r, u.id, u.permissions)) throw new ApiError('NOT_FOUND', 'Approval request not found', false, undefined, 404);
      if (r.status !== 'PENDING') throw conflict('ALREADY_DECIDED', { status: r.status, currentVersion: r.version });
      if (body.version !== r.version) throw conflict('REQUEST_CHANGED', { currentVersion: r.version });
      if (!['APPROVE', 'REJECT', 'RETURN', 'COMMENT', 'CANCEL', 'DELEGATE'].includes(body.action)) {
        throw new ApiError('VALIDATION_FAILED', 'Invalid action', false, [{ path: 'action', code: 'INVALID' }], 400);
      }
      const comment = (body.comment ?? '').trim();
      // PHASE10 §4: comment (any participant, no state change), cancel (requester only), delegate (a pending approver
      // hands this step to someone else; reason required).
      if (body.action === 'COMMENT' || body.action === 'CANCEL' || body.action === 'DELEGATE') {
        const at = new Date(deps.now()).toISOString();
        if ((body.action === 'COMMENT' || body.action === 'DELEGATE') && !comment) throw new ApiError('VALIDATION_FAILED', 'A comment is required', false, [{ path: 'comment', code: 'REQUIRED' }], 400);
        if (body.action === 'CANCEL') {
          if (r.requesterId !== u.id) throw forbidden({ reason: 'NOT_REQUESTER' });
          r.status = 'CANCELLED';
          r.decidedAt = at;
          for (const st of r.steps) if (st.status === 'PENDING' || st.status === 'WAITING') st.status = 'CANCELLED';
          r.version += 1;
        } else if (body.action === 'DELEGATE') {
          const to = (body as { delegateToUserId?: string }).delegateToUserId;
          if (!to) throw new ApiError('VALIDATION_FAILED', 'Pick a person', false, [{ path: 'delegateToUserId', code: 'REQUIRED' }], 400);
          if (to === r.requesterId) throw forbidden({ reason: 'SELF_APPROVAL_FORBIDDEN' });
          const rows = myPending(r, u.id);
          if (!rows.length) throw forbidden({ reason: 'NOT_APPROVER' });
          const st = current(r)!;
          const row = rows[0]!;
          row.status = 'SKIPPED';
          row.decidedAt = at;
          st.approvers.push({ userId: to, status: 'PENDING', via: 'DELEGATED', delegatedFrom: row.delegatedFrom ?? row.userId, decidedAt: null });
          r.version += 1;
        } else if (!participant(r, u.id)) throw forbidden({ reason: 'NOT_APPROVER' });
        r.history.push({ id: `${r.id}-h${r.history.length + 1}`, action: body.action, stepIndex: current(r)?.index ?? null, actorId: u.id, onBehalfOfId: null, comment: comment || null, createdAt: at });
        s.operations[body.operationId] = { userId: u.id, requestId: id };
        r.updatedAt = at;
        await save();
        return result(r, body.action, false);
      }
      if ((body.action === 'REJECT' || body.action === 'RETURN') && !comment) {
        throw new ApiError('VALIDATION_FAILED', 'A comment is required', false, [{ path: 'comment', code: 'REQUIRED' }], 400);
      }
      if (r.requesterId === u.id) throw forbidden({ reason: 'SELF_APPROVAL_FORBIDDEN' });
      if (!u.permissions.includes('approval.request.act')) throw forbidden({ permission: 'approval.request.act' });
      const rows = myPending(r, u.id);
      if (!rows.length) throw forbidden({ reason: 'NOT_APPROVER' });

      const st = current(r)!;
      const at = new Date(deps.now()).toISOString();
      const decided = DECIDED[body.action];
      // My own row first; a delegate decision counts for its principal (both rows of that principal are settled).
      const row = rows.find((a) => a.via === 'ROUTE') ?? rows[0]!;
      const principal = row.via === 'DELEGATED' ? row.delegatedFrom! : row.userId;
      for (const a of st.approvers) {
        if (a.status !== 'PENDING') continue;
        if (a.userId === principal || a.delegatedFrom === principal) {
          a.status = a === row ? decided : 'SKIPPED';
          a.decidedAt = at;
        }
      }
      r.history.push({ id: `${r.id}-h${r.history.length + 1}`, action: body.action, stepIndex: st.index, actorId: u.id, onBehalfOfId: row.via === 'DELEGATED' ? principal : null, comment: comment || null, createdAt: at });
      s.operations[body.operationId] = { userId: u.id, requestId: id };
      r.updatedAt = at;
      if (body.action !== 'APPROVE') {
        st.status = decided;
        r.status = decided;
        r.decidedAt = at;
        for (const a of st.approvers) if (a.status === 'PENDING') a.status = 'SKIPPED';
        r.version += 1;
      } else {
        const approvedPrincipals = new Set(st.approvers.filter((a) => a.status === 'APPROVED').map((a) => a.delegatedFrom ?? a.userId));
        if (st.mode === 'ANY' || st.principals.every((p) => approvedPrincipals.has(p))) {
          st.status = 'APPROVED';
          for (const a of st.approvers) if (a.status === 'PENDING') a.status = 'SKIPPED';
          const next = r.steps.find((x) => x.status === 'WAITING');
          if (next) {
            next.status = 'PENDING';
            next.startedAt = at;
            next.dueAt = new Date(deps.now() + 24 * 3_600_000).toISOString();
            next.approvers = next.principals.map((userId) => ({ userId, status: 'PENDING', via: 'ROUTE', delegatedFrom: null, decidedAt: null }));
            addDelegates(next, s.delegations, r.requesterId);
          } else {
            r.status = 'APPROVED';
            r.decidedAt = at;
          }
          r.version += 1;
        }
        // ALL step with principals still missing: same version (§11.6: only a step move / decision changes it).
      }
      await save();
      return result(r, body.action, false);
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

/** Dev tools (mock only): another approver (Org Admin) decides the first pending request of `userId` (→ conflict). */
export async function mockDecideElsewhere(kv: KeyValue, userId: string, now: () => number = Date.now, requestId?: string): Promise<string | null> {
  const s = await loadState(kv, now);
  const r = Object.values(s.requests).find((x) => (!requestId || x.id === requestId) && boxes(x, userId).has('mine'));
  if (!r) return null;
  const st = current(r)!;
  const at = new Date(now()).toISOString();
  st.status = 'APPROVED';
  for (const a of st.approvers) if (a.status === 'PENDING') a.status = 'SKIPPED';
  r.status = 'APPROVED';
  r.decidedAt = at;
  r.updatedAt = at;
  r.version += 1;
  r.history.push({ id: `${r.id}-h${r.history.length + 1}`, action: 'APPROVE', stepIndex: st.index, actorId: 'u-3', onBehalfOfId: null, comment: null, createdAt: at });
  await kv.setItem(STATE_KEY, JSON.stringify(s));
  return r.id;
}

/** Dev tools (mock only): fresh demo requests. */
export async function mockResetApprovals(kv: KeyValue, now: () => number = Date.now): Promise<void> {
  await kv.setItem(STATE_KEY, JSON.stringify(seed(now())));
}
export const MOCK_APPROVALS_STATE_KEY = STATE_KEY;
