/**
 * PHASE10 §4 / §11.3 — manager mirrors: wire parsing (null blocks, bad rows dropped), team filters, timeline order,
 * exception action inputs, and the mock server (scope 404, permission 403, versions → CONFLICT, Idempotency-Key replay,
 * bulk approvals, delegations, replanning) + sync visit join / leave_joint.
 */
import { createMockApi } from '../core/api/mockApi';
import { MOCK_AUTH_STATE_KEY, MOCK_REVOKED_PERMISSIONS_KEY } from '../core/api/mockAuth';
import { createMockTeam } from '../core/api/mockTeam';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import {
  exceptionActionIssues, exceptionDetailSchema, matchesTeamFilter, memberDaySchema, teamLiveSchema, teamTaskListSchema, timelineEntries, timelineSchema, type TeamPerson,
} from '../core/team/reads';

const kvMem = () => {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
};
const TODAY = '2026-12-23';

describe('wire parsing', () => {
  it('team live: blocks the caller may not see are null; a malformed person is dropped, not a crash', () => {
    const t = teamLiveSchema.parse({
      generatedAt: '2026-12-23T05:00:00Z', root: { id: 'u-2', name: 'S' }, total: 2, page: 1, pageSize: 50,
      people: [{ userId: 'u-1', name: 'R', attendance: null, tracking: { status: 'WEIRD', lastSeenAt: null, batteryPct: 40 }, visits: null, tasks: null, exceptions: null, flags: ['LATE'] }, { nope: 1 }],
    });
    expect(t.people).toHaveLength(1);
    expect(t.people[0]).toMatchObject({ attendance: null, visits: null, tracking: { status: 'NOT_TRACKING', batteryPct: 40 } });
  });
  it('member day: a missing block stays null (no permission) — an empty one stays []', () => {
    const d = memberDaySchema.parse({ user: { id: 'u-1', name: 'R', employeeCode: 'E' }, date: TODAY, attendance: null, visits: [], tasks: null, exceptions: [{ id: 'x', kind: 'MISSED', statusCode: 'OPEN', date: TODAY, customerName: null }] });
    expect(d).toMatchObject({ attendance: null, visits: [], tasks: null });
    expect(d.exceptions).toHaveLength(1);
  });
  it('task list: a single row (older openapi description) reads as a list of one', () => {
    expect(teamTaskListSchema.parse({ id: 't', title: 'x', status: 'OPEN' })).toHaveLength(1);
    expect(teamTaskListSchema.parse(null)).toEqual([]);
  });
});

describe('pure helpers', () => {
  const person = (over: Partial<TeamPerson>): TeamPerson => ({
    userId: 'u', name: 'n', employeeCode: null, levelName: null, managerUserId: null, depth: 0, directReports: 0, attendance: null, tracking: null, visits: null, tasks: null, exceptions: null, flags: [], ...over,
  });
  it.each([
    ['ALL', person({}), true],
    ['NOT_CHECKED_IN', person({ flags: ['NOT_CHECKED_IN'] }), true],
    ['NOT_CHECKED_IN', person({ attendance: { state: 'CHECKED_IN', checkInAt: null, lateMinutes: null } }), false],
    ['IN_FIELD', person({ attendance: { state: 'ON_BREAK', checkInAt: null, lateMinutes: null } }), true],
    ['OFFLINE', person({ tracking: { status: 'GPS_OFF', lastSeenAt: null, batteryPct: null } }), true],
    ['OFFLINE', person({ tracking: { status: 'LIVE', lastSeenAt: null, batteryPct: null } }), false],
    ['EXCEPTIONS', person({ exceptions: { open: 2 } }), true],
    ['EXCEPTIONS', person({ exceptions: { open: 0 } }), false],
  ] as const)('filter %s', (f, p, want) => {
    expect(matchesTeamFilter(p, f)).toBe(want);
  });
  it('timeline entries are time-ordered; stops at a visit are shown as the visit', () => {
    const tl = timelineSchema.parse({
      userId: 'u', userName: 'n', date: TODAY, attendance: null, points: [], distanceKm: 3, rawCount: 0, filteredCount: 0,
      stops: [{ from: '2026-12-23T06:00:00Z', to: '2026-12-23T06:20:00Z', lat: 1, lng: 1, durationMin: 20, visitId: null, customerName: null }, { from: '2026-12-23T05:00:00Z', to: '2026-12-23T05:30:00Z', lat: 1, lng: 1, durationMin: 30, visitId: 'v1', customerName: 'A' }],
      visits: [{ visitId: 'v1', customerName: 'A', checkInAt: '2026-12-23T05:00:00Z', checkOutAt: '2026-12-23T05:30:00Z', lat: 1, lng: 1, distanceFromCustomerM: 20, statusCode: 'COMPLETED' }],
      gaps: [{ from: '2026-12-23T07:00:00Z', to: '2026-12-23T07:30:00Z', reason: 'GPS_OFF' }],
      geofenceEvents: [{ kind: 'EXIT', at: '2026-12-23T04:00:00Z', name: 'Office' }],
    });
    expect(timelineEntries(tl).map((e) => e.kind)).toEqual(['geofence', 'visit', 'stop', 'gap']);
  });
  it('exception action inputs come from the option (date / person / reason)', () => {
    const o = { action: 'REASSIGN', labels: {}, reasonRequired: true, dateRequired: true, userRequired: true };
    expect(exceptionActionIssues(o, {})).toEqual(['date', 'userId', 'reason']);
    expect(exceptionActionIssues(o, { date: TODAY, userId: 'u', reason: ' x ' })).toEqual([]);
  });
});

