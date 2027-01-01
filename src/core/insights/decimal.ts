/**
 * PHASE11 §2.2a (v2.1): figures come as exact strings with 2 decimals (`Dec`, /^-?\d+\.\d{2}$/). A tile shortens THAT
 * STRING digit by digit, half away from zero — the value never becomes a binary number (no Number(), parseFloat,
 * toFixed, Math.round, and no Intl.NumberFormat on a number made from it). Thousands separators are put into the
 * digits. The web has the same function (src/features/insights/decimal.ts) and the same test table.
 */

import { latinDigits } from '../digits';

const DEC = /^(-?)(\d+)(?:\.(\d+))?$/;

/** A decimal string as the server sends it (any number of decimals is read; the server sends 2). */
export function isDec(v: unknown): v is string {
  return typeof v === 'string' && DEC.test(v);
}

/**
 * Rule: drop the sign, drop the digits after the wanted decimal, and add 1 to the last kept digit when the first
 * dropped digit is 5 or more (with carry). The sign comes back only when a digit other than 0 is left.
 */
export function shorten(value: string, decimals: 0 | 1): string {
  const m = DEC.exec(value);
  if (!m) throw new Error(`not a decimal string: ${value}`);
  const [, sign, int, frac = ''] = m;
  const digits = (int + frac.padEnd(decimals, '0').slice(0, decimals)).split('').map((d) => d.charCodeAt(0) - 48);
  const first = frac.length > decimals ? frac.charCodeAt(decimals) - 48 : 0;
  if (first >= 5) {
    let i = digits.length - 1;
    for (; i >= 0; i--) {
      if (digits[i]! < 9) {
        digits[i]! += 1;
        break;
      }
      digits[i] = 0;
    }
    if (i < 0) digits.unshift(1);
  }
  const all = digits.join('');
  const intLen = all.length - decimals;
  let intPart = all.slice(0, intLen).replace(/^0+(?=\d)/, '');
  if (!intPart) intPart = '0';
  const out = decimals ? `${intPart}.${all.slice(intLen)}` : intPart;
  return sign && /[1-9]/.test(out) ? `-${out}` : out;
}

/** a < b, digit by digit. */
export function lessDec(a: string, b: string): boolean {
  const [x, y] = [DEC.exec(a), DEC.exec(b)];
  if (!x || !y) return false;
  const n = Math.max(x[3]?.length ?? 0, y[3]?.length ?? 0);
  const whole = (m: RegExpExecArray) => BigInt(`${m[1]}${m[2]}${(m[3] ?? '').padEnd(n, '0')}`);
  return whole(x) < whole(y);
}

/** "19.0" → "19", "4.5" stays: COUNT on a tile leaves a final ".0" out. */
export const dropZeroDecimal = (s: string): string => s.replace(/\.0$/, '');

type Style = { group: string; decimal: string; primary: number; secondary: number };
const styles = new Map<string, Style>();
/** The separators and group sizes of a language, read from a fixed sample (never from a figure). */
export function numberStyle(tag: string): Style {
  const kept = styles.get(tag);
  if (kept) return kept;
  let style: Style = { group: ',', decimal: '.', primary: 3, secondary: 3 };
  try {
    // read from the text: the phone's engine on iOS has no Intl.NumberFormat#formatToParts
    const text = latinDigits(new Intl.NumberFormat(tag, { useGrouping: true, minimumFractionDigits: 1 }).format(1234567.5));
    const ints = (text.match(/\d+/g) ?? []).slice(0, -1);
    const between = text.split(/\d+/).slice(1, -1);
    const decimal = between.at(-1) ?? '.';
    const group = between.length > 1 ? between[0]! : ',';
    // "12,34,567" → groups [12, 34, 567]: primary 3, secondary 2; "1,234,567" → 3 and 3
    const primary = ints.at(-1)?.length ?? 3;
    const secondary = ints.length > 2 ? (ints.at(-2)?.length ?? primary) : primary;
    style = { group, decimal, primary, secondary };
  } catch {
    // keep the default
  }
  styles.set(tag, style);
  return style;
}

/** Puts the language's separators into a decimal string ("1234567.5" → "12,34,567.5" in en-IN). Latin digits. */
export function localizeDec(value: string, tag: string): string {
  const m = DEC.exec(value);
  if (!m) return value;
  const [, sign, int, frac] = m;
  const s = numberStyle(tag);
  const groups: string[] = [];
  let rest = int!;
  if (rest.length > s.primary) {
    groups.unshift(rest.slice(-s.primary));
    rest = rest.slice(0, -s.primary);
    while (rest.length > s.secondary) {
      groups.unshift(rest.slice(-s.secondary));
      rest = rest.slice(0, -s.secondary);
    }
  }
  groups.unshift(rest);
  return `${sign}${groups.join(s.group)}${frac !== undefined ? s.decimal + frac : ''}`;
}

/** Whole minutes (a string without decimals, maybe "-") as hours and minutes, without binary numbers. */
export function minutesParts(whole: string): { negative: boolean; hours: string; minutes: string } {
  const negative = whole.startsWith('-');
  const n = BigInt(negative ? whole.slice(1) : whole);
  return { negative, hours: (n / 60n).toString(), minutes: (n % 60n).toString() };
}
