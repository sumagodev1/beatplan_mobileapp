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
    kpiKey: z.string().nullish().catch(null),
  })
  .nullish()
  .catch(null);

/**
 * The server rounds to 2 decimals: 4,999,999.99 of 5,000,000 arrives as 100.00. Below the target it is never 100 %, and
 * above it never either (P11-B210: a target that is the most allowed is then missed).
 */
const notExact = (r: { target: number | null; actual: number | null; achievementPct: number | null }) => {
  const { target, actual, achievementPct: pct } = r;
  if (pct === null || target === null || actual === null || target <= 0) return pct;
  return actual < target ? Math.min(pct, 99.99) : actual > target ? Math.max(pct, 100.01) : pct;
};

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
    /** the server's own judgement, where it sends one (P11-B220) */
    direction: z.enum(['UP', 'DOWN', 'NONE']).optional().catch(undefined),
    level: z.enum(['GOOD', 'WARN', 'LOW']).optional().catch(undefined),
    /** in the copy kept on the phone */
    kpiKey: z.string().nullish().catch(null),
  })
  .transform((r) => ({
    typeCode: r.typeCode,
    typeLabels: r.type?.labels ?? null,
    unit: (r.type?.unit ?? 'COUNT') as TargetUnit,
    ...((r.type?.kpiKey ?? r.kpiKey) ? { kpiKey: (r.type?.kpiKey ?? r.kpiKey)! } : {}),
    ...(r.direction ? { direction: r.direction } : {}),
    ...(r.level ? { level: r.level } : {}),
    target: r.target,
    planned: r.planned,
    actual: r.actual,
    // Server figures as sent: null stays null (review L9).
    // PARTIAL: never a number, also when one was sent (the phone calculates none from actual and target)
    gap: r.reason === 'PARTIAL' ? null : r.gap,
    achievementPct: r.reason === 'PARTIAL' ? null : notExact(r),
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
export type CachedTargets = { data: MyTargets; fetchedAt: number; /** directions and colour limits of the KPIs, as last sent */ limits?: KpiLimits[] | null };
/** v2: the §11.3 shape (`items`, `asOf`); copies kept by the pre-backend build (v1) are not read. */
export const TARGETS_CACHE_KEY = 'targets.mine.v2';

export type Tone = 'success' | 'warning' | 'danger' | 'neutral';
/** Of a KPI as `GET /kpis` sends it: its direction and colour limits; `thresholds` null = the organization shows no colours. */
export type KpiLimits = { code: string; direction: 'UP' | 'DOWN' | 'NONE'; thresholds: { good: number; warn: number } | null };
const limitsSchema = z.object({ code: z.string().min(1), direction: z.enum(['UP', 'DOWN', 'NONE']), thresholds: z.object({ good: z.number().finite(), warn: z.number().finite() }).nullable() });
/** `GET /kpis?own=true`, read leniently: a KPI that does not read is left out; null when it is no such list. */
export function parseKpiLimits(raw: unknown): KpiLimits[] | null {
  const r = z.object({ items: z.array(z.unknown()) }).safeParse(raw);
  return r.success ? r.data.items.flatMap((x) => { const p = limitsSchema.safeParse(x); return p.success ? [p.data] : []; }) : null;
}
/** Only while the server has sent no limits (the KPI is switched off, an older server, the list never arrived); its seed has the same. */
const LIMITS_UNKNOWN = { good: 100, warn: 75 } as const;
const ACHIEVEMENT_KPI = 'target_achievement_pct';
export type AchievementRule = { limits: KpiLimits['thresholds']; lowerIsBetter: boolean };
/**
 * The colours of an achievement by the rule of the server (`judgeOf`, P11-B220; the web has the same): the limits of the
 * KPI "Target achievement", the direction of the KPI the target is set for. Where lower is better the target is the most
 * that is allowed: the limits count from the other side of 100 (60 becomes 140; limits saved for that direction stay as
 * they are), and above 100 it is missed, so never green.
 */
export function achievementRule(kpis: readonly KpiLimits[] | null | undefined, kpiKey: string | null | undefined): AchievementRule {
  const own = kpis?.find((k) => k.code === ACHIEVEMENT_KPI);
  const limits = own ? own.thresholds : LIMITS_UNKNOWN;
  const maximum = !!kpiKey && kpis?.find((k) => k.code === kpiKey)?.direction === 'DOWN';
  const lowerIsBetter = maximum || own?.direction === 'DOWN';
  if (!limits || own?.direction === 'NONE') return { limits: null, lowerIsBetter };
  if (!maximum) return { limits, lowerIsBetter };
  const turned = (x: number) => (own?.direction === 'DOWN' ? x : 200 - x);
  return { limits: { good: Math.min(100, turned(limits.good)), warn: turned(limits.warn) }, lowerIsBetter };
}
export function achievementTone(pct: number | null, rule: AchievementRule): Tone {
  if (pct === null || !rule.limits) return 'neutral';
  const reached = (limit: number) => (rule.lowerIsBetter ? pct <= limit : pct >= limit);
  return reached(rule.limits.good) ? 'success' : reached(rule.limits.warn) ? 'warning' : 'danger';
}
type Judged = Pick<MyTargetRow, 'achievementPct' | 'kpiKey' | 'direction' | 'level'>;
const LEVEL_TONE = { GOOD: 'success', WARN: 'warning', LOW: 'danger' } as const;
/** The server's own judgement where the answer has one (a direction without a level: no colour), else the rule above. */
export function rowTone(row: Judged, kpis: readonly KpiLimits[] | null | undefined): Tone {
  if (row.achievementPct === null) return 'neutral';
  if (row.direction) return row.level ? LEVEL_TONE[row.level] : 'neutral';
  return achievementTone(row.achievementPct, achievementRule(kpis, row.kpiKey));
}
/** The target is the most that is allowed (less is better). */
export const mostAllowed = (row: Judged, kpis: readonly KpiLimits[] | null | undefined): boolean => (row.direction ? row.direction === 'DOWN' : achievementRule(kpis, row.kpiKey).lowerIsBetter);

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
 * 120" for 119.6; P11-M148: nor does one above it, a maximum may have been exceeded), and a gap that is there never reads 0.
 * First with more decimals for all of them, and where the unit has no more, the value is rounded away from the target
 * (119.996 km → 119.99, 120.4 min → 121 min).
 */
export function shownFigures(row: TargetFigures, unit: TargetUnit): TargetFigures & { decimals: number } {
  const { target } = row;
  const steps = DECIMALS[unit];
  const last = steps[steps.length - 1]!;
  const isBelow = (v: number | null) => target !== null && v !== null && v < target;
  const isAbove = (v: number | null) => target !== null && v !== null && v > target;
  const at = (d: number, down: boolean): TargetFigures & { decimals: number } => {
    const one = (v: number | null) => {
      if (v === null) return null;
      const r = round(v, d);
      if (down && isAbove(v) && r <= round(target!, d)) return round(round(target!, d) + 10 ** -d, d);
      return down && isBelow(v) && r >= round(target!, d) ? cut(v, d) : r;
    };
    const gap = row.gap === null ? null : round(row.gap, d);
    return { target: one(target), planned: one(row.planned), actual: one(row.actual), gap: down && row.gap && !gap ? Math.sign(row.gap) * 10 ** -d : gap, decimals: d };
  };
  const clear = (s: TargetFigures) => (['planned', 'actual'] as const).every((k) => (!isBelow(row[k]) || s[k]! < s.target!) && (!isAbove(row[k]) || s[k]! > s.target!)) && (!row.gap || !!s.gap);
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

/** Achievement: one decimal; below and above 100 never "100%". */
export function formatAchievement(pct: number | null, localeTag: string): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  if (pct > 100 && round(pct, 1) <= 100) return formatTargetValue(Math.max(cut(pct, 2), 100.01), 'PERCENT', localeTag, null, undefined, 2);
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
export function homeTargets(cached: CachedTargets | null, today: string): { state: 'none' } | { state: 'stale'; periodEnd: string } | { state: 'current'; rows: MyTargetRow[]; fetchedAt: number; limits: KpiLimits[] | null } {
  if (!cached) return { state: 'none' };
  if (cached.data.periodEnd < today || cached.data.periodStart > today) return { state: 'stale', periodEnd: cached.data.periodEnd };
  return { state: 'current', rows: cached.data.items, fetchedAt: cached.fetchedAt, limits: cached.limits ?? null };
}
