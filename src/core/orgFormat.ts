/**
 * The organization's localisation (PHASE7 UI review M12 / L12): date format, 12 / 24-hour clock and distance unit from
 * `bootstrap.orgSettings` (Organization › Localisation). ONE formatter for every date / time on the phone; i18n/index.ts
 * holds the current format and exposes formatDate / formatDay / formatTime / formatDateTime / formatClock.
 *
 * Wire values (beatplan_back/src/contracts/org-setup.ts DATE_FORMATS / TIME_FORMATS): dateFormat 'DD/MM/YYYY' |
 * 'MM/DD/YYYY' | 'YYYY-MM-DD' | 'DD-MM-YYYY' | 'DD MMM YYYY'; timeFormat 'HH:mm' (24 h) | 'hh:mm A' (12 h). Anything
 * else (older server, cached bootstrap, a format added later) falls back to the server defaults (org-defaults.ts).
 * Month names come from Intl in the user's language; digits are Latin in every language (i18n LOCALE_TAG) and AM / PM
 * words come from DAY_PERIODS for hi / mr (PHASE10 N.2). Pure: unit-tested.
 */
import { latinDigits } from './digits';

export const DEFAULT_DATE_FORMAT = 'DD/MM/YYYY';
export const DEFAULT_TIME_FORMAT = 'HH:mm';

export type DistanceUnit = 'KM' | 'MI';
/**
 * `weekStart`: ISO weekday the organization's week starts on (1 = Monday … 7 = Sunday); calendars start there.
 * `timeZone` (Phase 11): the organization's clock — every instant (a time, the date of an instant) is shown on it, never
 * on the device's; null / missing → the device's (older callers, tests of the pure formatter).
 */
export type OrgFormat = { dateFormat: string; hour12: boolean; distanceUnit: DistanceUnit; weekStart: number; timeZone?: string | null };
export const DEFAULT_ORG_FORMAT: OrgFormat = { dateFormat: DEFAULT_DATE_FORMAT, hour12: false, distanceUnit: 'KM', weekStart: 1, timeZone: null };
const ISO_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
function weekStartOf(v: unknown): number {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 7) return v;
  if (typeof v === 'string' && ISO_DAYS.includes(v.toUpperCase())) return ISO_DAYS.indexOf(v.toUpperCase()) + 1;
  return DEFAULT_ORG_FORMAT.weekStart;
}

const TOKEN = /YYYY|MMM|MM|DD/g;
/** Only day / month / year tokens and separators; each part exactly once. */
function validDateFormat(f: string): boolean {
  if (!/^(?:YYYY|MMM|MM|DD|[ /.,-])+$/.test(f)) return false;
  const tokens = f.match(TOKEN) ?? [];
  const has = (t: string) => tokens.filter((x) => x === t).length === 1;
  return has('YYYY') && has('DD') && tokens.filter((x) => x === 'MM' || x === 'MMM').length === 1;
}

/** `orgSettings` (or its parsed form) → the format to display with; missing / unknown values → defaults. */
export function orgFormatOf(
  s: { dateFormat?: string | null; timeFormat?: string | null; distanceUnit?: string | null; weekStart?: number | string | null } | null | undefined,
  timeZone: string | null = null,
): OrgFormat {
  const df = typeof s?.dateFormat === 'string' && validDateFormat(s.dateFormat.trim()) ? s.dateFormat.trim() : DEFAULT_DATE_FORMAT;
  const tf = typeof s?.timeFormat === 'string' ? s.timeFormat : DEFAULT_TIME_FORMAT;
  // 12-hour when the pattern uses h / A / a and no 24-hour H.
  const hour12 = /[hAa]/.test(tf) && !/H/.test(tf);
  return { dateFormat: df, hour12, distanceUnit: s?.distanceUnit === 'MI' ? 'MI' : 'KM', weekStart: weekStartOf(s?.weekStart), timeZone };
}

