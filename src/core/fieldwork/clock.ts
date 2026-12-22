/**
 * PHASE9_CONTRACT §3.2 "Server time wins; client time is evidence". Every queued op keeps the phone's clock at the
 * time of the action (`clientTime`) and every push carries the phone's clock at send time (`deviceTime`), so the server
 * corrects offline actions by the measured skew. The phone itself never decides a time; it only WARNS the user when
 * its clock is far from the server's (the server would flag CLOCK_SKEW and use its own time).
 */

/** Phone clock minus server clock (ms), measured when a server time arrived (heartbeat / tracking config). */
export function clockOffsetMs(serverTimeIso: string | null | undefined, phoneNowMs: number): number | null {
  if (!serverTimeIso) return null;
  const t = Date.parse(serverTimeIso);
  return Number.isFinite(t) ? phoneNowMs - t : null;
}

/** Policy `attendance.clockSkewToleranceMin` (default 10, §10.6). */
export const DEFAULT_CLOCK_SKEW_TOLERANCE_MIN = 10;
export function clockToleranceMin(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : DEFAULT_CLOCK_SKEW_TOLERANCE_MIN;
}

/** Minutes the phone is ahead (+) / behind (−) when beyond tolerance, else null (nothing to say). */
export function clockSkewMinutes(offsetMs: number | null | undefined, toleranceMin: number): number | null {
  if (typeof offsetMs !== 'number' || !Number.isFinite(offsetMs)) return null;
  const min = Math.round(offsetMs / 60_000);
  return Math.abs(offsetMs) > toleranceMin * 60_000 ? min : null;
}
