/**
 * PHASE11 §2.2a: what a tile shows for a figure, by unit — shortened from the exact string (decimal.ts). Tables and
 * the screen-reader text use the unshortened value (`fullFigure`).
 */
import { dropZeroDecimal, localizeDec, minutesParts, numberStyle, shorten } from './decimal';
import type { KpiUnit, KpiValue } from './kpi';

type T = (key: string, opts?: Record<string, unknown>) => string;
export type FigureCtx = { t: T; tag: string; currency: string };

/** Currency sign and its place in the language, read from a fixed sample (never from a figure). */
function currencyAffix(tag: string, currency: string): { prefix: string; suffix: string } {
  try {
    const parts = new Intl.NumberFormat(tag, { style: 'currency', currency }).formatToParts(1.5);
    const first = parts.findIndex((p) => p.type === 'integer');
    const last = parts.length - 1 - [...parts].reverse().findIndex((p) => p.type === 'fraction' || p.type === 'integer');
    return { prefix: parts.slice(0, first).map((p) => p.value).join(''), suffix: parts.slice(last + 1).map((p) => p.value).join('') };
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
    case 'PERCENT':
      return ctx.t('insights.unit.percent', { n: localizeDec(shorten(value, 1), ctx.tag) });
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

/** "12 of 19" for RATIO / TARGET with a base. COUNT rule for both parts. */
export function baseText(v: Pick<KpiValue, 'numerator' | 'denominator'>, ctx: FigureCtx): string | null {
  if (!v.numerator || !v.denominator) return null;
  const f = (x: string) => localizeDec(dropZeroDecimal(shorten(x, 1)), ctx.tag);
  return ctx.t('insights.base', { part: f(v.numerator), total: f(v.denominator) });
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
