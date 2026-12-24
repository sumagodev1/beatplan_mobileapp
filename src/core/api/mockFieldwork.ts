/**
 * Mock server part for PHASE9_CONTRACT (mock mode only): tracking config + versioned consent with a policy hash (§5.1),
 * own notification inbox + push tokens (§2), files presign / complete (§1), the new pull datasets `tasks`, `expenses`,
 * `leave` with deltas and tombstones, and the new push entities (`attendance_correction`, `leave_request`, `task`,
 * `expense_claim`) with optimistic-lock conflicts (§10.3). Same contract as the real server so the phone's plumbing
 * is exercised end to end; idempotency by operationId is handled by the caller (mockApi syncPush `processed`).
 * State persists in the key-value store like the rest of the mock. Codes and labels below are DEMO SEED DATA.
 */
import { ApiError } from './types';
import type { WorkflowDef, WorkflowState } from './contracts';
import type { KeyValue } from './mockApi';
import type { PullChange, PullResponse, PushRequestItem, PushResult } from '../sync/types';
import type {
  FileMetaLite, FilePresignUploadRequest, FileUploadTicket, NotificationItem, NotificationPage, NotificationPreferences, NotificationPreferencesUpdate, NotificationStatusFilter, PushTokenRequest, TeamBlock,
  TrackingConfig, TrackingConsent, TrackingConsentRequest,
} from '../fieldwork/contract';
import {
  parseCorrections, parseExpensePolicy, parseMobileLeave, type CorrectionRow, type ExpenseDistance, type LeavePreview, type LeavePreviewQuery, type MobileLeave,
  type MyExpensePolicy,
} from '../fieldwork/reads';
import type { PurposeRule } from '../media/capture';
import { evaluate, migrate } from '../forms/engine';
import { demoClaimCustomFields, demoOrgSettings } from './mockData';
import { zonedInstant } from '../orgTime';
import { fillTitle, MOCK_ASSET_APPROVAL, MOCK_ASSET_ENTITY, MOCK_SURVEY_FORM, MOCK_VISIT_ORDER_FORM } from './mockEntities';

export const MOCK_FIELDWORK_KEY = 'mock-fieldwork-v1';
/** Dev tools: the mock "Org Admin" changes the tracking policy (new policy hash → consent asked again). */
export const MOCK_TRACKING_REVISION_KEY = 'mock-tracking-revision-v1';

type Rec = Record<string, unknown> & { id: string; version: number; _seq: number; _deleted?: boolean; _user: string };
type FieldEntity = 'task' | 'expense_claim' | 'leave_request' | 'leave_balance' | 'attendance_correction' | 'entity_record' | 'form_submission';
type State = {
  seq: number;
  seededFor: string[];
  records: Record<FieldEntity, Record<string, Rec>>;
  consents: Record<string, { disclosureVersion: string; policyHash: string; acceptedAt: string }>;
  notifications: Record<string, NotificationItem[]>;
  /** PHASE10 settings: per user, channels switched off (`EVENT:CHANNEL`) + version. */
  prefs?: Record<string, { version: number; off: string[] }>;
  pushTokens: Record<string, { id: string; userId: string; provider: string; token: string }>;
  /** `parentType` / `parentId`: set by the first presign that names one, or by a record that attaches it (a form submission). */
  files: Record<string, { id: string; userId: string; sha256: string; purpose: string; status: string; parentType?: string | null; parentId?: string | null }>;
};

const L = (en: string, hi: string, mr: string) => ({ en, hi, mr });

/** Demo leave types (master `leave_type` metadata on the real server). */
const MOCK_LEAVE_TYPES = [
  { code: 'CASUAL', labels: L('Casual', 'आकस्मिक', 'नैमित्तिक'), halfDayAllowed: true, documentAfterDays: null, allowNegative: false, paid: true },
  { code: 'SICK', labels: L('Sick', 'बीमारी', 'आजारपण'), halfDayAllowed: true, documentAfterDays: 2, allowNegative: false, paid: true },
];
/** Demo expense policy (expense_type metadata + expense_policies on the real server). */
const MOCK_EXPENSE_TYPES = [
  { typeCode: 'TA_DA', labels: L('Travel (per km)', 'यात्रा (प्रति कि.मी.)', 'प्रवास (प्रति कि.मी.)'), distanceBased: true, receiptRequired: false, policyCode: 'TRAVEL', period: 'PER_DAY', capAmount: 600, ratePerKm: 4, receiptRequiredAbove: null, distanceTolerancePct: 10 },
  { typeCode: 'CLIENT_MEALS', labels: L('Client meals', 'ग्राहक भोजन', 'ग्राहक भोजन'), distanceBased: false, receiptRequired: false, policyCode: 'MEALS', period: 'PER_DAY', capAmount: 300, ratePerKm: null, receiptRequiredAbove: 200, distanceTolerancePct: null },
  { typeCode: 'LODGING', labels: L('Lodging', 'ठहरना', 'निवास'), distanceBased: false, receiptRequired: true, policyCode: 'LODGING', period: 'PER_DAY', capAmount: 2500, ratePerKm: null, receiptRequiredAbove: null, distanceTolerancePct: null },
  { typeCode: 'MISC', labels: L('Miscellaneous', 'विविध', 'इतर'), distanceBased: false, receiptRequired: false, policyCode: null, period: null, capAmount: null, ratePerKm: null, receiptRequiredAbove: null, distanceTolerancePct: null },
];

/**
 * §11.1 presign: is the file's parent visible to the caller? Only the parents this mock keeps are checked (the visit
 * / attendance mocks live elsewhere): own task / claim / leave / correction rows, and items of own claims.
 */
function parentVisible(s: State, userId: string, parent: { type: string; id: string }): boolean {
  const own = (r: Rec | undefined) => !!r && !r._deleted && r._user === userId;
  if (parent.type === 'expense_item') {
    return Object.values(s.records.expense_claim).some((c) => own(c) && Array.isArray(c.items) && (c.items as { id?: string }[]).some((i) => i.id === parent.id));
  }
  const entity = parent.type as FieldEntity;
  return s.records[entity] ? own(s.records[entity][parent.id]) : true;
}
/** §11.12 SEC9-L9 (files.service assertModule): module of each file parent type; core records (customers …) have none. */
const FILE_PARENT_MODULE: Record<string, string> = {
  attendance: 'attendance', attendance_correction: 'attendance', leave_request: 'attendance', visit: 'visits', task: 'tasks',
  expense_claim: 'expenses', expense_item: 'expenses',
};
const DATASET_ENTITIES: Record<string, FieldEntity[]> = {
  tasks: ['task'],
  expenses: ['expense_claim'],
  // §11.4: leave requests only (balances: GET /mobile/leave; corrections: GET /mobile/attendance/corrections).
  leave: ['leave_request'],
  // PHASE10 §11.2: own records of mobileOffline entities.
  entity_records: ['entity_record'],
};
/** Demo status labels (tenant workflow data in the real server). */
const STATUS: Record<string, { labels: Record<string, string>; category: string }> = {
  OPEN: { labels: L('Open', 'खुला', 'खुले'), category: 'OPEN' },
  ACCEPTED: { labels: L('Accepted', 'स्वीकार किया', 'स्वीकारले'), category: 'OPEN' },
  IN_PROGRESS: { labels: L('In progress', 'जारी', 'सुरू'), category: 'IN_PROGRESS' },
  SUBMITTED: { labels: L('Submitted', 'जमा किया', 'सादर केले'), category: 'IN_PROGRESS' },
  PENDING: { labels: L('Pending', 'लंबित', 'प्रलंबित'), category: 'OPEN' },
  CANCELLED: { labels: L('Cancelled', 'रद्द', 'रद्द'), category: 'CANCELLED' },
  DRAFT: { labels: L('Draft', 'ड्राफ़्ट', 'मसुदा'), category: 'OPEN' },
  CLOSED: { labels: L('Closed', 'बंद', 'बंद'), category: 'DONE' },
  APPROVED: { labels: L('Approved', 'मंज़ूर', 'मंजूर'), category: 'IN_PROGRESS' },
  PAID: { labels: L('Paid', 'भुगतान हुआ', 'पैसे दिले'), category: 'DONE' },
  REJECTED: { labels: L('Rejected', 'अस्वीकृत', 'नाकारले'), category: 'CANCELLED' },
};

