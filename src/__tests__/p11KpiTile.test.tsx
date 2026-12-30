/**
 * PHASE11 §10: one KPI tile in en / hi / mr × light / dark — the figure shortened, the base, the change with its
 * arrow, "Before" without a change, "—" with its reason, read out with the unshortened figure; no raw keys.
 */
import * as RN from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { kpiBreakdownSchema, kpiValueSchema, kpiValuesSchema, listHidesPeople, type KpiValue } from '../core/insights/kpi';
import { KpiTile } from '../ui/insights/kpiTile';

beforeAll(() => warmUpReactNative(), 30_000);
afterEach(() => act(async () => void (await i18n.changeLanguage('en'))));

const kpi = (over: Partial<KpiValue> = {}): KpiValue => ({
  code: 'visit_adherence_pct', label: 'Visit adherence %', unit: 'PERCENT', direction: 'UP', value: '63.15', numerator: '12.00', denominator: '19.00', definitionVersion: 2,
  previous: '60.00', changePoints: '3.15', ...over,
});

describe('KPI tile', () => {
  it('figure, base and change; read out unshortened', () => {
    render(<KpiTile kpi={kpi()} currency="INR" web />);
    expect(screen.getByTestId('kpi-visit_adherence_pct-value')).toHaveTextContent('63.2 %');
    expect(screen.getByTestId('kpi-visit_adherence_pct-base')).toHaveTextContent('12 of 19');
    expect(screen.getByTestId('kpi-visit_adherence_pct-change')).toHaveTextContent('▲ up 3.2 points');
    expect(screen.getByTestId('kpi-visit_adherence_pct').props.accessibilityLabel).toContain('63.15 %');
  });
  it('no change: "Before" without an arrow', () => {
    render(<KpiTile kpi={kpi({ changePoints: null })} currency="INR" web />);
    expect(screen.getByTestId('kpi-visit_adherence_pct-previous')).toHaveTextContent('Before: 60.0 %');
    expect(screen.queryByTestId('kpi-visit_adherence_pct-change')).toBeNull();
  });
  it('P11-K77: a comparison that only the web shows says so; another missing one, or a figure without a value, says nothing', () => {
    const none = { changePoints: null, previous: null } as const;
    const web = i18n.t('insights.previousWebOnly');
    const read = kpiValueSchema.parse({ ...kpi(none), previousReason: 'WEB_ONLY' });
    const r = render(<KpiTile kpi={read} currency="INR" web />);
    expect(screen.getByTestId('kpi-visit_adherence_pct-previous-web')).toHaveTextContent(web);
    expect(screen.getByTestId('kpi-visit_adherence_pct').props.accessibilityLabel).toContain(web);
    for (const over of [{ ...none, previousReason: 'RETENTION' }, none, { ...none, previousReason: 'WEB_ONLY', value: null, reason: 'BUILDING' }, { previousReason: 'WEB_ONLY' }] as Partial<KpiValue>[]) {
      r.rerender(<KpiTile kpi={kpi(over)} currency="INR" web />);
      expect(screen.queryByText(web)).toBeNull();
    }
    // who may sign in on the phone only is not sent to the web
    r.rerender(<KpiTile kpi={read} currency="INR" web={false} />);
    expect(screen.getByTestId('kpi-visit_adherence_pct-previous-web')).toHaveTextContent(i18n.t('insights.previousNotHere'));
    expect(screen.getByTestId('kpi-visit_adherence_pct').props.accessibilityLabel).not.toContain(web);
    // a reason of a newer server is no reason to lose the figure
    expect(kpiValueSchema.parse({ ...kpi(none), previousReason: 'NEWER' })).toMatchObject({ value: '63.15', previousReason: undefined });
  });
  it.each([
    ['NO_BASE', 'insights.noBase'],
    ['BUILDING', 'insights.building'],
    ['RETENTION', 'insights.retention'],
  ] as const)('no value (%s): "—" and its reason, never 0', (reason, key) => {
    render(<KpiTile kpi={kpi({ value: null, reason, changePoints: null })} currency="INR" web />);
    expect(screen.getByTestId('kpi-visit_adherence_pct-value')).toHaveTextContent('—');
    expect(screen.getByTestId('kpi-visit_adherence_pct-reason')).toHaveTextContent(i18n.t(key));
    expect(screen.queryByTestId('kpi-visit_adherence_pct-base')).toBeNull();
  });
  it('C54: a GPS figure without people the caller can\'t see says so beside the value', () => {
    render(<KpiTile kpi={kpi({ code: 'distance_travelled', unit: 'DISTANCE', value: '30.00', numerator: undefined, denominator: undefined, changePoints: null, previous: null, hiddenPeople: true })} currency="INR" web />);
    expect(screen.getByTestId('kpi-distance_travelled-value')).toHaveTextContent('30.0 km');
    expect(screen.getByTestId('kpi-distance_travelled-hidden')).toHaveTextContent(i18n.t('insights.hiddenPeopleGps'));
    expect(screen.getByTestId('kpi-distance_travelled').props.accessibilityLabel).toContain(i18n.t('insights.hiddenPeopleGps'));
  });
  it('C55 PARTIAL: actual and target shown, no achievement, no number made from them', () => {
    render(<KpiTile kpi={kpi({ code: 'target_achievement_pct', value: null, reason: 'PARTIAL', numerator: '30.00', denominator: '100.00', changePoints: null, previous: null, hiddenPeople: true })} currency="INR" web />);
    expect(screen.getByTestId('kpi-target_achievement_pct-value')).toHaveTextContent('—');
    expect(screen.getByTestId('kpi-target_achievement_pct-reason')).toHaveTextContent(i18n.t('insights.targetPartial'));
    expect(screen.getByTestId('kpi-target_achievement_pct-base')).toHaveTextContent('30 of 100');
    expect(screen.queryByTestId('kpi-target_achievement_pct-hidden')).toBeNull();
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/30(\.0)? ?%/);
  });
  it('a list says people are missing only when a column still counts them (§8.2a)', () => {
    const v = (h?: true) => kpiValueSchema.parse({ code: 'c', label: 'C', unit: 'COUNT', direction: 'UP', value: '1.00', definitionVersion: 1, ...(h ? { hiddenPeople: true } : {}) });
    expect(listHidesPeople({ hiddenPeople: undefined, totals: [v()] })).toBe(false);
    expect(listHidesPeople({ hiddenPeople: true, totals: [v(true), v()] })).toBe(true);
    expect(listHidesPeople({ hiddenPeople: true, totals: [v(true), v(true)] })).toBe(false);
    const b = kpiBreakdownSchema.parse({
      subject: { kind: 'NODE', id: 'n' }, period: { from: '2026-12-21', to: '2026-12-27', kind: 'WEEK', running: false, closed: false }, currency: 'INR', generatedAt: 'x', asOf: 'x', omitted: [],
      columns: [{ code: 'c', label: 'C', unit: 'COUNT', direction: 'UP' }, { code: 'bad', unit: 'WHAT' }],
      rows: [{ key: { kind: 'USER', id: 'u1', code: null, name: 'Asha' }, values: [{ code: 'c', label: 'C', unit: 'COUNT', direction: 'UP', value: '2.00', definitionVersion: 1 }] }, { key: { kind: 'ELSE' }, values: [] }],
      totals: [{ code: 'c', label: 'C', unit: 'COUNT', direction: 'UP', value: '2.00', definitionVersion: 1 }], pagination: { page: 1, pageSize: 25, total: 1 }, hiddenPeople: true,
    });
    expect([b.columns.length, b.rows.length, b.hiddenPeople, listHidesPeople(b)]).toEqual([1, 1, true, true]);
  });
  it('v2.5 SCOPE: "—" and "Only people you can\'t see here had a value", nothing else; wins over missing parts', () => {
    render(<KpiTile kpi={kpi({ code: 'distance_km', unit: 'DISTANCE', value: null, reason: 'SCOPE', hiddenPeople: true, numerator: undefined, denominator: undefined, previous: null, changePct: null, changePoints: null, missingComponents: [{ code: 'x', label: 'X', reason: 'BUILDING' }] })} currency="INR" web />);
    expect(screen.getByTestId('kpi-distance_km-value')).toHaveTextContent('—');
    expect(screen.getByTestId('kpi-distance_km-reason')).toHaveTextContent("Only people you can't see here had a value");
    for (const part of ['base', 'change', 'previous', 'late', 'hidden']) expect(screen.queryByTestId(`kpi-distance_km-${part}`)).toBeNull();
  });
  it('not known is never 0: a missing, unreadable or unknown-reason value is "—" with no claim', () => {
    const raw = { code: 'sales', label: 'Sales', unit: 'CURRENCY', direction: 'UP', definitionVersion: 1 };
    for (const v of [{ ...raw }, { ...raw, value: 'abc' }, { ...raw, value: null, reason: 'SOMETHING_NEW' }]) {
      const parsed = kpiValueSchema.parse(v);
      expect([parsed.value, parsed.reason]).toEqual([null, undefined]);
      const r = render(<KpiTile kpi={parsed} currency="INR" web />);
      expect(screen.getByTestId('kpi-sales-value')).toHaveTextContent('—');
      expect(screen.queryByTestId('kpi-sales-reason')).toBeNull();
      r.unmount();
    }
    // calculated and nothing happened is a real 0
    render(<KpiTile kpi={kpiValueSchema.parse({ ...raw, value: '0.00' })} currency="INR" web />);
    expect(screen.getByTestId('kpi-sales-value')).toHaveTextContent('₹0.00');
  });
  it('trend points without a value stay gaps; a closed figure without its late value shows no "Now"', () => {
    const v = kpiValuesSchema.parse({
      subject: { kind: 'ME' }, period: { from: '2026-12-21', to: '2026-12-27', kind: 'WEEK', running: false, closed: true }, currency: 'INR',
      generatedAt: '2026-12-29T05:00:00Z', asOf: '2026-12-29T05:00:00Z', omitted: [{ code: 'distance_km', reason: 'SCOPE' }],
      items: [{ ...kpi(), value: null, reason: 'BUILDING', changedSinceClosure: true, current: '65.00', closedValueAvailable: false, trend: [{ from: '2026-12-21', to: '2026-12-21', value: '50.00' }, { from: '2026-12-22', to: '2026-12-22', value: null, reason: 'SCOPE' }] }],
    });
    expect(v.items[0]!.trend?.map((p) => [p.value, p.reason])).toEqual([['50.00', undefined], [null, 'SCOPE']]);
    expect(v.items[0]!.closedValueAvailable).toBe(false);
    render(<KpiTile kpi={v.items[0]!} currency="INR" web />);
    expect(screen.queryByTestId('kpi-visit_adherence_pct-late')).toBeNull();
  });
  it('a score with parts not ready names them', () => {
    render(<KpiTile kpi={kpi({ value: null, reason: 'BUILDING', missingComponents: [{ code: 'coverage_pct', label: 'Coverage %', reason: 'BUILDING' }] })} currency="INR" web />);
    expect(screen.getByTestId('kpi-visit_adherence_pct-reason')).toHaveTextContent(i18n.t('insights.notAvailable', { names: 'Coverage %' }));
  });
  it('changed after the week was closed: the closed figure, and the new one said', () => {
    render(<KpiTile kpi={kpi({ changedSinceClosure: true, current: '65.00' })} currency="INR" web />);
    expect(screen.getByTestId('kpi-visit_adherence_pct-late')).toHaveTextContent(i18n.t('insights.changedAfterClosure', { value: '65.0 %' }));
  });
  it.each(MATRIX)('%s %s: texts complete, Latin digits', async (lng, scheme) => {
    const spy = jest.spyOn(RN, 'useColorScheme').mockReturnValue(scheme);
    await act(async () => void (await i18n.changeLanguage(lng)));
    for (const k of [kpi(), kpi({ value: null, reason: 'NO_BASE', changePoints: null }), kpi({ value: null, reason: 'SCOPE', changePoints: null, previous: null }), kpi({ value: null, reason: 'PARTIAL', changePoints: null, previous: null }), kpi({ hiddenPeople: true }), kpi({ unit: 'DURATION', value: '105.00', numerator: undefined, denominator: undefined, changePoints: undefined, changePct: '-25.00' })]) {
      const v = render(<KpiTile kpi={k} currency="INR" web />);
      expect(rawKeysOnScreen()).toEqual([]);
      expect(JSON.stringify(screen.toJSON())).not.toMatch(/[०-९]/);
      v.unmount();
    }
    spy.mockRestore();
  });
});
