/** PHASE11 13.L1: leave parts in words (preview and a leave approval's `balanceParts`), never with a minus. */
import i18n from '../i18n';
import { leaveFigure, leavePartInWords, readLeaveParts } from '../ui/leaveParts';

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
