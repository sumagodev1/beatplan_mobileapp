/**
 * Mock of the Phase 8 online routes the phone uses, mirroring beatplan_back as shipped (PHASE8_CONTRACT §11.0–§11.7;
 * a permissive mock hides bugs):
 *  - `GET /mobile/targets/me` (§11.3): module `targets` (403 MODULE_NOT_ENABLED) + gate `mobile.targets` (403 FORBIDDEN
 *    { permission, anyOf }); `MobileTargets` with my shares of PUBLISHED targets only — DEMO seed: this month VISIT 350
 *    and SALES 800 000 for the field user, nothing for the week. Actual of VISIT = completed visits of the period
 *    (live from the mock visit records), Planned = planned visits, Gap = target − actual, % = actual ÷ target × 100;
 *  - `POST /mobile/plans/:id/change-requests` (§11.1): module `beat_planning`, gate `mobile.plan.change`, own plan only
 *    (404), policy `planning.fieldCanProposeChanges` (403 POLICY_FIELD_CHANGES_OFF), version (409 VERSION_CONFLICT),
 *    editable plan (409 PLAN_EDITABLE), empty diff (400 add EMPTY_CHANGE), one pending per plan (409 CHANGE_PENDING),
 *    past days (400 PAST_DAY), executed items (400 ITEM_EXECUTED); `PlanChangeRequestRow` PENDING (reapproveOnEdit);
 *    same Idempotency-Key → the same answer;
 *  - issues (§11.5): module `beat_planning` + gate `mobile.issues`; create → owner = my reporting manager (409
 *    CONFLICT { reason: NO_MANAGER }), `typeCode` from master `issue_type` (400 NOT_IN_LIST), SLA 24 h; list
 *    `mine=raised`; `IssueDetail` with the workflow actions I may run (seed workflow `issue`: start / resolve need
 *    `issue.record.respond`, resolve / reopen need a comment); comments and transitions bump the version; the manager's
 *    side is simulated (start + reply after 1 min, resolve after 2 min) so the thread and reopen / close can be tried;
 *  - a missed visit opens an exception event (kept in the mock state; the manager acts on it on the web).
 * State persists in the key-value store (kill → reopen behaves like a real server).
 */
import { ApiError } from './types';
import type { KeyValue } from './mockApi';
import { demoBootstrap, demoCalendar, demoMasters, demoOrgSettings } from './mockData';
import { stateOf } from '../workflow/workflow';
import type { MobileTargetsWire, MyTargets, TargetAchievementWire, TargetPeriodKind } from '../targets';
import { parseMyTargets } from '../targets';
import {
  issueCreateBody, ISSUE_PAGE_SIZE, parseIssueDetail, parseIssuePage, type IssueActionWire, type IssueBox, type IssueCommentInput, type IssueCommentWire, type IssueCreateRequest,
  type IssueDetail, type IssueDetailWire, type IssuePage, type IssueTransitionInput, type NewIssueInput,
} from '../issues';
import { parseWeekSummary, type MyWeekSummary } from '../weekSummary';
import { isLiveItem, parseChangeRequestRow, parsePlan, type Plan, type PlanChangeRequestCreate, type PlanChangeRequestResult, type PlanChangeRequestRowWire, type PlanItemInputWire, type PlanItemWire, type WorkPlanDetailWire, type ClosedPlan, type PlansOnDay } from '../plans';
import { ISSUE_PERMISSIONS, PLAN_CHANGE_PERMISSIONS, PLAN_OWN_PERMISSIONS, PLAN_SUBMIT_PERMISSION, PLAN_VIEW_PERMISSIONS, TARGET_VIEW_PERMISSIONS } from '../authz';
import { addDays, dayInfo, parseCalendar, parseOrgSettings, weekOf } from '../calendar';
import { DAY_PLAN_MAX_ITEMS, type DayPlanCreateBody, type PlanEditBody } from '../ownPlan';
import { zonedParts } from '../orgTime';
import type { PullChange } from '../sync/types';
import type { Labels } from './contracts';

/** Organization setting defaults of the seed (`org_settings.planning`): lock time and planning horizon. */
const PLAN_LOCK_TIME = '09:00';
const PLAN_DAYS_AHEAD = 30;
const PLAN_STATES = {
  DRAFT: { status: 'DRAFT', statusLabels: { en: 'Draft', hi: 'ड्राफ़्ट', mr: 'मसुदा' } },
  SUBMITTED: { status: 'SUBMITTED', statusLabels: { en: 'Submitted', hi: 'जमा किया', mr: 'सादर केले' } },
  CANCELLED: { status: 'CANCELLED', statusLabels: { en: 'Cancelled', hi: 'रद्द', mr: 'रद्द' } },
} as const;
const PLAN_ACTIONS = {
  submit: { action: 'submit', to: 'SUBMITTED', labels: { en: 'Submit', hi: 'जमा करें', mr: 'सादर करा' }, reasonRequired: false },
  withdraw: { action: 'withdraw', to: 'DRAFT', labels: { en: 'Withdraw', hi: 'वापस लें', mr: 'मागे घ्या' }, reasonRequired: false },
};
/** Mine (assigned to me, or on my beat on `date`), else null. */
type CustomerLookup = (id: string, date: string) => Promise<{ name: string; code: string | null; active: boolean } | null>;

/** Set to '1': nobody can approve, sending my plan is refused (409 NO_APPROVER). */
export const MOCK_NO_APPROVER_KEY = 'mock-no-approver-v1';
/** Set to a system reason: at the next read the system cancels my plans that are not in force (§11.9.7). */
export const MOCK_OWN_PLAN_CANCEL_KEY = 'mock-own-plan-cancel-v1';
/** `{status, reason}` JSON: my weekly plan is cancelled / rejected and leaves the pull with that reason. */
export const MOCK_WEEK_PLAN_GONE_KEY = 'mock-week-plan-gone-v1';
const STATE_KEY = 'mock-planning-state-v2';
/** Reporting line of the DEMO seed (field → manager → admin). */
const MANAGER: Record<string, { id: string; name: string }> = { 'u-1': { id: 'u-2', name: 'Sneha Kulkarni' }, 'u-2': { id: 'u-3', name: 'Org Admin' } };

