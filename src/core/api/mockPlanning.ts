/**
 * Mock of the Phase 8 online routes the phone uses (PHASE8_CONTRACT §3–§5), mirroring the server's rules so the mock
 * does not hide bugs:
 *  - my targets: module `targets` (403 MODULE_NOT_ENABLED) + `target.record.view` (403 FORBIDDEN { permission });
 *    Target / Planned / Actual / Gap / Achievement per target type, Actual of VISIT = visits completed (live from the
 *    mock visit records) on top of a month / week baseline;
 *  - plan change request: module `beat_planning`, `plan.change.request`, the plan must be one of mine (404), a reason
 *    (400 VALIDATION_FAILED [{ path: reason, code: REQUIRED }]) and at least one change; same operationId → replayed;
 *  - issues: module `beat_planning`; create needs `issue.record.create`, list / read `issue.record.view` or create;
 *    the owner is the manager (back traversal: u-1 → u-2); a manager reply is simulated a little later so the
 *    thread shows a reply; same operationId → the same issue / comment (replayed);
 *  - a missed visit opens an exception event (kept in the mock state; the manager acts on it on the web).
 * State persists in the key-value store (kill → reopen behaves like a real server).
 */
import { ApiError } from './types';
import type { KeyValue } from './mockApi';
import type { PlanChangeRequestResult } from './contracts';
import { demoBootstrap } from './mockData';
import { stateOf } from '../workflow/workflow';
import type { MyTargets, TargetPeriodKind } from '../targets';
import type { IssueComment, IssueCommentInput, IssueDetail, IssueSummary, NewIssueInput } from '../issues';
import type { PlanChangeRequestInput } from '../plans';
import { ISSUE_CREATE_PERMISSIONS, ISSUE_VIEW_PERMISSIONS, PLAN_CHANGE_PERMISSIONS, TARGET_VIEW_PERMISSIONS } from '../authz';
import { weekOf } from '../calendar';

const STATE_KEY = 'mock-planning-state-v1';
const MANAGER: Record<string, { id: string; name: string }> = { 'u-1': { id: 'u-2', name: 'Sneha Kulkarni' }, 'u-2': { id: 'u-3', name: 'Org Admin' } };
const STATUS = {
  OPEN: { status: 'OPEN', statusLabels: { en: 'Open', hi: 'खुला', mr: 'खुले' }, statusCategory: 'OPEN' },
  IN_PROGRESS: { status: 'IN_PROGRESS', statusLabels: { en: 'In progress', hi: 'जारी', mr: 'सुरू आहे' }, statusCategory: 'IN_PROGRESS' },
};
/** A simulated manager reply arrives this long after the issue was raised. */
const REPLY_AFTER_MS = 60_000;

type StoredIssue = IssueDetail & { ownerId: string; raisedById: string; operationId: string };
type State = {
  issues: Record<string, StoredIssue>;
  /** operationId → issue id / comment id. */
  operations: Record<string, { kind: 'issue' | 'comment' | 'change'; id: string; issueId?: string }>;
  changeRequests: Record<string, { id: string; planId: string; userId: string; reason: string; changes: unknown[]; status: string; createdAt: string }>;
  exceptions: { kind: 'MISSED'; visitId: string; customerId: string; date: string; reason: string; remark: string | null; ownerId: string | null; at: string }[];
};
const empty = (): State => ({ issues: {}, operations: {}, changeRequests: {}, exceptions: [] });

