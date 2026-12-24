/**
 * Decision on simulator run 2 "Visits done 8 of 13" (backend 3e8f562): one definition everywhere — planned visits done
 * of the planned ones, unplanned visits done apart; an older server (no split) is shown without "of".
 */
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { isUnplannedVisit, ownDayCounts } from '../core/visitProgress';
import { countsOf, visitCountsText } from '../ui/visitCounts';
import { teamLiveSchema, teamSummarySchema, livePositionSchema } from '../core/team/reads';
import { daySummarySchema } from '../core/fieldwork/reads';
import { demoBootstrap } from '../core/api/mockData';
import type { WorkflowDef } from '../core/api/contracts';

const wf = (demoBootstrap as unknown as { workflows: { visit: WorkflowDef } }).workflows.visit;
const v = (status: string, over: Record<string, unknown> = {}) => ({ status, syncStatus: 'SYNCED', sequence: 1, source: null as string | null, ...over });

beforeAll(async () => {
  await warmUpReactNative();
});
afterAll(async () => {
  await i18n.changeLanguage('en');
});

describe('own day on the phone', () => {
  it('server source decides; a visit made here (no stop number, no source yet) is unplanned', () => {
    expect(isUnplannedVisit({ source: 'UNPLANNED', sequence: 3 })).toBe(true);
    expect(isUnplannedVisit({ source: 'PLANNED', sequence: null })).toBe(false);
    expect(isUnplannedVisit({ source: null, sequence: null })).toBe(true);
    expect(isUnplannedVisit({ sequence: 2 })).toBe(false);
  });
  it('the simulator day: 13 visits, 8 done of which 2 unplanned → 6 of 11 planned, +2 unplanned (never "8 of 13")', () => {
    const visits = [
      ...Array.from({ length: 6 }, () => v('COMPLETED')),
      ...Array.from({ length: 5 }, () => v('PLANNED')),
      v('COMPLETED', { sequence: null }), v('COMPLETED', { source: 'UNPLANNED', sequence: null }),
    ];
    const c = ownDayCounts(wf, visits);
    expect(c).toEqual({ planned: 11, done: 8, plannedDone: 6, unplannedDone: 2 });
    expect(visitCountsText(i18n.t, c, 'en')).toBe('6 of 11 planned · +2 unplanned');
  });
  it('a completion still waiting for the server is not done (H3), planned or not', () => {
    const c = ownDayCounts(wf, [v('COMPLETED', { syncStatus: 'QUEUED' }), v('COMPLETED', { sequence: null, syncStatus: 'QUEUED' })]);
    expect(c).toEqual({ planned: 1, done: 0, plannedDone: 0, unplannedDone: 0 });
  });
});

describe('text in en / hi / mr', () => {
  it.each([
    ['en', '3 of 5 planned · +2 unplanned', '4 · 5 planned', '+1 unplanned'],
    ['hi', 'नियोजित 5 में से 3 · +2 अनियोजित', '4 · 5 नियोजित', '+1 अनियोजित'],
    ['mr', 'नियोजित 5 पैकी 3 · +2 अनियोजित', '4 · 5 नियोजित', '+1 अनियोजित'],
  ])('%s', async (lang, split, plain, onlyUnplanned) => {
    await i18n.changeLanguage(lang);
    expect(visitCountsText(i18n.t, { planned: 5, done: 5, plannedDone: 3, unplannedDone: 2 }, lang)).toBe(split);
    expect(visitCountsText(i18n.t, countsOf({ planned: 5, done: 4 }), lang)).toBe(plain);
    expect(visitCountsText(i18n.t, { planned: 0, done: 1, plannedDone: 0, unplannedDone: 1 }, lang)).toBe(onlyUnplanned);
    expect(visitCountsText(i18n.t, { planned: 4, done: 1, plannedDone: 1, unplannedDone: 0 }, lang)).not.toMatch(/\+/);
  });
});

describe('server blocks', () => {
  it('team summary, team people, live positions and day summary keep the split; older servers parse to null', () => {
    const split = { planned: 9, done: 6, plannedDone: 4, unplannedDone: 2 };
    const sum = teamSummarySchema.parse({ generatedAt: 'x', total: 1, attendance: null, tracking: null, visits: { ...split, missed: 0, inProgress: 0 }, tasks: null, exceptions: null });
    expect(countsOf(sum.visits!)).toEqual(split);
    const live = teamLiveSchema.parse({ generatedAt: 'x', root: { id: 'u', name: 'U' }, people: [{ userId: 'p', name: 'P', depth: 1, directReports: 0, visits: { ...split, missed: 0, inProgress: 0 }, flags: [] }], total: 1 });
    expect(countsOf(live.people[0]!.visits!)).toEqual(split);
    const pos = livePositionSchema.parse({ userId: 'p', userName: 'P', status: 'LIVE', attendanceState: 'CHECKED_IN', visits: { done: 6, planned: 9, plannedDone: 4, unplannedDone: 2 } });
    expect(countsOf(pos.visits)).toEqual(split);
    expect(countsOf(livePositionSchema.parse({ userId: 'p', userName: 'P', status: 'LIVE', attendanceState: 'CHECKED_IN', visits: { done: 6, planned: 9 } }).visits)).toEqual({ planned: 9, done: 6, plannedDone: null, unplannedDone: null });
    const day = daySummarySchema.parse({ date: '2027-01-04', checkInAt: null, workedMinutes: null, visits: { planned: 9, completed: 6, missed: 0, pending: 3, unplanned: 3, productive: 5, plannedDone: 4, unplannedDone: 2 }, tasks: null, distanceKm: null, openExceptions: 0, draftExpenseAmount: null });
    expect([day.visits.plannedDone, day.visits.unplannedDone]).toEqual([4, 2]);
  });
});
