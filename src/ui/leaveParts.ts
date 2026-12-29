/**
 * PHASE11 13.L1 (P11-L1): a leave balance that counts days not posted yet, said in words per leave year — never with a
 * minus sign. Used by the leave request preview and by a leave approval's snapshot (`balanceParts`).
 */
import type { TFunction } from 'i18next';
import { formatDecimal } from '../i18n';
import type { LeaveBalancePart } from '../core/fieldwork/reads';
import { leaveYearLabel } from '../core/fieldwork/views';

/** Reads `balanceParts` of an approval snapshot (or any list of the same shape); null when it is not that shape. */
export function readLeaveParts(v: unknown): LeaveBalancePart[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const keys = ['year', 'requested', 'posted', 'accrual', 'carryForward', 'available'] as const;
  const out: LeaveBalancePart[] = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') return null;
    const o = x as Record<string, unknown>;
    if (!keys.every((k) => typeof o[k] === 'number' && Number.isFinite(o[k]))) return null;
    out.push(o as unknown as LeaveBalancePart);
  }
  return out;
}

export { leaveYearLabel };

/** "2027: 3 days available — 1 still to be added month by month, 2 to be carried over from the year before". */
/** `negativeOk`: the type may go below zero — a year is then never called short. */
export function leavePartInWords(p: LeaveBalancePart, t: TFunction, lang: string, negativeOk = false, startMonth?: number | null): string {
  const year = leaveYearLabel(p.year, startMonth);
  const n = (x: number) => formatDecimal(Math.abs(x), lang);
  const pieces: string[] = [];
  if (p.posted > 0) pieces.push(t('leave.parts.posted', { n: n(p.posted) }));
  if (p.posted < 0) pieces.push(t('leave.parts.held', { n: n(p.posted) }));
  if (p.accrual > 0) pieces.push(t('leave.parts.accrual', { n: n(p.accrual) }));
  if (p.carryForward > 0) pieces.push(t('leave.parts.carryForward', { n: n(p.carryForward) }));
  // Review of 86b1d3c (A2): the days asked in this year, and how many are missing when the year is short.
  if (!negativeOk && p.requested > 0 && p.available < p.requested) pieces.unshift(t('leave.parts.shortBy', { n: n(p.requested - Math.max(p.available, 0)) }));
  const avail = p.available > 0 ? t('leave.parts.available', { year, n: n(p.available) }) : t('leave.parts.none', { year });
  const head = p.requested > 0 ? t('leave.parts.asked', { avail, n: n(p.requested) }) : avail;
  return pieces.length ? t('leave.parts.line', { head, pieces: pieces.join(', ') }) : head;
}

/** A figure that may be below zero, without a minus: "2 days short". */
export function leaveFigure(x: number, t: TFunction, lang: string): string {
  return x < 0 ? t('leave.short', { n: formatDecimal(-x, lang) }) : formatDecimal(x, lang);
}