export function createMockPlanning(deps: {
  kv: KeyValue;
  now: () => number;
  today: () => string;
  user: () => Promise<{ id: string; name: string; permissions: string[] }>;
  modules: () => Promise<readonly string[]>;
  visits: () => Promise<Record<string, unknown>[]>;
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
  const iso = () => new Date(deps.now()).toISOString();

  async function guard(moduleKey: string, anyOf: readonly string[]) {
    if (!(await deps.modules()).includes(moduleKey)) throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key: moduleKey, upgradeHint: true }, 403);
    const u = await deps.user();
    if (!anyOf.some((k) => u.permissions.includes(k))) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: anyOf[0] }, 403);
    return u;
  }
  const validation = (path: string, code = 'REQUIRED') => new ApiError('VALIDATION_FAILED', `${path}: ${code}`, false, [{ path, code }], 400);

  /** Simulated manager reply (once) after REPLY_AFTER_MS. */
  function withReply(i: StoredIssue): StoredIssue {
    if (i.comments.some((c) => c.author?.id === i.ownerId)) return i;
    if (deps.now() - Date.parse(i.createdAt) < REPLY_AFTER_MS) return i;
    const owner = MANAGER[i.raisedById] ?? { id: i.ownerId, name: i.ownerId };
    const at = new Date(Date.parse(i.createdAt) + REPLY_AFTER_MS).toISOString();
    return { ...i, ...STATUS.IN_PROGRESS, comments: [...i.comments, { id: `${i.id}-r1`, author: owner, body: 'Noted — I will look into it today.', createdAt: at }], commentCount: i.comments.length + 1, updatedAt: at };
  }
  const summary = (i: StoredIssue): IssueSummary => {
    const { description: _d, comments: _c, ownerId: _o, raisedById: _r, operationId: _op, ...rest } = i;
    void _d; void _c; void _o; void _r; void _op;
    return rest;
  };
  const detail = (i: StoredIssue): IssueDetail => {
    const { ownerId: _o, raisedById: _r, operationId: _op, ...rest } = i;
    void _o; void _r; void _op;
    return rest;
  };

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

    async myTargets(periodKind: TargetPeriodKind): Promise<MyTargets> {
      await guard('targets', TARGET_VIEW_PERMISSIONS);
      const today = deps.today();
      const week = weekOf(today, 'MON');
      const start = periodKind === 'MONTH' ? `${today.slice(0, 8)}01` : week[0]!;
      const endDate = periodKind === 'MONTH' ? lastOfMonth(today) : week[6]!;
      const wf = demoBootstrap.workflows.visit;
      const visits = (await deps.visits()).filter((v) => String(v.plannedDate) >= start && String(v.plannedDate) <= endDate);
      const done = visits.filter((v) => stateOf(wf, String(v.status))?.category === 'DONE');
      const m = periodKind === 'MONTH';
      const base = { visits: m ? 168 : 22, sales: m ? 312_000 : 41_000, collection: m ? 146_000 : 18_500 };
      const visited = new Set(done.map((v) => String(v.customerId))).size;
      const rows = [
        { typeCode: 'SALES', typeLabels: { en: 'Sales', hi: 'बिक्री', mr: 'विक्री' }, unit: 'CURRENCY', target: m ? 500_000 : 120_000, planned: m ? 520_000 : 125_000, actual: base.sales },
        { typeCode: 'VISIT', typeLabels: { en: 'Visit', hi: 'विज़िट', mr: 'भेट' }, unit: 'COUNT', target: m ? 400 : 100, planned: m ? 410 : 102, actual: base.visits + done.length },
        { typeCode: 'COLLECTION', typeLabels: { en: 'Collection', hi: 'वसूली', mr: 'वसुली' }, unit: 'CURRENCY', target: m ? 300_000 : 70_000, planned: m ? 300_000 : 70_000, actual: base.collection },
        { typeCode: 'COVERAGE', typeLabels: { en: 'Coverage', hi: 'कवरेज', mr: 'व्याप्ती' }, unit: 'PERCENT', target: 90, planned: 100, actual: Math.round(((4 + visited) / 12) * 1000) / 10 },
      ].map((r) => ({ ...r, gap: Math.max(0, r.target - r.actual), achievementPct: Math.round((r.actual / r.target) * 1000) / 10 }));
      return { periodKind, periodStart: start, periodEnd: endDate, rows: rows as MyTargets['rows'], computedAt: iso() };
    },

    async changeRequest(planId: string, input: PlanChangeRequestInput, myPlanIds: readonly string[]): Promise<PlanChangeRequestResult> {
      const u = await guard('beat_planning', PLAN_CHANGE_PERMISSIONS);
      const s = await load();
      const prior = s.operations[input.operationId];
      if (prior) {
        if (prior.kind !== 'change') throw new ApiError('CONFLICT', 'Operation id reused', false, { reason: 'OPERATION_ID_REUSED' }, 409);
        return { id: prior.id, status: s.changeRequests[prior.id]!.status, replayed: true };
      }
      if (!myPlanIds.includes(planId)) throw new ApiError('NOT_FOUND', 'Plan not found', false, undefined, 404);
      if (!input.reason?.trim()) throw validation('reason');
      if (!Array.isArray(input.changes) || !input.changes.length) throw validation('changes');
      const id = `pcr-${Object.keys(s.changeRequests).length + 1}`;
      s.changeRequests[id] = { id, planId, userId: u.id, reason: input.reason.trim(), changes: input.changes, status: 'PENDING', createdAt: iso() };
      s.operations[input.operationId] = { kind: 'change', id };
      await save();
      return { id, status: 'PENDING', replayed: false };
    },

    async myIssues(): Promise<IssueSummary[]> {
      const u = await guard('beat_planning', ISSUE_VIEW_PERMISSIONS);
      const s = await load();
      return Object.values(s.issues)
        .filter((i) => i.raisedById === u.id || i.ownerId === u.id)
        .map(withReply)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .map(summary);
    },
    async issue(id: string): Promise<IssueDetail> {
      const u = await guard('beat_planning', ISSUE_VIEW_PERMISSIONS);
      const i = (await load()).issues[id];
      if (!i || (i.raisedById !== u.id && i.ownerId !== u.id)) throw new ApiError('NOT_FOUND', 'Issue not found', false, undefined, 404);
      return detail(withReply(i));
    },
    async createIssue(input: NewIssueInput): Promise<IssueSummary> {
      const u = await guard('beat_planning', ISSUE_CREATE_PERMISSIONS);
      const s = await load();
      const prior = s.operations[input.operationId];
      if (prior) {
        if (prior.kind !== 'issue') throw new ApiError('CONFLICT', 'Operation id reused', false, { reason: 'OPERATION_ID_REUSED' }, 409);
        return summary(s.issues[prior.id]!);
      }
      if (!input.title?.trim()) throw validation('title');
      const owner = MANAGER[u.id];
      if (!owner) throw new ApiError('CONFLICT', 'Nobody above you in the reporting tree', false, { reason: 'NO_MANAGER' }, 409);
      const id = `iss-${Object.keys(s.issues).length + 1}`;
      const at = iso();
      s.issues[id] = {
        id, title: input.title.trim(), description: input.description?.trim() || null, ...STATUS.OPEN, raisedBy: { id: u.id, name: u.name }, owner,
        customerId: input.customerId ?? null, visitId: input.visitId ?? null, commentCount: 0, createdAt: at, updatedAt: at, comments: [],
        ownerId: owner.id, raisedById: u.id, operationId: input.operationId,
      };
      s.operations[input.operationId] = { kind: 'issue', id };
      await save();
      return summary(s.issues[id]!);
    },
    async commentIssue(id: string, input: IssueCommentInput): Promise<IssueComment> {
      const u = await guard('beat_planning', ISSUE_VIEW_PERMISSIONS);
      const s = await load();
      const prior = s.operations[input.operationId];
      if (prior) {
        if (prior.kind !== 'comment' || prior.issueId !== id) throw new ApiError('CONFLICT', 'Operation id reused', false, { reason: 'OPERATION_ID_REUSED' }, 409);
        return s.issues[id]!.comments.find((c) => c.id === prior.id)!;
      }
      const i = s.issues[id];
      if (!i || (i.raisedById !== u.id && i.ownerId !== u.id)) throw new ApiError('NOT_FOUND', 'Issue not found', false, undefined, 404);
      if (!input.body?.trim()) throw validation('body');
      const base = withReply(i);
      const c: IssueComment = { id: `${id}-c${base.comments.length + 1}`, author: { id: u.id, name: u.name }, body: input.body.trim(), createdAt: iso() };
      s.issues[id] = { ...base, comments: [...base.comments, c], commentCount: base.comments.length + 1, updatedAt: c.createdAt };
      s.operations[input.operationId] = { kind: 'comment', id: c.id, issueId: id };
      await save();
      return c;
    },
  };
}

function lastOfMonth(date: string): string {
  const d = new Date(`${date.slice(0, 8)}01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}
