/**
 * Organization calendar on the phone (PHASE7_CONTRACT §1): org settings (week start, working days, distance unit,
 * currency, date format) and the employee's calendar (shifts, weekly offs, holidays for ±1 year) arrive with the
 * bootstrap and are stored offline with it (session vault). Pure + runtime-validated: a bootstrap cached by an older
 * build, or a server before Phase 7, has no calendar → "unknown" (null), never a crash.
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';

export const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const weekday = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 3).toUpperCase() : v), z.enum(WEEKDAYS));
const labels = z.object({ en: z.string().optional(), hi: z.string().optional(), mr: z.string().optional() }).partial();
const hhmm = z.string().regex(/^\d{2}:\d{2}/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const orgSettingsSchema = z.object({
  weekStart: weekday.catch('MON'),
  workingDays: z.array(weekday).catch(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']),
  distanceUnit: z.enum(['KM', 'MI']).catch('KM'),
  currency: z.string().nullish().catch(null),
  dateFormat: z.string().nullish().catch(null),
  timeFormat: z.string().nullish().catch(null),
});
export type OrgSettings = z.infer<typeof orgSettingsSchema>;

const shiftSchema = z.object({
  code: z.string().nullish(),
  name: z.string(),
  labels: labels.nullish(),
  start: hhmm,
  end: hhmm,
  graceMinutes: z.number().int().min(0).catch(0),
  breakMinutes: z.number().int().min(0).catch(0),
});
const weeklyOffSchema = z.object({
  day: weekday,
  /** Weeks of the month (1–5) for alternate-week patterns; null / missing = every week. */
  weeks: z.array(z.number().int().min(1).max(5)).nullish(),
});
const holidaySchema = z.object({
  date: isoDate,
  name: z.string(),
  labels: labels.nullish(),
  type: z.string().nullish(),
  optional: z.boolean().catch(false),
});
export const orgCalendarSchema = z.object({
  id: z.string(),
  name: z.string(),
  shifts: z.array(shiftSchema).catch([]),
  weeklyOffs: z.array(weeklyOffSchema).catch([]),
  holidays: z.array(holidaySchema).catch([]),
});
export type OrgCalendar = z.infer<typeof orgCalendarSchema>;
export type CalendarShift = OrgCalendar['shifts'][number];
export type Holiday = OrgCalendar['holidays'][number];
export type WeeklyOff = OrgCalendar['weeklyOffs'][number];

export function parseOrgSettings(v: unknown): OrgSettings | null {
  const r = orgSettingsSchema.safeParse(v);
  return v && typeof v === 'object' && r.success ? r.data : null;
}
export function parseCalendar(v: unknown): OrgCalendar | null {
  if (!v || typeof v !== 'object') return null;
  const r = orgCalendarSchema.safeParse(v);
  if (!r.success) return null;
  return { ...r.data, holidays: [...r.data.holidays].sort((a, b) => a.date.localeCompare(b.date)) };
}

/** Weekday of a YYYY-MM-DD day (calendar date, no time zone involved). */
export function weekdayOf(date: string): Weekday {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return WEEKDAYS[(d + 6) % 7]!;
}
/** Week of the month (1–5) of a YYYY-MM-DD day: days 1–7 → 1, 8–14 → 2 … */
export function weekOfMonth(date: string): number {
  return Math.ceil(Number(date.slice(8, 10)) / 7);
}
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** The 7 days of the organization's week (week start from the org settings) that contains `date`. */
export function weekOf(date: string, weekStart: Weekday = 'MON'): string[] {
  const back = (WEEKDAYS.indexOf(weekdayOf(date)) - WEEKDAYS.indexOf(weekStart) + 7) % 7;
  const first = addDays(date, -back);
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

export type DayInfo = { date: string; weekday: Weekday; holiday: Holiday | null; weeklyOff: boolean; workingDay: boolean };

/**
 * What kind of day `date` is for the employee: a holiday of their calendar (mandatory holidays make it a day off;
 * optional ones do not), a weekly off (every week or the listed weeks of the month), or a working day of the org.
 * Unknown settings / calendar → every day counts as working (nothing is hidden).
 */
export function dayInfo(date: string, settings: OrgSettings | null, cal: OrgCalendar | null): DayInfo {
  const wd = weekdayOf(date);
  const holiday = cal?.holidays.find((h) => h.date === date) ?? null;
  const wk = weekOfMonth(date);
  const weeklyOff = !!cal?.weeklyOffs.some((o) => o.day === wd && (!o.weeks || o.weeks.length === 0 || o.weeks.includes(wk)));
  const orgWorking = settings ? settings.workingDays.includes(wd) : true;
  const workingDay = orgWorking && !weeklyOff && !(holiday && !holiday.optional);
  return { date, weekday: wd, holiday, weeklyOff: weeklyOff || !orgWorking, workingDay };
}

/** Holidays from `from` (inclusive), at most `limit`. */
export function upcomingHolidays(cal: OrgCalendar | null, from: string, limit = 5): Holiday[] {
  return (cal?.holidays ?? []).filter((h) => h.date >= from).slice(0, limit);
}

export function localizedName(item: { name: string; labels?: Labels | null }, lang: string): string {
  const l = item.labels as Record<string, string | undefined> | null | undefined;
  return l?.[lang] || l?.en || item.name;
}
