/**
 * B4a (server phase-11-back-b4a 0ed6286 / aa7b2cc): real server answers for KPI-FIX steps 1 and 2a
 * (docs/generated/kpi-fix.json of the backend, sha256 11052cc5…, copied to src/testing/fixtures/kpi-fix.json) read
 * by the phone's own readers. The readers are lenient (a value / row / column that does not read is left out), so
 * every test also checks that nothing was left out.
 */
import fix from '../testing/fixtures/kpi-fix.json';
import { kpiBreakdownSchema, kpiValuesSchema } from '../core/insights/kpi';
import { parseFilterOptions, peopleRequest, teamOptionsQuery, valuesRequest, TEAM_FIGURE_CODES_FALLBACK } from '../core/insights/teamFigures';

type Entry = { name: string; as: string; method: string; path: string; request: Record<string, unknown> | null; status: number; response: Record<string, unknown> };
const steps = (fix as unknown as { steps: Record<string, Entry[]> }).steps;
const all = Object.entries(steps).flatMap(([step, es]) => es.map((e) => ({ ...e, step })));
const ok = (re: RegExp) => all.filter((e) => e.status === 200 && re.test(e.path));
const len = (x: unknown) => (Array.isArray(x) ? x.length : 0);

describe('KPI-FIX answers read by the phone', () => {
  it.each(ok(/\/kpis\/values$/).map((e) => [`${e.step} ${e.name}`, e] as const))('values %s: every value is read', (_n, e) => {
    const r = kpiValuesSchema.safeParse(e.response);
    expect(r.success).toBe(true);
    expect(r.data!.items).toHaveLength(len(e.response.items));
    expect(r.data!.omitted).toHaveLength(len(e.response.omitted));
  });
  it.each(ok(/\/kpis\/breakdown$/).map((e) => [`${e.step} ${e.name}`, e] as const))('breakdown %s: every row, column and total is read', (_n, e) => {
    const r = kpiBreakdownSchema.safeParse(e.response);
    expect(r.success).toBe(true);
    expect(r.data!.rows).toHaveLength(len(e.response.rows));
    expect(r.data!.columns).toHaveLength(len(e.response.columns));
    expect(r.data!.totals).toHaveLength(len(e.response.totals));
    const rows = e.response.rows as { values: unknown[] }[];
    r.data!.rows.forEach((row, i) => expect(row.values).toHaveLength(len(rows[i]!.values)));
    expect(r.data!.pagination).toEqual(e.response.pagination ?? r.data!.pagination);
  });
  it.each(ok(/filter-options/).map((e) => [`${e.step} ${e.name}`, e] as const))('filter options %s: every option is read', (_n, e) => {
    const r = parseFilterOptions(e.response);
    expect(r).not.toBeNull();
    expect(r!.items).toHaveLength(len(e.response.items));
  });
  it('the refusals: 404 out of scope, 403 without the permission (the file keeps only the code)', () => {
    const refused = all.filter((e) => e.status !== 200).map((e) => [e.status, e.response.code]);
    expect(refused.length).toBeGreaterThan(0);
    for (const [status, code] of refused) expect(status === 404 ? code === 'NOT_FOUND' : status === 403 && code === 'FORBIDDEN').toBe(true);
  });
  it("the phone's requests have the fields the server's requests have", () => {
    const sent = all.filter((e) => e.request).map((e) => e.request!);
    const keys = new Set(sent.flatMap((r) => Object.keys(r)));
    const mine = [valuesRequest({ period: 'THIS_WEEK', teamId: null } as never, TEAM_FIGURE_CODES_FALLBACK), peopleRequest({ period: 'THIS_WEEK', teamId: null } as never, TEAM_FIGURE_CODES_FALLBACK)];
    for (const r of mine) for (const k of Object.keys(r)) expect([k, keys.has(k) || ['page', 'pageSize', 'sort', 'by', 'compare'].includes(k)]).toEqual([k, true]);
    expect(teamOptionsQuery(['visit_adherence_pct']).for).toBe('KPI');
  });
});
