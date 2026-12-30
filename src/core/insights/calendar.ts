/**
 * PHASE11 §7.1 / §10 / P3: the calendar on the phone. One month of counts per day and layer from `GET /mobile/calendar`
 * (B9), the items behind a person's cell, the organization's holidays and weekly offs. The phone calculates nothing:
 * every count is the server's (a KPI of that day, §7.1), shown as sent; a count the server does not know (null with a
 * reason) is never shown as 0. Read leniently: an unknown layer, item or reason is left out, not the whole answer.
 */
import { z } from 'zod';
import { addDays } from '../calendar';
import { isDec } from './decimal';

export const CALENDAR_LAYERS = ['planned_visits', 'completed_visits', 'pending_visits', 'tasks', 'leave', 'attendance'] as const;
export type CalendarLayer = (typeof CALENDAR_LAYERS)[number];
/** §7.1: at most 42 days in one answer. */
export const CALENDAR_MAX_DAYS = 42;
export const CALENDAR_ITEM_KINDS = ['VISIT', 'PLAN_ITEM', 'TASK', 'LEAVE', 'ATTENDANCE'] as const;
export type CalendarItemKind = (typeof CALENDAR_ITEM_KINDS)[number];
const NO_COUNT = ['NO_BASE', 'BUILDING', 'RETENTION'] as const;
export type NoCountReason = (typeof NO_COUNT)[number];

const dec = z.string().refine(isDec);
const layer = z.enum(CALENDAR_LAYERS);
const lenientList = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => {
    const p = item.safeParse(x);
    return p.success ? [p.data as z.infer<T>] : [];
  }));

export const calendarItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().catch(''),
  time: z.string().nullable().catch(null).default(null),
  state: z.string().catch(''),
  stateLabel: z.string().optional().catch(undefined),
  link: z.object({ kind: z.enum(CALENDAR_ITEM_KINDS), id: z.string().min(1), date: z.string() }),
});
export type CalendarItem = z.infer<typeof calendarItemSchema>;

const countParts = {
  /** null = not known (with `reason`): shown as "—", never as 0 */
  count: dec.nullable().catch(null),
  reason: z.enum(NO_COUNT).optional().catch(undefined),
  movedOn: dec.optional().catch(undefined),
  missed: dec.optional().catch(undefined),
};
export const calendarCellSchema = z.object({
  layer,
  ...countParts,
  items: lenientList(calendarItemSchema).optional(),
  more: z.number().int().optional().catch(undefined),
});
export type CalendarCell = z.infer<typeof calendarCellSchema>;

export const calendarDayOffSchema = z.object({
  kind: z.enum(['WEEKLY_OFF', 'HOLIDAY']),
  name: z.string().nullable().catch(null),
  half: z.boolean().catch(false),
  optional: z.boolean().catch(false),
});
export type CalendarDayOff = z.infer<typeof calendarDayOffSchema>;

