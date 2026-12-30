/**
 * My week in figures (PHASE8_CONTRACT §11.6, review L13): `GET /mobile/plans/week-summary?date=` (gate `mobile.plans`)
 * → `WeekSummary` restricted to my own row. The phone shows the server's figures as sent: a null stays null ("—"),
 * nothing is computed on the phone. ONLINE only (nothing kept). Pure (unit-tested).
 */
import { z } from 'zod';

const num = z.number().finite().nullish().catch(null).transform((v) => v ?? null);
const isoDate = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 10) : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/));

// ── Wire shapes = docs/openapi.json `WeekSummary` (contractDrift.test.ts) ──
/** `WeekSummary.totals` (WeekFigures). */
export type WeekFiguresWire = {
  employees: number; planned: number; /** planned up to today (adherence is measured against it); not shown */ plannedToDate: number; completed: number; missed: number; pending: number; carriedForward: number; rescheduled: number; reassigned: number;
  unplanned: number; sales: number | null; collection: number | null; coveragePct: number | null; productivePct: number | null; adherencePct: number | null;
  target: number | null; achievementPct: number | null; gap: number | null;
};
/** `WeekSummary.employees[]`. */
export type WeekEmployeeWire = WeekFiguresWire & { userId: string; userName: string; nodeId: string | null; nodeName: string | null };
/** `WeekSummary` (the phone's answer holds my row only). */
export type WeekSummaryWire = {
  periodId: string; periodStart: string; periodEnd: string; periodLabel: string; frozen: boolean; closure: Record<string, unknown> | null;
  totals: WeekFiguresWire; nodes: (WeekFiguresWire & { nodeId: string; nodeName: string })[]; employees: WeekEmployeeWire[]; total: number; page: number; pageSize: number;
};

/** `WeekFigures` fields the phone shows. */
export const WEEK_FIGURE_KEYS = ['planned', 'completed', 'missed', 'pending', 'carriedForward', 'adherencePct', 'coveragePct', 'achievementPct'] as const;
export type WeekFigureKey = (typeof WEEK_FIGURE_KEYS)[number];
const figuresSchema = z.object(Object.fromEntries(WEEK_FIGURE_KEYS.map((k) => [k, num])) as Record<WeekFigureKey, typeof num>);
export type WeekFigures = Record<WeekFigureKey, number | null>;

const summarySchema = z.object({
  periodStart: isoDate,
  periodEnd: isoDate,
  periodLabel: z.string().catch(''),
  frozen: z.boolean().catch(false),
  totals: figuresSchema.nullish().catch(null),
  employees: z.array(z.unknown()).catch([]),
});
export type MyWeekSummary = { periodStart: string; periodEnd: string; periodLabel: string; frozen: boolean; figures: WeekFigures };

/** My row: `employees[0]` (the phone's answer holds my row only), else `totals`; null when unreadable / no row. */
export function parseWeekSummary(v: unknown): MyWeekSummary | null {
  const r = summarySchema.safeParse(v);
  if (!r.success) return null;
  const mine = r.data.employees.length ? figuresSchema.safeParse(r.data.employees[0]) : null;
  const figures = (mine?.success ? mine.data : r.data.totals) as WeekFigures | null;
  if (!figures) return null;
  return { periodStart: r.data.periodStart, periodEnd: r.data.periodEnd, periodLabel: r.data.periodLabel, frozen: r.data.frozen, figures };
}