function team(perms: string[], modules = ['gps_tracking', 'beat_planning', 'tasks', 'approvals', 'visits', 'attendance'], userId = 'u-2') {
  const kv = kvMem();
  const acts: unknown[] = [];
  const t = createMockTeam({
    kv, now: () => Date.parse(`${TODAY}T06:00:00Z`), today: () => TODAY, user: async () => ({ id: userId, name: 'Sneha', permissions: perms }), modules: async () => modules,
    visits: async () => [{ id: 'v1', customerId: 'c-1', plannedDate: TODAY, sequence: 1, status: 'PLANNED' }],
    attendance: async () => [{ id: 'a1', date: TODAY, checkInAt: `${TODAY}T03:30:00Z`, checkOutAt: null }],
    approvalAct: async (id, body) => {
      acts.push({ id, ...body });
      if (id === 'bad') throw Object.assign(new Error('decided'), { code: 'CONFLICT', details: { reason: 'ALREADY_DECIDED' } });
      return { requestId: id, action: body.action, status: 'APPROVED', stepIndex: 0, replayed: false, version: 2 };
    },
  });
  return { t, acts };
}
const MANAGER = ['gps.live.view', 'gps.timeline.view', 'att.record.view', 'visit.record.view', 'visit.joint.create', 'task.record.view', 'task.record.create', 'task.record.close', 'exception.record.view', 'exception.record.action', 'replan.record.manage', 'approval.inbox.view'];