/**
 * §11.11 bootstrap `workflows.task` / `workflows.expense_claim` (seed v2 on the server), only while the module is on.
 * The mock's push rules (TASK_ACTIONS, expense branch) follow the same transitions.
 */
const wfState = (code: string) => ({ code, category: STATUS[code]!.category as WorkflowState['category'], labels: STATUS[code]!.labels });
export const MOCK_FIELD_WORKFLOWS: { task: WorkflowDef; expense_claim: WorkflowDef } = {
  task: {
    states: ['OPEN', 'ACCEPTED', 'IN_PROGRESS', 'SUBMITTED', 'CLOSED', 'CANCELLED'].map(wfState),
    transitions: [
      { from: 'OPEN', to: 'ACCEPTED', action: 'accept' },
      { from: 'ACCEPTED', to: 'IN_PROGRESS', action: 'start' },
      { from: 'IN_PROGRESS', to: 'SUBMITTED', action: 'submit' },
      { from: 'SUBMITTED', to: 'CLOSED', action: 'close' },
      { from: 'SUBMITTED', to: 'IN_PROGRESS', action: 'return', reasonRequired: true },
      ...['OPEN', 'ACCEPTED', 'IN_PROGRESS'].map((from) => ({ from, to: 'CANCELLED', action: 'cancel', reasonRequired: true })),
    ],
  },
  expense_claim: {
    states: ['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'REJECTED', 'CANCELLED'].map(wfState),
    transitions: [
      { from: 'DRAFT', to: 'SUBMITTED', action: 'submit' },
      { from: 'DRAFT', to: 'CANCELLED', action: 'withdraw' },
      { from: 'SUBMITTED', to: 'DRAFT', action: 'withdraw' },
      { from: 'SUBMITTED', to: 'APPROVED', action: 'approve' },
      { from: 'SUBMITTED', to: 'REJECTED', action: 'reject', reasonRequired: true },
      { from: 'SUBMITTED', to: 'DRAFT', action: 'return', reasonRequired: true },
      { from: 'APPROVED', to: 'PAID', action: 'mark_paid' },
    ],
  },
};
export function mockFieldWorkflows(modules: readonly string[]): Partial<typeof MOCK_FIELD_WORKFLOWS> {
  return { ...(modules.includes('tasks') ? { task: MOCK_FIELD_WORKFLOWS.task } : {}), ...(modules.includes('expenses') ? { expense_claim: MOCK_FIELD_WORKFLOWS.expense_claim } : {}) };
}
/** §11.7 `TaskEvidenceRule` per category (seed data on the server: task_category master metadata). */
const NO_EVIDENCE = { photo: false, gps: false, comment: false, minPhotos: 0 };
const task = (t: Record<string, unknown> & { id: string }) => ({
  batchId: null, description: null, assignedByUserId: 'u-2', assignedByName: 'Priya Manager', customerId: null, visitId: null,
  evidenceRule: NO_EVIDENCE, attachmentFileIds: [], progressNote: null, lastComment: null, customData: {}, closedAt: null, ...t,
});
const TASK_ACTIONS: Record<string, { from: string[]; to: string }> = {
  accept: { from: ['OPEN'], to: 'ACCEPTED' },
  start: { from: ['ACCEPTED'], to: 'IN_PROGRESS' },
  submit: { from: ['IN_PROGRESS'], to: 'SUBMITTED' },
};

/** Small stable string hash (mock policy hash only; the server hashes the effective gps.* policy). */
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `ph-${(h >>> 0).toString(16)}`;
}

const MOCK_PREF_EVENTS = [
  { eventCode: 'APPROVAL_PENDING', labels: { en: 'Approval waiting', hi: 'मंज़ूरी बाकी', mr: 'मंजुरी बाकी' }, mandatory: true },
  { eventCode: 'TASK_ASSIGNED', labels: { en: 'Task assigned', hi: 'कार्य सौंपा गया', mr: 'काम सोपवले' }, mandatory: false },
  { eventCode: 'VISIT_MISSED', labels: { en: 'Visit missed', hi: 'विज़िट छूटी', mr: 'भेट चुकली' }, mandatory: false },
];
function prefsView(cur: { version: number; off: string[] } | null): NotificationPreferences {
  const off = new Set(cur?.off ?? []);
  return {
    version: cur?.version ?? 1,
    quietHours: { start: '21:00', end: '08:00', editable: false },
    events: MOCK_PREF_EVENTS.map((e) => ({
      ...e,
      channels: (['IN_APP', 'PUSH', 'EMAIL', 'SMS', 'WHATSAPP'] as const).map((ch) => {
        const available = ch === 'IN_APP' || ch === 'PUSH' || ch === 'EMAIL';
        const locked = ch === 'IN_APP' || (e.mandatory && (ch === 'PUSH' || ch === 'EMAIL'));
        return { channel: ch, available, locked, enabled: available && (locked || !off.has(`${e.eventCode}:${ch}`)) };
      }),
    })),
  };
}

