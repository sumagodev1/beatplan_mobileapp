/** P11-M102 / P11-M103: which workflow a visit is read in, what counts on my day, and where moved work counts. */
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap, WorkflowDef } from '../core/api/contracts';
import { parsePlan, type Plan } from '../core/plans';
import { dayProgress, isUnplannedVisit, ownDayCounts, plannedElsewhere, visitPhase, type CountedVisit } from '../core/visitProgress';
import { visitCategory, visitServerFacts, visitStateNamed, visitWorkflowMissing, visitWorkflowOf } from '../core/workflow/visitWorkflow';

const v4 = demoBootstrap.workflows.visit;
const rename = (wf: WorkflowDef, codes: Record<string, string>): WorkflowDef => ({
  states: wf.states.map((s) => ({ ...s, code: codes[s.code] ?? s.code })),
  transitions: wf.transitions.map((t) => ({ ...t, from: codes[t.from] ?? t.from, to: codes[t.to] ?? t.to })),
});
const v5 = rename(v4, { PLANNED: 'TO_VISIT', COMPLETED: 'FINISHED' });
const boot = { ...demoBootstrap, workflows: { visit: v5 }, workflowVersions: { visit: 5 }, olderWorkflows: { visit: [{ version: 4, definition: v4 }] } } as Bootstrap;
const oldServer = { ...demoBootstrap, workflows: { visit: v5 }, workflowVersions: undefined, olderWorkflows: undefined } as Bootstrap;

describe('the workflow of one visit', () => {
  it('its own version; the newest when it is that, or when one side does not say', () => {
    expect(visitWorkflowOf(boot, { workflowVersion: 4 })).toBe(v4);
    expect(visitWorkflowOf(boot, { workflowVersion: 5 })).toBe(v5);
    for (const v of [{}, null, { workflowVersion: null }]) expect(visitWorkflowOf(boot, v)).toBe(v5);
    expect(visitWorkflowOf(oldServer, { workflowVersion: 4 })).toBe(v5);
    expect(visitWorkflowOf(null, { workflowVersion: 4 })).toBeNull();
    for (const v of [{ workflowVersion: 4 }, { workflowVersion: 5 }, {}]) expect(visitWorkflowMissing(boot, v)).toBe(false);
    expect(visitWorkflowMissing(oldServer, { workflowVersion: 4 })).toBe(false);
  });
  it('a version in neither place: the newest for now, and said to be missing', () => {
    expect(visitWorkflowOf(boot, { workflowVersion: 3 })).toBe(v5);
    expect(visitWorkflowMissing(boot, { workflowVersion: 3 })).toBe(true);
    expect(visitWorkflowMissing({ ...boot, olderWorkflows: undefined }, { workflowVersion: 4 })).toBe(true);
  });
});

it('a code that comes without its version: the newest, else an older one that has it, else nothing', () => {
  expect(visitStateNamed(boot, 'TO_VISIT')).toBe(v5.states.find((s) => s.code === 'TO_VISIT'));
  expect(visitStateNamed(boot, 'PLANNED')).toBe(v4.states.find((s) => s.code === 'PLANNED'));
  for (const b of [oldServer, { ...boot, olderWorkflows: { visit: 'x' } } as never, { ...boot, olderWorkflows: { visit: [null] } } as never, null]) expect(visitStateNamed(b, 'PLANNED')).toBeNull();
});

describe('what a state means', () => {
  const said = visitServerFacts({ status: 'GONE_CODE', statusCategory: 'DONE', workflowVersion: 2 });
  it('the word of the server while nothing changed here; read from the stored text as well', () => {
    expect(visitCategory(boot, { ...said, status: 'GONE_CODE', syncStatus: 'SYNCED' })).toBe('DONE');
    expect(visitServerFacts(JSON.stringify({ status: 'X', statusCategory: 'DONE', planItemId: null, flags: ['A', 'A', 1] }))).toEqual({
      planItemId: null, flags: ['A'], workflowVersion: null, statusCategory: 'DONE', serverStatus: 'X',
    });
    for (const bad of ['{', null, '[]', 5, { statusCategory: 'NEW_ONE', flags: 'x' }]) {
      expect(visitServerFacts(bad)).toEqual({ flags: [], workflowVersion: null, statusCategory: null, serverStatus: null });
    }
  });
  it('a change of this phone: its own workflow version answers, waiting or taken without a new record', () => {
    const facts = visitServerFacts({ status: 'IN_PROGRESS', statusCategory: 'IN_PROGRESS', workflowVersion: 4 });
    expect(visitCategory(boot, { ...facts, status: 'COMPLETED', syncStatus: 'QUEUED' })).toBe('DONE');
    expect(visitCategory(boot, { ...facts, status: 'COMPLETED', syncStatus: 'SYNCED' })).toBe('DONE');
    expect(visitPhase(boot, { ...facts, status: 'COMPLETED', syncStatus: 'QUEUED' })).toBe('waiting');
    expect(visitPhase(boot, { ...facts, status: 'COMPLETED', syncStatus: 'FAILED' })).toBe('refused');
  });
  it('without the field (older server): the workflow on the phone, as before', () => {
    expect(visitCategory(demoBootstrap, { status: 'COMPLETED' })).toBe('DONE');
    expect(visitCategory(demoBootstrap, { status: 'NOBODY_KNOWS' })).toBeUndefined();
  });
});

