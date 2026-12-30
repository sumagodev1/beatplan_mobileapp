/**
 * P11-M106: how often Android is asked for a position, and which readings are kept. Google Play services takes one
 * shared reading for all apps on the phone, and expo-location hands one over only when our whole interval has passed:
 * with another app reading every 10 minutes, an interval of 15 gave a position every 20. So Android is asked more often
 * than the organization's interval, and the reading that is due is kept. Pure — no storage, no native imports.
 */
import type { BackgroundConfig } from '../native/types';

/** Android is never asked more often than this for the sake of the plan. */
export const ASK_AT_LEAST_MS = 5 * 60_000;
/** A reading from this part of the interval on counts. */
const DUE_FROM = 0.9;
/** After a late reading the next planned time may be near: never closer than this to the last kept one. */
const NEVER_CLOSER = 0.75;

/** Readings older than the last kept one by more than this: the clock was set back. */
const CLOCK_BACK_MS = 60_000;

/** `at`: when the last kept position was taken; `next`: the planned time of the next one. */
export type ReadingPlan = { at: number; next: number; intervalMs: number };

/** An even part of the interval, so that one of our own readings falls on the interval itself (15 → 5, 60 → 20). */
export function askEveryMs(intervalMs: number): number {
  const parts = Math.min(3, Math.max(1, Math.floor(intervalMs / ASK_AT_LEAST_MS)));
  return Math.round(intervalMs / parts);
}

/**
 * The interval readings are thinned out to; null: every reading is kept as it comes. Only PERIODIC on Android, and only
 * where there is room to ask more often. LIVE, places and iOS (which records by movement) stay as they are.
 */
export function plannedIntervalMs(c: Pick<BackgroundConfig, 'mode' | 'intervalSec'>, os: string): number | null {
  const ms = c.intervalSec * 1000;
  return os === 'android' && c.mode === 'PERIODIC' && askEveryMs(ms) < ms ? ms : null;
}

/**
 * P11-M105: how long after a restart the phone waits for a handled position before it looks for a fault: longer than the
 * longest normal gap (readings are asked for more often, and a late one still comes within a third of the interval).
 */
export const handledWaitMs = (intervalSec: number): number => Math.max(15 * 60_000, Math.round(intervalSec * 1500));

/** The plan after keeping the reading taken at `t`, or null: not due. */
export function keepReading(plan: ReadingPlan | null, t: number, intervalMs: number): ReadingPlan | null {
  const fresh = { at: t, next: t + intervalMs, intervalMs };
  // the first one, another interval, or the clock was set back behind the last kept one
  if (!plan || plan.intervalMs !== intervalMs || t < plan.at - CLOCK_BACK_MS) return fresh;
  if (t < plan.next - (1 - DUE_FROM) * intervalMs || t < plan.at + NEVER_CLOSER * intervalMs) return null;
  if (t - plan.next >= intervalMs) return fresh;
  // counted from the planned time, so that small delays do not add up
  return { at: t, next: plan.next + intervalMs, intervalMs };
}
