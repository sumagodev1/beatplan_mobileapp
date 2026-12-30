/**
 * Phase 8 simulator run (2026-12-21) — logic behind the fixes: day progress by workflow category, own vs team visits,
 * where moved work went, the days a change request may use, and the "Getting location…" wait.
 */
import { act, renderHook } from '@testing-library/react-native';
import { demoBootstrap } from '../core/api/mockData';
import { dayProgress, isOwnVisit, visitPhase } from '../core/visitProgress';
import { changeableDays, followUpOf, parsePlanItem, type PlanItem } from '../core/plans';
import { LOCATE_SKIP_AFTER_MS, useLocate } from '../ui/locate';

jest.mock('expo-location', () => ({}));
jest.mock('expo-router', () => ({ router: {}, useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));

const boot = demoBootstrap;

describe('day progress (missed is closed, not done)', () => {
  it('DONE category = done; CANCELLED category (missed, cancelled) = closed; the rest = open', () => {
    expect(visitPhase(boot, { status: 'COMPLETED' })).toBe('done');
    expect(visitPhase(boot, { status: 'MISSED' })).toBe('closed');
    expect(visitPhase(boot, { status: 'CANCELLED' })).toBe('closed');
    expect(visitPhase(boot, { status: 'PLANNED' })).toBe('open');
    expect(visitPhase(boot, { status: 'SOMETHING_NEW' })).toBe('open');
    expect(visitPhase(null, { status: 'COMPLETED' })).toBe('open');
    expect(dayProgress(boot, [{ status: 'COMPLETED' }, { status: 'MISSED' }, { status: 'PLANNED' }, { status: 'PLANNED' }])).toEqual({ done: 1, closed: 1, waiting: 0, refused: 0, open: 2, total: 4 });
  });
});

describe('own vs team visits (B4)', () => {
  it('a visit is mine when it has no owner or my id; another id is a team visit', () => {
    expect(isOwnVisit({ userId: null }, 'me')).toBe(true);
    expect(isOwnVisit({}, 'me')).toBe(true);
    expect(isOwnVisit({ userId: 'me' }, 'me')).toBe(true);
    expect(isOwnVisit({ userId: 'rahul' }, 'me')).toBe(false);
    expect(isOwnVisit({ userId: 'rahul' }, null)).toBe(true);
  });
});

function item(over: Record<string, unknown>): PlanItem {
  return parsePlanItem({ id: 'x', planId: 'p', itemType: 'VISIT', date: '2026-12-21', source: 'GENERATED', state: 'PLANNED', ...over })!;
}
const origin = (itemId: string, date = '2026-12-21') => ({ itemId, date, userId: 'u', userName: 'Rahul', planId: 'w', reasonCode: 'SHOP_CLOSED', carryForwardCount: 1, moves: [] });

describe('where moved work went (followUpOf)', () => {
  // The missed day item was copied from weekly item w1; the follow-up points at w1 (seen on the live server).
  const day = item({ id: 'd1', sourceItemId: 'w1', state: 'CARRIED_FORWARD' });
  it('carried forward → the follow-up found through the weekly item it was copied from', () => {
    const next = item({ id: 'n1', date: '2026-12-22', source: 'CARRY_FORWARD', origin: origin('w1') });
    const other = item({ id: 'o1', date: '2026-12-24' });
    expect(followUpOf(day, [day, item({ id: 'w1', state: 'CARRIED_FORWARD' }), next, other])).toMatchObject({ key: 'plan.history.carriedTo', date: '2026-12-22' });
  });
  it('a chain shows where the work is now (the live follow-up on the latest day)', () => {
    const b = item({ id: 'b', date: '2026-12-22', source: 'CARRY_FORWARD', state: 'CARRIED_FORWARD', origin: origin('w1') });
    const c = item({ id: 'c', date: '2026-12-23', source: 'CARRY_FORWARD', origin: origin('w1') });
    expect(followUpOf(day, [b, c])?.date).toBe('2026-12-23');
  });
  it('rescheduled → "Moved to"; linked by originItemId too', () => {
    const r = item({ id: 'd2', state: 'RESCHEDULED' });
    const n = item({ id: 'n2', date: '2026-12-23', source: 'RESCHEDULED', originItemId: 'd2' });
    expect(followUpOf(r, [n])).toMatchObject({ key: 'plan.history.movedTo', date: '2026-12-23' });
  });
  it('nothing when the item did not move or the follow-up is not on the phone', () => {
    expect(followUpOf(item({ id: 'p1' }), [item({ id: 'n', source: 'CARRY_FORWARD', originItemId: 'p1' })])).toBeNull();
    expect(followUpOf(day, [item({ id: 'n', date: '2026-12-22' })])).toBeNull();
  });
});

describe('days a change request may use', () => {
  const week = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];
  const weekPlan = { kind: 'WEEK' as const, periodStart: '2026-12-21', periodEnd: '2026-12-27' };
  const dayPlan = { kind: 'DAY' as const, periodStart: '2026-12-21', periodEnd: '2026-12-21', published: true };
  const working = (d: string) => d !== '2026-12-27'; // Sunday weekly off
  it('weekly plan: no weekly off, no day whose daily plan is published, nothing in the past', () => {
    expect(changeableDays(weekPlan, week, '2026-12-21', [{ ...weekPlan, published: false }, dayPlan], working)).toEqual(['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']);
    expect(changeableDays(weekPlan, week, '2026-12-23', [], working)).toEqual(['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']);
  });
  it('daily plan: its own (published) day stays', () => {
    expect(changeableDays(dayPlan, week, '2026-12-21', [dayPlan], working)).toEqual(['2026-12-21']);
  });
});

describe('"Getting location…" (useLocate)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  it('optional GPS: skip appears after the wait and continues with no position', async () => {
    const { result } = renderHook(() => useLocate(() => new Promise(() => undefined)));
    let out: unknown = 'unset';
    act(() => {
      void result.current.locate(false).then((v) => (out = v));
    });
    expect(result.current.locating).toEqual({ required: false, canSkip: false });
    act(() => jest.advanceTimersByTime(LOCATE_SKIP_AFTER_MS));
    expect(result.current.locating).toEqual({ required: false, canSkip: true });
    await act(async () => result.current.skip());
    expect(out).toBeNull();
    expect(result.current.locating).toBeNull();
  });
  it('required GPS: never offers to skip; the position is returned when it comes', async () => {
    let give: (v: { lat: number; lng: number }) => void = () => undefined;
    const { result } = renderHook(() => useLocate(() => new Promise((r) => (give = r))));
    let out: unknown = 'unset';
    act(() => {
      void result.current.locate(true).then((v) => (out = v));
    });
    act(() => jest.advanceTimersByTime(LOCATE_SKIP_AFTER_MS * 3));
    expect(result.current.locating).toEqual({ required: true, canSkip: false });
    await act(async () => give({ lat: 1, lng: 2 }));
    expect(out).toEqual({ lat: 1, lng: 2 });
    expect(result.current.locating).toBeNull();
  });
});
