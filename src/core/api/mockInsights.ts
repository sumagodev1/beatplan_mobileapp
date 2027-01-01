/**
 * PHASE11 §8.2a / §8.2b mock of the phone's figure routes (until B4a/B5 are on the server): KPI values and the
 * breakdown by people of the caller's team, and the team filter. Same rules as the contract where the phone can see
 * them: the surface keys (403 without), unknown codes → UNKNOWN_KPI, the team filter only with an offered id (404),
 * figures as `Dec` strings, "not known" never 0, and §2.8b for the distance: without ORG scope a person who left the
 * team is not counted and the value says `hiddenPeople`. Labels are English (the server sends the person's language).
 * The mock is the server here: it may add and divide; the phone never does.
 */
import type { KpiLimits } from '../targets';
import { ApiError } from './types';
import { MOCK_TEAM } from './mockTeam';
import type { FilterOptions, KpiOptionsQuery, KpiBreakdownRequest, KpiValuesRequest } from '../insights/teamFigures';
import type { KpiBreakdown, KpiUnit, KpiValue, KpiValues } from '../insights/kpi';

type Def = { label: string; unit: KpiUnit; direction: 'UP' | 'DOWN' | 'NONE'; kind: 'SUM' | 'RATIO'; gps?: true };
const DEFS: Record<string, Def> = {
  planned_visits: { label: 'Planned visits', unit: 'COUNT', direction: 'NONE', kind: 'SUM' },
  completed_visits: { label: 'Completed visits', unit: 'COUNT', direction: 'UP', kind: 'SUM' },
  pending_visits: { label: 'Pending visits', unit: 'COUNT', direction: 'DOWN', kind: 'SUM' },
  missed_visits: { label: 'Missed visits', unit: 'COUNT', direction: 'DOWN', kind: 'SUM' },
  visit_adherence_pct: { label: 'Visit adherence %', unit: 'PERCENT', direction: 'UP', kind: 'RATIO' },
  productive_visit_pct: { label: 'Productive visit %', unit: 'PERCENT', direction: 'UP', kind: 'RATIO' },
  distance_travelled: { label: 'Distance travelled', unit: 'DISTANCE', direction: 'NONE', kind: 'SUM', gps: true },
};
const TEAMS = [{ id: 'team-east', code: 'EAST', name: 'Nashik East' }];
/** Somebody who left the manager's team this week: in the team figures of ORG scope only (§2.8b). */
const LEFT = { id: 'u-9', name: 'Kiran More' };
const DAYS: Record<string, number> = { TODAY: 1, THIS_WEEK: 5, THIS_MONTH: 22 };

const dec = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
/** Small fixed numbers per person (a hash of the id, never random): the same answer on every call. */
function seed(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 997;
  return h;
}
type Parts = { planned: number; completed: number; pending: number; missed: number; productive: number; km: number };
function partsOf(userId: string, preset: string): Parts {
  const d = DAYS[preset] ?? 1;
  const s = seed(userId);
  const planned = (6 + (s % 4)) * d;
  const missed = (s % 2) * d;
  const pending = preset === 'TODAY' ? 2 + (s % 2) : 0;
  const completed = planned - missed - pending;
  return { planned, completed, pending, missed, productive: Math.max(0, completed - (s % 3) * d), km: (18 + (s % 13)) * d };
}
const add = (a: Parts, b: Parts): Parts => ({ planned: a.planned + b.planned, completed: a.completed + b.completed, pending: a.pending + b.pending, missed: a.missed + b.missed, productive: a.productive + b.productive, km: a.km + b.km });
const ZERO: Parts = { planned: 0, completed: 0, pending: 0, missed: 0, productive: 0, km: 0 };

function valueOf(code: string, p: Parts, hidden: boolean): KpiValue {
  const d = DEFS[code]!;
  const head = { code, label: d.label, unit: d.unit, direction: d.direction, definitionVersion: 1 };
  const ratio = (num: number, den: number): KpiValue =>
    den > 0 ? { ...head, value: dec((100 * num) / den), numerator: dec(num), denominator: dec(den) } : { ...head, value: null, reason: 'NO_BASE' };
  switch (code) {
    case 'visit_adherence_pct':
      return ratio(p.completed, p.planned);
    case 'productive_visit_pct':
      return ratio(p.productive, p.completed);
    case 'distance_travelled':
      // §2.8b: nobody who counts had a value → SCOPE; somebody left out → hiddenPeople on the value
      if (hidden && p.km === 0) return { ...head, value: null, reason: 'SCOPE', hiddenPeople: true };
      return { ...head, value: dec(p.km), ...(hidden ? { hiddenPeople: true as const } : {}) };
    default:
      return { ...head, value: dec(p[code.replace('_visits', '') as 'planned' | 'completed' | 'pending' | 'missed']) };
  }
}

