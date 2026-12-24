/**
 * PHASE10 §11.3 mock of the manager mirrors (team live, member day, live / timeline, exceptions, replanning, team
 * tasks, bulk approvals, delegations). Same rules as the server where the phone can see them: permission any-of +
 * module (403 / MODULE_NOT_ENABLED), the caller's team only (another person → 404), optimistic versions (CONFLICT),
 * required action inputs (VALIDATION_FAILED issues) and idempotency keys (a repeated key replays the first answer).
 *
 * Team (DEMO §11.6): the manager (u-2) leads the field employee (u-1, the demo login) plus Priya Deshmukh (EMP-0002)
 * and Amit Shinde (EMP-0003), who have no phone login in the mock. The org admin (u-3) sees the manager's subtree.
 * u-1's day comes from the mock server's own records (attendance, visits), so what the field phone does shows here.
 */
import { holdsKey } from '../authz';
import { ApiError } from './types';
import type { KeyValue } from './mockApi';
import type { ApprovalActionBody, ApprovalActionResult } from '../approvals';
import type {
  ApprovalBulkBody, ApprovalBulkResult, Delegation, DelegationBody, ExceptionActionBody, ReplanCreateBody, ReplanTransitionBody, TeamApi, TeamTaskCreateBody, TeamTaskQuery,
} from '../team/api';
import {
  exceptionDetailSchema, exceptionListSchema, livePositionsSchema, memberDaySchema, replanDetailSchema, replanListSchema, teamLiveSchema, teamSummarySchema, teamTaskDetailSchema,
  teamTaskListSchema, teamTaskRowSchema, timelineSchema, type TeamPerson,
} from '../team/reads';

type Rec = Record<string, unknown> & { id: string };
type Person = { id: string; name: string; employeeCode: string; managerId: string | null; levelName: string };
export const MOCK_TEAM: readonly Person[] = [
  { id: 'u-3', name: 'Org Admin', employeeCode: 'EMP-0001-A', managerId: null, levelName: 'Organization' },
  { id: 'u-2', name: 'Sneha Kulkarni', employeeCode: 'EMP-0001-M', managerId: 'u-3', levelName: 'Area manager' },
  { id: 'u-1', name: 'Rahul Patil', employeeCode: 'EMP-0001', managerId: 'u-2', levelName: 'Field executive' },
  { id: 'u-4', name: 'Priya Deshmukh', employeeCode: 'EMP-0002', managerId: 'u-2', levelName: 'Field executive' },
  { id: 'u-5', name: 'Amit Shinde', employeeCode: 'EMP-0003', managerId: 'u-2', levelName: 'Field executive' },
];
const L = (en: string, hi: string, mr: string) => ({ en, hi, mr });
const EXC_ACTIONS = [
  { action: 'RESCHEDULE', labels: L('Reschedule', 'फिर से तय करें', 'पुन्हा ठरवा'), reasonRequired: false, dateRequired: true, userRequired: false },
  { action: 'REASSIGN', labels: L('Reassign', 'दूसरे को सौंपें', 'दुसऱ्याला द्या'), reasonRequired: false, dateRequired: true, userRequired: true },
  { action: 'CARRY_FORWARD', labels: L('Carry forward', 'आगे बढ़ाएँ', 'पुढे न्या'), reasonRequired: false, dateRequired: false, userRequired: false },
  { action: 'CANCEL', labels: L('Cancel', 'रद्द करें', 'रद्द करा'), reasonRequired: true, dateRequired: false, userRequired: false },
  { action: 'ESCALATE', labels: L('Escalate', 'ऊपर भेजें', 'वर पाठवा'), reasonRequired: false, dateRequired: false, userRequired: false },
];
const TASK_LABELS: Record<string, Record<string, string>> = {
  OPEN: L('Open', 'खुला', 'उघडे'), IN_PROGRESS: L('In progress', 'जारी', 'सुरू'), DONE: L('Done', 'पूरा', 'पूर्ण'), CLOSED: L('Closed', 'बंद', 'बंद'), CANCELLED: L('Cancelled', 'रद्द', 'रद्द'),
};
const TASK_CATEGORY: Record<string, string> = { OPEN: 'OPEN', IN_PROGRESS: 'IN_PROGRESS', DONE: 'DONE', CLOSED: 'DONE', CANCELLED: 'CANCELLED' };
/** Manager actions on a team task (assignee actions stay on sync `task`). */
const MANAGER_TASK_ACTIONS: Record<string, { action: string; to: string; reasonRequired: boolean }[]> = {
  OPEN: [{ action: 'cancel', to: 'CANCELLED', reasonRequired: true }],
  IN_PROGRESS: [{ action: 'cancel', to: 'CANCELLED', reasonRequired: true }],
  DONE: [{ action: 'close', to: 'CLOSED', reasonRequired: false }, { action: 'return', to: 'IN_PROGRESS', reasonRequired: true }],
};
const ACTION_LABELS: Record<string, Record<string, string>> = { cancel: L('Cancel', 'रद्द करें', 'रद्द करा'), close: L('Close', 'बंद करें', 'बंद करा'), return: L('Return', 'वापस भेजें', 'परत पाठवा') };

