/**
 * Organization calendar on the phone (PHASE7_CONTRACT §1 / §11.1): org settings (week start, working days, distance
 * unit, currency, date format) and the employee's calendar (shifts, weekly offs, holidays for ±1 year) arrive with the
 * bootstrap (`BootstrapOrgSettings`, `BootstrapCalendar`) and are stored offline with it (session vault). Pure +
 * runtime-validated: a bootstrap cached by an older build, or a server before Phase 7, has no calendar → "unknown"
 * (null), never a crash.
 *
 * Wire weekdays are ISO numbers (1 = Monday … 7 = Sunday); the phone works with the codes MON … SUN (the beats wire
 * format), converted here only.
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';
import { zonedInstant } from './orgTime';

export const WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

// ── Wire shapes (§11.1; src/__tests__/contractDrift.test.ts compares every field with docs/openapi.json) ──
type Lang = 'en' | 'hi' | 'mr';
/** `bootstrap.orgSettings` (BootstrapOrgSettings). */
export type BootstrapOrgSettings = {
  timezone: string; languages: Lang[]; defaultLanguage: Lang; currency: string; dateFormat: string; timeFormat: string;
  distanceUnit: 'KM' | 'MI'; /** ISO 1–7 */ weekStart: number; /** ISO 1–7 */ workingDays: number[]; privacyText: Labels;
};
/** One shift of the calendar (Shift; only active shifts are sent). */
export type BootstrapShift = {
  id: string; calendarId: string; code: string; name: string; labels: Labels; /** HH:MM */ startTime: string;
  /** HH:MM; earlier than startTime = overnight */ endTime: string; graceMinutes: number; breakMinutes: number;
  isDefault: boolean; active: boolean; version: number;
};
/** WeeklyOff: ISO weekday, weeks of the month 1–5 (empty = every week), half-day off. */
export type BootstrapWeeklyOff = { weekday: number; weeks: number[]; halfDay: boolean };
export type BootstrapHoliday = { id: string; date: string; name: string; labels: Labels; /** master holiday_type */ typeCode: string; optional: boolean };
/** `bootstrap.calendar` (BootstrapCalendar, nullable). */
export type BootstrapCalendar = {
  id: string; code: string; name: string; labels: Labels; shifts: BootstrapShift[]; weeklyOffs: BootstrapWeeklyOff[]; holidays: BootstrapHoliday[];
};

