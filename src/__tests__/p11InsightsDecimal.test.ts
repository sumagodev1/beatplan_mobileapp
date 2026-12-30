/**
 * PHASE11 §2.2a (v2.1): the tile rounding table — the same table the web runs. Figures are shortened from their exact
 * string, half away from zero, never through a binary number.
 */
import i18n from '../i18n';
import { isDec, localizeDec, minutesParts, shorten } from '../core/insights/decimal';
import { baseText, changeOf, fullFigure, tileFigure, type FigureCtx } from '../core/insights/tile';
import { kpiValueSchema, kpiValuesSchema, showsAsOf } from '../core/insights/kpi';

describe('shorten (§2.2a table)', () => {
  it.each([
    ['63.15', '63.2'],
    ['-63.15', '-63.2'],
    ['63.14', '63.1'],
    ['-0.05', '-0.1'],
    ['-0.04', '0.0'],
    ['0.00', '0.0'],
    ['99.95', '100.0'],
    ['99.94', '99.9'],
    ['9007199254740993.15', '9007199254740993.2'],
  ])('%s → %s with 1 decimal', (sent, shown) => expect(shorten(sent, 1)).toBe(shown));
  it.each([
    ['0.49', '0'],
    ['59.50', '60'],
    ['90.50', '91'],
    ['-0.50', '-1'],
  ])('%s → %s with 0 decimals', (sent, shown) => expect(shorten(sent, 0)).toBe(shown));
  it('only decimal strings', () => {
    expect(isDec('12.00')).toBe(true);
    expect(isDec('1e3')).toBe(false);
    expect(isDec(12)).toBe(false);
    expect(() => shorten('abc', 1)).toThrow();
  });
});

describe('separators are put into the digits', () => {
  it('Indian grouping in en / hi / mr, Latin digits', () => {
    expect(localizeDec('1234567.50', 'en-IN')).toBe('12,34,567.50');
    expect(localizeDec('-1234.5', 'hi-IN-u-nu-latn')).toBe('-1,234.5');
    expect(localizeDec('999', 'mr-IN-u-nu-latn')).toBe('999');
    expect(localizeDec('9007199254740993.2', 'en-IN')).toBe('9,00,71,99,25,47,40,993.2');
  });
  it('minutes as hours and minutes without binary numbers', () => {
    expect(minutesParts('105')).toEqual({ negative: false, hours: '1', minutes: '45' });
    expect(minutesParts('-59')).toEqual({ negative: true, hours: '0', minutes: '59' });
  });
});

describe('a figure on a tile, by unit', () => {
  const ctx = (): FigureCtx => ({ t: (k, o) => i18n.t(k, o), tag: 'en-IN', currency: 'INR' });
  beforeAll(() => i18n.changeLanguage('en'));
  it.each([
    ['100.00', 'PERCENT', '100.0 %'],
    ['12.35', 'DISTANCE', '12.4 km'],
    ['19.00', 'COUNT', '19'],
    ['4.50', 'COUNT', '4.5'],
    ['105.00', 'DURATION', '1 h 45 min'],
    ['44.50', 'DURATION', '45 min'],
  ] as const)('%s %s → %s', (v, unit, shown) => expect(tileFigure(v, unit, ctx())).toBe(shown));
  it('money is not shortened: 2 decimals in the currency format', () => {
    const s = tileFigure('2400.75', 'CURRENCY', ctx());
    expect(s).toContain('2,400.75');
    expect(s).toContain('₹');
    expect(tileFigure('-2400.75', 'CURRENCY', ctx()).startsWith('-')).toBe(true);
  });
  it('the screen reader gets the unshortened figure', () => {
    expect(fullFigure('63.15', 'PERCENT', ctx())).toBe('63.15 %');
  });
  it('the base "12 of 19" and the change by unit', () => {
    expect(baseText({ numerator: '12.00', denominator: '19.00' }, ctx())).toBe('12 of 19');
    expect(baseText({}, ctx())).toBeNull();
    expect(changeOf({ unit: 'PERCENT', direction: 'UP', changePoints: '3.16' }, ctx())).toEqual({ text: 'up 3.2 points', up: true, good: true });
    expect(changeOf({ unit: 'CURRENCY', direction: 'UP', changePct: '-25.00' }, ctx())).toEqual({ text: 'down 25.0 %', up: false, good: false });
    expect(changeOf({ unit: 'COUNT', direction: 'DOWN', changePct: '-25.00' }, ctx())!.good).toBe(true);
    expect(changeOf({ unit: 'COUNT', direction: 'NONE', changePct: '10.00' }, ctx())!.good).toBeNull();
    expect(changeOf({ unit: 'COUNT', direction: 'UP', changePct: null }, ctx())).toBeNull();
    expect(changeOf({ unit: 'COUNT', direction: 'UP', changePct: '0.04' }, ctx())).toBeNull();
  });
});

describe('answers are read as sent', () => {
  it('a value without a base, and one the phone cannot read, do not break the card', () => {
    const noBase = { code: 'visit_adherence_pct', label: 'Visit adherence %', unit: 'PERCENT', direction: 'UP', value: null, reason: 'NO_BASE', numerator: '0.00', denominator: '0.00', definitionVersion: 2, previous: '50.00', previousPeriod: { from: '2027-01-04', to: '2027-01-10' }, changePoints: null };
    expect(kpiValueSchema.parse(noBase)).toMatchObject({ value: null, reason: 'NO_BASE', previous: '50.00' });
    const all = kpiValuesSchema.parse({
      subject: { kind: 'ME' }, period: { from: '2027-01-11', to: '2027-01-17', kind: 'WEEK', running: false, closed: true }, currency: 'INR',
      generatedAt: '2027-01-18T05:00:00Z', asOf: '2027-01-18T05:00:00Z', items: [noBase, { code: 'x', unit: 'SOMETHING_NEW', value: '1.00' }], omitted: [],
    });
    expect(all.items.map((i) => i.code)).toEqual(['visit_adherence_pct']);
    expect(showsAsOf(all)).toBe(false);
    expect(showsAsOf({ ...all, asOf: '2027-01-18T04:00:00Z' })).toBe(true);
  });
});
