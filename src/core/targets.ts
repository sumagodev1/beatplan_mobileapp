/**
 * My targets and achievement (PHASE8_CONTRACT §3/§4, shapes §11.3), read-only on the phone: for the current month and week, per
 * target type (master `target_type`, metadata `unit` CURRENCY / COUNT / PERCENT): Target, Planned, Actual, Gap and
 * Achievement %. Fetched online (`GET /mobile/targets/me?periodKind=MONTH|WEEK`) and kept on the phone with the time it
 * was fetched, so the card stays readable offline ("as of …").
 *
 * The server computes every number (KPI engine). The phone only fills what an older / partial answer leaves out (gap =
 * target − actual, achievement = actual / target) and never invents a target. Pure (unit-tested).
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';

export const TARGET_PERIOD_KINDS = ['MONTH', 'WEEK'] as const;
export type TargetPeriodKind = (typeof TARGET_PERIOD_KINDS)[number];
export const TARGET_UNITS = ['CURRENCY', 'COUNT', 'PERCENT'] as const;
export type TargetUnit = (typeof TARGET_UNITS)[number];

// ── Wire shapes = docs/openapi.json `MobileTargets` / `TargetAchievement` / `TargetTypeInfo` (contractDrift.test.ts) ──
export type TargetTypeInfoWire = { code: string; labels: Labels; unit: string; aggregation: string; kpiKey: string | null };
export type TargetAchievementWire = {
  /** master target_type code */ typeCode: string;
  type: TargetTypeInfoWire;
  target: number | null;
  planned: number | null;
  actual: number | null;
  gap: number | null;
  achievementPct: number | null;
};
/** `GET /mobile/targets/me?periodKind=MONTH|WEEK` (gate `mobile.targets`): my shares of PUBLISHED targets only. */
export type MobileTargetsWire = {
  periodKind: string;
  periodId: string | null;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  items: TargetAchievementWire[];
  asOf: string;
};

const num = z.number().finite().nullish().catch(null).transform((v) => v ?? null);
const labels = z
  .record(z.string(), z.unknown())
  .nullish()
  .catch(null)
  .transform((v) => (v ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Labels) : null));
const isoDate = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 10) : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
const typeSchema = z
  .object({
    code: z.string().nullish().catch(null),
    labels,
    /** Unknown unit → COUNT (a plain number). */
    unit: z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v), z.enum(TARGET_UNITS)).catch('COUNT'),
  })
  .nullish()
  .catch(null);

const rowSchema = z
  .object({
    typeCode: z.string().min(1),
    type: typeSchema,
    target: num,
    planned: num,
    actual: num,
    gap: num,
    achievementPct: num,
  })
  .transform((r) => ({
    typeCode: r.typeCode,
    typeLabels: r.type?.labels ?? null,
    unit: (r.type?.unit ?? 'COUNT') as TargetUnit,
    target: r.target,
    planned: r.planned,
    actual: r.actual,
    // The server computes both (gap = target − actual, % = actual ÷ target × 100); filled only when an answer lacks them.
    gap: r.gap ?? (r.target !== null && r.actual !== null ? r.target - r.actual : null),
    achievementPct: r.achievementPct ?? (r.target !== null && r.actual !== null && r.target > 0 ? Math.round((r.actual / r.target) * 10000) / 100 : null),
  }));
export type MyTargetRow = z.output<typeof rowSchema>;

export const myTargetsSchema = z.object({
  periodKind: z.enum(TARGET_PERIOD_KINDS),
  periodId: z.string().nullish().catch(null).transform((v) => v ?? null),
  periodStart: isoDate,
  periodEnd: isoDate,
  periodLabel: z.string().catch(''),
  items: z
    .array(z.unknown())
    .catch([])
    .transform((a) => a.map((x) => rowSchema.safeParse(x)).filter((r) => r.success).map((r) => r.data)),
  asOf: z.string().nullish().catch(null).transform((v) => v ?? null),
});
export type MyTargets = z.output<typeof myTargetsSchema>;

export function parseMyTargets(v: unknown): MyTargets | null {
  const r = myTargetsSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** The cached answer per period kind, with the time the phone fetched it. */
export type CachedTargets = { data: MyTargets; fetchedAt: number };
/** v2: the §11.3 shape (`items`, `asOf`); copies kept by the pre-backend build (v1) are not read. */
export const TARGETS_CACHE_KEY = 'targets.mine.v2';

/** Tone of an achievement: ≥ 100 % success, ≥ 70 % warning, else danger (display only). */
export function achievementTone(pct: number | null): 'success' | 'warning' | 'danger' | 'neutral' {
  if (pct === null) return 'neutral';
  return pct >= 100 ? 'success' : pct >= 70 ? 'warning' : 'danger';
}

/** Achievement bar fill 0..1. */
export function progressOf(pct: number | null): number {
  if (pct === null || !Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(1, pct / 100));
}

/** A value in its unit: currency in the organization's currency, percent with %, counts as integers. */
export function formatTargetValue(v: number | null, unit: TargetUnit, localeTag: string, currency: string | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  try {
    if (unit === 'CURRENCY' && currency) {
      return new Intl.NumberFormat(localeTag, { style: 'currency', currency, maximumFractionDigits: 0 }).format(v);
    }
    if (unit === 'PERCENT') return `${new Intl.NumberFormat(localeTag, { maximumFractionDigits: 1 }).format(v)}%`;
    return new Intl.NumberFormat(localeTag, { maximumFractionDigits: unit === 'COUNT' ? 0 : 2 }).format(v);
  } catch {
    return unit === 'PERCENT' ? `${v}%` : String(Math.round(v * 100) / 100);
  }
}

/** Overall achievement of a period = mean of the rows that have one (headline on Home), null when none. */
export function overallAchievement(rows: readonly Pick<MyTargetRow, 'achievementPct'>[]): number | null {
  const with_ = rows.map((r) => r.achievementPct).filter((p): p is number => p !== null);
  if (!with_.length) return null;
  return Math.round((with_.reduce((a, b) => a + b, 0) / with_.length) * 10) / 10;
}