type State = {
  exceptions: Rec[];
  events: Rec[];
  tasks: Rec[];
  delegations: Delegation[];
  replies: Record<string, unknown>;
  seededFor?: string;
};
const KEY = 'mock-team-v1';
/** As the server (decision on sim run 2 "8 of 13"): planned = source PLANNED; done split into planned / unplanned. */
const splitOf = (visits: readonly Record<string, unknown>[]) => {
  const unplanned = (v: Record<string, unknown>) => (v.source ? v.source === 'UNPLANNED' : v.sequence == null);
  const done = (v: Record<string, unknown>) => v.status === 'COMPLETED';
  return {
    planned: visits.filter((v) => !unplanned(v)).length,
    plannedDone: visits.filter((v) => !unplanned(v) && done(v)).length,
    unplannedDone: visits.filter((v) => unplanned(v) && done(v)).length,
  };
};

const notFound = () => new ApiError('NOT_FOUND', 'Not found', false, undefined, 404);
const forbidden = (permission: string) => new ApiError('FORBIDDEN', 'Missing permission', false, { permission }, 403);
const conflict = () => new ApiError('CONFLICT', 'Changed by someone else', false, { reason: 'VERSION_MISMATCH' }, 409);
const invalid = (issues: { path: string; code: string }[]) => new ApiError('VALIDATION_FAILED', 'Invalid input', false, { issues }, 400);

