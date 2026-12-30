/** P11-M106: a 15-minute setting gives a position about every 15 minutes, whatever rhythm the phone reads in. */
import { askEveryMs, keepReading, plannedIntervalMs, type ReadingPlan } from '../core/tracking/readingPlan';

const MIN = 60_000;
const at = (m: number, s = 0) => m * MIN + s * 1000;
const clock = (t: number) => `${Math.floor(t / MIN)}:${String(Math.floor((t % MIN) / 1000)).padStart(2, '0')}`;
function kept(readings: number[], interval = 15 * MIN) {
  let plan: ReadingPlan | null = null;
  return readings.filter((t) => {
    const next: ReadingPlan | null = keepReading(plan, t, interval);
    if (next) plan = next;
    return next !== null;
  });
}
const every = (step: number, count: number) => Array.from({ length: count }, (_, i) => i * step);

it('Android is asked at an even part of the interval, never under five minutes; short intervals stay as they are', () => {
  expect([5, 8, 10, 15, 30, 60].map((m) => askEveryMs(m * MIN) / MIN)).toEqual([5, 8, 5, 5, 10, 20]);
});

it('readings at 4:59, 9:59 and 14:59 give one position', () => {
  expect(kept([at(0), at(4, 59), at(9, 59), at(14, 59), at(19, 59), at(24, 59), at(29, 59)]).map(clock)).toEqual(['0:00', '14:59', '29:59']);
});

it('readings that are always 2 s late do not stretch the interval', () => {
  expect(kept(every(at(5, 2), 13)).map(clock)).toEqual(['0:00', '15:06', '30:12', '45:18', '60:24']);
});

it('after a gap of an hour the plan starts again at the reading that ends it', () => {
  expect(kept([0, 5, 10, 15, 75, 80, 85, 90, 95, 105].map((m) => at(m))).map(clock)).toEqual(['0:00', '15:00', '75:00', '90:00', '105:00']);
});

it('a position 14 minutes late is not followed by the next one a minute later', () => {
  expect(kept([0, 29, 30, 31, 35, 40, 45, 50, 55, 60].map((m) => at(m))).map(clock)).toEqual(['0:00', '29:00', '45:00', '60:00']);
});

it.each([1, 2, 3, 4, 5, 6, 7, 10, 11])('the phone reads every %i minutes: never closer than three quarters of the interval, no more positions than planned', (step) => {
  const all = kept(every(at(step), Math.floor(1440 / step)));
  const gaps = all.slice(1).map((t, i) => t - all[i]!);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0.75 * 15 * MIN);
  expect(all.length).toBeLessThanOrEqual(1440 / 15 + 1);
});

it('another interval or a clock set back starts a new plan instead of waiting', () => {
  const plan = keepReading(null, at(100), 15 * MIN)!;
  expect(keepReading(plan, at(101), 30 * MIN)).toEqual({ at: at(101), next: at(131), intervalMs: 30 * MIN });
  expect(keepReading(plan, at(98), 15 * MIN)).toEqual({ at: at(98), next: at(113), intervalMs: 15 * MIN });
  expect(keepReading(plan, at(99, 30), 15 * MIN)).toBeNull();
});

it('only PERIODIC on Android with room to ask more often is thinned out', () => {
  expect(plannedIntervalMs({ mode: 'PERIODIC', intervalSec: 900 }, 'android')).toBe(15 * MIN);
  expect(plannedIntervalMs({ mode: 'PERIODIC', intervalSec: 540 }, 'android')).toBeNull();
  expect(plannedIntervalMs({ mode: 'PERIODIC', intervalSec: 900 }, 'ios')).toBeNull();
  expect(plannedIntervalMs({ mode: 'LIVE', intervalSec: 900 }, 'android')).toBeNull();
  expect(plannedIntervalMs({ mode: 'GEOFENCE', intervalSec: 900 }, 'android')).toBeNull();
});