describe('mock manager mirrors', () => {
  it('team live lists my subtree; blocks follow permissions; a person outside → 404', async () => {
    const { t } = team(['att.record.view']);
    const live = await t.teamLive();
    expect(live.people.map((p) => p.userId)).toEqual(['u-1', 'u-4', 'u-5']);
    expect(live.people[0]).toMatchObject({ attendance: { state: 'CHECKED_IN' }, visits: null, tracking: null });
    await expect(t.teamMemberDay('u-3')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(team([]).t.teamLive()).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });
  it('member day marks today\'s open visit joinable only with visit.joint.create', async () => {
    expect((await team(MANAGER).t.teamMemberDay('u-1')).visits?.[0]?.joinable).toBe(true);
    expect((await team(MANAGER.filter((k) => k !== 'visit.joint.create')).t.teamMemberDay('u-1')).visits?.[0]?.joinable).toBe(false);
  });
  it('module off → MODULE_NOT_ENABLED; timeline needs gps.timeline.view', async () => {
    await expect(team(MANAGER, ['tasks']).t.liveTracking()).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    await expect(team(['gps.live.view']).t.trackingTimeline('u-1', TODAY)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('exception actions: inputs checked, stale version → CONFLICT, same key replays, person out of scope refused', async () => {
    const { t } = team(MANAGER);
    const [x] = await t.teamExceptions({ status: 'OPEN', userId: 'u-1' });
    expect(x).toBeTruthy();
    await expect(t.exceptionAction(x!.id, { version: x!.version, action: 'REASSIGN' }, 'k0')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: { issues: [{ path: 'date' }, { path: 'userId' }] } });
    await expect(t.exceptionAction(x!.id, { version: 99, action: 'CARRY_FORWARD' }, 'k1')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(t.exceptionAction(x!.id, { version: x!.version, action: 'REASSIGN', date: TODAY, userId: 'u-3' }, 'k2')).rejects.toMatchObject({ details: { issues: [{ path: 'userId', code: 'OUT_OF_SCOPE' }] } });
    const a = await t.exceptionAction(x!.id, { version: x!.version, action: 'RESCHEDULE', date: TODAY }, 'k3');
    expect(a).toMatchObject({ status: 'ACTIONED', lastAction: 'RESCHEDULE' });
    expect(await t.exceptionAction(x!.id, { version: x!.version, action: 'RESCHEDULE', date: TODAY }, 'k3')).toEqual(a);
    await expect(t.exceptionAction(x!.id, { version: a.version, action: 'CANCEL', reason: 'r' }, 'k4')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(exceptionDetailSchema.parse(a).actions).toHaveLength(1);
  });
  it('mark absent → replanning event with the planned work as exceptions; suggestions; close', async () => {
    const { t } = team(MANAGER);
    const ev = await t.createReplanning({ userId: 'u-1', fromDate: TODAY, toDate: TODAY, reason: 'Sick' }, 'r1');
    expect(ev).toMatchObject({ status: 'OPEN', affectedCount: 1, openCount: 1 });
    expect(ev.suggestions[0]).toMatchObject({ userId: 'u-4' });
    expect((await t.createReplanning({ userId: 'u-1', fromDate: TODAY, toDate: TODAY }, 'r1')).id).toBe(ev.id);
    await expect(t.createReplanning({ userId: 'u-1', fromDate: TODAY, toDate: '2026-12-01' }, 'r2')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await t.replanningTransition(ev.id, { action: 'close', version: ev.version }, 'r3')).status).toBe('DONE');
    await expect(t.replanningTransition(ev.id, { action: 'cancel', version: ev.version }, 'r4')).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('team tasks: scope=team, create for my people only, reassign needs a reason, manager transitions, comment', async () => {
    const { t } = team(MANAGER);
    const rows = await t.teamTasks({ scope: 'team' });
    expect(rows.length).toBe(2);
    expect((await t.teamTasks({ scope: 'team', overdue: true })).every((r) => r.overdue)).toBe(true);
    await expect(t.createTeamTask({ title: 'x', categoryCode: 'SURVEY', dueAt: `${TODAY}T12:00:00Z`, assignees: { userIds: ['u-9'] } }, 'c1')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const { ids } = await t.createTeamTask({ title: 'Count stock', categoryCode: 'STOCK_CHECKING', dueAt: `${TODAY}T12:00:00Z`, assignees: { userIds: ['u-5'] } }, 'c2');
    expect(ids).toHaveLength(1);
    const d = await t.teamTask(ids[0]!);
    expect(d.actions.map((a) => a.action)).toEqual(['cancel']);
    await expect(t.reassignTeamTask(d.id, { version: d.version, userId: 'u-4', reason: ' ' }, 'c3')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const moved = await t.reassignTeamTask(d.id, { version: d.version, userId: 'u-4', reason: 'nearer' }, 'c4');
    expect(moved.assignee?.id).toBe('u-4');
    await expect(t.teamTaskTransition(d.id, { action: 'cancel', version: moved.version }, 'c5')).rejects.toMatchObject({ details: { issues: [{ path: 'comment' }] } });
    expect((await t.teamTaskTransition(d.id, { action: 'cancel', version: moved.version, comment: 'dup' }, 'c6')).status).toBe('CANCELLED');
    expect((await t.teamTaskComment(d.id, { body: 'ok' }, 'c7')).commentCount).toBe(1);
  });
  it('bulk approvals: max 50, reject needs a reason, one result per item (a failure does not stop the rest)', async () => {
    const { t, acts } = team(MANAGER);
    await expect(t.approvalsBulk({ action: 'REJECT', items: [{ requestId: 'a', version: 1, operationId: 'o' }] }, 'b0')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(t.approvalsBulk({ action: 'APPROVE', items: Array.from({ length: 51 }, (_, i) => ({ requestId: `r${i}`, version: 1, operationId: `o${i}` })) }, 'b1')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const r = await t.approvalsBulk({ action: 'APPROVE', items: [{ requestId: 'a', version: 1, operationId: 'o1' }, { requestId: 'bad', version: 1, operationId: 'o2' }] }, 'b2');
    expect(r.results).toEqual([
      { requestId: 'a', ok: true, status: 'APPROVED', error: null },
      { requestId: 'bad', ok: false, status: null, error: { code: 'CONFLICT', reason: 'ALREADY_DECIDED', message: 'decided' } },
    ]);
    await t.approvalsBulk({ action: 'APPROVE', items: [{ requestId: 'a', version: 1, operationId: 'o1' }] }, 'b2');
    expect(acts).toHaveLength(2);
  });
  it('delegations: to someone else, a valid range and a reason', async () => {
    const { t } = team(MANAGER);
    await expect(t.createDelegation({ toUserId: 'u-2', startsOn: TODAY, endsOn: TODAY, entityKeys: [], reason: 'x' }, 'd0')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const d = await t.createDelegation({ toUserId: 'u-3', startsOn: '2026-12-24', endsOn: '2026-12-31', entityKeys: [], reason: 'Leave' }, 'd1');
    expect(d).toMatchObject({ to: { id: 'u-3' }, status: 'SCHEDULED' });
    expect(await t.approvalDelegations()).toHaveLength(1);
  });
});

describe('sync visit join / leave_joint (mock server)', () => {
  it('manager joins today\'s visit of a team member, cannot join twice, leaves; field user cannot join own visit', async () => {
    const kv = kvMem();
    const field = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => TODAY, latencyMs: 0 });
    await field.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
    const op = (id: string, action: string) => ({ operationId: id, entity: 'visit' as const, entityId: `v-${TODAY}-1`, op: 'ACTION' as const, action, payload: {}, baseVersion: null, clientTime: '' });
    expect((await field.syncPush([op('j0', 'join')])).results[0]).toMatchObject({ status: 'REJECTED' });
    const raw = JSON.parse((await kv.getItem(MOCK_AUTH_STATE_KEY)) ?? '{}') as Record<string, unknown>;
    await kv.setItem(MOCK_AUTH_STATE_KEY, JSON.stringify({ ...raw, currentUserId: 'u-2' }));
    const mgr = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => TODAY, latencyMs: 0 });
    await mgr.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
    const j = (await mgr.syncPush([op('j1', 'join')])).results[0];
    expect(j).toMatchObject({ status: 'ACCEPTED', serverRecord: { role: 'JOINT', participants: [{ userId: 'u-2', role: 'JOINT' }] } });
    expect((await mgr.syncPush([op('j2', 'join')])).results[0]).toMatchObject({ status: 'REJECTED', error: { code: 'DUPLICATE' } });
    expect((await mgr.syncPush([op('j3', 'leave_joint')])).results[0]).toMatchObject({ status: 'ACCEPTED', serverRecord: { role: null } });
    expect((await mgr.syncPush([op('j4', 'leave_joint')])).results[0]).toMatchObject({ status: 'REJECTED', error: { code: 'NOT_FOUND' } });
    await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(['visit.joint.create']));
    expect((await mgr.syncPush([op('j5', 'join')])).results[0]).toMatchObject({ status: 'REJECTED', error: { code: 'FORBIDDEN' } });
  });
});

describe('team summary (§11.9.2, mock server)', () => {
  it('counts the people of the team list; a block without its permission is null', async () => {
    const { t } = team(['att.record.view', 'exception.record.view']);
    const [sum, live] = await Promise.all([t.teamSummary(), t.teamLive()]);
    expect(sum).toMatchObject({ total: live.total, tracking: null, visits: null, tasks: null });
    expect(sum.attendance?.notCheckedIn).toBe(live.people.filter((p) => p.attendance?.state === 'NOT_CHECKED_IN').length);
    expect(sum.exceptions?.open).toBe(live.people.reduce((n, p) => n + (p.exceptions?.open ?? 0), 0));
  });
});