/** Published workflow `issue` (seed prisma/seed-workflows.ts). */
const ISSUE_STATES: Record<string, { category: string; labels: Labels }> = {
  OPEN: { category: 'OPEN', labels: { en: 'Open', hi: 'खुला', mr: 'उघडे' } },
  IN_PROGRESS: { category: 'IN_PROGRESS', labels: { en: 'In progress', hi: 'जारी', mr: 'सुरू आहे' } },
  RESOLVED: { category: 'DONE', labels: { en: 'Resolved', hi: 'हल हुआ', mr: 'सुटले' } },
  CLOSED: { category: 'DONE', labels: { en: 'Closed', hi: 'बंद', mr: 'बंद' } },
};
const ISSUE_TRANSITIONS: { from: string; action: string; to: string; labels: Labels; permissions?: string[]; reasonRequired?: boolean }[] = [
  { from: 'OPEN', action: 'start', to: 'IN_PROGRESS', labels: { en: 'Start work', hi: 'काम शुरू करें', mr: 'काम सुरू करा' }, permissions: ['issue.record.respond'] },
  { from: 'OPEN', action: 'resolve', to: 'RESOLVED', labels: { en: 'Resolve', hi: 'हल करें', mr: 'सोडवा' }, permissions: ['issue.record.respond'], reasonRequired: true },
  { from: 'IN_PROGRESS', action: 'resolve', to: 'RESOLVED', labels: { en: 'Resolve', hi: 'हल करें', mr: 'सोडवा' }, permissions: ['issue.record.respond'], reasonRequired: true },
  { from: 'RESOLVED', action: 'reopen', to: 'OPEN', labels: { en: 'Reopen', hi: 'फिर खोलें', mr: 'पुन्हा उघडा' }, reasonRequired: true },
  { from: 'RESOLVED', action: 'close', to: 'CLOSED', labels: { en: 'Close', hi: 'बंद करें', mr: 'बंद करा' } },
];
const ISSUE_SLA_HOURS = 24;
/** Simulated manager side: start + reply after this long, resolve after twice as long. */
export const MOCK_ISSUE_REPLY_MS = 60_000;

/** DEMO seed shares of the field user (prisma/seed-demo-planning.ts): published MONTH targets. */
const MONTH_SHARES: Record<string, { typeCode: string; value: number }[]> = {
  'u-1': [
    { typeCode: 'VISIT', value: 350 },
    { typeCode: 'SALES', value: 800_000 },
  ],
};

type StoredIssue = Omit<IssueDetailWire, 'actions' | 'canComment'> & { ownerId: string; raisedById: string; simulated: number };
type State = {
  issues: Record<string, StoredIssue>;
  /** Idempotency-Key → the answer's record id. */
  operations: Record<string, { kind: 'issue' | 'comment' | 'change' | 'transition'; id: string; issueId?: string; plan?: WorkPlanDetailWire }>;
  changeRequests: Record<string, PlanChangeRequestRowWire>;
  /** §11.9.1: daily plans people made for themselves. */
  dayPlans: Record<string, WorkPlanDetailWire>;
  exceptions: { kind: 'MISSED'; visitId: string; customerId: string; date: string; reason: string; remark: string | null; ownerId: string | null; at: string }[];
};
const empty = (): State => ({ issues: {}, operations: {}, changeRequests: {}, dayPlans: {}, exceptions: [] });

