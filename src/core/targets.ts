/**
 * My targets and achievement (PHASE8_CONTRACT §3/§4, shapes §11.3), read-only on the phone: for the current month and week, per
 * target type (master `target_type`, metadata `unit` CURRENCY / COUNT / PERCENT): Target, Planned, Actual, Gap and
 * Achievement %. Fetched online (`GET /mobile/targets/me?periodKind=MONTH|WEEK`) and kept on the phone with the time it
 * was fetched, so the card stays readable offline ("as of …").
 *
 * The server computes every number (KPI engine). The phone never fills or invents one: a null gap / achievement % stays
 * null ("—"), because null is meaningful (target 0, or a KPI not available until a later phase; review L9). Pure
 * (unit-tested).
 */
import { z } from 'zod';
import type { Labels } from './api/contracts';
import { latinDigits, moneyTag } from './digits';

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
    /** v2.5 §2.8b (P11-C55): a node target on a GPS measure with people left out — no achievement, no gap */
    reason: z.string().nullish().catch(null),
    hiddenPeople: z.literal(true).optional().catch(undefined),
  })
  .transform((r) => ({
    typeCode: r.typeCode,
    typeLabels: r.type?.labels ?? null,
    unit: (r.type?.unit ?? 'COUNT') as TargetUnit,
    target: r.target,
    planned: r.planned,
    actual: r.actual,
    // Server figures as sent: null stays null (review L9).
    // PARTIAL: never a number, also when one was sent (the phone calculates none from actual and target)
    gap: r.reason === 'PARTIAL' ? null : r.gap,
    achievementPct: r.reason === 'PARTIAL' ? null : r.achievementPct,
    ...(r.reason === 'PARTIAL' ? { partial: true as const } : {}),
    ...(r.hiddenPeople ? { hiddenPeople: true as const } : {}),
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

/** Whose targets a notice is about (its link, P11-M137). Without a subject (an older notice): one's own. */
export function targetSubject(p: { subjectKind?: string; subjectId?: string }, me: string | null | undefined): 'MINE' | 'PERSON' | 'AREA' {
  if (p.subjectKind === 'NODE') return 'AREA';
  return !p.subjectId || p.subjectId === me ? 'MINE' : 'PERSON';
}

/** The cached answer per period kind, with the time the phone fetched it. */
export type CachedTargets = { data: MyTargets; fetchedAt: number };
/** v2: the §11.3 shape (`items`, `asOf`); copies kept by the pre-backend build (v1) are not read. */
export const TARGETS_CACHE_KEY = 'targets.mine.v2';

/**
 * Achievement colour thresholds (display only), the SAME values as the web (`beatplan_front` planning/ui.tsx
 * `ACHIEVEMENT_THRESHOLDS`): ≥ 100 % success, ≥ 75 % warning, else danger. The backend exposes no policy or KPI
 * metadata for them yet; DECISIONS_LOG 2026-12-21 records the shared constant (review M9 / web-mobile alignment).
 */
export const ACHIEVEMENT_THRESHOLDS = { success: 100, warning: 75 } as const;

/** Tone of an achievement by ACHIEVEMENT_THRESHOLDS. */
export function achievementTone(pct: number | null): 'success' | 'warning' | 'danger' | 'neutral' {
  if (pct === null) return 'neutral';
  return pct >= ACHIEVEMENT_THRESHOLDS.success ? 'success' : pct >= ACHIEVEMENT_THRESHOLDS.warning ? 'warning' : 'danger';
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
      return latinDigits(new Intl.NumberFormat(moneyTag(localeTag), { style: 'currency', currency, maximumFractionDigits: 0 }).format(v));
    }
    if (unit === 'PERCENT') return `${latinDigits(new Intl.NumberFormat(localeTag, { maximumFractionDigits: 1 }).format(v))}%`;
    return latinDigits(new Intl.NumberFormat(localeTag, { maximumFractionDigits: unit === 'COUNT' ? 0 : 2 }).format(v));
  } catch {
    return unit === 'PERCENT' ? `${v}%` : String(Math.round(v * 100) / 100);
  }
}

/**
 * Home targets card (review M10): the kept copy's rows, one per target type (no invented "overall" mean — the server
 * defines no such KPI), and whether the copy is still about the current period. A copy whose period ended before the
 * organization's day (`today`) is last period's: the card must not show it as current.
 */
export function homeTargets(cached: CachedTargets | null, today: string): { state: 'none' } | { state: 'stale'; periodEnd: string } | { state: 'current'; rows: MyTargetRow[]; fetchedAt: number } {
  if (!cached) return { state: 'none' };
  if (cached.data.periodEnd < today || cached.data.periodStart > today) return { state: 'stale', periodEnd: cached.data.periodEnd };
  return { state: 'current', rows: cached.data.items, fetchedAt: cached.fetchedAt };
}