let n = 0;
const visit = (over: Partial<CountedVisit> & { id?: string } = {}) => ({ id: `v${++n}`, status: 'PLANNED', syncStatus: 'SYNCED', sequence: 1, planItemId: 'other', flags: [] as string[], workflowVersion: 4, ...over });
const done = (over: Partial<CountedVisit> & { id?: string } = {}) => visit({ status: 'COMPLETED', ...over });

describe('the four cases of the contract (§3.3)', () => {
  it('done under an older version whose state has another code today: counted, online and offline', () => {
    expect(ownDayCounts(boot, [done()], [])).toMatchObject({ planned: 1, plannedDone: 1 });
    expect(ownDayCounts({ ...boot, olderWorkflows: undefined }, [done({ workflowVersion: 3, statusCategory: 'DONE', serverStatus: 'COMPLETED' })], [])).toMatchObject({ plannedDone: 1 });
  });
  it('a rejected unplanned visit is in no number and has no tick', () => {
    const v = done({ planItemId: null, sequence: null, flags: ['UNPLANNED_REJECTED'] });
    expect(ownDayCounts(boot, [v], [])).toEqual({ planned: 0, done: 0, plannedDone: 0, unplannedDone: 0 });
    expect(visitPhase(boot, v)).toBe('closed');
    expect(dayProgress(boot, [v])).toMatchObject({ done: 0, closed: 1 });
  });
  it('an unplanned visit that counts: by planItemId, whatever the stop number says', () => {
    expect(ownDayCounts(boot, [done({ planItemId: null, sequence: 4, source: 'PLANNED' })], [])).toEqual({ planned: 0, done: 1, plannedDone: 0, unplannedDone: 1 });
    expect(isUnplannedVisit({ planItemId: 'i', source: 'UNPLANNED', sequence: null })).toBe(false);
    expect(isUnplannedVisit({ source: 'UNPLANNED', sequence: 1 })).toBe(true); // a record that does not say
  });
  it('a visit I only joined counts for its owner only', () => {
    expect(ownDayCounts(boot, [done({ joint: true }), visit({ joint: true }), done()], [])).toEqual({ planned: 1, done: 1, plannedDone: 1, unplannedDone: 0 });
  });
});

const [MON, WED, FRI] = ['2027-01-04', '2027-01-06', '2027-01-08'] as const;
const NEXT = '2027-01-13';
type Item = { id: string; date: string; state?: string; visitId?: string; originItemId?: string; sourceItemId?: string; moves?: string[] };
const plan = (id: string, items: Item[], over: Record<string, unknown> = {}): Plan => parsePlan({
  id, kind: 'WEEK', periodStart: MON, periodEnd: '2027-01-10', status: 'PUBLISHED', statusCategory: 'IN_PROGRESS', publishedAt: '2027-01-03T10:00:00Z',
  items: items.map(({ moves, ...i }) => ({ itemType: 'VISIT', source: 'GENERATED', state: 'PLANNED', ...i, origin: moves ? { itemId: i.originItemId, date: MON, moves: moves.map((toDate) => ({ action: 'CARRY_FORWARD', toDate })) } : null })),
  ...over,
})!;
const mon = { id: 'v-mon', planItemId: 'a' };

