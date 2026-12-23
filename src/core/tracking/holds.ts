/**
 * Code review H1 #6 — which days' location points stay on the phone.
 *
 * The server stores a point only inside the interval of a live attendance day as it is AT UPLOAD (check-in, or
 * field-work start, to check-out or now); a point sent earlier is counted outside the working window and kept nowhere.
 * A day that gets its check-in later — the phone's check-in arrives, or an approved correction gives the day its times —
 * accepts its points in any later batch, within the server's retention (`rawRetentionDays`). So, per day:
 *  - its check-in still on the phone and not refused for good → held (reason CHECK_IN);
 *  - refused for good in a way a correction fixes (day closed, another date, marked by a correction without times,
 *    refused twice) → held while a correction is possible or pending (reason CORRECTION); released once a correction
 *    for that date is approved (the points go and are kept), rejected or cancelled (the server would not keep them);
 *  - otherwise → not held (the server decides).
 * Each hold ends by itself at the check-in time + the retention (older points are dropped by the server anyway).
 */
import { checkInMarkedByCorrection, checkInRefusedAgain, correctionNeeded, isFinalRefusal } from '../sync/refusals';
import type { OutboxOperation } from '../sync/types';
import { DEFAULT_RETENTION_DAYS, type HeldDay } from './buffer';

export type CorrectionState = { date: string; status: string | null };
const DECIDED_AGAINST = new Set(['REJECTED', 'CANCELLED']);
const isCheckIn = (o: OutboxOperation) => o.entity === 'attendance' && o.op === 'CREATE';
const at = (o: OutboxOperation) => (typeof o.payload.checkInAt === 'string' ? o.payload.checkInAt : null);

/** The check-in refused for good can still be fixed by a correction for this date (null: it cannot). */
function correctableDate(o: OutboxOperation): string | null {
  const c = correctionNeeded(o);
  if (c) return c.date ?? (typeof o.payload.date === 'string' ? o.payload.date : null);
  if (checkInMarkedByCorrection(o) || checkInRefusedAgain(o)) return typeof o.payload.date === 'string' ? o.payload.date : null;
  return null;
}

export function trackingHolds(ops: readonly OutboxOperation[], corrections: readonly CorrectionState[], retentionDays: number | null | undefined, now: number): HeldDay[] {
  const keepMs = (retentionDays && retentionDays > 0 ? retentionDays : DEFAULT_RETENTION_DAYS) * 86_400_000;
  const checkIns = ops.filter((o) => isCheckIn(o) && at(o)).sort((a, b) => (at(a)! < at(b)! ? -1 : 1));
  const out: HeldDay[] = [];
  checkIns.forEach((o, i) => {
    if (o.status === 'SYNCED') return;
    const from = at(o)!;
    const date = typeof o.payload.date === 'string' ? o.payload.date : from.slice(0, 10);
    let reason: HeldDay['reason'] | null = null;
    if (!(o.status === 'FAILED' && isFinalRefusal(o))) reason = 'CHECK_IN';
    else {
      const day = correctableDate(o);
      if (day) {
        const mine = corrections.filter((c) => c.date === day);
        const approved = mine.some((c) => c.status === 'APPROVED');
        const allAgainst = mine.length > 0 && mine.every((c) => c.status !== null && DECIDED_AGAINST.has(c.status));
        if (!approved && !allAgainst) reason = 'CORRECTION';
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