type DateIn = Date | string | number;
/** 'YYYY-MM-DD' is a calendar date (formatted in UTC, never shifted by the device zone); anything else an instant. */
function toDate(v: DateIn): { date: Date; utc: boolean } | null {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number) as [number, number, number];
    return { date: new Date(Date.UTC(y, m - 1, d)), utc: true };
  }
  const date = v instanceof Date ? v : new Date(v);
  return Number.isNaN(date.getTime()) ? null : { date, utc: false };
}

type Parts = { year: string; month: string; day: string; weekday: string; hour: string; minute: string; dayPeriod: string };

/**
 * formatToParts → named parts. Hermes on iOS (simulator run 2026-12-17) labels the hi-IN year as a second `month`
 * ("month:दिस | literal:॰ | literal:' ' | month:2026"), which made every Hindi day read "गुरु, 17 2026". So: the first
 * part of a type wins, a later all-digit "month" is the year, and an abbreviation mark right after the month ("." /
 * "॰") stays with it.
 */
export function collectParts(list: readonly { type: string; value: string }[]): Parts {
  const out: Parts = { year: '', month: '', day: '', weekday: '', hour: '', minute: '', dayPeriod: '' };
  list.forEach((p, i) => {
    if (!(p.type in out)) return;
    const key = p.type as keyof Parts;
    if (key === 'month' && out.month && /^[\d\u0966-\u096F]{4}$/.test(p.value.trim())) {
      if (!out.year) out.year = p.value.trim();
      return;
    }
    if (out[key] || !p.value) return;
    let value = p.value;
    const next = list[i + 1];
    if (key === 'month' && next?.type === 'literal' && /^[.\u0970]$/.test(next.value)) value += next.value;
    out[key] = value;
  });
  return out;
}

/** The zone to read an instant on: UTC for a calendar date, else the organization's (when known). */
const zoneFor = (utc: boolean, f: Pick<OrgFormat, 'timeZone'>) => (utc ? 'UTC' : f.timeZone || undefined);

function parts(date: Date, tag: string, opts: Intl.DateTimeFormatOptions, utc: boolean, zone?: string): Parts {
  let out: Parts = { year: '', month: '', day: '', weekday: '', hour: '', minute: '', dayPeriod: '' };
  try {
    out = collectParts(new Intl.DateTimeFormat(tag, { ...opts, ...(zone ? { timeZone: zone } : utc ? { timeZone: 'UTC' } : {}) }).formatToParts(date).map((p) => ({ ...p, value: latinDigits(p.value) })));
  } catch {
    const pad = (n: number) => String(n).padStart(2, '0');
    const g = utc
      ? { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate(), h: date.getUTCHours(), min: date.getUTCMinutes() }
      : { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(), h: date.getHours(), min: date.getMinutes() };
    Object.assign(out, { year: String(g.y), month: pad(g.m), day: pad(g.d), hour: pad(g.h), minute: pad(g.min) });
  }
  return out;
}

/** Day / month / year order of the format ('MM/DD/YYYY' → M D Y). */
function order(f: OrgFormat): ('D' | 'M' | 'Y')[] {
  return (f.dateFormat.match(TOKEN) ?? []).map((t) => (t === 'YYYY' ? 'Y' : t === 'DD' ? 'D' : 'M'));
}

/** Exactly the organization's pattern: "16/12/2026", "12/16/2026", "2026-12-16", "16 Dec 2026". */
export function formatDate(v: DateIn | null | undefined, tag: string, f: OrgFormat): string {
  const x = v === null || v === undefined || v === '' ? null : toDate(v);
  if (!x) return '';
  const p = parts(x.date, tag, { day: '2-digit', month: f.dateFormat.includes('MMM') ? 'short' : '2-digit', year: 'numeric' }, x.utc, zoneFor(x.utc, f));
  return f.dateFormat.replace(TOKEN, (t) => (t === 'YYYY' ? p.year : t === 'DD' ? p.day : p.month));
}

/**
 * Weekday + day + month name in the organization's order (hero labels, list days): "Wed, 16 Dec" / "Wed, Dec 16";
 * `withYear` adds the year (form date fields): "Wed, 16 Dec 2026" / "Wed, Dec 16, 2026" / "Wed, 2026 Dec 16".
 */
