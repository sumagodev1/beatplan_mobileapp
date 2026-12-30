/**
 * PHASE11 §8.2a (v2.1–v2.5): KPI answers as the server sends them. Figures stay strings (`Dec`); the phone calculates
 * nothing (§10). Unknown units / reasons are read leniently (a tile shows "—" rather than failing the whole card).
 * Not known is never 0 (§2.8a, v2.5): a value that is null, missing or unreadable stays null and the tile shows "—".
 */
import { z } from 'zod';
import { isDec } from './decimal';

const dec = z.string().refine(isDec);
const decOrNull = dec.nullable().catch(null);
export const KPI_UNITS = ['CURRENCY', 'COUNT', 'PERCENT', 'DURATION', 'DISTANCE'] as const;
export type KpiUnit = (typeof KPI_UNITS)[number];
/**
 * v2.5 §2.8b (P11-C54, C55): SCOPE — a GPS figure where only people the caller can't see had a value; PARTIAL — the
 * achievement or gap of a node target on a GPS measure with people left out (actual and target still sent).
 */
export const KPI_REASONS = ['NO_BASE', 'RETENTION', 'BUILDING', 'SCOPE', 'PARTIAL'] as const;
export type KpiReason = (typeof KPI_REASONS)[number];
const hidden = z.literal(true).optional().catch(undefined);
const trendPoint = z.object({ from: z.string(), to: z.string(), value: decOrNull, reason: z.enum(KPI_REASONS).optional().catch(undefined), hiddenPeople: hidden });

export const kpiValueSchema = z.object({
  code: z.string().min(1),
  label: z.string().catch(''),
  unit: z.enum(KPI_UNITS),
  direction: z.enum(['UP', 'DOWN', 'NONE']).catch('NONE'),
  value: decOrNull.default(null),
  reason: z.enum(KPI_REASONS).optional().catch(undefined),
  missingComponents: z.array(z.object({ code: z.string(), label: z.string().catch(''), reason: z.enum(['BUILDING', 'RETENTION']).catch('BUILDING') })).optional().catch(undefined),
  numerator: dec.optional().catch(undefined),
  denominator: dec.optional().catch(undefined),
  level: z.enum(['GOOD', 'WARN', 'LOW']).optional().catch(undefined),
  definitionVersion: z.number().int().catch(1),
  previous: decOrNull.optional(),
  /** Why there is no `previous`. Only WEB_ONLY has a sentence (P11-K77: the phone's dashboard leaves this comparison out) */
  previousReason: z.enum([...KPI_REASONS, 'WEB_ONLY']).optional().catch(undefined),
  previousPeriod: z.object({ from: z.string(), to: z.string() }).optional().catch(undefined),
  changePct: decOrNull.optional(),
  changePoints: decOrNull.optional(),
  current: dec.optional().catch(undefined),
  changedSinceClosure: z.literal(true).optional().catch(undefined),
  closedValueAvailable: z.literal(false).optional().catch(undefined),
  definitionChanged: z.object({ from: z.string(), version: z.number().int() }).optional().catch(undefined),
  /** oldest first; a point without a value is a gap in the line, never 0 */
  trend: z.array(trendPoint).optional().catch(undefined),
  /** GPS figures only (§2.8b): people the caller can't see are left out of this value — the tile says so beside it */
  hiddenPeople: hidden,
});
export type KpiValue = z.infer<typeof kpiValueSchema>;

export const kpiValuesSchema = z.object({
  subject: z.object({ kind: z.string(), id: z.string().optional(), code: z.string().optional(), name: z.string().optional() }).catch({ kind: 'ME' }),
  period: z.object({ from: z.string(), to: z.string(), kind: z.string(), preset: z.string().optional(), running: z.boolean().catch(false), closed: z.boolean().catch(false) }),
  currency: z.string().catch('INR'),
  generatedAt: z.string(),
  asOf: z.string(),
  building: z.object({ from: z.string() }).optional().catch(undefined),
  restated: z.object({ on: z.string(), codes: z.array(z.string()) }).optional().catch(undefined),
  items: z.array(z.unknown()).transform((xs) => xs.flatMap((x) => {
    const p = kpiValueSchema.safeParse(x);
    return p.success ? [p.data] : [];
  })),
  /** clients leave an omitted KPI out without a message (§8.2a); only the KPI settings screen shows reasons */
  omitted: z.array(z.object({ code: z.string(), reason: z.string() })).catch([]),
  /** a value has it (§2.8b); each tile reads the one on its own value */
  hiddenPeople: hidden,
});
export type KpiValues = z.infer<typeof kpiValuesSchema>;

/** "Figures as of …" only when the two times differ (§8.2a). */
export const showsAsOf = (v: Pick<KpiValues, 'asOf' | 'generatedAt'>): boolean => v.asOf !== v.generatedAt;

const rowKey = z.union([
  z.object({ kind: z.enum(['NODE', 'USER']), id: z.string(), code: z.string().nullable().catch(null), name: z.string().catch(''), inactive: z.literal(true).optional().catch(undefined) }),
  z.object({ kind: z.literal('DAY'), date: z.string() }),
]);
const kpiItems = z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => {
  const p = kpiValueSchema.safeParse(x);
  return p.success ? [p.data] : [];
}));
/** §8.2a KpiBreakdown, read leniently: a row that does not read is left out, never the whole list. */
export const kpiBreakdownSchema = z.object({
  subject: z.object({ kind: z.string(), id: z.string().optional(), code: z.string().optional(), name: z.string().optional() }).catch({ kind: 'ME' }),
  period: z.object({ from: z.string(), to: z.string(), kind: z.string(), preset: z.string().optional(), running: z.boolean().catch(false), closed: z.boolean().catch(false) }),
  currency: z.string().catch('INR'),
  generatedAt: z.string(),
  asOf: z.string(),
  omitted: z.array(z.object({ code: z.string(), reason: z.string() })).catch([]),
  columns: z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => {
    const p = z.object({ code: z.string(), label: z.string().catch(''), unit: z.enum(KPI_UNITS), direction: z.enum(['UP', 'DOWN', 'NONE']).catch('NONE') }).safeParse(x);
    return p.success ? [p.data] : [];
  })),
  rows: z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => {
    const p = z.object({ key: rowKey, values: kpiItems }).safeParse(x);
    return p.success ? [p.data] : [];
  })),
  totals: kpiItems,
  pagination: z.object({ page: z.number().int(), pageSize: z.number().int(), total: z.number().int() }).catch({ page: 1, pageSize: 25, total: 0 }),
  hiddenPeople: hidden,
});
export type KpiBreakdown = z.infer<typeof kpiBreakdownSchema>;

/**
 * §8.2a `hiddenPeople` below a list of people: when the answer has it and at least one column of `totals` does not.
 * When every column has it, the values already say it beside them (hiddenPeopleGps) and the list adds nothing.
 */
export function listHidesPeople(b: Pick<KpiBreakdown, 'hiddenPeople' | 'totals'>): boolean {
  if (!b.hiddenPeople) return false;
  return !b.totals.length || b.totals.some((t) => !t.hiddenPeople);
}
