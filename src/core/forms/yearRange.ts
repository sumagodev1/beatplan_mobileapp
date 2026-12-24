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
/** The range the phone checks against (the server's last named one, else the default). */
export const yearRange = (): YearRange => current;
export function setYearRange(r: YearRange | null): void {
  current = r && Number.isInteger(r.minYear) && Number.isInteger(r.maxYear) && r.minYear <= r.maxYear ? Object.freeze({ ...r }) : DEFAULT_YEAR_RANGE;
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