export function formatDay(v: DateIn | null | undefined, tag: string, f: OrgFormat, withYear = false): string {
  const x = v === null || v === undefined || v === '' ? null : toDate(v);
  if (!x) return '';
  const p = parts(x.date, tag, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }, x.utc, zoneFor(x.utc, f));
  const seq = order(f).filter((k) => withYear || k !== 'Y');
  const text = seq.map((k) => (k === 'D' ? p.day : k === 'M' ? p.month : p.year));
  // Month-first then year reads "Dec 16, 2026".
  const joined = seq.join('') === 'MDY' ? `${text[0]} ${text[1]}, ${text[2]}` : text.join(' ');
  return p.weekday ? `${p.weekday}, ${joined}` : joined;
}

/** Clock time of an instant in the organization's 12 / 24-hour setting: "14:05" / "02:05 PM". */
export function formatTime(v: DateIn | null | undefined, tag: string, f: OrgFormat): string {
  const x = v === null || v === undefined || v === '' ? null : toDate(v);
  if (!x) return '';
  return clock(x.date, tag, f, x.utc);
}

/**
 * PHASE10 N.2: AM / PM words per language. Intl prints Hindi "am / pm" abbreviated to a single letter ("अ") on Hermes;
 * the phone names the period itself (before / after noon) so it is always readable.
 */
export const DAY_PERIODS: Record<string, readonly [string, string]> = { hi: ['पूर्वाह्न', 'अपराह्न'], mr: ['म.पू.', 'म.नं.'] };

function clock(date: Date, tag: string, f: OrgFormat, utc: boolean): string {
  const zone = zoneFor(utc, f);
  const p = parts(date, tag, { hour: '2-digit', minute: '2-digit', hour12: f.hour12 }, utc, zone);
  if (!p.hour) return '';
  // Some engines print midnight as "24" with hour12:false.
  const hour = !f.hour12 && /^(24|२४)$/.test(p.hour) ? p.hour.replace(/24|२४/, (m) => (m === '24' ? '00' : '००')) : p.hour;
  if (!f.hour12) return `${hour}:${p.minute}`;
  const own = DAY_PERIODS[tag.slice(0, 2)];
  const h24 = zone ? Number(parts(date, 'en-GB', { hour: '2-digit', hourCycle: 'h23' }, utc, zone).hour) % 24 : date.getHours();
  const period = own ? own[h24 < 12 ? 0 : 1] : p.dayPeriod;
  return period ? `${hour}:${p.minute} ${period}` : `${hour}:${p.minute}`;
}

/** A wall-clock 'HH:MM' value (shift start / end, form time fields) in the 12 / 24-hour setting; else as given. */
export function formatClock(hhmm: string | null | undefined, tag: string, f: OrgFormat): string {
  if (!hhmm) return '';
  const r = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!r) return hhmm;
  const [h, m] = [Number(r[1]), Number(r[2])];
  if (h > 23 || m > 59) return hhmm;
  return clock(new Date(Date.UTC(2000, 0, 1, h, m)), tag, f, true) || hhmm;
}

/** Date and time: "16/12/2026, 14:05". */
export function formatDateTime(v: DateIn | null | undefined, tag: string, f: OrgFormat): string {
  const d = formatDate(v, tag, f);
  return d ? `${d}, ${formatTime(v, tag, f)}` : '';
}

/** Distance as { unit key, number }: metres / km, or feet / miles when the organization uses miles. */
export function distanceParts(m: number, f: Pick<OrgFormat, 'distanceUnit'>): { unit: 'm' | 'km' | 'ft' | 'mi'; value: number; decimals: 0 | 1 } {
  if (f.distanceUnit === 'MI') {
    const mi = m / 1609.344;
    return mi < 0.1 ? { unit: 'ft', value: Math.round(m * 3.281), decimals: 0 } : { unit: 'mi', value: mi, decimals: 1 };
  }
  return m < 1000 ? { unit: 'm', value: Math.round(m), decimals: 0 } : { unit: 'km', value: m / 1000, decimals: 1 };
}