export function createMockTeam(deps: {
  kv: KeyValue;
  now: () => number;
  today: () => string;
  user: () => Promise<{ id: string; name: string; permissions: string[] }>;
  modules: () => Promise<readonly string[]>;
  visits: () => Promise<Rec[]>;
  attendance: () => Promise<Rec[]>;
  approvalAct: (id: string, body: ApprovalActionBody) => Promise<ApprovalActionResult>;
}): TeamApi {
  let state: State | null = null;
  const iso = (msAgo = 0) => new Date(deps.now() - msAgo).toISOString();
  const addDays = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  async function load(): Promise<State> {
    if (!state) {
      const raw = await deps.kv.getItem(KEY);
      state = raw ? (JSON.parse(raw) as State) : { exceptions: [], events: [], tasks: [], delegations: [], replies: {} };
    }
    const today = deps.today();
    if (state.seededFor !== today) {
      state.seededFor = today;
      const y = addDays(today, -1);
      if (!state.exceptions.length) {
        state.exceptions.push(
          exc('ex-1', 'u-1', 'MISSED', y, 'c-2', 'Shree Ganesh Traders', 'SHOP_CLOSED'),
          exc('ex-2', 'u-4', 'PENDING', y, 'c-3', 'Om Sai Kirana', null),
        );
      }
      if (!state.tasks.length) {
        state.tasks.push(
          task('tk-1', 'Collect stock report', 'u-1', `${y}T12:00:00.000Z`, 'OPEN'),
          task('tk-2', 'Fix shelf branding', 'u-4', `${today}T13:00:00.000Z`, 'DONE'),
        );
      }
      await save();
    }
    return state;
  }
  const save = () => deps.kv.setItem(KEY, JSON.stringify(state));
  function exc(id: string, userId: string, kind: string, date: string, customerId: string | null, customerName: string | null, reasonCode: string | null): Rec {
    const p = MOCK_TEAM.find((x) => x.id === userId);
    return {
      id, kind, status: 'OPEN', userId, userName: p?.name ?? null, customerId, customerName, visitId: null, planItemId: null, date, reasonCode, remark: null,
      ownerUserId: 'u-2', ownerName: 'Sneha Kulkarni', escalationLevel: 0, source: 'SYSTEM', replanningEventId: null, carryForwardCount: 0,
      pendingAction: null, approvalRequestId: null, lastAction: null, version: 1, createdAt: iso(), updatedAt: iso(), availableActions: EXC_ACTIONS, actions: [], chain: [],
    };
  }
  function task(id: string, title: string, userId: string, dueAt: string, status: string): Rec {
    const p = MOCK_TEAM.find((x) => x.id === userId);
    return {
      id, batchId: id, title, categoryCode: 'STOCK_CHECKING', priorityCode: null, dueAt, status, assignee: { id: userId, name: p?.name ?? null }, assignedBy: { id: 'u-2', name: 'Sneha Kulkarni' },
      customer: null, visitId: null, planItemId: null, territoryNodeId: null, attachmentCount: 0, commentCount: 0, version: 1, createdAt: iso(), updatedAt: iso(), description: null, history: [],
    };
  }
  const taskView = (t: Rec): Rec & { overdue: boolean } => {
    const status = String(t.status);
    return {
      ...t, overdue: !['DONE', 'CLOSED', 'CANCELLED'].includes(status) && String(t.dueAt) < iso(), statusLabels: TASK_LABELS[status] ?? {}, statusCategory: TASK_CATEGORY[status] ?? null,
      actions: (MANAGER_TASK_ACTIONS[status] ?? []).map((a) => ({ ...a, labels: ACTION_LABELS[a.action] ?? {}, evidence: null })), attachments: [], evidenceRule: null,
    };
  };

  /** Permission any-of + module; returns the caller and the people they may see (their subtree, not themselves). */
  async function gate(anyOf: readonly string[], module: string | null) {
    const u = await deps.user();
    if (module && !(await deps.modules()).includes(module)) throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key: module }, 403);
    if (!anyOf.some((k) => holdsKey(u.permissions, k))) throw forbidden(anyOf[0]!);
    return { u, team: subtree(u.id) };
  }
  function subtree(rootId: string): (Person & { depth: number })[] {
    const out: (Person & { depth: number })[] = [];
    const walk = (id: string, depth: number) => {
      for (const p of MOCK_TEAM.filter((x) => x.managerId === id)) {
        out.push({ ...p, depth });
        walk(p.id, depth + 1);
      }
    };
    walk(rootId, 0);
    return out;
  }
  async function replay<T>(key: string, run: () => Promise<T>): Promise<T> {
    const s = await load();
    if (key in s.replies) return s.replies[key] as T;
    const out = await run();
    s.replies[key] = out;
    await save();
    return out;
  }
  async function dayOf(userId: string, date: string) {
    if (userId !== 'u-1') return { att: null as Rec | null, visits: [] as Rec[] };
    const att = (await deps.attendance()).find((a) => a.date === date) ?? null;
    const visits = (await deps.visits()).filter((v) => v.plannedDate === date).sort((a, b) => Number(a.sequence ?? 0) - Number(b.sequence ?? 0));
    return { att, visits };
  }
  const attState = (a: Rec | null) => (!a?.checkInAt ? 'NOT_CHECKED_IN' : a.checkOutAt ? 'CHECKED_OUT' : 'CHECKED_IN');
  const can = (perms: string[], k: string) => holdsKey(perms, k);

  const routes: TeamApi = {
    async teamSummary() {
      const { people, total } = await routes.teamLive();
      const n = (f: (p: TeamPerson) => number | boolean | undefined) => people.reduce((a, p) => a + Number(f(p) ?? 0), 0);
      const seen = (f: (p: TeamPerson) => unknown) => people.some((p) => f(p) !== null);
      const att = (st: string) => n((p) => p.attendance?.state === st);
      const tr = (st: string) => n((p) => p.tracking?.status === st);
      return teamSummarySchema.parse({
        generatedAt: iso(), total,
        attendance: seen((p) => p.attendance) ? { checkedIn: att('CHECKED_IN'), onBreak: att('ON_BREAK'), checkedOut: att('CHECKED_OUT'), notCheckedIn: att('NOT_CHECKED_IN'), late: n((p) => (p.attendance?.lateMinutes ?? 0) > 0) } : null,
        tracking: seen((p) => p.tracking) ? { live: tr('LIVE'), stale: tr('STALE'), offline: tr('OFFLINE'), gpsOff: tr('GPS_OFF'), notTracking: tr('NOT_TRACKING') } : null,
        visits: seen((p) => p.visits) ? { planned: n((p) => p.visits?.planned), done: n((p) => p.visits?.done), plannedDone: n((p) => p.visits?.plannedDone ?? 0), unplannedDone: n((p) => p.visits?.unplannedDone ?? 0), missed: n((p) => p.visits?.missed), inProgress: n((p) => p.visits?.inProgress) } : null,
        tasks: seen((p) => p.tasks) ? { overdue: n((p) => p.tasks?.overdue) } : null,
        exceptions: seen((p) => p.exceptions) ? { open: n((p) => p.exceptions?.open) } : null,
      });
    },
    async teamLive(q) {
      const { u, team } = await gate(['gps.live.view', 'att.record.view', 'visit.record.view'], null);
      const s = await load();
      const root = q?.rootUserId ? team.find((p) => p.id === q.rootUserId) : null;
      if (q?.rootUserId && !root) throw notFound();
      const rows = root ? subtree(root.id).map((p) => ({ ...p, depth: p.depth })) : team;
      const people: TeamPerson[] = [];
      for (const p of rows) {
        const { att, visits } = await dayOf(p.id, deps.today());
        const state = attState(att);
        const done = visits.filter((v) => v.status === 'COMPLETED').length;
        const split = splitOf(visits);
        const missed = visits.filter((v) => v.status === 'MISSED').length;
        const inProgress = visits.filter((v) => v.status === 'IN_PROGRESS').length;
        const overdue = s.tasks.filter((t) => (t.assignee as { id: string }).id === p.id && taskView(t).overdue).length;
        const open = s.exceptions.filter((e) => e.userId === p.id && e.status === 'OPEN').length;
        const tracking = state === 'CHECKED_IN' ? { status: 'LIVE' as const, lastSeenAt: iso(60_000), batteryPct: 76 } : { status: 'NOT_TRACKING' as const, lastSeenAt: null, batteryPct: null };
        const flags = [
          ...(state === 'NOT_CHECKED_IN' ? ['NOT_CHECKED_IN'] : []),
          ...(overdue ? ['TASKS_OVERDUE'] : []),
          ...(open ? ['EXCEPTIONS_OPEN'] : []),
        ];
        people.push({
          userId: p.id, name: p.name, employeeCode: p.employeeCode, levelName: p.levelName, managerUserId: p.managerId, depth: p.depth, directReports: MOCK_TEAM.filter((x) => x.managerId === p.id).length,
          attendance: can(u.permissions, 'att.record.view') ? { state, checkInAt: (att?.checkInAt as string | null) ?? null, lateMinutes: null } : null,
          tracking: can(u.permissions, 'gps.live.view') ? tracking : null,
          visits: can(u.permissions, 'visit.record.view') ? { ...split, done, missed, inProgress } : null,
          tasks: can(u.permissions, 'task.record.view') ? { overdue } : null,
          exceptions: can(u.permissions, 'exception.record.view') ? { open } : null,
          flags,
        });
      }
      return teamLiveSchema.parse({ generatedAt: iso(), root: { id: root?.id ?? u.id, name: root?.name ?? u.name }, people, total: people.length, page: 1, pageSize: 200 });
    },
    async teamMemberDay(userId, date) {
      const { u, team } = await gate(['att.record.view', 'visit.record.view', 'task.record.view', 'exception.record.view'], null);
      const p = team.find((x) => x.id === userId);
      if (!p) throw notFound();
      const s = await load();
      const day = date ?? deps.today();
      const { att, visits } = await dayOf(userId, day);
      const joinable = (v: Rec) =>
        can(u.permissions, 'visit.joint.create') &&
        !((v.participants as { userId: string; leftAt?: string | null }[] | undefined) ?? []).some((x) => x.userId === u.id && !x.leftAt) &&
        (v.status === 'IN_PROGRESS' || (v.status === 'PLANNED' && day === deps.today()));
      return memberDaySchema.parse({
        user: { id: p.id, name: p.name, employeeCode: p.employeeCode },
        date: day,
        attendance: can(u.permissions, 'att.record.view') ? { state: attState(att), statusCode: att ? 'PRESENT' : null, checkInAt: att?.checkInAt ?? null, checkOutAt: att?.checkOutAt ?? null, flags: (att?.flags as string[]) ?? [], selfieFileId: att?.selfieFileId ?? null } : null,
        visits: can(u.permissions, 'visit.record.view')
          ? visits.map((v) => ({ visitId: v.id, customerId: v.customerId, customerName: `Customer ${String(v.customerId).replace('c-', '#')}`, statusCode: v.status, plannedSequence: v.sequence ?? null, checkInAt: v.checkInAt ?? null, checkOutAt: v.checkOutAt ?? null, flags: (v.flags as string[]) ?? [], joinable: joinable(v) }))
          : null,
        tasks: can(u.permissions, 'task.record.view') ? s.tasks.filter((t) => (t.assignee as { id: string }).id === userId).map((t) => { const v = taskView(t); return { id: t.id, title: t.title, statusCode: t.status, dueAt: t.dueAt, overdue: v.overdue }; }) : null,
        exceptions: can(u.permissions, 'exception.record.view') ? s.exceptions.filter((e) => e.userId === userId && e.status === 'OPEN').map((e) => ({ id: e.id, kind: e.kind, statusCode: e.status, date: e.date, customerName: e.customerName })) : null,
      });
    },
    async liveTracking() {
      const { team } = await gate(['gps.live.view'], 'gps_tracking');
      const out = [];
      for (const p of team) {
        const { att, visits } = await dayOf(p.id, deps.today());
        const on = attState(att) === 'CHECKED_IN';
        out.push({
          userId: p.id, userName: p.name, employeeCode: p.employeeCode, nodeName: 'Nashik Team 1', lat: on ? 19.9975 : null, lng: on ? 73.7898 : null, accuracyM: on ? 12 : null, recordedAt: on ? iso(60_000) : null,
          status: on ? 'LIVE' : 'NOT_TRACKING', notTrackingReason: on ? null : 'NOT_CHECKED_IN', attendanceState: attState(att), batteryPct: on ? 76 : null, isMock: false, currentVisit: null,
          visits: { done: visits.filter((v) => v.status === 'COMPLETED').length, ...splitOf(visits) }, speedKmh: null,
        });
      }
      return livePositionsSchema.parse(out);
    },
    async trackingTimeline(userId, date) {
      const { team } = await gate(['gps.timeline.view'], 'gps_tracking');
      const p = team.find((x) => x.id === userId);
      if (!p) throw notFound();
      const { att, visits } = await dayOf(userId, date);
      const seen = visits.filter((v) => v.checkInAt);
      return timelineSchema.parse({
        userId, userName: p.name, date, attendance: att ? { checkInAt: att.checkInAt ?? null, checkOutAt: att.checkOutAt ?? null, statusCode: 'PRESENT' } : null,
        points: seen.map((v, i) => ({ t: v.checkInAt, lat: 19.99 + i * 0.001, lng: 73.78, acc: 15, mock: false })),
        stops: [],
        visits: seen.map((v, i) => ({ visitId: v.id, customerName: `Customer ${String(v.customerId).replace('c-', '#')}`, checkInAt: v.checkInAt, checkOutAt: v.checkOutAt ?? null, lat: 19.99 + i * 0.001, lng: 73.78, distanceFromCustomerM: 35, statusCode: v.status })),
        geofenceEvents: [], distanceKm: Math.round(seen.length * 1.4 * 10) / 10, rawCount: seen.length, filteredCount: seen.length, gaps: [],
      });
    },
    async teamExceptions(q) {
      const { team } = await gate(['exception.record.view', 'exception.record.action'], 'beat_planning');
      const ids = new Set(team.map((p) => p.id));
      const s = await load();
      return exceptionListSchema.parse(
        s.exceptions.filter((e) => ids.has(String(e.userId)) && (!q?.status || e.status === q.status) && (!q?.kind || e.kind === q.kind) && (!q?.userId || e.userId === q.userId) && (!q?.replanningEventId || e.replanningEventId === q.replanningEventId)),
      );
    },
    async teamException(id) {
      const { team } = await gate(['exception.record.view', 'exception.record.action'], 'beat_planning');
      const e = (await load()).exceptions.find((x) => x.id === id && team.some((p) => p.id === x.userId));
      if (!e) throw notFound();
      return exceptionDetailSchema.parse(e);
    },
    exceptionAction: (id, body: ExceptionActionBody, key) =>
      replay(key, async () => {
        const { u, team } = await gate(['exception.record.action'], 'beat_planning');
        const e = (await load()).exceptions.find((x) => x.id === id && team.some((p) => p.id === x.userId));
        if (!e) throw notFound();
        if (e.status !== 'OPEN') throw new ApiError('INVALID_TRANSITION', 'Already actioned', false, { reason: 'NOT_OPEN' }, 409);
        if (e.version !== body.version) throw conflict();
        const opt = EXC_ACTIONS.find((o) => o.action === body.action);
        if (!opt) throw invalid([{ path: 'action', code: 'INVALID' }]);
        const issues = [
          ...(opt.dateRequired && !body.date ? [{ path: 'date', code: 'REQUIRED' }] : []),
          ...(opt.userRequired && !body.userId ? [{ path: 'userId', code: 'REQUIRED' }] : []),
          ...(opt.reasonRequired && !body.reason?.trim() ? [{ path: 'reason', code: 'REQUIRED' }] : []),
        ];
        if (issues.length) throw invalid(issues);
        if (body.userId && !team.some((p) => p.id === body.userId)) throw invalid([{ path: 'userId', code: 'OUT_OF_SCOPE' }]);
        e.status = body.action === 'ESCALATE' ? 'OPEN' : 'ACTIONED';
        if (body.action === 'ESCALATE') e.escalationLevel = Number(e.escalationLevel) + 1;
        if (body.action === 'CARRY_FORWARD') e.carryForwardCount = Number(e.carryForwardCount) + 1;
        e.lastAction = body.action;
        e.version = Number(e.version) + 1;
        e.updatedAt = iso();
        (e.actions as Rec[]).push({ id: `${id}-a${e.version}`, action: body.action, params: {}, newPlanItemId: null, newVisitId: null, newUserId: body.userId ?? null, newDate: body.date ?? null, reason: body.reason ?? null, remark: body.remark ?? null, actorUserId: u.id, actorName: u.name, at: iso() });
        await save();
        return exceptionDetailSchema.parse(e);
      }),
    async replanningEvents(q) {
      const { team } = await gate(['replan.record.manage', 'exception.record.view'], 'beat_planning');
      const s = await load();
      return replanListSchema.parse(s.events.filter((e) => team.some((p) => p.id === e.userId) && (!q?.status || e.status === q.status)));
    },
    async replanningEvent(id) {
      const { team } = await gate(['replan.record.manage', 'exception.record.view'], 'beat_planning');
      const s = await load();
      const e = s.events.find((x) => x.id === id && team.some((p) => p.id === x.userId));
      if (!e) throw notFound();
      return replanDetailSchema.parse(detail(s, e, team));
    },
    createReplanning: (body: ReplanCreateBody, key) =>
      replay(key, async () => {
        const { u, team } = await gate(['replan.record.manage'], 'beat_planning');
        const p = team.find((x) => x.id === body.userId);
        if (!p) throw notFound();
        if (!body.fromDate || !body.toDate || body.toDate < body.fromDate) throw invalid([{ path: 'toDate', code: 'INVALID' }]);
        const s = await load();
        const id = `rp-${s.events.length + 1}`;
        const ev: Rec = {
          id, userId: p.id, userName: p.name, fromDate: body.fromDate, toDate: body.toDate, trigger: 'MANUAL', leaveRequestId: null, reason: body.reason ?? null, remark: body.remark ?? null,
          status: 'OPEN', ownerUserId: u.id, ownerName: u.name, affectedCount: 0, openCount: 0, version: 1, createdAt: iso(), updatedAt: iso(), closedAt: null,
        };
        const { visits } = await dayOf(p.id, deps.today());
        for (const v of visits.filter((x) => String(x.plannedDate) >= body.fromDate && String(x.plannedDate) <= body.toDate && x.status === 'PLANNED')) {
          const x = exc(`ex-${id}-${v.id}`, p.id, 'ABSENCE', String(v.plannedDate), String(v.customerId), `Customer ${String(v.customerId).replace('c-', '#')}`, body.reason ?? null);
          x.replanningEventId = id;
          x.visitId = v.id;
          s.exceptions.push(x);
        }
        s.events.push(ev);
        await save();
        return replanDetailSchema.parse(detail(s, ev, team));
      }),
    replanningTransition: (id, body: ReplanTransitionBody, key) =>
      replay(key, async () => {
        const { team } = await gate(['replan.record.manage'], 'beat_planning');
        const s = await load();
        const e = s.events.find((x) => x.id === id && team.some((p) => p.id === x.userId));
        if (!e) throw notFound();
        if (e.version !== body.version) throw conflict();
        if (e.status !== 'OPEN') throw new ApiError('INVALID_TRANSITION', 'Not open', false, undefined, 409);
        e.status = body.action === 'close' ? 'DONE' : 'CANCELLED';
        e.version = Number(e.version) + 1;
        e.closedAt = iso();
        await save();
        return replanDetailSchema.parse(detail(s, e, team));
      }),
    async teamTasks(q?: TeamTaskQuery) {
      const { u, team } = await gate(['task.record.view', 'task.record.create', 'task.record.close', 'task.record.execute'], 'tasks');
      const ids = new Set([...team.map((p) => p.id), u.id]);
      const s = await load();
      return teamTaskListSchema.parse(
        s.tasks
          .map(taskView)
          .filter((t) => {
            const who = (t.assignee as { id: string }).id;
            if (!ids.has(who)) return false;
            if (q?.scope === 'mine' && who !== u.id) return false;
            if (q?.scope === 'team' && who === u.id) return false;
            if (q?.status && t.status !== q.status) return false;
            if (q?.overdue !== undefined && t.overdue !== q.overdue) return false;
            if (q?.assigneeUserId && who !== q.assigneeUserId) return false;
            return true;
          })
          .sort((a, b) => (String(a.dueAt) < String(b.dueAt) ? -1 : 1)),
      );
    },
    async teamTask(id) {
      const { u, team } = await gate(['task.record.view', 'task.record.create', 'task.record.close', 'task.record.execute'], 'tasks');
      const t = (await load()).tasks.find((x) => x.id === id && [u.id, ...team.map((p) => p.id)].includes((x.assignee as { id: string }).id));
      if (!t) throw notFound();
      return teamTaskDetailSchema.parse(taskView(t));
    },
    createTeamTask: (body: TeamTaskCreateBody, key) =>
      replay(key, async () => {
        const { u, team } = await gate(['task.record.create'], 'tasks');
        const who = body.assignees.userIds ?? [];
        const issues = [
          ...(!body.title?.trim() ? [{ path: 'title', code: 'REQUIRED' }] : []),
          ...(!body.dueAt ? [{ path: 'dueAt', code: 'REQUIRED' }] : []),
          ...(!who.length ? [{ path: 'assignees', code: 'REQUIRED' }] : []),
          ...(who.some((x) => !team.some((p) => p.id === x)) ? [{ path: 'assignees', code: 'OUT_OF_SCOPE' }] : []),
        ];
        if (issues.length) throw invalid(issues);
        const s = await load();
        const ids = who.map((userId, i) => {
          const t = task(`tk-${s.tasks.length + 1 + i}`, body.title.trim(), userId, body.dueAt, 'OPEN');
          t.categoryCode = body.categoryCode;
          t.description = body.description ?? null;
          t.assignedBy = { id: u.id, name: u.name };
          s.tasks.push(t);
          return t.id;
        });
        await save();
        return { ids };
      }),
    reassignTeamTask: (id, body, key) =>
      replay(key, async () => {
        const { team } = await gate(['task.record.create'], 'tasks');
        const s = await load();
        const t = s.tasks.find((x) => x.id === id);
        if (!t || !team.some((p) => p.id === (t.assignee as { id: string }).id)) throw notFound();
        if (t.version !== body.version) throw conflict();
        const to = team.find((p) => p.id === body.userId);
        if (!to) throw invalid([{ path: 'userId', code: 'OUT_OF_SCOPE' }]);
        if (!body.reason.trim()) throw invalid([{ path: 'reason', code: 'REQUIRED' }]);
        t.assignee = { id: to.id, name: to.name };
        t.version = Number(t.version) + 1;
        (t.history as Rec[]).push({ id: `${id}-h${t.version}`, kind: 'REASSIGNED', action: 'reassign', fromState: null, toState: null, comment: body.reason, actorName: 'Sneha Kulkarni', at: iso() });
        await save();
        return teamTaskRowSchema.parse(taskView(t));
      }),
    teamTaskTransition: (id, body, key) =>
      replay(key, async () => {
        const { team } = await gate(['task.record.close', 'task.record.create'], 'tasks');
        const s = await load();
        const t = s.tasks.find((x) => x.id === id);
        if (!t || !team.some((p) => p.id === (t.assignee as { id: string }).id)) throw notFound();
        if (t.version !== body.version) throw conflict();
        const a = (MANAGER_TASK_ACTIONS[String(t.status)] ?? []).find((x) => x.action === body.action);
        if (!a) throw new ApiError('INVALID_TRANSITION', 'Not allowed now', false, undefined, 409);
        if (a.reasonRequired && !body.comment?.trim()) throw invalid([{ path: 'comment', code: 'REQUIRED' }]);
        (t.history as Rec[]).push({ id: `${id}-h${Number(t.version) + 1}`, kind: 'TRANSITION', action: a.action, fromState: t.status, toState: a.to, comment: body.comment ?? null, actorName: 'Sneha Kulkarni', at: iso() });
        t.status = a.to;
        t.version = Number(t.version) + 1;
        await save();
        return teamTaskDetailSchema.parse(taskView(t));
      }),
    teamTaskComment: (id, body, key) =>
      replay(key, async () => {
        const { u, team } = await gate(['task.record.view', 'task.record.create', 'task.record.close', 'task.record.execute'], 'tasks');
        const s = await load();
        const t = s.tasks.find((x) => x.id === id);
        if (!t || ![u.id, ...team.map((p) => p.id)].includes((t.assignee as { id: string }).id)) throw notFound();
        if (!body.body.trim()) throw invalid([{ path: 'body', code: 'REQUIRED' }]);
        t.commentCount = Number(t.commentCount) + 1;
        (t.history as Rec[]).push({ id: `${id}-c${String(t.commentCount)}`, kind: 'COMMENT', action: null, fromState: null, toState: null, comment: body.body.trim(), actorName: u.name, at: iso() });
        await save();
        return teamTaskRowSchema.parse(taskView(t));
      }),
    approvalsBulk: (body: ApprovalBulkBody, key) =>
      replay(key, async (): Promise<ApprovalBulkResult> => {
        if (!body.items.length || body.items.length > 50) throw invalid([{ path: 'items', code: 'INVALID' }]);
        if (body.action === 'REJECT' && !body.comment?.trim()) throw invalid([{ path: 'comment', code: 'REQUIRED' }]);
        const results: ApprovalBulkResult['results'] = [];
        for (const it of body.items) {
          try {
            const r = await deps.approvalAct(it.requestId, { action: body.action, operationId: it.operationId, version: it.version, ...(body.comment ? { comment: body.comment } : {}) });
            results.push({ requestId: it.requestId, ok: true, status: r.status, error: null });
          } catch (e) {
            const err = e as ApiError;
            results.push({ requestId: it.requestId, ok: false, status: null, error: { code: err.code ?? 'UNKNOWN', reason: ((err.details as { reason?: string } | undefined)?.reason) ?? null, message: err.message } });
          }
        }
        return { results };
      }),
    async approvalDelegations() {
      const u = await deps.user();
      return (await load()).delegations.filter((d) => d.from.id === u.id);
    },
    createDelegation: (body: DelegationBody, key) =>
      replay(key, async () => {
        const u = await deps.user();
        if (!holdsKey(u.permissions, 'approval.inbox.view')) throw forbidden('approval.inbox.view');
        const to = MOCK_TEAM.find((p) => p.id === body.toUserId);
        const issues = [
          ...(!to || to.id === u.id ? [{ path: 'toUserId', code: 'INVALID' }] : []),
          ...(!body.startsOn || !body.endsOn || body.endsOn < body.startsOn ? [{ path: 'endsOn', code: 'INVALID' }] : []),
          ...(!body.reason.trim() ? [{ path: 'reason', code: 'REQUIRED' }] : []),
        ];
        if (issues.length) throw invalid(issues);
        const s = await load();
        const d: Delegation = { id: `dl-${s.delegations.length + 1}`, from: { id: u.id, name: u.name }, to: { id: to!.id, name: to!.name }, startsOn: body.startsOn, endsOn: body.endsOn, entityKeys: body.entityKeys, reason: body.reason, status: body.startsOn > deps.today() ? 'SCHEDULED' : 'ACTIVE' };
        s.delegations.push(d);
        await save();
        return d;
      }),
  };
  return routes;

  function detail(s: State, e: Rec, team: (Person & { depth: number })[]) {
    const affected = s.exceptions.filter((x) => x.replanningEventId === e.id);
    const others = team.filter((p) => p.id !== e.userId);
    return {
      ...e, affectedCount: affected.length, openCount: affected.filter((x) => x.status === 'OPEN').length, affected, affectedTotal: affected.length, affectedHasMore: false,
      availability: others.map((p) => ({ userId: p.id, userName: p.name, days: [{ date: String(e.fromDate), planned: 4, capacity: 8, free: 4, available: true }] })),
      suggestions: affected.filter((x) => x.status === 'OPEN' && others[0]).map((x) => ({ exceptionId: x.id, customerId: x.customerId ?? null, customerName: x.customerName ?? null, userId: others[0]!.id, userName: others[0]!.name, date: String(e.fromDate), basis: 'SAME_BEAT', distanceKm: 1.2, free: 4 })),
    };
  }
}
