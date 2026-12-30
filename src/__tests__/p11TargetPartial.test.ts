/**
 * P11-C55 (contract §2.8b): a node target on a GPS measure with people left out answers `reason: "PARTIAL"`. The phone
 * shows actual and target and never an achievement or a gap — not even one that was sent, and it makes none itself.
 */
import { parseMyTargets } from '../core/targets';

const answer = (row: Record<string, unknown>) =>
  parseMyTargets({ periodKind: 'MONTH', periodId: 'p', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: 'December', asOf: null, items: [{ typeCode: 'DISTANCE', type: { code: 'DISTANCE', labels: { en: 'Distance' }, unit: 'COUNT' }, target: 100, planned: null, actual: 30, gap: 70, achievementPct: 30, ...row }] })!.items[0]!;

describe('target with people left out', () => {
  it('PARTIAL: actual and target, no achievement, no gap', () => {
    const r = answer({ reason: 'PARTIAL', hiddenPeople: true, gap: null, achievementPct: null });
    expect([r.target, r.actual, r.gap, r.achievementPct, r.partial, r.hiddenPeople]).toEqual([100, 30, null, null, true, true]);
  });
  it('PARTIAL with numbers sent anyway: still none shown', () => {
    const r = answer({ reason: 'PARTIAL' });
    expect([r.gap, r.achievementPct, r.partial]).toEqual([null, null, true]);
  });
  it('without a reason: the server figures as sent; an unknown reason changes nothing', () => {
    expect([answer({}).achievementPct, answer({}).partial]).toEqual([30, undefined]);
    expect(answer({ reason: 'SOMETHING' }).achievementPct).toBe(30);
  });
});
