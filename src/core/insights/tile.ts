/**
 * PHASE11 §2.2a: what a tile shows for a figure, by unit — shortened from the exact string (decimal.ts). Tables and
 * the screen-reader text use the unshortened value (`fullFigure`).
 */
import { latinDigits, moneyTag } from '../digits';
import { dropZeroDecimal, lessDec, localizeDec, minutesParts, numberStyle, shorten } from './decimal';
import type { KpiUnit, KpiValue } from './kpi';

type T = (key: string, opts?: Record<string, unknown>) => string;
export type FigureCtx = { t: T; tag: string; currency: string };

/** Currency sign and its place in the language, read from a fixed sample (never from a figure). */
function currencyAffix(tag: string, currency: string): { prefix: string; suffix: string } {
  try {
    // read from the text: the phone's engine on iOS has no Intl.NumberFormat#formatToParts
    const text = latinDigits(new Intl.NumberFormat(moneyTag(tag), { style: 'currency', currency }).format(1.5));
    return { prefix: /^\D*/.exec(text)![0], suffix: /\D*$/.exec(text)![0] };
  } catch {
    return { prefix: `${currency} `, suffix: '' };
  }
}

function money(value: string, ctx: FigureCtx): string {
  const { prefix, suffix } = currencyAffix(ctx.tag, ctx.currency);
  const neg = value.startsWith('-');
  return `${neg ? '-' : ''}${prefix}${localizeDec(neg ? value.slice(1) : value, ctx.tag)}${suffix}`;
}

/** A figure on a tile ("63.2 %", "19", "1 h 45 min", "₹2,400.75"). */
export function tileFigure(value: string, unit: KpiUnit, ctx: FigureCtx): string {
  switch (unit) {
    case 'PERCENT': {
      // below 100 it never reads "100.0 %"
      const n = shorten(value, 1);
      return ctx.t('insights.unit.percent', { n: localizeDec(lessDec(value, '100') && !lessDec(n, '100') ? '99.9' : n, ctx.tag) });
    }
    case 'DISTANCE':
      return ctx.t('insights.unit.distance', { n: localizeDec(shorten(value, 1), ctx.tag) });
    case 'COUNT':
      return localizeDec(dropZeroDecimal(shorten(value, 1)), ctx.tag);
    case 'DURATION': {
      const m = minutesParts(shorten(value, 0));
      const text = m.hours === '0' ? ctx.t('insights.unit.minutes', { m: m.minutes }) : ctx.t('insights.unit.duration', { h: localizeDec(m.hours, ctx.tag), m: m.minutes });
      return m.negative ? `-${text}` : text;
    }
    case 'CURRENCY':
      return money(value, ctx);
  }
}

/** The unshortened figure (screen readers, tables): 2 decimals with the language's separators. */
export function fullFigure(value: string, unit: KpiUnit, ctx: FigureCtx): string {
  if (unit === 'CURRENCY') return money(value, ctx);
  const n = localizeDec(value, ctx.tag);
  if (unit === 'PERCENT') return ctx.t('insights.unit.percent', { n });
  if (unit === 'DISTANCE') return ctx.t('insights.unit.distance', { n });
  if (unit === 'DURATION') return ctx.t('insights.unit.minutes', { m: n });
  return n;
}

type Based = Pick<KpiValue, 'numerator' | 'denominator'>;
/** The part is below the whole (an actual below its target). */
const isBelow = (v: Based) => !!v.numerator && !!v.denominator && lessDec(v.numerator, v.denominator);
/** Part ÷ whole below 1 is never 100 %, also when the server has rounded it (4,999,999.99 of 5,000,000 → "100.00"). */
const exact = (v: Based & { value: string; unit: KpiUnit }) => (v.unit === 'PERCENT' && isBelow(v) && !lessDec(v.value, '100') ? '99.99' : v.value);

/** The value of a tile or a row: `tileFigure`, but a target that is missed never looks reached (99.96 → not "100.0 %"). */
export function tileValue(v: Based & { value: string; unit: KpiUnit }, ctx: FigureCtx): string {
  const value = exact(v);
  if (isBelow(v)) {
    if (v.unit === 'PERCENT' && !lessDec(shorten(value, 1), '100')) return fullFigure(value, v.unit, ctx);
    // the gap of a missed target: "0.04", not "0"
    if ((v.unit === 'COUNT' || v.unit === 'DISTANCE') && /[1-9]/.test(value) && !/[1-9]/.test(shorten(value, 1))) return fullFigure(value, v.unit, ctx);
    if (v.unit === 'DURATION' && lessDec('0', value) && !/[1-9]/.test(shorten(value, 0))) return ctx.t('insights.unit.underMinute');
  }
  return tileFigure(value, v.unit, ctx);
}
/** `fullFigure` of a value with its base, for the screen reader. */
export const fullValue = (v: Based & { value: string; unit: KpiUnit }, ctx: FigureCtx): string => fullFigure(exact(v), v.unit, ctx);

/** "12 of 19" for RATIO / TARGET with a base. COUNT rule for both parts. */
export function baseText(v: Pick<KpiValue, 'numerator' | 'denominator'>, ctx: FigureCtx): string | null {
  if (!v.numerator || !v.denominator) return null;
  const f = (x: string) => localizeDec(dropZeroDecimal(shorten(x, 1)), ctx.tag);
  const [part, total] = [f(v.numerator), f(v.denominator)];
  // "119.96 of 120", never "120 of 120"
  if (part === total && isBelow(v)) {
    const all = (x: string) => localizeDec(x.replace(/\.?0+$/, (z) => (x.includes('.') ? '' : z)), ctx.tag);
    return ctx.t('insights.base', { part: all(v.numerator), total: all(v.denominator) });
  }
  return ctx.t('insights.base', { part, total });
}

export type Change = { text: string; up: boolean; good: boolean | null } | null;
/**
 * The change against the period before: PERCENT in points, other units in % (both shortened as PERCENT). Null when
 * the server sent none — the tile then shows only "Before: …", without an arrow. The sign says up or down; the
 * colour comes from `direction` (UP good when it rises, DOWN good when it falls, NONE no colour).
 */
export function changeOf(v: Pick<KpiValue, 'unit' | 'direction' | 'changePct' | 'changePoints'>, ctx: FigureCtx): Change {
  const raw = v.unit === 'PERCENT' ? v.changePoints : v.changePct;
  if (!raw) return null;
  const short = shorten(raw, 1);
  if (!/[1-9]/.test(short)) return null; // "0.0": no arrow
  const up = !short.startsWith('-');
  const n = localizeDec(up ? short : short.slice(1), ctx.tag);
  const text = ctx.t(v.unit === 'PERCENT' ? (up ? 'insights.changePointsUp' : 'insights.changePointsDown') : up ? 'insights.changeUp' : 'insights.changeDown', { n });
  return { text, up, good: v.direction === 'NONE' ? null : (v.direction === 'UP') === up };
}

export { numberStyle };
