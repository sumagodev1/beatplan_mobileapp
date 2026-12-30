/**
 * Look on the simulator (2026-12-30): "INR 0.00" beside "₹ 6,200.00". The engine of the phone on iOS has no
 * Intl.NumberFormat#formatToParts (Node has it, so every other spec was green): money lost its sign and the figures the
 * Indian groups. Here everything the phone's engine lacks is taken away before anything is formatted.
 *
 * The list was not guessed: the engine of our iOS build (hermes-engine of React Native 0.88.2, its macOS slice) was
 * asked for all its functions on 2026-12-30 and compared with Node 22. Ask again after an upgrade of React Native.
 */
import i18n, { formatCount, formatDate, formatDateTime, formatDecimal, formatDistance, formatMoney, formatMonth } from '../i18n';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import { fullFigure, tileFigure } from '../core/insights/tile';
import { formatTargetValue } from '../core/targets';
import { formatNumber } from '../ui/forms/FormRenderer';

// No @types/node in this app: minimal typings for the two fs calls used here.
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as { readdirSync(p: string, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[]; readFileSync(p: string, enc: 'utf8'): string };

type Bag = Record<string, unknown>;
const MISSING: [Bag, string[]][] = [
  [Intl as unknown as Bag, ['PluralRules', 'RelativeTimeFormat', 'ListFormat', 'DisplayNames', 'Locale', 'Segmenter', 'supportedValuesOf']],
  [Intl.NumberFormat.prototype as unknown as Bag, ['formatToParts', 'formatRange', 'formatRangeToParts']],
  [Intl.DateTimeFormat.prototype as unknown as Bag, ['formatRange', 'formatRangeToParts']],
  [Array.prototype as unknown as Bag, ['toSorted']],
  [Array as unknown as Bag, ['fromAsync']],
];
const taken: [Bag, string, PropertyDescriptor][] = [];
type Plurals = { clearCache(): void };
const plurals = () => (i18n.services as unknown as { pluralResolver: Plurals }).pluralResolver;

beforeAll(() => {
  for (const [on, names] of MISSING) for (const n of names) {
    const d = Object.getOwnPropertyDescriptor(on, n);
    if (d) { taken.push([on, n, d]); delete on[n]; }
  }
  plurals().clearCache();
});
afterAll(() => {
  for (const [on, n, d] of taken) Object.defineProperty(on, n, d);
  plurals().clearCache();
});

const t = (k: string, o?: Record<string, unknown>) => `${k}:${String(o?.n ?? '')}`;
const plain = (s: string) => s.replace(/\s/g, '');

it('the functions are really gone here', () => {
  expect(taken.length).toBeGreaterThan(8);
  for (const [on, names] of MISSING) for (const n of names) expect(on[n]).toBeUndefined();
});

it.each(['en-IN', 'hi-IN', 'mr-IN'])('%s: the sign of the currency and the Indian groups', (tag) => {
  const inr = { t, tag, currency: 'INR' };
  expect(plain(tileFigure('800000.00', 'CURRENCY', inr))).toBe('₹8,00,000.00');
  expect(plain(fullFigure('-2400.75', 'CURRENCY', inr))).toBe('-₹2,400.75');
  expect(tileFigure('1234567.00', 'COUNT', inr)).toBe('12,34,567');
  expect(tileFigure('1234.56', 'PERCENT', inr)).toBe('insights.unit.percent:1,234.6');
  // money the same in all three: Marathi language data groups money in thousands
  expect(plain(formatTargetValue(800000, 'CURRENCY', tag, 'INR'))).toBe('₹8,00,000');
  expect(formatTargetValue(1234567, 'COUNT', tag, null)).toBe('12,34,567');
  expect(formatTargetValue(88.25, 'PERCENT', tag, null)).toMatch(/^88\.[23]%$/);
});

it.each(['en', 'hi', 'mr'])('%s: every other number, distance and date', (lang) => {
  expect(plain(formatMoney(800000, 'INR', lang))).toBe('₹8,00,000.00');
  expect(formatCount(1234567, lang)).toBe('12,34,567');
  expect(formatDecimal(1234.5, lang)).toBe('1,234.5');
  expect(formatNumber(1234567, lang, { type: 'number' })).toBe('12,34,567');
  expect(formatNumber(1234.5, lang, { type: 'currency' }, 'INR')).toBe('INR 1,234.50');
  expect(formatDistance(12400, lang, 'KM')).toContain('12.4');
  expect(formatMonth('2026-12', lang)).toContain('2026');
  const at = Date.UTC(2026, 11, 16, 12);
  expect(formatDate(at, lang)).toContain('2026');
  expect(formatDateTime(at, lang)).toMatch(/2026.*\d{1,2}:\d{2}/);
});

it.each([['en', en], ['hi', hi], ['mr', mr]] as const)('%s: singular and plural without Intl.PluralRules', (lang, texts) => {
  const keys: string[] = [];
  const flat: Record<string, string> = {};
  const walk = (at: string, o: object) => Object.entries(o).forEach(([k, v]) => { if (v && typeof v === 'object') walk(`${at}${k}.`, v as object); else flat[at + k] = String(v); });
  walk('', texts);
  for (const k of Object.keys(flat)) if (k.endsWith('_one')) keys.push(k.slice(0, -4));
  expect(keys.length).toBeGreaterThan(50);
  // the phone knows only "one" (exactly 1) and "other": each needs both texts, or the key itself is shown
  expect(keys.filter((k) => !flat[`${k}_other`])).toEqual([]);
  expect(Object.keys(flat).filter((k) => k.endsWith('_other') && !flat[`${k.slice(0, -6)}_one`])).toEqual([]);
  const raw = (k: string, count: number) => i18n.t(k, { lng: lang, count, skipInterpolation: true });
  for (const k of keys) {
    expect(raw(k, 1)).toBe(flat[`${k}_one`]);
    expect(raw(k, 0)).toBe(flat[`${k}_other`]);
    expect(raw(k, 5)).toBe(flat[`${k}_other`]);
  }
});

it('a sign behind the number, a comma for the decimals, a currency nobody knows', () => {
  expect(tileFigure('1234567.50', 'CURRENCY', { t, tag: 'de-DE', currency: 'EUR' }).replace(/\s/g, ' ')).toBe('1.234.567,50 €');
  expect(tileFigure('5.00', 'CURRENCY', { t, tag: 'en-IN', currency: 'not a code' })).toBe('not a code 5.00');
});

/** What must not be written in the app: missing in the phone's engine, or taken there without a word and ignored. */
/** They take dates apart, which the phone can do (Intl.DateTimeFormat#formatToParts); everywhere else it is forbidden. */
const DATE_PARTS = ['core/orgTime.ts', 'core/orgFormat.ts'];
const FORBIDDEN: [string, RegExp][] = [
  ['formatToParts', /\.formatToParts\(/],
  ['formatRange', /\.formatRange(ToParts)?\(/],
  ['Intl without the phone', /\bIntl\.(PluralRules|RelativeTimeFormat|ListFormat|DisplayNames|Locale|Segmenter|supportedValuesOf|DurationFormat)\b/],
  ['toSorted', /\.toSorted\(/],
  ['Array.fromAsync', /\bArray\.fromAsync\b/],
  ['WeakRef', /\bWeakRef\b/],
  ['Atomics or SharedArrayBuffer', /\b(Atomics|SharedArrayBuffer)\b/],
  ['raw JSON', /\bJSON\.(rawJSON|isRawJSON)\b/],
  ['Node only', /\bBuffer\.(from|alloc)\b|\bprocess\.nextTick\b/],
  ['a regular expression with the v flag', /\/[dgimsy]*v[dgimsy]*\.(test|exec)\(|new RegExp\([^)]*,\s*'[a-z]*v[a-z]*'\)/],
  ['number options the phone ignores', /\b(notation:\s*['"]|signDisplay\s*:)/],
];

it('the app uses nothing the phone does not have', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`;
    // src/testing runs in Node only
    return e.isDirectory() ? (e.name === '__tests__' || e.name === 'testing' ? [] : files(p)) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
  const root = `${__dirname}/..`;
  const nameOf = (p: string) => p.slice(root.length + 1);
  const all = files(root);
  expect(all.length).toBeGreaterThan(200);
  const code = (p: string) => fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
  const found = all.flatMap((p) => { const s = code(p); return FORBIDDEN.filter(([, re]) => re.test(s)).map(([what]) => `${nameOf(p)}: ${what}`); });
  expect(found.sort()).toEqual(DATE_PARTS.map((f) => `${f}: formatToParts`).sort());
  // …and these two format no number, so it is a date there
  for (const f of DATE_PARTS) expect([f, /NumberFormat/.test(code(all.find((p) => nameOf(p) === f)!))]).toEqual([f, false]);
});

it('the search finds each of them', () => {
  const bad = ['const f = new Intl.NumberFormat(tag); f.formatToParts(v)', 'f.formatRange(a, b)', 'new Intl.PluralRules(l)', 'rows.toSorted(cmp)', 'Array.fromAsync(x)', 'new WeakRef(o)', 'Atomics.add(a, 0, 1)', 'JSON.rawJSON(s)', 'Buffer.from(s)', '/[a]/v.test(s)', "{ notation: 'compact' }"];
  expect(bad.map((s, i) => FORBIDDEN[i]![1].test(s))).toEqual(bad.map(() => true));
});
