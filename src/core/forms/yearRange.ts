/**
 * Phase 11 (§13.B0 of the contract): the calendar years a person may enter. The server refuses a date, date-time or month
 * whose year is outside its range (configuration, default 1900 to 2199) — "0027" from a year still being typed. The phone
 * checks the same before anything is queued, so such a value never leaves the phone to be refused later.
 *  - The range: the server's when one of its refusals named it ("Expected a year from 1900 to 2199"), else the default.
 *  - Only new or changed values: a stored value outside the range stays readable and never blocks a change of another
 *    field (the server takes it back unchanged too).
 */
import type { FormError, FormField, FormValues } from './types';

export type YearRange = { readonly minYear: number; readonly maxYear: number };
export const DEFAULT_YEAR_RANGE: YearRange = Object.freeze({ minYear: 1900, maxYear: 2199 });

let current: YearRange = DEFAULT_YEAR_RANGE;
let until: number | null = null;
/**
 * Second review of 7eb7d14..db2af86 (5): a range learned from a refusal lasts this long; then the default applies again
 * until the server names a range anew. So a range the organization widened is never held back by an old refusal.
 */
export const LEARNED_YEAR_RANGE_MS = 24 * 3_600_000;
/** The range the phone checks against (the server's last named one while it lasts, else the default). */
export function yearRange(now = Date.now()): YearRange {
  if (until !== null && now >= until) {
    current = DEFAULT_YEAR_RANGE;
    until = null;
  }
  return current;
}
/** `expiresAt`: when the range stops counting (null: until replaced). */
export function setYearRange(r: YearRange | null, expiresAt: number | null = null): void {
  const ok = !!r && Number.isInteger(r.minYear) && Number.isInteger(r.maxYear) && r.minYear <= r.maxYear;
  current = ok ? Object.freeze({ minYear: r!.minYear, maxYear: r!.maxYear }) : DEFAULT_YEAR_RANGE;
  until = ok ? expiresAt : null;
}
/** What is stored on the phone: the range and when it was learned. */
export type LearnedYearRange = YearRange & { learnedAt: number };
/** A stored range, while it still counts (a range stored without its time by an earlier build no longer does). */
export function restoreYearRange(stored: Partial<LearnedYearRange> | null | undefined, now = Date.now()): void {
  const at = stored?.learnedAt;
  if (stored && typeof at === 'number' && Number.isFinite(at) && at <= now && now - at < LEARNED_YEAR_RANGE_MS) {
    setYearRange(stored as YearRange, at + LEARNED_YEAR_RANGE_MS);
  } else setYearRange(null);
}

const RANGE_TEXT = /year from (\d{1,5}) to (\d{1,5})/i;
/** The range named in a server refusal's details (`[{ path, message }]`, an import row's message …), else null. */
export function yearRangeIn(details: unknown): YearRange | null {
  const seen = new Set<unknown>();
  const walk = (v: unknown): YearRange | null => {
    if (typeof v === 'string') {
      const m = RANGE_TEXT.exec(v);
      return m ? { minYear: Number(m[1]), maxYear: Number(m[2]) } : null;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return null;
    seen.add(v);
    for (const x of Array.isArray(v) ? v : Object.values(v)) {
      const r = walk(x);
      if (r) return r;
    }
    return null;
  };
  const r = walk(details);
  return r && r.minYear <= r.maxYear ? r : null;
}

/** The year of a YYYY-MM-DD / YYYY-MM / ISO date-time value; null when it does not start with a 4-digit year. */
export function yearOf(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-/.exec(value);
  return m ? Number(m[1]) : null;
}
/** A date value outside the range (a value that is not a date at all is left to the other checks). */
export function outsideYears(value: unknown, range: YearRange = current): boolean {
  const y = yearOf(value);
  return y !== null && (y < range.minYear || y > range.maxYear);
}
/**
 * Field error of the phone's own check: the engine's MIN / MAX (as the server words it) with `kind: 'year'` and the
 * range (forms.error.MIN_year / MAX_year: "Use a year from 1900 to 2199").
 */
export function yearError(path: string, value: unknown, range: YearRange = current): FormError {
  const low = (yearOf(value) ?? range.minYear) < range.minYear;
  return { path, code: low ? 'MIN' : 'MAX', params: { kind: 'year', limit: low ? range.minYear : range.maxYear, from: range.minYear, to: range.maxYear } };
}

const DATE_TYPES = new Set(['date', 'datetime']);
/**
 * Date / date-time answers outside the range — only where the answer is new or changed against `previous` (repeat rows by
 * their `id` when they carry one, else by place), with the engine's paths (`key`, `rows.0.key`).
 */
export function yearRangeErrors(fields: readonly FormField[], values: FormValues, previous: FormValues = {}, range: YearRange = current, prefix = ''): FormError[] {
  const out: FormError[] = [];
  for (const f of fields) {
    const v = values[f.key];
    const path = `${prefix}${f.key}`;
    if (DATE_TYPES.has(f.type) && v !== previous[f.key] && outsideYears(v, range)) out.push(yearError(path, v, range));
    else if (f.type === 'repeat' && Array.isArray(v)) {
      const before = Array.isArray(previous[f.key]) ? (previous[f.key] as unknown[]) : [];
      v.forEach((row, i) => {
        if (!row || typeof row !== 'object') return;
        const id = (row as Record<string, unknown>).id;
        const old = (id !== undefined ? before.find((b) => !!b && typeof b === 'object' && (b as Record<string, unknown>).id === id) : before[i]) ?? {};
        out.push(...yearRangeErrors(f.fields ?? [], row as FormValues, (old && typeof old === 'object' ? old : {}) as FormValues, range, `${path}.${i}.`));
      });
    }
  }
  return out;
}
