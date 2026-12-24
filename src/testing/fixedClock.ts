/**
 * Tests: shift the clock of this test file's world to `iso` (Date.now / new Date() start there and keep running).
 * Timers are not touched; a test's own jest.useFakeTimers() still takes over and gives this Date back on
 * useRealTimers(). Used by jest.setup.js for BEATPLAN_FAKE_NOW (scripts/test-dates.sh) and by test files whose
 * screens depend on the weekday (a FlatList renders its first rows only in Jest).
 */
const REAL = Symbol.for('beatplan.realDate');
type G = typeof globalThis & { [REAL]?: DateConstructor };

export function shiftClockTo(iso: string): void {
  const target = Date.parse(iso);
  if (Number.isNaN(target)) throw new Error(`not a date: ${iso}`);
  const g = globalThis as G;
  const RealDate = (g[REAL] ??= Date);
  const offset = target - RealDate.now();
  class ShiftedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as [string]));
    }
    static now() {
      return RealDate.now() + offset;
    }
  }
  g.Date = ShiftedDate as DateConstructor;
}
