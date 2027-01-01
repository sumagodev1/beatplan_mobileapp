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
/** DISTANCE (km) and DURATION (minutes): a target type whose KPI counts them. */
export const TARGET_UNITS = ['CURRENCY', 'COUNT', 'PERCENT', 'DISTANCE', 'DURATION'] as const;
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

/** The server rounds to 2 decimals: 4,999,999.99 of 5,000,000 arrives as 100.00. Below the target it is never 100 %. */
const notReached = (r: { target: number | null; actual: number | null; achievementPct: number | null }) =>
  r.achievementPct !== null && r.achievementPct >= 100 && r.target !== null && r.actual !== null && r.actual < r.target ? 99.99 : r.achievementPct;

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
    achievementPct: r.reason === 'PARTIAL' ? null : notReached(r),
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

export type TargetSubject = 'MINE' | 'PERSON' | 'AREA' | 'UNKNOWN';
/** Whose targets a notice is about (its link, P11-M137). Without any subject (an older notice): one's own. Half a subject, or a kind the phone does not know, is never taken for one's own. */
export function targetSubject(p: { subjectKind?: string; subjectId?: string }, me: string | null | undefined): TargetSubject {
  if (p.subjectKind === 'NODE') return 'AREA';
  if (!p.subjectId) return p.subjectKind ? 'UNKNOWN' : 'MINE';
  if (p.subjectId === me) return 'MINE';
  return !p.subjectKind || p.subjectKind === 'USER' ? 'PERSON' : 'UNKNOWN';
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

/** The bar in whole percent: full only when the target is reached. */
export const barPercent = (fill: number): number => (fill >= 1 ? 100 : Math.min(99, Math.round(fill * 100)));

/** Achievement bar fill 0..1. */
export function progressOf(pct: number | null): number {
  if (pct === null || !Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(1, pct / 100));
}

/** Decimals a unit is shown with; the later ones only when a value below its target would else look like the target. */
const DECIMALS: Record<TargetUnit, readonly [number, ...number[]]> = { COUNT: [0, 1, 2], CURRENCY: [0, 2], PERCENT: [1, 2], DISTANCE: [2], DURATION: [0] };
const round = (v: number, d: number) => Number(v.toFixed(d));
/** Towards 0, on the digits (no 434.99999 for 4.35 × 100). */
function cut(v: number, d: number): number {
  const s = String(v);
  const at = s.indexOf('.');
  return at < 0 || s.includes('e') ? v : Number(s.slice(0, at + (d ? d + 1 : 0)));
}

export type TargetFigures = Pick<MyTargetRow, 'target' | 'planned' | 'actual' | 'gap'>;
/**
 * The figures of one target as they are shown together: a value below the target never reads like the target ("120 of
 * 120" for 119.6), and a gap that is there never reads 0. First with more decimals for all of them, and where the unit
 * has no more, the value is rounded down (119.996 km → 119.99).
 */
export function shownFigures(row: TargetFigures, unit: TargetUnit): TargetFigures & { decimals: number } {
  const { target } = row;
  const steps = DECIMALS[unit];
  const last = steps[steps.length - 1]!;
  const isBelow = (v: number | null) => target !== null && v !== null && v < target;
  const at = (d: number, down: boolean): TargetFigures & { decimals: number } => {
    const one = (v: number | null) => {
      if (v === null) return null;
      const r = round(v, d);
      return down && isBelow(v) && r >= round(target!, d) ? cut(v, d) : r;
    };
    const gap = row.gap === null ? null : round(row.gap, d);
    return { target: one(target), planned: one(row.planned), actual: one(row.actual), gap: down && row.gap && !gap ? Math.sign(row.gap) * 10 ** -d : gap, decimals: d };
  };
  const clear = (s: TargetFigures) => (['planned', 'actual'] as const).every((k) => !isBelow(row[k]) || s[k]! < s.target!) && (!row.gap || !!s.gap);
  for (const d of steps) {
    const s = at(d, false);
    if (clear(s)) return s;
  }
  // two values closer to each other than the unit shows (the server sends 2 decimals): as many decimals as they need
  for (let d = last; d < 6; d++) {
    const s = at(d, true);
    if (clear(s)) return s;
  }
  return at(6, true);
}

/** Achievement: one decimal; below 100 never "100%". */
export function formatAchievement(pct: number | null, localeTag: string): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  if (pct >= 100 || round(pct, 1) < 100) return formatTargetValue(pct, 'PERCENT', localeTag, null);
  return formatTargetValue(Math.min(cut(pct, 2), 99.99), 'PERCENT', localeTag, null, undefined, 2);
}

type Words = (key: string, opts: Record<string, unknown>) => string;
/**
 * A value in its unit: currency in the organization's currency, percent with %, distance in km, minutes as hours and
 * minutes, counts as integers. `decimals`: from `shownFigures`. Without the texts (`t`) a distance or time stays a number.
 */
export function formatTargetValue(v: number | null, unit: TargetUnit, localeTag: string, currency: string | null, t?: Words, decimals: number = DECIMALS[unit][0]): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const plain = (n: number, max: number) => latinDigits(new Intl.NumberFormat(localeTag, { maximumFractionDigits: max }).format(n));
  try {
    if (unit === 'CURRENCY' && currency) {
      const d = Number.isInteger(round(v, decimals)) ? 0 : decimals;
      return latinDigits(new Intl.NumberFormat(moneyTag(localeTag), { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(v));
    }
    if (unit === 'PERCENT') return `${plain(v, decimals)}%`;
    if (unit === 'DISTANCE' && t) return t('insights.unit.distance', { n: plain(v, decimals) });
    if (unit === 'DURATION' && t) {
      if (decimals) return t('insights.unit.minutes', { m: plain(v, decimals) });
      const whole = Math.round(Math.abs(v));
      const [h, m] = [Math.floor(whole / 60), whole % 60];
      const text = h ? t('insights.unit.duration', { h: plain(h, 0), m }) : t('insights.unit.minutes', { m });
      return v < 0 && whole ? `-${text}` : text;
    }
    return plain(v, unit === 'CURRENCY' ? 2 : decimals);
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
