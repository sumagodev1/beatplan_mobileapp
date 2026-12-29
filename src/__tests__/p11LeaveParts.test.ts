/** PHASE11 13.L1: leave parts in words (preview and a leave approval's `balanceParts`), never with a minus. */
import i18n from '../i18n';
import { leaveFigure, leavePartInWords, leaveYearLabel, readLeaveParts } from '../ui/leaveParts';
import { describeError } from '../core/api/errorText';
import { ApiError } from '../core/api/types';

const t = i18n.t.bind(i18n);
afterAll(() => i18n.changeLanguage('en'));

describe('leave parts', () => {
  it('reads only the full shape (an approval snapshot from another server version shows nothing half)', () => {
    expect(readLeaveParts([{ year: 2027, requested: 2, posted: 0, accrual: 1, carryForward: 2, available: 3 }])).toHaveLength(1);
    expect(readLeaveParts([{ year: 2027, available: 3 }])).toBeNull();
    expect(readLeaveParts('x')).toBeNull();
    expect(readLeaveParts([])).toBeNull();
  });
  it('en: the parts that are there, held days without a minus, nothing available said in words', async () => {
    await i18n.changeLanguage('en');
    expect(leavePartInWords({ year: 2027, requested: 3, posted: -1, accrual: 1.5, carryForward: 2.5, available: 3 }, t, 'en')).toBe(
      '2027: 3 available; 3 asked — 1 already taken or requested, 1.5 still to be added month by month, 2.5 to be carried over from the year before',
    );
    expect(leavePartInWords({ year: 2028, requested: 2, posted: 0, accrual: 0, carryForward: 0, available: 0 }, t, 'en')).toBe('2028: none available yet; 2 asked — 2 short');
    expect(leavePartInWords({ year: 2028, requested: 0, posted: 0, accrual: 0, carryForward: 0, available: 0 }, t, 'en')).toBe('2028: none available yet');
    expect(leaveFigure(-2, t, 'en')).toBe('2 short');
    expect(leaveFigure(4, t, 'en')).toBe('4');
  });
  it.each(['hi', 'mr'])('%s: translated, Latin digits, no minus, no raw key', async (lang) => {
    await i18n.changeLanguage(lang);
    const s = leavePartInWords({ year: 2027, requested: 3, posted: -1, accrual: 1.5, carryForward: 2.5, available: 3 }, t, lang);
    expect(s).toMatch(/[ऀ-ॿ]/);
    expect(s).not.toMatch(/[०-९]/);
    expect(s).not.toMatch(/-\s?\d|leave\.|\{\{/);
    expect(leaveFigure(-2, t, lang)).not.toContain('-');
  });
});

describe('82ebd02: the month the leave year begins in', () => {
  it('a leave year from April is said as 2026–27; a calendar year stays 2026', () => {
    expect(leaveYearLabel(2026, 4)).toBe('2026–27');
    expect(leaveYearLabel(2099, 4)).toBe('2099–00');
    expect(leaveYearLabel(2026, 1)).toBe('2026');
    expect(leaveYearLabel(2026, null)).toBe('2026');
  });
  it('the line per year and the refusal for a year not begun use it', async () => {
    await i18n.changeLanguage('en');
    expect(leavePartInWords({ year: 2027, requested: 0, posted: 3, accrual: 0, carryForward: 0, available: 3 }, t, 'en', false, 4)).toBe('2027–28: 3 available — 3 already added');
    const e = new ApiError('INSUFFICIENT_BALANCE', 'x', false, { reason: 'YEAR_NOT_OPENED', year: 2027, yearStartMonth: 4 }, 409);
    expect(describeError(e)).toEqual({ key: 'errors.INSUFFICIENT_BALANCE_yearNotOpened', params: { year: '2027–28' } });
  });
});