type Caller = { id: string; permissions: readonly string[] };
export function createMockInsights(deps: { user: () => Promise<Caller>; now: () => number }) {
  const KEYS = ['dashboard.team.view', 'dashboard.org.view'];
  async function guard() {
    const u = await deps.user();
    if (!KEYS.some((k) => u.permissions.includes(k))) throw new ApiError('FORBIDDEN', 'You do not have access to this function', false, { permission: KEYS[0], anyOf: KEYS }, 403);
    const org = u.permissions.includes('dashboard.org.view');
    // the people open to the caller today: the manager's team, or everybody in the field with ORG scope
    const people = MOCK_TEAM.filter((p) => (org ? p.managerId !== null && p.id !== u.id : p.managerId === u.id));
    return { u, org, people };
  }
  function checkCodes(codes: readonly string[]) {
    const unknown = codes.filter((c) => !DEFS[c]);
    // UNKNOWN_KPI (§8.2a) is not in the phone's error codes until B4a's openapi.json: VALIDATION_FAILED with its issue code
    if (unknown.length) throw new ApiError('VALIDATION_FAILED', 'Unknown KPI', false, unknown.map((c) => ({ path: 'codes', code: 'UNKNOWN_KPI', params: { code: c } })), 400);
  }
  function checkTeam(teamId: string | undefined) {
    if (teamId && !TEAMS.some((t) => t.id === teamId)) throw new ApiError('NOT_FOUND', 'Team not found', false, undefined, 404);
  }
  const head = (preset: string, subject: { kind: string; id?: string; name?: string }) => {
    const at = new Date(deps.now()).toISOString();
    const today = at.slice(0, 10);
    return { subject, period: { from: today, to: today, kind: preset === 'TODAY' ? 'DAY' : preset === 'THIS_WEEK' ? 'WEEK' : 'MONTH', preset, running: true, closed: false }, currency: 'INR', generatedAt: at, asOf: at, omitted: [] };
  };
  return {
    async kpiValues(body: KpiValuesRequest): Promise<KpiValues> {
      const { org, people, u } = await guard();
      checkCodes(body.codes);
      checkTeam(body.filters?.teamId);
      const sum = people.reduce((a, p) => add(a, partsOf(p.id, body.period.preset)), ZERO);
      const leftOut = !org && body.period.preset !== 'TODAY';
      const withLeft = leftOut ? sum : add(sum, body.period.preset === 'TODAY' ? ZERO : partsOf(LEFT.id, body.period.preset));
      const items = body.codes.map((c) => {
        const v = valueOf(c, DEFS[c]!.gps ? (leftOut ? sum : withLeft) : withLeft, DEFS[c]!.gps === true && leftOut);
        return body.compare ? { ...v, previous: null, changePct: null, changePoints: null } : v;
      });
      const hidden = items.some((i) => i.hiddenPeople);
      return { ...head(body.period.preset, org ? { kind: 'ORG' } : { kind: 'NODE', id: `node-${u.id}`, name: 'My team' }), items, ...(hidden ? { hiddenPeople: true as const } : {}) } as KpiValues;
    },
    /** GET /kpis?own=true (no key needed about oneself); limits as in the server's seed. */
    ownKpis: async (): Promise<KpiLimits[]> => [
      ...Object.entries(DEFS).map(([code, d]) => ({ code, direction: d.direction, thresholds: null })),
      { code: 'target_achievement_pct', direction: 'UP', thresholds: { good: 100, warn: 75 } },
    ],
    async kpiBreakdown(body: KpiBreakdownRequest): Promise<KpiBreakdown> {
      const { org, people, u } = await guard();
      checkCodes(body.codes);
      checkTeam(body.filters?.teamId);
      const all = [...people].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      const start = (body.page - 1) * body.pageSize;
      const rows = all.slice(start, start + body.pageSize).map((p) => ({
        key: { kind: 'USER' as const, id: p.id, code: p.employeeCode, name: p.name },
        values: body.codes.map((c) => valueOf(c, partsOf(p.id, body.period.preset), false)),
      }));
      const sum = all.reduce((a, p) => add(a, partsOf(p.id, body.period.preset)), ZERO);
      const leftOut = !org && body.period.preset !== 'TODAY';
      const totals = body.codes.map((c) => valueOf(c, sum, DEFS[c]!.gps === true && leftOut));
      return {
        ...head(body.period.preset, org ? { kind: 'ORG' } : { kind: 'NODE', id: `node-${u.id}`, name: 'My team' }),
        columns: body.codes.map((c) => ({ code: c, label: DEFS[c]!.label, unit: DEFS[c]!.unit, direction: DEFS[c]!.direction })),
        rows,
        totals,
        pagination: { page: body.page, pageSize: body.pageSize, total: all.length },
        // the one who left had work in the team: not in this list (with ORG scope never)
        ...(leftOut ? { hiddenPeople: true as const } : {}),
      } as KpiBreakdown;
    },
    async filterOptions(q: KpiOptionsQuery): Promise<FilterOptions> {
      await guard();
      if (q.kind !== 'TEAM') return { available: false, items: [], page: 1, hasMore: false };
      const term = (q.q ?? '').toLowerCase();
      return { available: true, items: TEAMS.filter((t) => !term || t.name.toLowerCase().includes(term) || t.code.toLowerCase().includes(term)), page: 1, hasMore: false };
    },
  };
}