export const calendarAnswerSchema = z.object({
  subject: z.object({ kind: z.enum(['ME', 'USER', 'NODE']), id: z.string(), code: z.string().nullable().catch(null), name: z.string().catch('') }),
  from: z.string(),
  to: z.string(),
  today: z.string(),
  weekStart: z.number().int().min(1).max(7).catch(1),
  calendarBasis: z.enum(['PERSON', 'ORG_DEFAULT']).catch('PERSON'),
  mixed: z.boolean().catch(false),
  layers: lenientList(layer),
  omitted: lenientList(z.object({ layer, reason: z.enum(['PERMISSION', 'MODULE', 'SCOPE']) })),
  asOf: z.string().catch(''),
  hiddenPeople: z.literal(true).optional().catch(undefined),
  days: z.array(z.object({ date: z.string(), off: lenientList(calendarDayOffSchema), cells: lenientList(calendarCellSchema) })),
});
export type CalendarAnswer = z.infer<typeof calendarAnswerSchema>;
export function parseCalendar(raw: unknown): CalendarAnswer | null {
  const r = calendarAnswerSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** Query of `GET /mobile/calendar`: own (`mine=1`) or one person of the caller's scope. */
export type CalendarQuery = { from: string; to: string; userId?: string; mine?: '1'; layers?: string };
/** The month of `day` (YYYY-MM-DD) as the calendar asks for it: first to last day (≤ 31 ≤ 42 days). */
export function monthOf(day: string): { month: string; from: string; to: string } {
  const month = day.slice(0, 7);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month, from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
export function calendarQuery(month: string, userId: string | null): CalendarQuery {
  const { from, to } = monthOf(`${month}-01`);
  return userId ? { from, to, userId } : { from, to, mine: '1' };
}

/** ISO weekday 1 = Monday … 7 = Sunday. */
export function isoWeekday(day: string): number {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}
/**
 * The month as weeks of 7 (null = a day of another month), each week starting on the organization's first day of the
 * week (`weekStart` of the answer). Pure layout: it adds no day the server did not answer for.
 */
export function monthGrid(month: string, weekStart: number): (string | null)[][] {
  const { from, to } = monthOf(`${month}-01`);
  const lead = (isoWeekday(from) - weekStart + 7) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = from; d <= to; d = addDays(d, 1)) cells.push(d);
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
/** The 7 weekday numbers in the order of the organization's week. */
export function weekdayOrder(weekStart: number): number[] {
  return Array.from({ length: 7 }, (_, i) => ((weekStart - 1 + i) % 7) + 1);
}

/** A count shown as the server sent it; null stays null (the screen shows "—" and the reason). */
export function cellOf(answer: CalendarAnswer | null, day: string, l: CalendarLayer): CalendarCell | null {
  return answer?.days.find((d) => d.date === day)?.cells.find((c) => c.layer === l) ?? null;
}
/** A cell that holds something to mark on the month (a known count above 0). */
export function marks(cell: CalendarCell | null): boolean {
  return !!cell && cell.count !== null && Number(cell.count) > 0;
}
/** Words for how holidays and weekly offs were chosen (§7.1, P11-B9-2): never shown as a fact for everybody. */
export function basisKey(a: Pick<CalendarAnswer, 'calendarBasis' | 'subject'>): string {
  if (a.calendarBasis === 'ORG_DEFAULT') return 'workCalendar.basis.org';
  return a.subject.kind === 'USER' ? 'workCalendar.basis.person' : 'workCalendar.basis.mine';
}

/**
 * Where an item opens (the calendar changes nothing, §7.1). Own items open the phone's own screens; another person's
 * open that person's day (manager mirror) or the task the manager sees.
 */
export type CalendarTarget =
  | { pathname: '/(app)/visit/[id]'; params: { id: string } }
  | { pathname: '/(app)/tasks/[id]'; params: { id: string } }
  | { pathname: '/(app)/team/task/[id]'; params: { id: string } }
  | { pathname: '/(app)/attendance/day'; params: { date: string } }
  | { pathname: '/(app)/plans'; params: { week: string } }
  | { pathname: '/(app)/leave'; params: Record<string, never> }
  | { pathname: '/(app)/team/member/[userId]'; params: { userId: string; name: string; date: string } };
export function targetOf(item: CalendarItem, person: { id: string; name: string } | null): CalendarTarget {
  const { kind, id, date } = item.link;
  if (person) {
    if (kind === 'TASK') return { pathname: '/(app)/team/task/[id]', params: { id } };
    return { pathname: '/(app)/team/member/[userId]', params: { userId: person.id, name: person.name, date } };
  }
  switch (kind) {
    case 'VISIT':
      return { pathname: '/(app)/visit/[id]', params: { id } };
    case 'TASK':
      return { pathname: '/(app)/tasks/[id]', params: { id } };
    case 'ATTENDANCE':
      return { pathname: '/(app)/attendance/day', params: { date } };
    case 'LEAVE':
      return { pathname: '/(app)/leave', params: {} };
    case 'PLAN_ITEM':
      // the week of that day (day-plan without an id would start a new plan)
      return { pathname: '/(app)/plans', params: { week: date } };
  }
}

/** §8.2b options of a person for the calendar or the map (`for=CALENDAR|MAP`, no key). */
export type PlaceOptionsQuery = { for: 'CALENDAR' | 'MAP'; kind: 'EMPLOYEE'; q?: string; page: number; pageSize: number };
export function personOptionsQuery(surface: 'CALENDAR' | 'MAP', q?: string | null): PlaceOptionsQuery {
  return { for: surface, kind: 'EMPLOYEE', ...(q ? { q } : {}), page: 1, pageSize: 50 };
}