export function createMockFieldwork(deps: {
  kv: KeyValue;
  now: () => number;
  today: () => string;
  user: () => Promise<{ id: string; name: string; permissions: readonly string[] }>;
  modules: () => Promise<readonly string[]>;
  disclosureVersion: () => Promise<string | null>;
  /** Accepting the tracking consent also records the Phase 4 acceptance (same server table, §5.1 alias). */
  acceptPhase4Disclosure: (textVersion: string) => Promise<void>;
  gpsPolicy: () => Record<string, unknown>;
  /** files.service complete → the parent resolver's onReady (an attendance day takes its selfie: version + 1). */
  fileReady?: (parent: { type: string; id: string }) => Promise<void>;
}) {
  let state: State | null = null;
  const iso = () => new Date(deps.now()).toISOString();

  async function load(): Promise<State> {
    if (!state) {
      const raw = await deps.kv.getItem(MOCK_FIELDWORK_KEY);
      state = raw
        ? (JSON.parse(raw) as State)
        : { seq: 0, seededFor: [], records: { task: {}, expense_claim: {}, leave_request: {}, leave_balance: {}, attendance_correction: {}, entity_record: {}, form_submission: {} }, consents: {}, notifications: {}, pushTokens: {}, files: {} };
      // PHASE10: tables added after a stored demo state was written.
      state.records.entity_record ??= {};
      state.records.form_submission ??= {};
    }
    const u = await deps.user();
    if (!state.seededFor.includes(u.id)) {
      seed(state, u.id);
      state.seededFor.push(u.id);
      await save();
    }
    return state;
  }
  async function save() {
    await deps.kv.setItem(MOCK_FIELDWORK_KEY, JSON.stringify(state));
  }
  function put(s: State, entity: FieldEntity, rec: Record<string, unknown> & { id: string }) {
    s.seq += 1;
    s.records[entity][rec.id] = { ...rec, _seq: s.seq } as Rec;
  }
  const strip = (r: Rec) => {
    const { _seq, _deleted, _user, ...rest } = r;
    void _seq;
    void _deleted;
    void _user;
    return rest;
  };

  /** PHASE10 §11.2 entity_record / form_submission push (Asset demo entity, standalone forms). */
  async function applyRecordOp(
    s: State, userId: string, op: PushRequestItem, table: Record<string, Rec>, existing: Rec | undefined,
    reject: (code: string, message: string, details?: Record<string, unknown>) => PushResult, done: (r: Rec) => Promise<PushResult>,
  ): Promise<PushResult> {
    const p = op.payload as Record<string, unknown>;
    const ent = MOCK_ASSET_ENTITY;
    const issuesOf = (data: Record<string, unknown>) =>
      evaluate(migrate(ent.definition.schema), data, { today: deps.today() }).errors.map((e) => ({ path: e.path, code: e.code, ...(e.params ? { params: e.params } : {}) }));
    const conflict = (r: Rec, reason?: string): PushResult => ({ operationId: op.operationId, status: 'CONFLICT', serverVersion: r.version, serverRecord: strip(r), error: { code: 'CONFLICT', message: 'Record changed on server', ...(reason ? { details: { reason } } : {}) } });
    if (op.entity === 'form_submission') {
      if (op.op !== 'CREATE') return reject('VALIDATION_FAILED', 'Submissions are create-only');
      if (existing) return done(existing);
      if (p.formKey !== MOCK_SURVEY_FORM.key) return reject('CONFLICT', 'Form not active', { reason: 'STALE_VERSION', permanent: true });
      const values = (p.values ?? {}) as Record<string, unknown>;
      const issues = evaluate(migrate(MOCK_SURVEY_FORM.schema), values, { today: deps.today() }).errors.map((e) => ({ path: e.path, code: e.code }));
      if (issues.length) return reject('VALIDATION_FAILED', 'Invalid values', { issues });
      put(s, 'form_submission', { id: op.entityId, _user: userId, version: 1, formKey: p.formKey, formVersion: MOCK_SURVEY_FORM.version, entityKey: null, recordId: null, customerId: null, values, submittedBy: userId, createdAt: new Date(deps.now()).toISOString() });
      return done(table[op.entityId]!);
    }
    const iso = new Date(deps.now()).toISOString();
    if (op.op === 'DELETE') return reject('VALIDATION_FAILED', 'Records are deleted on the web');
    if (op.op === 'CREATE') {
      if (existing) return reject('DUPLICATE', 'Record already exists');
      if (p.entityKey !== ent.key) return reject('NOT_FOUND', 'Unknown entity');
      const data = (p.data ?? {}) as Record<string, unknown>;
      const issues = issuesOf(data);
      if (issues.length) return reject('VALIDATION_FAILED', 'Invalid record', { issues });
      const calc = evaluate(migrate(ent.definition.schema), data, { today: deps.today() }).calculated;
      const full = { ...data, ...calc };
      const initial = ent.workflow.states.find((x) => x.initial)?.code ?? null;
      put(s, 'entity_record', { id: op.entityId, _user: userId, entityKey: ent.key, entityVersion: ent.version, title: fillTitle(ent.definition.titleTemplate, full), data: full, nodeId: null, ownerUserId: userId, workflowKey: ent.workflow.key, workflowVersion: 1, stateKey: initial, pendingApprovalRequestId: null, lockedFields: [], version: 1, createdBy: userId, createdAt: iso, updatedAt: iso });
      return done(table[op.entityId]!);
    }
    if (!existing || existing._deleted) return reject('NOT_FOUND', 'Record not found');
    if (op.baseVersion !== existing.version || existing.pendingApprovalRequestId) return conflict(existing, existing.pendingApprovalRequestId ? 'PENDING_APPROVAL' : undefined);
    if (existing.stateKey && ent.workflow.states.find((x) => x.code === existing.stateKey && 'terminal' in x && x.terminal)) return reject('CONFLICT', 'Record locked', { reason: 'RECORD_LOCKED', permanent: true });
    const bump = (patch: Record<string, unknown>) => {
      put(s, 'entity_record', { ...existing, ...patch, version: existing.version + 1, updatedAt: iso });
      return done(table[op.entityId]!);
    };
    if (op.op === 'UPDATE') {
      const merged = { ...(existing.data as Record<string, unknown>) };
      for (const [k, v] of Object.entries((p.data ?? {}) as Record<string, unknown>)) {
        if (v === null) delete merged[k];
        else merged[k] = v;
      }
      const issues = issuesOf(merged);
      if (issues.length) return reject('VALIDATION_FAILED', 'Invalid record', { issues });
      const full = { ...merged, ...evaluate(migrate(ent.definition.schema), merged, { today: deps.today() }).calculated };
      return bump({ data: full, title: fillTitle(ent.definition.titleTemplate, full) });
    }
    const key = String(p.transitionKey ?? '');
    const tr = ent.workflow.transitions.find((t) => t.action === key && t.from === existing.stateKey);
    if (!tr) return reject('INVALID_TRANSITION', 'Not from this state', { reason: 'NOT_FROM_STATE', permanent: true });
    const data = existing.data as Record<string, unknown>;
    if (key === MOCK_ASSET_APPROVAL.action && Number(data[MOCK_ASSET_APPROVAL.field] ?? 0) > MOCK_ASSET_APPROVAL.above) {
      return bump({ pendingApprovalRequestId: `00000000-0000-4000-9300-${String(s.seq + 1).padStart(12, '0')}` });
    }
    return bump({ stateKey: tr.to });
  }
  const withStatus = (code: string) => ({ status: code, statusLabels: STATUS[code]?.labels ?? L(code, code, code), statusCategory: STATUS[code]?.category ?? 'OPEN' });

  function seed(s: State, userId: string) {
    const today = deps.today();
    const due = (d: number) => {
      const x = new Date(`${today}T12:00:00Z`);
      x.setUTCDate(x.getUTCDate() + d);
      return x.toISOString();
    };
    // §11.7 / §11.11 TaskRecord (status labels + category from the task workflow).
    put(s, 'task', task({
      id: `00000000-0000-4000-9000-${userId === 'u-1' ? '000000000001' : '000000000101'}`, _user: userId, version: 1,
      title: 'Check shelf display at Shree Kirana', categoryCode: 'MERCHANDISING', priorityCode: 'HIGH', dueAt: due(1), overdue: false,
      ...withStatus('OPEN'), customerId: 'c-1', evidenceRule: { photo: true, gps: true, comment: false, minPhotos: 1 },
    }));
    put(s, 'task', task({
      id: `00000000-0000-4000-9000-${userId === 'u-1' ? '000000000002' : '000000000102'}`, _user: userId, version: 1,
      title: 'Collect pending payment', categoryCode: 'COLLECTION', priorityCode: 'MEDIUM', dueAt: due(-1), overdue: true,
      ...withStatus('ACCEPTED'), lastComment: 'Customer asked to come after 4 pm',
    }));
    put(s, 'expense_claim', {
      id: `00000000-0000-4000-9100-${userId === 'u-1' ? '000000000001' : '000000000101'}`, _user: userId, version: 1, number: `CLM-${today.slice(0, 4)}-00001`,
      title: 'December travel', periodFrom: `${today.slice(0, 8)}01`, periodTo: today, ...withStatus('DRAFT'), currency: 'INR',
      totalAmount: 640, approvedAmount: null, itemCount: 2, violationCount: 0, items: [], actions: [], submittedAt: null,
    });
    for (const [code, available] of [['CASUAL', 6], ['SICK', 4.5]] as const) {
      put(s, 'leave_balance', {
        id: `${userId}:${code}:${today.slice(0, 4)}`, _user: userId, version: 1, typeCode: code, year: Number(today.slice(0, 4)),
        opening: 0, accrued: available, used: 0, pending: 0, adjusted: 0, available,
      });
    }
    put(s, 'leave_request', {
      id: `00000000-0000-4000-9200-${userId === 'u-1' ? '000000000001' : '000000000101'}`, _user: userId, version: 1, typeCode: 'CASUAL',
      typeLabels: L('Casual leave', 'आकस्मिक अवकाश', 'नैमित्तिक रजा'), fromDate: due(7).slice(0, 10), toDate: due(7).slice(0, 10), fromHalf: null,
      toHalf: null, days: 1, ...withStatus('PENDING'), reason: 'Family function', documentFileId: null, createdAt: iso(),
    });
    s.notifications[userId] = [
      note('issue.raised', 'ISSUE_RAISED', 'Reply on your issue', 'Your manager replied: please share the photo.', { route: 'issues', params: {} }, false, 0),
      note('task.assigned', 'TASK_ASSIGNED', 'New task assigned', 'Check shelf display at Shree Kirana — due tomorrow.', null, false, 1, {
        title: L('New task assigned', 'नया कार्य सौंपा गया', 'नवीन काम दिले'),
        body: L('Check shelf display at Shree Kirana — due tomorrow.', 'श्री किराना में शेल्फ डिस्प्ले जाँचें — कल तक।', 'श्री किराणा येथे शेल्फ डिस्प्ले तपासा — उद्यापर्यंत.'),
      }),
      note('exception.missed', 'VISIT_MISSED', 'Missed visit recorded', 'A visit yesterday was marked missed.', null, false, 2),
      note('planning.published', 'PLAN_PUBLISHED', 'Weekly plan published', 'Your plan for this week is ready.', { route: 'plans', params: {} }, true, 3),
    ];
  }
  function note(
    templateKey: string, eventCode: string, title: string, body: string, link: NotificationItem['link'], read: boolean, ageH: number,
    // §11.14: the text in every organization language ({} = only the sent language, like older rows)
    labels: { title: Record<string, string>; body: Record<string, string> } = { title: {}, body: {} },
  ): NotificationItem {
    const at = new Date(deps.now() - ageH * 3_600_000).toISOString();
    return {
      id: `n-${templateKey}-${ageH}-${Math.round(deps.now() / 1000)}`, eventCode, eventLabels: null, templateKey, title, body, titleLabels: labels.title, bodyLabels: labels.body, link, urgent: false,
      mandatory: false, readAt: read ? at : null, createdAt: at,
    };
  }

  async function leaveView(): Promise<MobileLeave> {
    await requireModule('attendance');
    const s = await load();
    const u = await deps.user();
    const year = Number(deps.today().slice(0, 4));
    const mine = (e: FieldEntity) => Object.values(s.records[e]).filter((r) => r._user === u.id && !r._deleted).map(strip);
    const requests = mine('leave_request');
    const balances = mine('leave_balance').map((b) => {
      const pending = requests.filter((r) => r.status === 'PENDING' && r.typeCode === b.typeCode).reduce((n, r) => n + Number(r.days ?? 0), 0);
      return { ...b, typeLabels: MOCK_LEAVE_TYPES.find((t) => t.code === b.typeCode)?.labels ?? {}, pending, available: Number(b.accrued ?? 0) - Number(b.used ?? 0) - pending };
    });
    return parseMobileLeave({ year, balances, requests, types: MOCK_LEAVE_TYPES, policy: { allowNegative: false, backdateDays: 7, yearStartMonth: 1 } })!;
  }

  async function requireModule(key: string) {
    if (!(await deps.modules()).includes(key)) throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key, upgradeHint: true }, 403);
  }

  async function currentPolicyHash(): Promise<string> {
    const rev = (await deps.kv.getItem(MOCK_TRACKING_REVISION_KEY)) ?? '0';
    return hash(JSON.stringify({ ...deps.gpsPolicy(), rev }));
  }
  async function consentState(s: State, userId: string): Promise<TrackingConsent> {
    const disclosureVersion = (await deps.disclosureVersion()) ?? 'default';
    const policyHash = await currentPolicyHash();
    const c = s.consents[userId];
    const accepted = !!c && c.disclosureVersion === disclosureVersion && c.policyHash === policyHash;
    return { required: true, disclosureVersion, policyHash, accepted, acceptedAt: accepted ? c.acceptedAt : null };
  }

  async function trackingConfig(): Promise<TrackingConfig> {
    await requireModule('gps_tracking');
    const s = await load();
    const u = await deps.user();
    const consent = await consentState(s, u.id);
    const p = deps.gpsPolicy();
    const mode = typeof p.mode === 'string' ? p.mode : 'CHECKIN_ONLY';
    const periodicMinutes = 10;
    return {
      mode, periodicMinutes, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'WORK_DAYS', trackingStart: '09:00', trackingEnd: '19:00',
      workWindowOnly: p.workWindowOnly !== false, mockLocationAction: 'FLAG', active: false,
      inactiveReason: consent.accepted ? 'NOT_CHECKED_IN' : 'CONSENT_REQUIRED', consent,
      // as the server's uploadEveryMinutes (tracking-policy.ts): Live every minute, else the interval up to 15
      uploadEveryMinutes: mode === 'LIVE' ? 1 : mode === 'CHECKIN_ONLY' || mode === 'DISABLED' ? 15 : Math.max(1, Math.min(15, periodicMinutes)), batchMaxSamples: 500, serverTime: iso(),
      // Code review H1 #6 (server): points older than this are dropped (policy gps.rawRetentionDays).
      rawRetentionDays: 90,
    };
  }

  return {
    trackingConfig,
    /** A notification of another mock module for the current user (plan.cancelled, texts of the server's templates). */
    async notify(templateKey: string, eventCode: string, day: string, link: NonNullable<NotificationItem['link']>) {
      const s = await load();
      const u = await deps.user();
      const title = L('Plan cancelled', 'प्लान रद्द', 'प्लॅन रद्द');
      const body = L(`Your plan from ${day} was cancelled`, `${day} से आपका प्लान रद्द हुआ`, `${day} पासूनचा तुमचा प्लॅन रद्द झाला`);
      s.notifications[u.id] = [{ ...note(templateKey, eventCode, title.en!, body.en!, link, false, 0, { title, body }), id: `n-${templateKey}-${link.params?.id ?? day}` }, ...(s.notifications[u.id] ?? [])];
      await save();
    },
    /** Bootstrap blocks (§10.1 team, §5.1 tracking) — null when the module is off. */
    async bootstrapExtras(userId: string): Promise<{ team: TeamBlock; tracking: TrackingConfig | null }> {
      const team: TeamBlock = userId === 'u-2' ? { hasTeam: true, directCount: 1, subtreeCount: 1 } : userId === 'u-3' ? { hasTeam: true, directCount: 1, subtreeCount: 2 } : { hasTeam: false, directCount: 0, subtreeCount: 0 };
      const tracking = (await deps.modules()).includes('gps_tracking') ? await trackingConfig() : null;
      return { team, tracking };
    },
    /** PHASE10 §11.4 tracking batch (mock): idempotent by batchId; stores every valid sample (the work window is not simulated). */
    async trackingBatch(body: { batchId: string; deviceTime: string; samples: unknown[]; meta?: Record<string, unknown> }) {
      await requireModule('gps_tracking');
      if (!/^[0-9a-f-]{36}$/i.test(body.batchId) || !body.deviceTime || !Array.isArray(body.samples) || body.samples.length > 500) {
        throw new ApiError('VALIDATION_FAILED', 'Invalid batch', false, [{ path: 'batchId', code: 'INVALID' }], 400);
      }
      const s = await load();
      const seen = ((s as unknown as { batches?: Record<string, number> }).batches ??= {});
      const dup = body.batchId in seen;
      if (!dup) seen[body.batchId] = body.samples.length;
      await save();
      const cfg = await trackingConfig();
      return { received: body.samples.length, stored: dup ? 0 : body.samples.length, active: cfg.consent.accepted, inactiveReason: cfg.consent.accepted ? null : 'CONSENT_REQUIRED' };
    },
    async trackingConsent(body: TrackingConsentRequest): Promise<TrackingConsent> {
      await requireModule('gps_tracking');
      const s = await load();
      const u = await deps.user();
      const cur = await consentState(s, u.id);
      if (body.disclosureVersion !== cur.disclosureVersion || body.policyHash !== cur.policyHash) {
        throw new ApiError('VALIDATION_FAILED', 'Consent is for an older disclosure or policy', false, [{
          path: body.policyHash !== cur.policyHash ? 'policyHash' : 'disclosureVersion', code: 'STALE_VERSION',
          params: { current: body.policyHash !== cur.policyHash ? cur.policyHash : cur.disclosureVersion },
        }], 400);
      }
      if (!cur.accepted) s.consents[u.id] = { disclosureVersion: body.disclosureVersion, policyHash: body.policyHash, acceptedAt: iso() };
      await save();
      const phase4 = await deps.disclosureVersion();
      if (phase4) await deps.acceptPhase4Disclosure(phase4);
      return { ...cur, accepted: true, acceptedAt: s.consents[u.id]?.acceptedAt ?? iso() };
    },
    async notifications(params: { status: NotificationStatusFilter; cursor?: string | null; limit?: number }): Promise<NotificationPage> {
      await requireModule('notifications');
      const s = await load();
      const u = await deps.user();
      const all = [...(s.notifications[u.id] ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const list = params.status === 'unread' ? all.filter((n) => !n.readAt) : all;
      const start = params.cursor ? Number(params.cursor) || 0 : 0;
      const limit = Math.min(params.limit ?? 20, 100);
      const items = list.slice(start, start + limit);
      return { items, nextCursor: start + limit < list.length ? String(start + limit) : null };
    },
    /** PHASE10 §11.5: one own notification (404 otherwise); marks it read (first readAt kept). */
    async notification(id: string): Promise<NotificationItem> {
      await requireModule('notifications');
      const s = await load();
      const n = (s.notifications[(await deps.user()).id] ?? []).find((x) => x.id === id);
      if (!n) throw new ApiError('NOT_FOUND', 'Notification not found', false, undefined, 404);
      n.readAt ??= iso();
      await save();
      return { ...n };
    },
    /** GET / PUT /me/notification-preferences (mock: three events, mandatory one locked, quiet hours from the org). */
    async notificationPreferences(): Promise<NotificationPreferences> {
      await requireModule('notifications');
      const s = await load();
      return prefsView(s.prefs?.[(await deps.user()).id] ?? null);
    },
    async updateNotificationPreferences(body: NotificationPreferencesUpdate): Promise<NotificationPreferences> {
      await requireModule('notifications');
      const s = await load();
      const uid = (await deps.user()).id;
      const cur = s.prefs?.[uid] ?? { version: 1, off: [] as string[] };
      if (body.version !== cur.version) throw new ApiError('CONFLICT', 'Changed elsewhere', false, { reason: 'VERSION_CONFLICT', currentVersion: cur.version }, 409);
      for (const e of body.events) {
        const ev = MOCK_PREF_EVENTS.find((x) => x.eventCode === e.eventCode);
        if (!ev) throw new ApiError('VALIDATION_FAILED', 'Unknown event', false, [{ path: 'events', code: 'INVALID' }], 400);
        if (e.channel === 'IN_APP' || (ev.mandatory && (e.channel === 'PUSH' || e.channel === 'EMAIL'))) {
          if (!e.enabled) throw new ApiError('CONFLICT', 'Mandatory', false, { reason: 'MANDATORY_EVENT' }, 409);
          continue;
        }
        const k = `${e.eventCode}:${e.channel}`;
        cur.off = e.enabled ? cur.off.filter((x) => x !== k) : [...new Set([...cur.off, k])];
      }
      cur.version += 1;
      (s.prefs ??= {})[uid] = cur;
      await save();
      return prefsView(cur);
    },
    async notificationCount(): Promise<number> {
      await requireModule('notifications');
      const s = await load();
      return (s.notifications[(await deps.user()).id] ?? []).filter((n) => !n.readAt).length;
    },
    async markRead(body: { ids?: string[]; all?: true }): Promise<{ updated: number }> {
      await requireModule('notifications');
      if (!body.all && !(body.ids?.length)) throw new ApiError('VALIDATION_FAILED', 'ids or all is required', false, [{ path: 'ids', code: 'REQUIRED' }], 400);
      const s = await load();
      let updated = 0;
      for (const n of s.notifications[(await deps.user()).id] ?? []) {
        if (n.readAt || (!body.all && !body.ids!.includes(n.id))) continue;
        n.readAt = iso();
        updated++;
      }
      await save();
      return { updated };
    },
    /** Dev tools: a new in-app notification arrives (as the dispatcher would write it). */
    async addNotification(title: string, body: string) {
      const s = await load();
      const u = await deps.user();
      (s.notifications[u.id] ??= []).push({ ...note('dev.sample', 'SAMPLE', title, body, null, false, 0), id: `n-dev-${deps.now()}` });
      await save();
    },
    async registerPushToken(body: PushTokenRequest): Promise<{ id: string }> {
      if (!['FCM', 'APNS', 'EXPO', 'MOCK'].includes(body.provider) || !body.token) throw new ApiError('VALIDATION_FAILED', 'provider / token invalid', false, [{ path: 'token', code: 'REQUIRED' }], 400);
      const s = await load();
      const u = await deps.user();
      const existing = Object.values(s.pushTokens).find((t) => t.userId === u.id && t.token === body.token);
      if (existing) return { id: existing.id };
      const id = `pt-${Object.keys(s.pushTokens).length + 1}-${deps.now()}`;
      s.pushTokens[id] = { id, userId: u.id, provider: body.provider, token: body.token };
      await save();
      return { id };
    },
    async deletePushToken(id: string) {
      const s = await load();
      delete s.pushTokens[id];
      await save();
    },
    async pushTokens(): Promise<{ id: string; provider: string; token: string }[]> {
      const s = await load();
      const u = await deps.user();
      return Object.values(s.pushTokens).filter((t) => t.userId === u.id);
    },
    async presignUpload(body: FilePresignUploadRequest): Promise<FileUploadTicket> {
      const s = await load();
      const u = await deps.user();
      if (!body.mime || !body.sizeBytes || !body.sha256) throw new ApiError('VALIDATION_FAILED', 'mime / sizeBytes / sha256 required', false, [{ path: 'mime', code: 'REQUIRED' }], 400);
      if (body.sizeBytes > 20 * 1024 * 1024) throw new ApiError('VALIDATION_FAILED', 'File too large', false, [{ path: 'sizeBytes', code: 'TOO_LARGE', params: { max: 20 * 1024 * 1024 } }], 400);
      const id = body.fileId ?? `f-${deps.now()}`;
      const prev = s.files[id];
      if (prev && prev.userId !== u.id) throw new ApiError('FORBIDDEN', 'File belongs to someone else', false, { reason: 'FILE_NOT_OWNED' }, 403);
      if (prev && prev.status === 'READY' && prev.sha256 !== body.sha256) throw new ApiError('CONFLICT', 'File exists', false, { reason: 'FILE_EXISTS' }, 409);
      // §11.12 SEC9-L9: the parent's module must be on (403 MODULE_NOT_ENABLED; the phone holds the file).
      const parentModule = body.parent ? FILE_PARENT_MODULE[body.parent.type] : undefined;
      if (parentModule) await requireModule(parentModule);
      // §11.1: the parent must be visible to the caller (404 while its record has not reached the server).
      if (!prev && body.parent && !parentVisible(s, u.id, body.parent)) throw new ApiError('NOT_FOUND', 'Parent record not found', false, { parent: body.parent.type }, 404);
      // Mirrors files.service presignUpload: a file already attached elsewhere (a form's files belong to the submission)
      // refuses another parent — VALIDATION_FAILED parent MISMATCH; no parent keeps the one it has.
      if (prev && body.parent && prev.parentId && (prev.parentType !== body.parent.type || prev.parentId !== body.parent.id)) {
        throw new ApiError('VALIDATION_FAILED', 'Validation failed', false, [{ path: 'parent', code: 'MISMATCH' }], 400);
      }
      if (prev && prev.purpose !== body.purpose) throw new ApiError('VALIDATION_FAILED', 'Validation failed', false, [{ path: 'purpose', code: 'MISMATCH', params: { expected: prev.purpose } }], 400);
      s.files[id] = prev
        ? { ...prev, sha256: prev.status === 'PENDING_UPLOAD' ? body.sha256 : prev.sha256, ...(body.parent && !prev.parentId ? { parentType: body.parent.type, parentId: body.parent.id } : {}) }
        : { id, userId: u.id, sha256: body.sha256, purpose: body.purpose, status: 'PENDING_UPLOAD', parentType: body.parent?.type ?? null, parentId: body.parent?.id ?? null };
      await save();
      return { fileId: id, method: 'PUT', url: `mock://files/blob/${id}`, headers: { 'Content-Type': body.mime }, expiresAt: new Date(deps.now() + 600_000).toISOString(), maxBytes: 20 * 1024 * 1024, status: s.files[id]!.status };
    },
    async completeFile(id: string, sha256: string): Promise<FileMetaLite> {
      const s = await load();
      const f = s.files[id];
      if (!f) throw new ApiError('NOT_FOUND', 'File not found', false, undefined, 404);
      if (f.sha256 !== sha256) throw new ApiError('CONFLICT', 'Hash mismatch', false, { reason: 'HASH_MISMATCH' }, 409);
      // §11.1: only a pending upload is completed (a second complete after a crash is refused, like the server).
      if (f.status !== 'PENDING_UPLOAD') throw new ApiError('CONFLICT', 'File is not pending', false, { reason: 'NOT_PENDING', status: f.status }, 409);
      f.status = 'READY';
      await save();
      if (f.parentType && f.parentId) await deps.fileReady?.({ type: f.parentType, id: f.parentId });
      return { id, purpose: f.purpose, status: 'READY', flags: [] };
    },
    /**
     * Mirrors forms.service submit: the form's file ids become this user's PENDING_UPLOAD references (when unknown) and
     * are attached to the submission (parent form_submission) — never to the visit.
     */
    async attachFiles(ids: readonly string[], purpose: string, parent: { type: string; id: string }) {
      const s = await load();
      const u = await deps.user();
      for (const id of ids) {
        const f = s.files[id] ?? { id, userId: u.id, sha256: '', purpose, status: 'PENDING_UPLOAD' };
        s.files[id] = { ...f, parentType: parent.type, parentId: parent.id };
      }
      await save();
    },
    async fileParent(id: string) {
      const f = (await load()).files[id];
      return f ? { type: f.parentType ?? null, id: f.parentId ?? null, status: f.status } : null;
    },
    async getFile(id: string): Promise<FileMetaLite> {
      const s = await load();
      const f = s.files[id];
      const u = await deps.user();
      if (!f || f.userId !== u.id) throw new ApiError('NOT_FOUND', 'File not found', false, undefined, 404);
      return { id, purpose: f.purpose, status: f.status, flags: [], parent: f.parentType && f.parentId ? { type: f.parentType, id: f.parentId } : null };
    },

    // ---- PHASE10 N.11: online reads of the field screens (PHASE9 §11 shapes) ----
    filePurposes(): PurposeRule[] {
      const img = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];
      const doc = [...img, 'application/pdf'];
      const MB = 1024 * 1024;
      return [
        { key: 'ATTENDANCE_SELFIE', allowedMime: img, maxBytes: 5 * MB }, { key: 'VISIT_PHOTO', allowedMime: img, maxBytes: 10 * MB },
        { key: 'VISIT_SIGNATURE', allowedMime: img, maxBytes: 2 * MB }, { key: 'VISIT_DOCUMENT', allowedMime: doc, maxBytes: 20 * MB },
        ...(['TASK_EVIDENCE', 'EXPENSE_RECEIPT', 'CUSTOMER_PHOTO', 'FORM_FILE', 'LEAVE_DOCUMENT', 'CORRECTION_EVIDENCE', 'ENTITY_ATTACHMENT'] as const).map((key) => ({ key, allowedMime: doc, maxBytes: 10 * MB })),
      ];
    },
    myLeave: () => leaveView(),
    async leavePreview(q: LeavePreviewQuery): Promise<LeavePreview> {
      await requireModule('attendance');
      const type = MOCK_LEAVE_TYPES.find((t) => t.code === q.typeCode);
      if (!type) throw new ApiError('VALIDATION_FAILED', 'Unknown leave type', false, [{ path: 'typeCode', code: 'UNKNOWN_VALUE' }], 400);
      if (q.fromDate > q.toDate) throw new ApiError('VALIDATION_FAILED', 'toDate before fromDate', false, [{ path: 'toDate', code: 'BEFORE_START' }], 400);
      const dayList = leaveDayList(q);
      const days = dayList.reduce((n, x) => n + x.amount, 0);
      const bal = (await leaveView()).balances.find((b) => b.typeCode === q.typeCode);
      const available = bal?.available ?? 0;
      const s = await load();
      const u = await deps.user();
      const overlap = Object.values(s.records.leave_request).find((r) => r._user === u.id && !r._deleted && (r.status === 'PENDING' || r.status === 'APPROVED') && String(r.fromDate) <= q.toDate && String(r.toDate) >= q.fromDate);
      return { days, dayList, available, afterApproval: available - days, plannedVisits: 0, documentRequired: type.documentAfterDays != null && days > type.documentAfterDays, overlapping: overlap ? String(overlap.id) : null };
    },
    async expensePolicy(date: string): Promise<MyExpensePolicy> {
      await requireModule('expenses');
      return parseExpensePolicy({ date, currency: 'INR', submitWithinDays: 30, types: MOCK_EXPENSE_TYPES })!;
    },
    async expenseDistance(date: string): Promise<ExpenseDistance> {
      await requireModule('expenses');
      const km = date === deps.today() ? 18.4 : 23.6;
      return { date, distanceKm: km, source: date === deps.today() ? 'LIVE' : 'SUMMARY', ratePerKm: 4, suggestedAmount: Math.round(km * 4 * 100) / 100 };
    },
    async corrections(): Promise<CorrectionRow[]> {
      await requireModule('attendance');
      const s = await load();
      const u = await deps.user();
      // The server's row shape (attendance-corrections.service list): the asked-for times under `requested`.
      return parseCorrections(Object.values(s.records.attendance_correction).filter((r) => r._user === u.id && !r._deleted).map((r) => {
        const { requestedCheckInAt, requestedCheckOutAt, workTypeCode, ...rest } = strip(r) as Record<string, unknown>;
        return { ...rest, requested: { checkInAt: requestedCheckInAt ?? null, checkOutAt: requestedCheckOutAt ?? null, workTypeCode: workTypeCode ?? null } };
      }));
    },
    /** Dev tools / tests (mockApi MOCK_RESET_ATTENDANCE_KEY): a fresh day — no correction requests. */
    async forgetCorrections() {
      const s = await load();
      s.records.attendance_correction = {};
      await save();
    },
    /**
     * Dev tools / tests (mockApi MOCK_DECIDE_CORRECTION_KEY): a manager decides a PENDING correction — the stored
     * request after the decision (version + 1), or null when there is none to decide.
     */
    async decideCorrection(id: string, status: 'APPROVED' | 'REJECTED', comment?: string): Promise<Rec | null> {
      const s = await load();
      const r = s.records.attendance_correction[id];
      if (!r || r._deleted || r.status !== 'PENDING') return null;
      put(s, 'attendance_correction', { ...r, ...withStatus(status), version: Number(r.version) + 1, decidedAt: iso(), ...(comment ? { decisionComment: comment } : {}) });
      await save();
      return s.records.attendance_correction[id]!;
    },
    /** Day summary parts this mock owns (tasks due / done / overdue on the day, draft expense amount). */
    async dayParts(date: string): Promise<{ tasks: { due: number; done: number; overdue: number } | null; draftExpenseAmount: number | null }> {
      const s = await load();
      const u = await deps.user();
      const mods = await deps.modules();
      const tasks = Object.values(s.records.task).filter((r) => r._user === u.id && !r._deleted);
      const dueOn = tasks.filter((t) => String(t.dueAt ?? '').slice(0, 10) === date);
      const drafts = Object.values(s.records.expense_claim).filter((r) => r._user === u.id && !r._deleted && r.status === 'DRAFT');
      const items = drafts.flatMap((c) => (Array.isArray(c.items) ? (c.items as Record<string, unknown>[]) : [])).filter((i) => i.date === date);
      return {
        tasks: mods.includes('tasks') ? { due: dueOn.length, done: dueOn.filter((t) => t.statusCategory === 'DONE').length, overdue: tasks.filter((t) => t.overdue === true).length } : null,
        draftExpenseAmount: mods.includes('expenses') && items.length ? items.reduce((n, i) => n + Number(i.amount ?? 0), 0) : null,
      };
    },

    // ---- PHASE10 §11.2 custom records + form submissions (mock server) ----
    async publishedEntities() {
      return [MOCK_ASSET_ENTITY];
    },
    async entityRecords(key: string, q: { search?: string | null } = {}) {
      const s = await load();
      const u = await deps.user();
      const needle = (q.search ?? '').trim().toLowerCase();
      return Object.values(s.records.entity_record)
        .filter((r) => r.entityKey === key && !r._deleted && (r._user === u.id || needle))
        .filter((r) => !needle || JSON.stringify(r.data).toLowerCase().includes(needle) || String(r.title).toLowerCase().includes(needle))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .map(strip);
    },
    async entityRecord(key: string, id: string) {
      const s = await load();
      const r = s.records.entity_record[id];
      if (!r || r._deleted || r.entityKey !== key) throw new ApiError('NOT_FOUND', 'Record not found', false, undefined, 404);
      return strip(r);
    },
    async recordWorkflow(key: string, id: string) {
      const s = await load();
      const r = s.records.entity_record[id];
      if (!r || r.entityKey !== key) throw new ApiError('NOT_FOUND', 'Record not found', false, undefined, 404);
      const wf = MOCK_ASSET_ENTITY.workflow;
      const st = wf.states.find((x) => x.code === r.stateKey) ?? null;
      return {
        workflowKey: wf.key, workflowVersion: wf.version, state: st ? { code: st.code, labels: st.labels, category: st.category, color: null } : null,
        pendingApprovalRequestId: r.pendingApprovalRequestId ?? null,
        available: r.pendingApprovalRequestId ? [] : wf.transitions.filter((t) => t.from === r.stateKey && t.action !== 'approve')
          .map((t) => ({ action: t.action, to: t.to, labels: t.labels, evidence: {}, reasonRequired: false, needsApproval: t.action === MOCK_ASSET_APPROVAL.action && Number((r.data as Record<string, unknown>)?.[MOCK_ASSET_APPROVAL.field] ?? 0) > MOCK_ASSET_APPROVAL.above })),
        history: [],
      };
    },
    mockForms: () => [MOCK_SURVEY_FORM, MOCK_VISIT_ORDER_FORM],
    /** My live records of one kind (PHASE10 §11.9: task thread, my submissions). */
    async ownRecords(entity: 'task' | 'form_submission'): Promise<Rec[]> {
      const s = await load();
      const u = await deps.user();
      return Object.values(s.records[entity]).filter((r) => r._user === u.id && !r._deleted);
    },

    /** Pull of a Phase 9 dataset (own records; seq cursor; tombstones for deleted). */
    async pull(dataset: string, cursor: string | null): Promise<PullResponse> {
      const entities = DATASET_ENTITIES[dataset];
      if (!entities) throw new ApiError('VALIDATION_FAILED', 'dataset: unknown', false, [{ path: 'dataset', code: 'INVALID' }], 400);
      const s = await load();
      const u = await deps.user();
      if (cursor && !/^\d+$/.test(cursor)) return { changes: [], nextCursor: '0', hasMore: false, resetRequired: true };
      const since = cursor ? Number(cursor) : 0;
      const rows = entities.flatMap((e) => Object.values(s.records[e]).filter((r) => r._user === u.id && r._seq > since).map((r) => ({ e, r })));
      rows.sort((a, b) => a.r._seq - b.r._seq);
      const changes: PullChange[] = rows
        .filter(({ r }) => since > 0 || !r._deleted)
        .map(({ e, r }) => ({ entity: e, id: r.id, version: r.version, deleted: !!r._deleted, ...(r._deleted ? {} : { record: strip(r) }) }));
      return { changes, nextCursor: String(rows.length ? rows[rows.length - 1]!.r._seq : since || s.seq), hasMore: false, resetRequired: false };
    },

    /** Push of a Phase 9 entity (the caller did idempotency, module, permission and disclosure checks). */
    async applyOp(op: PushRequestItem): Promise<PushResult> {
      const s = await load();
      const u = await deps.user();
      const entity = op.entity as FieldEntity;
      const table = s.records[entity];
      const p = { ...(op.payload as Record<string, unknown>) };
      const reject = (code: string, message: string, details?: Record<string, unknown>): PushResult => ({ operationId: op.operationId, status: 'REJECTED', error: { code, message, ...(details ? { details } : {}) } });
      const accepted = (r: Rec): PushResult => ({ operationId: op.operationId, status: 'ACCEPTED', serverVersion: r.version, serverRecord: strip(r) });
      const existing = table[op.entityId];
      const done = async (r: Rec) => {
        await save();
        return accepted(r);
      };
      if (entity === 'entity_record' || entity === 'form_submission') return applyRecordOp(s, u.id, op, table, existing, reject, done);
      if (op.op === 'CREATE') {
        if (existing) return reject('DUPLICATE', 'Record already exists');
        if (entity === 'leave_request') {
          if (!p.typeCode || !p.fromDate || !p.toDate || !p.reason) return reject('VALIDATION_FAILED', 'typeCode, fromDate, toDate, reason required', { issues: [{ path: 'payload', code: 'REQUIRED' }] });
          if (Object.values(table).some((r) => r._user === u.id && !r._deleted && r.status === 'PENDING' && String(r.fromDate) <= String(p.toDate) && String(r.toDate) >= String(p.fromDate))) {
            return { operationId: op.operationId, status: 'CONFLICT', error: { code: 'CONFLICT', message: 'Overlapping leave' } };
          }
          put(s, entity, { ...p, id: op.entityId, _user: u.id, version: 1, ...withStatus('PENDING'), days: leaveDayList(p as unknown as LeavePreviewQuery).reduce((n, x) => n + x.amount, 0), createdAt: iso() });
          return done(table[op.entityId]!);
        }
        if (entity === 'attendance_correction') {
          if (!p.date || !p.kind || !p.reasonCode) return reject('VALIDATION_FAILED', 'date, kind, reasonCode required', { issues: [{ path: 'payload', code: 'REQUIRED' }] });
          if (String(p.date) > deps.today()) return reject('VALIDATION_FAILED', 'Future day', { issues: [{ path: 'payload.date', code: 'FUTURE_DAY' }] });
          // Mirrors attendance-corrections.service create: the kind's time, each time from the day's start to the end
          // of the NEXT day (a night shift) and not in the future, the check-out after the check-in.
          const inAt = typeof p.requestedCheckInAt === 'string' ? Date.parse(p.requestedCheckInAt) : null;
          const outAt = typeof p.requestedCheckOutAt === 'string' ? Date.parse(p.requestedCheckOutAt) : null;
          const need = (ok: boolean, path: string) => (ok ? null : reject('VALIDATION_FAILED', 'Missing value', { issues: [{ path, code: 'REQUIRED' }] }));
          const missing = (p.kind === 'MISSED_CHECK_IN' && need(inAt !== null, 'requestedCheckInAt')) || (p.kind === 'MISSED_CHECK_OUT' && need(outAt !== null, 'requestedCheckOutAt'))
            || (p.kind === 'WRONG_TIME' && need(inAt !== null || outAt !== null, 'requestedCheckInAt'));
          if (missing) return missing;
          // the day starts at midnight on the organization's clock (Phase 11: it was the device's)
          const lo = Date.parse(zonedInstant(String(p.date), '00:00', demoOrgSettings.timezone));
          const hi = lo + 2 * 86_400_000;
          for (const [t, path] of [[inAt, 'requestedCheckInAt'], [outAt, 'requestedCheckOutAt']] as const) {
            if (t !== null && (Number.isNaN(t) || t < lo || t >= hi || t > deps.now())) return reject('VALIDATION_FAILED', 'The time is outside this day', { issues: [{ path, code: 'OUTSIDE_DAY' }] });
          }
          if (inAt !== null && outAt !== null && outAt <= inAt) return reject('VALIDATION_FAILED', 'Check-out must be after check-in', { issues: [{ path: 'requestedCheckOutAt', code: 'BEFORE_CHECK_IN' }] });
          put(s, entity, { ...p, id: op.entityId, _user: u.id, version: 1, ...withStatus('PENDING'), createdAt: iso() });
          return done(table[op.entityId]!);
        }
        if (entity === 'expense_claim') {
          const bad = claimCustomIssues(p.customData);
          if (bad.length) return reject('VALIDATION_FAILED', 'Claim custom fields invalid', { issues: bad });
          const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : [];
          const total = items.reduce((n, i) => n + (typeof i.amount === 'number' ? i.amount : 0), 0);
          put(s, entity, { ...p, id: op.entityId, _user: u.id, version: 1, number: `CLM-${deps.today().slice(0, 4)}-${String(s.seq + 1).padStart(5, '0')}`, ...withStatus('DRAFT'), currency: 'INR', totalAmount: total, itemCount: items.length, violationCount: 0, approvedAmount: null });
          return done(table[op.entityId]!);
        }
        return reject('VALIDATION_FAILED', `${entity}: CREATE not allowed from the phone`);
      }
      if (!existing || existing._deleted || existing._user !== u.id) return reject('NOT_FOUND', 'Record not found');
      if (op.baseVersion !== null && op.baseVersion !== existing.version) {
        return { operationId: op.operationId, status: 'CONFLICT', serverVersion: existing.version, serverRecord: strip(existing), error: { code: 'CONFLICT', message: 'Record changed on server' } };
      }
      const next = (patch: Record<string, unknown>) => {
        put(s, entity, { ...existing, ...patch, id: existing.id, version: existing.version + 1, updatedAt: iso() });
        return done(table[op.entityId]!);
      };
      if (op.op === 'ACTION' && op.action === 'cancel' && (entity === 'leave_request' || entity === 'attendance_correction')) {
        if (existing.status !== 'PENDING') return reject('INVALID_TRANSITION', `${String(existing.status)} cannot be cancelled`);
        return next(withStatus('CANCELLED'));
      }
      if (entity === 'task') {
        if (op.op === 'UPDATE') return next({ progressNote: p.progressNote ?? null });
        const tr = op.op === 'ACTION' ? TASK_ACTIONS[op.action ?? ''] : undefined;
        if (!tr || !tr.from.includes(String(existing.status))) return reject('INVALID_TRANSITION', `${String(existing.status)} → ${op.action ?? ''} not allowed`);
        if (op.action === 'submit') {
          // §11.7: evidence per category (TaskEvidenceRule) → EVIDENCE_REQUIRED { missing: ('photo'|'gps'|'comment')[] }
          const rule = (existing.evidenceRule ?? NO_EVIDENCE) as typeof NO_EVIDENCE;
          const photos = Array.isArray(p.evidenceFileIds) ? p.evidenceFileIds.length : 0;
          const missing = [
            ...(rule.photo && photos < Math.max(1, rule.minPhotos) ? ['photo'] : []),
            ...(rule.gps && (typeof p.lat !== 'number' || typeof p.lng !== 'number') ? ['gps'] : []),
            ...(rule.comment && !p.comment ? ['comment'] : []),
          ];
          if (missing.length) return reject('EVIDENCE_REQUIRED', 'Add the required evidence', { missing });
        }
        return next({
          ...withStatus(tr.to), ...(p.comment ? { lastComment: p.comment } : {}),
          ...(Array.isArray(p.evidenceFileIds) ? { attachmentFileIds: [...((existing.attachmentFileIds as string[]) ?? []), ...(p.evidenceFileIds as string[])] } : {}),
        });
      }
      if (entity === 'expense_claim') {
        // §11.8: only a DRAFT is edited (CONFLICT reason NOT_DRAFT); submit needs items; withdraw DRAFT→CANCELLED, SUBMITTED→DRAFT.
        if (existing.status !== 'DRAFT' && op.op === 'UPDATE') {
          return { operationId: op.operationId, status: 'CONFLICT', serverVersion: existing.version, serverRecord: strip(existing), error: { code: 'CONFLICT', message: 'Only a draft can be edited', details: { reason: 'NOT_DRAFT' } } };
        }
        if (op.op === 'UPDATE') {
          const merged = Object.fromEntries(Object.entries({ ...((existing.customData as object) ?? {}), ...((p.customData as object) ?? {}) }).filter(([, v]) => v !== null));
          const bad = claimCustomIssues(merged);
          if (bad.length) return reject('VALIDATION_FAILED', 'Claim custom fields invalid', { issues: bad });
          const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : [];
          return next({ ...p, itemCount: items.length, totalAmount: items.reduce((n, i) => n + (typeof i.amount === 'number' ? i.amount : 0), 0) });
        }
        if (op.action === 'submit' && existing.status === 'DRAFT') {
          if (!Number(existing.itemCount)) return reject('VALIDATION_FAILED', 'Add at least one item', { issues: [{ path: 'items', code: 'EMPTY' }] });
          return next({ ...withStatus('SUBMITTED'), submittedAt: iso() });
        }
        if (op.action === 'withdraw' && existing.status === 'DRAFT') return next(withStatus('CANCELLED'));
        if (op.action === 'withdraw' && existing.status === 'SUBMITTED') return next(withStatus('DRAFT'));
        return reject('INVALID_TRANSITION', `${String(existing.status)} → ${op.action ?? op.op} not allowed`);
      }
      return reject('VALIDATION_FAILED', `${entity}: ${op.op} not allowed`);
    },
  };
}
export type MockFieldwork = ReturnType<typeof createMockFieldwork>;