export function createMockPlanning(deps: {
  kv: KeyValue;
  now: () => number;
  today: () => string;
  /** Puts a notification in the user's inbox (`day` = the plan's day). */
  notify?: (templateKey: string, eventCode: string, day: string, link: { route: string; params: Record<string, string> }) => Promise<void>;
  user: () => Promise<{ id: string; name: string; permissions: string[] }>;
  modules: () => Promise<readonly string[]>;
  visits: () => Promise<Record<string, unknown>[]>;
  /** Effective policy of the caller (`planning.fieldCanProposeChanges`). */
  policy?: () => Promise<Record<string, unknown> | undefined>;
}) {
  let state: State | null = null;
  const load = async (): Promise<State> => {
    if (!state) {
      const raw = await deps.kv.getItem(STATE_KEY);
      state = raw ? { ...empty(), ...(JSON.parse(raw) as State) } : empty();
    }
    return state;
  };
  const save = () => deps.kv.setItem(STATE_KEY, JSON.stringify(state));
  const iso = (ms = deps.now()) => new Date(ms).toISOString();

  async function guard(moduleKey: string, anyOf: readonly string[]) {
    if (!(await deps.modules()).includes(moduleKey)) throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key: moduleKey, upgradeHint: true }, 403);
    const u = await deps.user();
    if (!anyOf.some((k) => u.permissions.includes(k))) throw new ApiError('FORBIDDEN', 'You do not have access to this function', false, { permission: anyOf[0], anyOf: [...anyOf] }, 403);
    return u;
  }
  const invalid = (issues: { path: string; code: string; params?: Record<string, unknown> }[]) =>
    new ApiError('VALIDATION_FAILED', issues.map((i) => `${i.path}: ${i.code}`).join(', '), false, issues, 400);
  const conflict = (message: string, details: Record<string, unknown>) => new ApiError('CONFLICT', message, false, details, 409);
  const notFound = (what: string) => new ApiError('NOT_FOUND', `${what} not found`, false, undefined, 404);

  // ── issues ──
  const statusOf = (code: string) => ({ status: code, statusLabels: ISSUE_STATES[code]?.labels ?? null, statusCategory: ISSUE_STATES[code]?.category ?? null });
  const comment = (i: StoredIssue, kind: IssueCommentWire['kind'], author: { id: string; name: string } | null, body: string, at: string, metadata: Record<string, unknown> = {}): IssueCommentWire =>
    ({ id: `${i.id}-c${i.comments.length + 1}`, kind, author, body, metadata, createdAt: at });
  function move(i: StoredIssue, action: string, actor: { id: string; name: string } | null, body: string, at: string): StoredIssue {
    const t = ISSUE_TRANSITIONS.find((x) => x.from === i.status && x.action === action)!;
    const done = ISSUE_STATES[t.to]?.category === 'DONE';
    const next: StoredIssue = {
      ...i, ...statusOf(t.to), resolvedAt: done ? (i.resolvedAt ?? at) : null,
      slaDueAt: done ? i.slaDueAt : iso(Date.parse(at) + ISSUE_SLA_HOURS * 3_600_000), version: i.version + 1, updatedAt: at,
    };
    next.comments = [...i.comments, comment(i, 'TRANSITION', actor, body, at, { from: i.status, to: t.to, action })];
    next.commentCount = next.comments.length;
    return next;
  }
  /** The simulated manager's side, applied once each when its time has come. */
  function simulate(i: StoredIssue): StoredIssue {
    let x = i;
    const owner = { id: x.ownerId, name: x.owner?.name ?? '' };
    const created = Date.parse(x.createdAt);
    if (x.simulated < 1 && deps.now() - created >= MOCK_ISSUE_REPLY_MS) {
      const at = iso(created + MOCK_ISSUE_REPLY_MS);
      if (x.status === 'OPEN') x = move(x, 'start', owner, '', at);
      x = { ...x, comments: [...x.comments, comment(x, 'COMMENT', owner, 'Noted — I will look into it today.', at)], simulated: 1 };
      x = { ...x, commentCount: x.comments.length, version: x.version + 1, updatedAt: at };
    }
    if (x.simulated < 2 && deps.now() - created >= 2 * MOCK_ISSUE_REPLY_MS) {
      const at = iso(created + 2 * MOCK_ISSUE_REPLY_MS);
      if (x.status === 'OPEN' || x.status === 'IN_PROGRESS') x = move(x, 'resolve', owner, 'Sorted with the distributor.', at);
      x = { ...x, simulated: 2 };
    }
    return x;
  }
  const actionsFor = (i: StoredIssue, permissions: readonly string[]): IssueActionWire[] =>
    ISSUE_TRANSITIONS.filter((t) => t.from === i.status && (!t.permissions?.length || t.permissions.some((k) => permissions.includes(k)))).map((t) => ({
      action: t.action, to: t.to, labels: t.labels, reasonRequired: !!t.reasonRequired,
    }));
  const wire = (i: StoredIssue, permissions: readonly string[]): IssueDetailWire => {
    const { ownerId: _o, raisedById: _r, simulated: _s, ...rest } = i;
    void _o; void _r; void _s;
    // §11.9 canComment: raiser, owner or issue.record.respond — the mock shows an issue only to its raiser / owner.
    return { ...rest, actions: actionsFor(i, permissions), canComment: true };
  };
  const visible = (i: StoredIssue, userId: string) => i.raisedById === userId || i.ownerId === userId;
  async function issueOf(id: string, userId: string): Promise<StoredIssue> {
    const s = await load();
    const raw = s.issues[id];
    if (!raw || !visible(raw, userId)) throw notFound('Issue');
    const i = simulate(raw);
    if (i !== raw) {
      s.issues[id] = i;
      await save();
    }
    return i;
  }

  // ── my own daily plans (§11.9.1) ──
  const OWN_POLICY = { maxVisitsPerDay: 12, allowDuplicateVisits: false, carryForwardEscalateAfter: 3, reapproveOnEdit: true };
  const isTimeLocked = (date: string) => date === deps.today() && (zonedParts(iso(), demoOrgSettings.timezone)?.time ?? '') >= PLAN_LOCK_TIME;
  const timeLocked = () => conflict('Today’s plan is locked', { reason: 'PLAN_LOCKED', lockedReason: 'LOCK_TIME', lockTime: PLAN_LOCK_TIME });
  const versionConflict = (currentVersion: number) => conflict('The plan was changed by someone else', { reason: 'VERSION_CONFLICT', currentVersion });
  /** The lock is a view of state and clock, never stored. */
  function lockView(p: WorkPlanDetailWire): WorkPlanDetailWire {
    const sent = p.status === 'SUBMITTED';
    const reason = p.statusCategory === 'CANCELLED' ? 'CANCELLED' : p.periodEnd < deps.today() ? 'PERIOD_ENDED' : isTimeLocked(p.periodStart) ? 'LOCK_TIME' : sent ? 'PENDING_APPROVAL' : null;
    // §11.9.6: what the owner may do — withdraw also after the lock time, submit not.
    const actions = sent ? [PLAN_ACTIONS.withdraw] : p.status === 'DRAFT' && !reason ? [PLAN_ACTIONS.submit] : [];
    return { ...p, locked: !!reason, lockedReason: reason, editable: !reason, pendingApproval: sent, approvalRequestId: sent ? `apr-plan-${p.id}` : null, actions, canDecide: false };
  }
  /**
   * The system cancels own plans that never went into force: their day is over (job step `ownPlanExpiry`), or the reason
   * in MOCK_OWN_PLAN_CANCEL_KEY. Without a waiting request the owner hears `plan.cancelled`.
   */
  async function expireOwn(s: State) {
    const forced = await deps.kv.getItem(MOCK_OWN_PLAN_CANCEL_KEY);
    let changed = false;
    for (const p of Object.values(s.dayPlans)) {
      if (p.publishedAt || p.statusCategory === 'CANCELLED' || !(forced || p.periodEnd < deps.today())) continue;
      const reason = p.periodEnd < deps.today() ? 'DAY_PASSED' : forced!;
      const version = p.version + 1;
      const entry = { version, action: 'CANCEL', status: 'CANCELLED', reason, actorUserId: null, actorName: null, at: iso(), itemCount: p.items.length };
      s.dayPlans[p.id] = { ...p, ...PLAN_STATES.CANCELLED, statusCategory: 'CANCELLED', version, updatedAt: iso(), versions: [entry, ...p.versions] };
      if (p.status !== 'SUBMITTED') await deps.notify?.('plan.cancelled', 'WORKFLOW_UPDATE', p.periodStart, { route: 'plans', params: { id: p.id } });
      changed = true;
    }
    if (forced) await deps.kv.setItem(MOCK_OWN_PLAN_CANCEL_KEY, '');
    if (changed) await save();
  }
  /** Day rules of an own plan, at create and again at submit (§11.9.7). */
  function assertDay(date: string, userId: string, myPlans: readonly WorkPlanDetailWire[]) {
    const week = myPlans.find((p) => p.kind === 'WEEK' && p.ownerUserId === userId && p.statusCategory !== 'CANCELLED' && p.periodStart <= date && date <= p.periodEnd);
    if (week) throw conflict('Your weekly plan covers this day', { reason: 'WEEK_PLAN_COVERS', weekPlanId: week.id });
    const info = dayInfo(date, parseOrgSettings(demoOrgSettings), parseCalendar(demoCalendar(deps.today())));
    if (!info.workingDay) throw invalid([{ path: 'date', code: 'NON_WORKING_DAY', params: { reason: info.holiday ? 'HOLIDAY' : 'WEEKLY_OFF' } }]);
  }
  /** At submit an issue names the item's id, not its place. */
  async function assertItems(p: WorkPlanDetailWire, customer: CustomerLookup) {
    const issues: { path: string; code: string }[] = [];
    for (const i of p.items.filter((x) => x.customerId && isLiveItem(x))) {
      const c = await customer(i.customerId!, p.periodStart);
      if (!c?.active) issues.push({ path: `items.${i.id}.customerId`, code: c ? 'INACTIVE' : 'NOT_FOUND' });
    }
    if (issues.length) throw invalid(issues);
  }
  async function assertApprover() {
    if ((await deps.kv.getItem(MOCK_NO_APPROVER_KEY)) === '1') throw conflict('Nobody can approve this', { reason: 'NO_APPROVER' });
  }
  const answer = (p: WorkPlanDetailWire) => ({ plan: parsePlan(p)!, record: p as unknown as Record<string, unknown> });
  function replay(s: State, operationId: string) {
    const prior = s.operations[operationId];
    if (!prior) return null;
    if (prior.kind !== 'transition' || !prior.plan) throw conflict('Operation id reused', { reason: 'OPERATION_ID_REUSED' });
    return answer(prior.plan);
  }
  async function keepDay(p: WorkPlanDetailWire, change: Partial<WorkPlanDetailWire>, operationId: string) {
    const s = await load();
    const next = lockView({ ...p, ...change, version: p.version + 1, updatedAt: iso() });
    s.dayPlans[p.id] = next;
    s.operations[operationId] = { kind: 'transition', id: p.id, plan: next };
    await save();
    return answer(next);
  }
  async function itemsOf(input: readonly PlanItemInputWire[], at: string, to: { id: string; date: string; user: { id: string; name: string }; from: number }, customer: CustomerLookup): Promise<PlanItemWire[]> {
    const issues: { path: string; code: string }[] = [];
    let sequence = 0;
    const items: PlanItemWire[] = [];
    for (const [n, i] of input.entries()) {
      const visit = i.itemType !== 'ACTIVITY';
      const c = visit && i.customerId ? await customer(i.customerId, to.date) : null;
      if (visit && !c) issues.push({ path: `${at}.${n}.customerId`, code: 'NOT_FOUND' });
      else if (c && !c.active) issues.push({ path: `${at}.${n}.customerId`, code: 'INACTIVE' });
      else if (!visit && !i.title) issues.push({ path: `${at}.${n}.title`, code: 'REQUIRED' });
      items.push({
        id: `${to.id}-i${to.from + n + 1}`, planId: to.id, itemType: visit ? 'VISIT' : 'ACTIVITY', userId: to.user.id, userName: to.user.name, customerId: i.customerId ?? null,
        customerCode: c?.code ?? null, customerName: c?.name ?? null, customerLat: null, customerLng: null, beatId: null, beatCode: null, date: to.date, endDate: null,
        sequence: visit ? ++sequence : null, timeFrom: null, timeTo: null, purposeCode: i.purposeCode ?? null, priorityCode: i.priorityCode ?? null, expectedOutcome: null, taskRef: null,
        targetRef: null, metricCode: null, value: null, title: i.title ?? null, source: 'MANUAL', originItemId: null, originIssueId: null, sourceItemId: null, state: 'PLANNED', visitId: null,
        visitStatus: null, origin: null, version: 1,
      });
    }
    if (issues.length) throw invalid(issues);
    return items;
  }
  function checkLoad(items: readonly PlanItemWire[]) {
    const ids = items.filter((i) => i.itemType === 'VISIT').map((i) => i.customerId);
    if (ids.length > OWN_POLICY.maxVisitsPerDay) throw invalid([{ path: 'items', code: 'CAPACITY_EXCEEDED', params: { max: OWN_POLICY.maxVisitsPerDay } }]);
    if (new Set(ids).size !== ids.length) throw invalid([{ path: 'items', code: 'DUPLICATE_VISIT' }]);
  }

  return {
    async recordMissed(e: { visitId: string; customerId: string; date: string; reason: string; remark: string | null }) {
      const s = await load();
      if (s.exceptions.some((x) => x.visitId === e.visitId)) return;
      const u = await deps.user();
      s.exceptions.push({ kind: 'MISSED', ...e, ownerId: MANAGER[u.id]?.id ?? null, at: iso() });
      await save();
    },
    /** Test / dev hook: exception events the mock opened. */
    async exceptions() {
      return [...(await load()).exceptions];
    },

    /** The wire answer of `GET /mobile/targets/me` (tests compare it with the spec). */
    async myTargetsWire(periodKind: TargetPeriodKind): Promise<MobileTargetsWire> {
      const u = await guard('targets', TARGET_VIEW_PERMISSIONS);
      const today = deps.today();
      const week = weekOf(today, 'MON');
      const month = periodKind === 'MONTH';
      const start = month ? `${today.slice(0, 8)}01` : week[0]!;
      const end = month ? lastOfMonth(today) : week[6]!;
      const wf = demoBootstrap.workflows.visit;
      const visits = (await deps.visits()).filter((v) => String(v.plannedDate) >= start && String(v.plannedDate) <= end);
      const done = visits.filter((v) => stateOf(wf, String(v.status))?.category === 'DONE').length;
      const typeOf = (code: string) => {
        const m = demoMasters.find((x) => x.listKey === 'target_type' && x.code === code);
        const meta = (m?.metadata ?? {}) as { unit?: string; aggregation?: string; kpiKey?: string };
        return { code, labels: m?.labels ?? {}, unit: meta.unit ?? 'COUNT', aggregation: meta.aggregation ?? 'SUM', kpiKey: meta.kpiKey ?? null };
      };
      const items: TargetAchievementWire[] = (month ? (MONTH_SHARES[u.id] ?? []) : []).map((sh) => {
        const planned = sh.typeCode === 'VISIT' ? visits.length : null;
        const actual = sh.typeCode === 'VISIT' ? done : 0;
        return {
          typeCode: sh.typeCode, type: typeOf(sh.typeCode), target: sh.value, planned, actual,
          gap: sh.value - actual, achievementPct: Math.round((actual / sh.value) * 10000) / 100,
        };
      });
      return {
        periodKind, periodId: `per-${periodKind.toLowerCase()}-${start}`, periodStart: start, periodEnd: end,
        periodLabel: month ? today.slice(0, 7) : isoWeekLabel(start), items, asOf: iso(),
      };
    },
    async myTargets(periodKind: TargetPeriodKind): Promise<MyTargets> {
      return parseMyTargets(await this.myTargetsWire(periodKind))!;
    },

    async changeRequest(planId: string, body: PlanChangeRequestCreate, operationId: string, myPlans: readonly WorkPlanDetailWire[]): Promise<PlanChangeRequestResult> {
      const u = await guard('beat_planning', PLAN_CHANGE_PERMISSIONS);
      const s = await load();
      const prior = s.operations[operationId];
      if (prior) {
        if (prior.kind !== 'change') throw conflict('Operation id reused', { reason: 'OPERATION_ID_REUSED' });
        return parseChangeRequestRow(s.changeRequests[prior.id]!);
      }
      const plan = myPlans.find((p) => p.id === planId && p.ownerUserId === u.id);
      if (!plan) throw notFound('Plan');
      const planning = ((await deps.policy?.())?.planning ?? {}) as { fieldCanProposeChanges?: unknown };
      if (planning.fieldCanProposeChanges === false) {
        throw new ApiError('FORBIDDEN', 'Your organization does not allow plan change proposals', false, { reason: 'POLICY_FIELD_CHANGES_OFF', policy: 'planning.fieldCanProposeChanges' }, 403);
      }
      if (!body.reason?.trim()) throw invalid([{ path: 'reason', code: 'REQUIRED' }]);
      if (plan.version !== body.version) throw conflict('The plan was changed by someone else. Reload and try again.', { reason: 'VERSION_CONFLICT', currentVersion: plan.version });
      if (plan.editable) throw conflict('This plan is still a draft: edit it directly', { reason: 'PLAN_EDITABLE' });
      const add = body.add ?? [];
      const remove = body.remove ?? [];
      const update = body.update ?? [];
      if (!add.length && !remove.length && !update.length) throw invalid([{ path: 'add', code: 'EMPTY_CHANGE' }]);
      const pending = Object.values(s.changeRequests).find((c) => c.planId === planId && c.status === 'PENDING');
      if (pending) throw conflict('A change request of this plan is waiting', { reason: 'CHANGE_PENDING', changeRequestId: pending.id });
      const today = deps.today();
      const items = new Map(plan.items.map((i) => [i.id, i]));
      const issues: { path: string; code: string }[] = [];
      remove.forEach((id, k) => {
        const r = items.get(id);
        if (!r) issues.push({ path: `remove.${k}`, code: 'NOT_FOUND' });
        else if (r.date && r.date < today) issues.push({ path: `remove.${k}`, code: 'PAST_DAY' });
        else if (r.visitId && r.state === 'EXECUTED') issues.push({ path: `remove.${k}`, code: 'ITEM_EXECUTED' });
      });
      update.forEach((x, k) => {
        const r = items.get(x.id);
        if (!r) issues.push({ path: `update.${k}.id`, code: 'NOT_FOUND' });
        else if (r.date && r.date < today) issues.push({ path: `update.${k}.id`, code: 'PAST_DAY' });
        if (x.patch.date && x.patch.date < today) issues.push({ path: `update.${k}.patch.date`, code: 'PAST_DAY' });
      });
      add.forEach((a, k) => {
        if (a.date && a.date < today) issues.push({ path: `add.${k}.date`, code: 'PAST_DAY' });
      });
      if (issues.length) throw invalid(issues);
      const id = `pcr-${Object.keys(s.changeRequests).length + 1}`;
      s.changeRequests[id] = {
        id, planId, planKind: plan.kind, planTitle: plan.title, ownerUserId: plan.ownerUserId, ownerName: plan.ownerName, status: 'PENDING', reason: body.reason.trim(),
        diff: { add: add as Record<string, unknown>[], remove, update: update as { id: string; patch: Record<string, unknown> }[] },
        requestedBy: u.id, requestedByName: u.name, approvalRequestId: `apr-${id}`, decidedBy: null, decidedAt: null, decisionComment: null,
        planVersion: plan.version, appliedVersion: null, version: 1, createdAt: iso(),
      };
      s.operations[operationId] = { kind: 'change', id };
      await save();
      return parseChangeRequestRow(s.changeRequests[id]!);
    },
    /**
     * §11.10 `POST /mobile/plans/:id/transitions`: own WEEK plan only (404), permission `plan.record.submit` for submit
     * (403 FORBIDDEN { permission }), version (409 VERSION_CONFLICT), draft side only (409 INVALID_TRANSITION) →
     * SUBMITTED + pendingApproval. Same Idempotency-Key → the same answer.
     */
    async transition(planId: string, body: { action: string; version: number }, operationId: string, myPlans: readonly WorkPlanDetailWire[], customer: CustomerLookup = async () => null): Promise<{ plan: Plan; record: Record<string, unknown> }> {
      const u = await guard('beat_planning', [...PLAN_VIEW_PERMISSIONS, ...PLAN_OWN_PERMISSIONS]);
      const s = await load();
      const prior = s.operations[operationId];
      if (prior) {
        if (prior.kind !== 'transition' || !prior.plan) throw conflict('Operation id reused', { reason: 'OPERATION_ID_REUSED' });
        return { plan: parsePlan(prior.plan)!, record: prior.plan as unknown as Record<string, unknown> };
      }
      const own = s.dayPlans[planId];
      if (own) return this.ownStep(own, body, operationId, u, myPlans, customer);
      const plan = myPlans.find((p) => p.id === planId && p.ownerUserId === u.id && p.kind === 'WEEK');
      if (!plan) throw notFound('Plan');
      if (body.action === 'submit' && !u.permissions.includes(PLAN_SUBMIT_PERMISSION)) {
        throw new ApiError('FORBIDDEN', 'You do not have access to this function', false, { permission: PLAN_SUBMIT_PERMISSION }, 403);
      }
      if (plan.version !== body.version) throw conflict('The plan was changed by someone else. Reload and try again.', { reason: 'VERSION_CONFLICT', currentVersion: plan.version });
      if (body.action !== 'submit' || plan.statusCategory !== 'OPEN' || plan.pendingApproval) throw new ApiError('INVALID_TRANSITION', 'This action is not allowed now', false, { from: plan.status, action: body.action }, 409);
      const next: WorkPlanDetailWire = {
        ...plan, status: 'SUBMITTED', statusLabels: { en: 'Submitted', hi: 'जमा की गई', mr: 'सादर केली' }, locked: true, lockedReason: 'SUBMITTED', editable: false,
        pendingApproval: true, approvalRequestId: `apr-plan-${plan.id}`, submittedAt: iso(), version: plan.version + 1, updatedAt: iso(),
      };
      s.operations[operationId] = { kind: 'transition', id: planId, plan: next };
      await save();
      return { plan: parsePlan(next)!, record: next as unknown as Record<string, unknown> };
    },
    // ── my own daily plans (§11.9.1) ──
    async ownPlans(): Promise<WorkPlanDetailWire[]> {
      const u = await deps.user();
      const s = await load();
      await expireOwn(s);
      // Like the pull: cancelled plans are not sent (the phone gets a tombstone) and `actions` stay empty.
      return Object.values(s.dayPlans)
        .filter((p) => p.ownerUserId === u.id && p.statusCategory !== 'CANCELLED' && p.periodEnd >= addDays(deps.today(), -35))
        .map((p) => ({ ...lockView(p), actions: [], canDecide: false }));
    },
    /** §11.9.7 `cancellation` of a tombstone: why my cancelled plan left the pull (undefined = it was not cancelled). */
    async cancellationOf(planId: string, myPlans: readonly WorkPlanDetailWire[]): Promise<PullChange['cancellation']> {
      const p = (await load()).dayPlans[planId];
      if (p?.statusCategory !== 'CANCELLED') return undefined;
      const reason = p.versions[0]?.reason ?? null;
      const week = reason === 'WEEK_PLAN_COVERS' ? myPlans.find((w) => w.kind === 'WEEK' && w.periodStart <= p.periodStart && p.periodStart <= w.periodEnd) : null;
      return { status: p.status, reason, kind: p.kind, date: p.periodStart, weekPlanId: week?.id ?? null };
    },
    /** `GET /mobile/plans?date=` → `day` with my actions; a cancelled plan is not returned. */
    /**
     * Backend f7bdeee: `GET /mobile/plans?date=` closed plans of the day (only while no live plan of that kind is left)
     * and where "Plan my day" starts (same rules as create). `weekGone`: MOCK_WEEK_PLAN_GONE_KEY.
     */
    async plansOn(date: string, myPlans: readonly WorkPlanDetailWire[], weekGone: { status: string; reason: string | null } | null): Promise<PlansOnDay> {
      const u = await guard('beat_planning', [...PLAN_VIEW_PERMISSIONS, ...PLAN_OWN_PERMISSIONS]);
      const s = await load();
      await expireOwn(s);
      const mine = (p: WorkPlanDetailWire) => p.ownerUserId === u.id && p.periodStart <= date && date <= p.periodEnd;
      const all = [...myPlans, ...Object.values(s.dayPlans)].filter(mine);
      const closed = (p: WorkPlanDetailWire | undefined, status: string, reason: string | null): ClosedPlan | null =>
        p ? { id: p.id, kind: p.kind === 'WEEK' ? 'WEEK' : 'DAY', status, workflowVersion: 1, action: status === 'REJECTED' ? 'reject' : 'cancel', periodStart: p.periodStart, periodEnd: p.periodEnd, reason, decidedBy: status === 'REJECTED' ? (MANAGER[u.id] ?? null) : null, decidedAt: p.updatedAt ?? iso() } : null;
      const liveWeek = weekGone ? null : all.find((p) => p.kind === 'WEEK' && p.statusCategory !== 'CANCELLED');
      const goneWeek = weekGone ? all.find((p) => p.kind === 'WEEK') : undefined;
      const liveDay = all.find((p) => p.kind === 'DAY' && p.statusCategory !== 'CANCELLED');
      const goneDay = liveDay ? undefined : Object.values(s.dayPlans).filter((p) => mine(p) && p.statusCategory === 'CANCELLED').sort((a, b) => b.version - a.version)[0];
      const own = PLAN_OWN_PERMISSIONS.some((k) => u.permissions.includes(k));
      const live = (d: string) => [...myPlans, ...Object.values(s.dayPlans)].some((p) => p.ownerUserId === u.id && p.statusCategory !== 'CANCELLED' && p.periodStart <= d && d <= p.periodEnd && !(weekGone && p.kind === 'WEEK'));
      const horizonEnd = addDays(deps.today(), PLAN_DAYS_AHEAD);
      const settings = parseOrgSettings(demoOrgSettings);
      const cal = parseCalendar(demoCalendar(deps.today()));
      let firstDay: string | null = null;
      for (let d = deps.today(); d <= horizonEnd && !firstDay; d = addDays(d, 1)) {
        if (isTimeLocked(d) || !dayInfo(d, settings, cal).workingDay || live(d)) continue;
        firstDay = d;
      }
      return {
        closedWeek: liveWeek ? null : closed(goneWeek, weekGone?.status ?? 'CANCELLED', weekGone?.reason ?? null),
        closedDay: closed(goneDay, goneDay?.status ?? 'CANCELLED', (goneDay?.versions[0] as { reason?: string | null } | undefined)?.reason ?? null),
        ownDay: own ? { firstDay, lockTime: PLAN_LOCK_TIME, todayLocked: isTimeLocked(deps.today()), horizonEnd } : null,
      };
    },
    async myDay(date: string): Promise<Plan | null> {
      const u = await guard('beat_planning', PLAN_OWN_PERMISSIONS);
      const s = await load();
      await expireOwn(s);
      const p = Object.values(s.dayPlans).find((x) => x.ownerUserId === u.id && x.statusCategory !== 'CANCELLED' && x.periodStart === date);
      return p ? parsePlan(lockView(p)) : null;
    },
    /** submit / withdraw of my own plan; anything else keeps the workflow's permission. */
    async ownStep(raw: WorkPlanDetailWire, body: { action: string; version: number }, operationId: string, u: { id: string; permissions: string[] }, myPlans: readonly WorkPlanDetailWire[], customer: CustomerLookup) {
      const plan = lockView(raw);
      if (plan.ownerUserId !== u.id || !PLAN_OWN_PERMISSIONS.some((k) => u.permissions.includes(k))) throw notFound('Plan');
      if (plan.version !== body.version) throw versionConflict(plan.version);
      const submit = body.action === 'submit';
      if (submit && plan.lockedReason === 'LOCK_TIME') throw timeLocked();
      if (body.action === 'publish' || body.action === 'start') throw new ApiError('INVALID_TRANSITION', 'The plan is not approved yet', false, { reason: 'APPROVAL_REQUIRED', allowed: plan.actions.map((a) => a.action) }, 409);
      if (plan.status !== (submit ? 'DRAFT' : 'SUBMITTED') || !(submit || body.action === 'withdraw')) throw new ApiError('INVALID_TRANSITION', 'This action is not allowed now', false, { from: plan.status, action: body.action }, 409);
      if (submit) {
        assertDay(plan.periodStart, u.id, myPlans);
        await assertItems(plan, customer);
        await assertApprover();
      }
      return keepDay(raw, submit ? { ...PLAN_STATES.SUBMITTED, submittedAt: iso() } : PLAN_STATES.DRAFT, operationId);
    },
    async createDay(body: DayPlanCreateBody, operationId: string, myPlans: readonly WorkPlanDetailWire[], customer: CustomerLookup) {
      const u = await guard('beat_planning', PLAN_OWN_PERMISSIONS);
      const s = await load();
      const prior = replay(s, operationId);
      if (prior) return prior;
      const { date } = body;
      if (!body.items.length || body.items.length > DAY_PLAN_MAX_ITEMS) throw invalid([{ path: 'items', code: 'INVALID' }]);
      if (date < deps.today()) throw invalid([{ path: 'date', code: 'PAST_PERIOD' }]);
      if (isTimeLocked(date)) throw timeLocked();
      assertDay(date, u.id, myPlans);
      const live = [...myPlans, ...Object.values(s.dayPlans)].filter((p) => p.ownerUserId === u.id && p.statusCategory !== 'CANCELLED' && p.periodStart <= date && date <= p.periodEnd);
      const last = addDays(deps.today(), PLAN_DAYS_AHEAD);
      if (date > last) throw invalid([{ path: 'date', code: 'BEYOND_HORIZON', params: { daysAhead: PLAN_DAYS_AHEAD, lastStartDate: last } }]);
      const day = live.find((p) => p.kind === 'DAY');
      if (day) throw new ApiError('DUPLICATE', 'A plan already exists for this day', false, { reason: 'PLAN_EXISTS', existingId: day.id }, 409);
      if (body.submit) await assertApprover();
      const id = `pl-own-${Object.keys(s.dayPlans).length + 1}`;
      const items = await itemsOf(body.items, 'items', { id, date, user: u, from: 0 }, customer);
      checkLoad(items);
      const plan: WorkPlanDetailWire = {
        id, kind: 'DAY', periodId: `per-day-${date}`, periodStart: date, periodEnd: date, nodeId: null, nodeName: null, ownerUserId: u.id, ownerName: u.name, parentPlanId: null, title: '',
        ...PLAN_STATES.DRAFT, statusCategory: 'OPEN', workflowVersion: 1, locked: false, lockedReason: null, itemCount: items.length, visitCount: 0, submittedAt: null, approvedAt: null,
        publishedAt: null, approvalRequestId: null, pendingApproval: false, ownPlan: true, origin: 'OWN', version: 0, createdAt: iso(), updatedAt: iso(), notes: body.notes ?? null, customData: {}, items,
        actions: [], editable: true, changeRequests: [], versions: [], policy: OWN_POLICY,
      };
      return keepDay(plan, body.submit ? { ...PLAN_STATES.SUBMITTED, submittedAt: iso() } : {}, operationId);
    },
    async editDay(planId: string, body: PlanEditBody, operationId: string, customer: CustomerLookup) {
      const u = await guard('beat_planning', PLAN_OWN_PERMISSIONS);
      const s = await load();
      const prior = replay(s, operationId);
      if (prior) return prior;
      const raw = s.dayPlans[planId];
      if (!raw || raw.ownerUserId !== u.id) throw notFound('Plan');
      const plan = lockView(raw);
      if (!body.reason.trim()) throw invalid([{ path: 'reason', code: 'REQUIRED' }]);
      if (!body.add.length && !body.update.length && !body.remove.length && !body.sequences.length) throw invalid([{ path: 'add', code: 'EMPTY_CHANGE' }]);
      if (plan.version !== body.version) throw versionConflict(plan.version);
      if (plan.locked) throw conflict('This plan is locked', { reason: 'PLAN_LOCKED', lockedReason: plan.lockedReason });
      const kept = plan.items.filter((i) => !body.remove.includes(i.id)).map((i) => ({ ...i, ...body.update.find((x) => x.id === i.id)?.patch }) as PlanItemWire);
      const added = await itemsOf(body.add, 'add', { id: planId, date: plan.periodStart, user: u, from: plan.version * 1000 }, customer);
      const items = [...kept, ...added];
      const order = body.sequences[0]?.itemIds.map((x) => (x.startsWith('add:') ? added[Number(x.slice(4))]?.id : x));
      const visits = items.filter((i) => i.itemType === 'VISIT');
      if (order && (order.length !== visits.length || visits.some((v) => !order.includes(v.id)))) throw invalid([{ path: 'itemIds', code: 'INCOMPLETE', params: { expected: visits.length } }]);
      (order ? visits.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : visits).forEach((v, n) => (v.sequence = n + 1));
      checkLoad(items);
      return keepDay(raw, { items, itemCount: items.length }, operationId);
    },
    /** Test hook: the change requests the mock holds (wire rows). */
    async changeRequests() {
      return Object.values((await load()).changeRequests);
    },

    /** `box` (backend §11.9): all = raised by me OR owned by me; raised; assigned (owned by me). */
    async myIssuesWire(box: IssueBox = 'all'): Promise<IssueDetailWire[]> {
      const u = await guard('beat_planning', ISSUE_PERMISSIONS);
      const s = await load();
      const mine = Object.keys(s.issues).filter((id) => {
        const i = s.issues[id]!;
        const raised = i.raisedById === u.id;
        const owned = i.owner?.id === u.id;
        return box === 'raised' ? raised : box === 'assigned' ? owned : raised || owned;
      });
      const out: IssueDetailWire[] = [];
      for (const id of mine) out.push(wire(await issueOf(id, u.id), u.permissions));
      return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    },
    /** One page (`pagination` like the server's paged lists). The list sends IssueSummary rows (no actions / comments). */
    async myIssuesEnvelope(box: IssueBox, page: number, pageSize = ISSUE_PAGE_SIZE): Promise<{ data: unknown[]; pagination: { nextCursor: string | null; hasMore: boolean; page: number; pageSize: number; total: number } }> {
      const all = (await this.myIssuesWire(box)).map(({ actions: _a, comments: _c, ...row }) => (void _a, void _c, row));
      const from = (Math.max(1, page) - 1) * pageSize;
      const hasMore = from + pageSize < all.length;
      return { data: all.slice(from, from + pageSize), pagination: { nextCursor: hasMore ? String(page + 1) : null, hasMore, page, pageSize, total: all.length } };
    },
    async myIssues(box: IssueBox = 'all', page = 1): Promise<IssuePage> {
      const env = await this.myIssuesEnvelope(box, page);
      return parseIssuePage(env.data, env.pagination, page);
    },
    /** `GET /mobile/plans/week-summary` (§11.6): my row, live preview from the demo plans of the week. */
    async myWeekSummary(date: string, plans: readonly unknown[]): Promise<MyWeekSummary | null> {
      await guard('beat_planning', PLAN_VIEW_PERMISSIONS);
      const parsed = plans.map((p) => parsePlan(p)).filter((p): p is Plan => !!p);
      const week = parsed.find((p) => p.kind === 'WEEK' && p.periodStart <= date && date <= p.periodEnd);
      if (!week) return null;
      const visits = week.items.filter((i) => i.itemType === 'VISIT');
      const count = (st: string) => visits.filter((i) => i.state === st).length;
      const planned = visits.filter((i) => isLiveItem(i)).length;
      const completed = count('EXECUTED');
      const row = {
        employees: 1, planned, completed, missed: count('MISSED'), pending: count('PENDING'),
        carriedForward: visits.filter((i) => i.source === 'CARRY_FORWARD').length, rescheduled: 0, reassigned: 0, unplanned: 0,
        sales: null, collection: null, coveragePct: null, productivePct: null,
        adherencePct: planned ? Math.round((completed / planned) * 10000) / 100 : null, target: null, achievementPct: null, gap: null,
      };
      return parseWeekSummary({
        periodId: week.periodId, periodStart: week.periodStart, periodEnd: week.periodEnd, periodLabel: week.title ?? '', frozen: false, closure: null,
        totals: row, nodes: [], employees: [{ ...row, userId: 'me', userName: '', nodeId: null, nodeName: null }], total: 1, page: 1, pageSize: 1,
      });
    },
    async issue(id: string): Promise<IssueDetail> {
      const u = await guard('beat_planning', ISSUE_PERMISSIONS);
      return parseIssueDetail(wire(await issueOf(id, u.id), u.permissions));
    },
    async createIssue(input: NewIssueInput): Promise<IssueDetail> {
      const u = await guard('beat_planning', ISSUE_PERMISSIONS);
      const s = await load();
      const prior = s.operations[input.operationId];
      if (prior) {
        if (prior.kind !== 'issue') throw conflict('Operation id reused', { reason: 'OPERATION_ID_REUSED' });
        return parseIssueDetail(wire(await issueOf(prior.id, u.id), u.permissions));
      }
      const body: IssueCreateRequest = issueCreateBody(input);
      if (!body.title) throw invalid([{ path: 'title', code: 'REQUIRED' }]);
      if (body.typeCode && !demoMasters.some((m) => m.listKey === 'issue_type' && m.code === body.typeCode)) throw invalid([{ path: 'typeCode', code: 'NOT_IN_LIST' }]);
      const owner = MANAGER[u.id];
      if (!owner) throw conflict('You have no reporting manager to raise this to', { reason: 'NO_MANAGER' });
      const id = `iss-${Object.keys(s.issues).length + 1}`;
      const at = iso();
      s.issues[id] = {
        id, typeCode: body.typeCode ?? null, title: body.title, description: body.description ?? null, ...statusOf('OPEN'), raisedBy: { id: u.id, name: u.name }, owner,
        customerId: body.customerId ?? null, visitId: body.visitId ?? null, exceptionId: null, escalationLevel: 0,
        slaDueAt: iso(deps.now() + ISSUE_SLA_HOURS * 3_600_000), overdue: false, resolvedAt: null, commentCount: 0, version: 1,
        createdAt: at, updatedAt: at, comments: [], ownerId: owner.id, raisedById: u.id, simulated: 0,
      };
      s.operations[input.operationId] = { kind: 'issue', id };
      await save();
      return parseIssueDetail(wire(s.issues[id]!, u.permissions));
    },
    async commentIssue(id: string, input: IssueCommentInput): Promise<IssueDetail> {
      const u = await guard('beat_planning', ISSUE_PERMISSIONS);
      const s = await load();
      const prior = s.operations[input.operationId];
      if (prior) {
        if (prior.kind !== 'comment' || prior.issueId !== id) throw conflict('Operation id reused', { reason: 'OPERATION_ID_REUSED' });
        return parseIssueDetail(wire(await issueOf(id, u.id), u.permissions));
      }
      const i = await issueOf(id, u.id);
      if (!input.body?.trim()) throw invalid([{ path: 'body', code: 'REQUIRED' }]);
      const at = iso();
      const comments = [...i.comments, comment(i, 'COMMENT', { id: u.id, name: u.name }, input.body.trim(), at)];
      s.issues[id] = { ...i, comments, commentCount: comments.length, version: i.version + 1, updatedAt: at };
      s.operations[input.operationId] = { kind: 'comment', id: comments[comments.length - 1]!.id, issueId: id };
      await save();
      return parseIssueDetail(wire(s.issues[id]!, u.permissions));
    },
    async issueTransition(id: string, input: IssueTransitionInput): Promise<IssueDetail> {
      const u = await guard('beat_planning', ISSUE_PERMISSIONS);
      const s = await load();
      const i = await issueOf(id, u.id);
      if (i.version !== input.version) throw conflict('The issue was changed by someone else. Reload and try again.', { reason: 'VERSION_CONFLICT', currentVersion: i.version });
      const t = ISSUE_TRANSITIONS.find((x) => x.from === i.status && x.action === input.action);
      if (!t) {
        throw new ApiError('INVALID_TRANSITION', `${i.status} → ${input.action} is not allowed`, false, {
          from: i.status, action: input.action, allowed: ISSUE_TRANSITIONS.filter((x) => x.from === i.status).map((x) => x.action),
        }, 409);
      }
      if (t.permissions?.length && !t.permissions.some((k) => u.permissions.includes(k))) {
        throw new ApiError('FORBIDDEN', 'You may not run this action', false, { permission: t.permissions[0], anyOf: t.permissions }, 403);
      }
      const text = input.comment?.trim() ?? '';
      if (t.reasonRequired && !text) throw invalid([{ path: 'comment', code: 'REQUIRED' }]);
      s.issues[id] = move(i, t.action, { id: u.id, name: u.name }, text, iso());
      await save();
      return parseIssueDetail(wire(s.issues[id]!, u.permissions));
    },
  };
}

function lastOfMonth(date: string): string {
  const d = new Date(`${date.slice(0, 8)}01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

/** ISO week label of a week's first day ('2026-W51'). */
function isoWeekLabel(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const wd = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - wd + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