describe('planned work that counts on another day', () => {
  it('moved within the same week: not on the old day; to another week: still on it', () => {
    const inWeek = plan('w', [{ id: 'a', date: MON, state: 'CARRIED_FORWARD', visitId: 'v-mon' }, { id: 'b', date: WED, originItemId: 'a', moves: [WED] }]);
    expect(plannedElsewhere(mon, [inWeek])).toBe(true);
    expect(ownDayCounts(boot, [visit({ ...mon, status: 'MISSED' }), visit()], [inWeek])).toMatchObject({ planned: 1, plannedDone: 0 });
    const away = plan('w', [{ id: 'a', date: MON, state: 'CARRIED_FORWARD', visitId: 'v-mon' }]);
    const nextWeek = plan('w2', [{ id: 'b', date: NEXT, originItemId: 'a', moves: [NEXT] }], { periodStart: '2027-01-11', periodEnd: '2027-01-17' });
    expect(plannedElsewhere(mon, [away, nextWeek])).toBe(false);
  });
  it('moved twice: only the last place in this week counts, also when the work then left the week', () => {
    const items: Item[] = [
      { id: 'a', date: MON, state: 'RESCHEDULED', visitId: 'v-mon' },
      { id: 'b', date: WED, state: 'RESCHEDULED', visitId: 'v-wed', originItemId: 'a', moves: [WED, FRI, NEXT] },
      { id: 'c', date: FRI, state: 'CARRIED_FORWARD', visitId: 'v-fri', originItemId: 'a', moves: [WED, FRI, NEXT] },
    ];
    const w = [plan('w', items)];
    expect([mon, { id: 'v-wed', planItemId: 'b' }, { id: 'v-fri', planItemId: 'c' }].map((v) => plannedElsewhere(v, w))).toEqual([true, true, false]);
  });
  it('a cancelled item is no planned work; a missed or done one is', () => {
    const at = (state: string) => plannedElsewhere(mon, [plan('w', [{ id: 'a', date: MON, state, visitId: 'v-mon' }])]);
    expect(['CANCELLED', 'MISSED', 'EXECUTED', 'PENDING', 'SOMETHING_NEW'].map(at)).toEqual([true, false, false, false, false]);
  });
  it('the published daily copy: its weekly item answers', () => {
    const week = plan('w', [{ id: 'a', date: MON, state: 'RESCHEDULED' }, { id: 'b', date: WED, originItemId: 'a', moves: [WED] }]);
    const day = plan('d', [{ id: 'a-day', date: MON, state: 'RESCHEDULED', visitId: 'v-mon', sourceItemId: 'a' }], { kind: 'DAY', periodEnd: MON });
    expect(plannedElsewhere({ id: 'v-mon', planItemId: 'a-day' }, [day, week])).toBe(true);
    expect(plannedElsewhere({ id: 'v-mon', planItemId: 'a-day' }, [day])).toBe(false); // the week is not on the phone
  });
  it('work of my own daily plan that went into the weekly plan: on its new day, once that plan is in force', () => {
    const day = plan('d', [{ id: 'a', date: MON, state: 'CARRIED_FORWARD', visitId: 'v-mon' }], { kind: 'DAY', periodEnd: MON, ownPlan: true });
    const week = (statusCategory: string | null) => plan('w', [{ id: 'b', date: WED, originItemId: 'a', moves: [WED] }], { statusCategory });
    expect(plannedElsewhere(mon, [day, week('IN_PROGRESS')])).toBe(true);
    for (const c of ['OPEN', null]) expect(plannedElsewhere(mon, [day, week(c)])).toBe(false);
    expect(plannedElsewhere(mon, [day])).toBe(false);
  });
  it('the phone cannot tell: the earlier rule stays (no plan, no history, two moves to one day, no planItemId)', () => {
    expect(plannedElsewhere(mon, [])).toBe(false);
    const b = (moves?: string[]) => [plan('w', [{ id: 'a', date: WED, state: 'RESCHEDULED', visitId: 'v-mon', originItemId: 'r', moves }, { id: 'c', date: FRI, originItemId: 'r', moves }])];
    expect(plannedElsewhere(mon, b())).toBe(false);
    expect(plannedElsewhere(mon, b([WED, MON, WED, FRI]))).toBe(false);
    expect(plannedElsewhere(mon, b([WED, FRI]))).toBe(true);
    expect(plannedElsewhere({ id: 'v-mon' }, b([WED, FRI]))).toBe(false);
  });
  it('done stays done, wherever its item went', () => {
    expect(ownDayCounts(boot, [done(mon)], [plan('w', [{ id: 'a', date: MON, state: 'CANCELLED', visitId: 'v-mon' }])])).toMatchObject({ planned: 1, plannedDone: 1 });
  });
});