/** ISO number 1–7 (wire) → code; a code (cached copies of older builds) is accepted too. */
const weekday = z.preprocess(
  (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 7 ? WEEKDAYS[v - 1] : typeof v === 'string' ? v.slice(0, 3).toUpperCase() : v),
  z.enum(WEEKDAYS),
);
const labels = z.object({ en: z.string().optional(), hi: z.string().optional(), mr: z.string().optional() }).partial();
const hhmm = z.string().regex(/^\d{2}:\d{2}/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const weekdays = z
  .array(z.unknown())
  .transform((a) => a.map((d) => weekday.safeParse(d)).filter((r) => r.success).map((r) => r.data as Weekday));

export const orgSettingsSchema = z.object({
  timezone: z.string().nullish().catch(null).transform((v) => v ?? null),
  weekStart: weekday.catch('MON'),
  workingDays: weekdays.catch(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']),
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
  startTime: hhmm,
  endTime: hhmm,
  graceMinutes: z.number().int().min(0).catch(0),
  breakMinutes: z.number().int().min(0).catch(0),
  isDefault: z.boolean().catch(false),
});
const weeklyOffSchema = z.object({
  weekday,
  /** Weeks of the month (1–5) for alternate-week patterns; empty = every week. */
  weeks: z.array(z.number().int().min(1).max(5)).nullish().transform((v) => v ?? []),
  halfDay: z.boolean().catch(false),
});
const holidaySchema = z.object({
  id: z.string().nullish().transform((v) => v ?? null),
  date: isoDate,
  name: z.string(),
  labels: labels.nullish(),
  typeCode: z.string().nullish().transform((v) => v ?? null),
  optional: z.boolean().catch(false),
});
export const orgCalendarSchema = z.object({
  id: z.string(),
  code: z.string().nullish().transform((v) => v ?? null),
  name: z.string(),
  labels: labels.nullish(),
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

/** How far from today a week named in a link may be. */
const WEEK_PARAM_MAX_DAYS = 366;
/** Route parameter "the week of this day" (YYYY-MM-DD); null = missing, not a real date, or absurdly far. */
export function weekParam(v: unknown, today: string): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const at = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== v) return null;
  return v >= addDays(today, -WEEK_PARAM_MAX_DAYS) && v <= addDays(today, WEEK_PARAM_MAX_DAYS) ? v : null;
}

export type DayInfo = {
  date: string; weekday: Weekday; holiday: Holiday | null;
  /** FULL / HALF weekly off of the calendar (or FULL on a non-working weekday of the org when there is no calendar). */
  weeklyOff: 'FULL' | 'HALF' | null;
  workingDay: boolean;
};

/**
 * What kind of day `date` is for the employee — the server's rule (CalendarDay, §11.1): with a calendar, a day is
 * working unless it is a FULL weekly off (every week or the listed weeks of the month) or a mandatory holiday (an
 * optional holiday is still a working day; a half-day off is a working day). Without a calendar the org settings'
 * working days decide. Unknown settings and calendar → every day counts as working (nothing is hidden).
 */
export function dayInfo(date: string, settings: OrgSettings | null, cal: OrgCalendar | null): DayInfo {
  const wd = weekdayOf(date);
  const holiday = cal?.holidays.find((h) => h.date === date) ?? null;
  const mandatory = !!cal?.holidays.some((h) => h.date === date && !h.optional);
  const wk = weekOfMonth(date);
  let weeklyOff: DayInfo['weeklyOff'] = null;
  if (cal) {
    const off = cal.weeklyOffs.find((o) => o.weekday === wd && (o.weeks.length === 0 || o.weeks.includes(wk)));
    weeklyOff = off ? (off.halfDay ? 'HALF' : 'FULL') : null;
  } else if (settings && !settings.workingDays.includes(wd)) {
    weeklyOff = 'FULL';
  }
  return { date, weekday: wd, holiday, weeklyOff, workingDay: weeklyOff !== 'FULL' && !mandatory };
}

/** When the shift of a day ends on the next morning ("HH:mm"); null = no shift, or one inside a day. The shift is the one
 * the server takes: the calendar's default, else the earliest. */
export function nightShiftEnd(cal: OrgCalendar | null): string | null {
  const shift = [...(cal?.shifts ?? [])].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.startTime.localeCompare(b.startTime))[0];
  const end = shift?.endTime.slice(0, 5);
  return shift && end && end <= shift.startTime.slice(0, 5) ? end : null;
}
/**
 * P11-M128: the shift that began on the day before `today` and goes over midnight: its day and its end. Null = none, or
 * that day was a day off.
 */
export function shiftFromYesterday(settings: OrgSettings | null, cal: OrgCalendar | null, today: string, timeZone: string): { date: string; until: number } | null {
  const end = nightShiftEnd(cal);
  const date = addDays(today, -1);
  if (!end || !dayInfo(date, settings, cal).workingDay) return null;
  return { date, until: Date.parse(zonedInstant(today, end, timeZone)) };
}

/** Holidays from `from` (inclusive), at most `limit`. */
export function upcomingHolidays(cal: OrgCalendar | null, from: string, limit = 5): Holiday[] {
  return (cal?.holidays ?? []).filter((h) => h.date >= from).slice(0, limit);
}

export function localizedName(item: { name: string; labels?: Labels | null }, lang: string): string {
  const l = item.labels as Record<string, string | undefined> | null | undefined;
  return l?.[lang] || l?.en || item.name;
}
