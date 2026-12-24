/**
 * Code review H1 #6 (re-check P2) — which days' location points stay on the phone.
 *
 * The server stores a point only inside the interval of a live attendance day as it is AT UPLOAD (check-in, or
 * field-work start, to check-out or now); a point sent earlier is counted outside the working window and kept nowhere.
 * A day that gets its check-in later — the phone's check-in arrives, or an approved correction gives the day its times —
 * accepts its points in any later batch, within the server's retention (`rawRetentionDays`). So, per day:
 *  - the server has a day with a check-in for that date (the phone's copy: accepted, or brought by the attendance pull —
 *    which is how the phone learns that a correction was approved, also when the corrections screen is never opened)
 *    → not held: the points go and the server keeps those inside its day;
 *  - its check-in still on the phone and not refused for good → held (reason CHECK_IN);
 *  - refused for good in a way a correction fixes (day closed, another date, marked by a correction without times,
 *    refused twice) → held while a correction WITH a check-in time is possible, waiting, or approved but its day not
 *    pulled yet (reason CORRECTION). Simulator round 6 R1: a rejected or cancelled request does not release them while
 *    a NEW request for that date is still allowed (`correctionOpen`: the organization's correction window) and the
 *    check-in is still on the phone (removing it ends the hold) — a second request may be approved, and its day then
 *    keeps the route. Review of f098e13 (2): with no request on its way and the window over (or no right to ask) they
 *    are not held. `correctionOpen` defaults to "open" (a caller that does not know never releases points early). An
 *    approved correction alone proves nothing: a day marked present by a correction without times has one, and gives
 *    the points no interval;
 *  - otherwise → not held (the server decides).
 * Each hold ends by itself at the check-in time + the retention (older points are dropped by the server anyway).
 */
import { checkInMarkedByCorrection, checkInRefusedAgain, correctionNeeded, isFinalRefusal } from '../sync/refusals';
import type { OutboxOperation } from '../sync/types';
import { DEFAULT_RETENTION_DAYS, type HeldDay } from './buffer';

/** One of my correction requests: its date, status (null: not sent yet) and whether it asks for a check-in time. */
/** `givesCheckOut` (round 7 S3): the request carried a check-out time. */
export type CorrectionState = { date: string; status: string | null; givesCheckIn: boolean; givesCheckOut?: boolean };
const DECIDED_AGAINST = new Set(['REJECTED', 'CANCELLED']);
const isCheckIn = (o: OutboxOperation) => o.entity === 'attendance' && o.op === 'CREATE';
const at = (o: OutboxOperation) => (typeof o.payload.checkInAt === 'string' ? o.payload.checkInAt : null);

/** The check-in refused for good can still be fixed by a correction for this date (null: it cannot). */
export function correctableDate(o: OutboxOperation): string | null {
  const c = correctionNeeded(o);
  if (c) return c.date ?? (typeof o.payload.date === 'string' ? o.payload.date : null);
  if (checkInMarkedByCorrection(o) || checkInRefusedAgain(o)) return typeof o.payload.date === 'string' ? o.payload.date : null;
  return null;
}

/** A stored correction request (push result, `GET /mobile/attendance/corrections` row or the phone's own) → its state. */
export function correctionState(record: Record<string, unknown>): CorrectionState {
  const requested = (record.requested ?? null) as { checkInAt?: unknown; checkOutAt?: unknown } | null;
  const inAt = record.requestedCheckInAt ?? requested?.checkInAt ?? null;
  const outAt = record.requestedCheckOutAt ?? requested?.checkOutAt ?? null;
  return {
    date: typeof record.date === 'string' ? record.date : '', status: typeof record.status === 'string' ? record.status : null,
    givesCheckIn: typeof inAt === 'string' && inAt !== '', givesCheckOut: typeof outAt === 'string' && outAt !== '',
  };
}

/**
 * `serverDates`: the dates the server has a day with a check-in for (`repos.attendance.serverCheckIns`).
 */
export function trackingHolds(
  ops: readonly OutboxOperation[], corrections: readonly CorrectionState[], serverDates: ReadonlySet<string>, retentionDays: number | null | undefined, now: number,
  correctionOpen: (date: string) => boolean = () => true,
): HeldDay[] {
  const keepMs = (retentionDays && retentionDays > 0 ? retentionDays : DEFAULT_RETENTION_DAYS) * 86_400_000;
  const checkIns = ops.filter((o) => isCheckIn(o) && at(o)).sort((a, b) => (at(a)! < at(b)! ? -1 : 1));
  const out: HeldDay[] = [];
  checkIns.forEach((o, i) => {
    if (o.status === 'SYNCED') return;
    const from = at(o)!;
    const date = typeof o.payload.date === 'string' ? o.payload.date : from.slice(0, 10);
    if (serverDates.has(date)) return;
    let reason: HeldDay['reason'] | null = null;
    if (!(o.status === 'FAILED' && isFinalRefusal(o))) reason = 'CHECK_IN';
    else {
      const day = correctableDate(o);
      if (day && !serverDates.has(day)) {
        // Review of f098e13 (2): held while a request with a time is on its way (not sent yet, pending, approved but its
        // day not pulled yet) or a new one is still allowed — never only because none was made (a request that can
        // never be sent is left out by the caller)
        const live = corrections.some((c) => c.date === day && c.givesCheckIn && (c.status === null || !DECIDED_AGAINST.has(c.status)));
        if (live || correctionOpen(day)) reason = 'CORRECTION';
      }
    }
    if (!reason) return;
    const expiresAt = Date.parse(from) + keepMs;
    if (!(expiresAt > now)) return;
    // The day ends at its check-out on this phone, else where the next check-in begins (never over another day).
    const out_ = ops.find((x) => x.entity === 'attendance' && x.entityId === o.entityId && x.op === 'UPDATE' && x.payload.checkOut === true);
    const outAt = typeof out_?.localChange?.checkOutAt === 'string' ? out_.localChange.checkOutAt : out_ ? out_.clientTime : null;
    const next = checkIns.slice(i + 1).map(at).find((t) => !!t && t > from) ?? null;
    const until = [outAt, next].filter((t): t is string => !!t && t > from).sort()[0] ?? null;
    out.push({ date, from, until, reason, expiresAt });
  });
  return out;
}

/** Organization days back a correction may still be asked for (policy `attendance.correctionWindowDays`, server default 7). */
export const DEFAULT_CORRECTION_WINDOW_DAYS = 7;
/** Whether a new correction request for `date` is still allowed on `today` (both organization days, YYYY-MM-DD). */
export function correctionAllowed(date: string, today: string, windowDays: unknown): boolean {
  const days = typeof windowDays === 'number' && Number.isFinite(windowDays) && windowDays >= 0 ? windowDays : DEFAULT_CORRECTION_WINDOW_DAYS;
  const d = Date.parse(`${date}T00:00:00Z`);
  const t = Date.parse(`${today}T00:00:00Z`);
  return Number.isFinite(d) && Number.isFinite(t) && d <= t && d >= t - days * 86_400_000;
}