/** §11.10 M3 (backend 9fc50cf): a claim's custom fields are checked on every write (paths customData.<key>); nothing is stored when they fail. */
function claimCustomIssues(customData: unknown): { path: string; code: string }[] {
  const values = customData && typeof customData === 'object' ? (customData as Record<string, unknown>) : {};
  return evaluate(migrate(demoClaimCustomFields.schema), values, { today: new Date().toISOString().slice(0, 10) }).errors.map((e) => ({ path: `customData.${e.path}`, code: e.code }));
}

/** The demo working days of a leave range (Sunday off; first / last half days count 0.5) — preview and CREATE agree. */
export function leaveDayList(q: Pick<LeavePreviewQuery, 'fromDate' | 'toDate' | 'fromHalf' | 'toHalf'>): { date: string; amount: number }[] {
  const out: { date: string; amount: number }[] = [];
  for (let d = new Date(`${q.fromDate}T00:00:00Z`); d.toISOString().slice(0, 10) <= q.toDate; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    if (d.getUTCDay() === 0) continue; // the demo weekly off (Sunday)
    const half = (date === q.fromDate && q.fromHalf === 'SECOND') || (date === q.toDate && q.toHalf === 'FIRST');
    out.push({ date, amount: half ? 0.5 : 1 });
  }
  return out;
}
