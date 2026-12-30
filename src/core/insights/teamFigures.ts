/**
 * PHASE11 §10 / §12.1 P2: Team figures on the phone. The figures of the caller's team (the subject the server chooses,
 * §8.2a "Subject") with tiles, and the people of it (`by: PEOPLE`) with one row each. Both answers come from
 * `POST /mobile/kpis/values` and `/mobile/kpis/breakdown`; a team is chosen with `GET /mobile/filter-options` (§8.2b).
 * The phone calculates nothing: figures are shown as sent, read leniently (kpi.ts).
 *
 * Which KPIs: the MANAGER template's `kpi_row` comes with `GET /mobile/dashboard` (B5). Until the phone has that answer
 * it asks for the codes of the seeded MANAGER template (contract §7 row 5) plus the distance; a KPI the server does not
 * open for the caller comes back in `omitted` and is left out without a word (§8.2a).
 */
import { z } from 'zod';
import { hasAnyPermission, webChannelAllowed, type AuthzLike } from '../authz';
import { isModuleEnabled, type ModuleSet } from '../modules';
import { kpiBreakdownSchema, kpiValuesSchema, type KpiBreakdown, type KpiValues } from './kpi';
import type { PlaceOptionsQuery } from './calendar';

export const TEAM_FIGURE_PERIODS = ['TODAY', 'THIS_WEEK', 'THIS_MONTH'] as const;
export type TeamFigurePeriod = (typeof TEAM_FIGURE_PERIODS)[number];
/** Navigation seed `team-figures` (MOBILE_DRAWER): either key opens it; the server checks the scope of each figure. */
export const TEAM_FIGURES_PERMISSIONS = ['dashboard.team.view', 'dashboard.org.view'] as const;
/** §10 `openReports`: reports and exports stay on the web; only who can open them there is told so. */
export function hasReportsOnWeb(boot: (AuthzLike & { modules?: ModuleSet }) | null | undefined): boolean {
  return !!boot && webChannelAllowed(boot) && hasAnyPermission(boot, ['report.standard.view']) && isModuleEnabled(boot.modules, 'reports');
}
/** Until B5 names the template's widgets (DECISIONS P11-M67). */
export const TEAM_FIGURE_CODES_FALLBACK = ['planned_visits', 'completed_visits', 'pending_visits', 'missed_visits', 'visit_adherence_pct', 'productive_visit_pct', 'distance_travelled'] as const;
/** §8.2a: a breakdown takes 1–10 codes. */
const BREAKDOWN_MAX_CODES = 10;
export const PEOPLE_PAGE_SIZE = 25;

export type TeamFiguresQuery = { period: TeamFigurePeriod; teamId: string | null };
type Period = { preset: TeamFigurePeriod };
export type KpiValuesRequest = { codes: string[]; period: Period; compare?: 'PREVIOUS'; filters?: { teamId: string } };
export type KpiBreakdownRequest = {
  codes: string[];
  period: Period;
  by: 'PEOPLE';
  filters?: { teamId: string };
  sort: { by: 'NAME'; dir: 'ASC' };
  page: number;
  pageSize: number;
};
export type KpiOptionsQuery = { for: 'KPI'; key: string; kind: 'TEAM'; q?: string; page: number; pageSize: number };
/** §8.2b: the KPI team filter, or a person of the calendar / map (P3, core/insights/calendar). */
export type FilterOptionsQuery = KpiOptionsQuery | PlaceOptionsQuery;

const filters = (q: TeamFiguresQuery) => (q.teamId ? { filters: { teamId: q.teamId } } : {});
export function valuesRequest(q: TeamFiguresQuery, codes: readonly string[]): KpiValuesRequest {
  return { codes: [...codes], period: { preset: q.period }, compare: 'PREVIOUS', ...filters(q) };
}
export function peopleRequest(q: TeamFiguresQuery, codes: readonly string[], page = 1): KpiBreakdownRequest {
  return { codes: codes.slice(0, BREAKDOWN_MAX_CODES), period: { preset: q.period }, by: 'PEOPLE', ...filters(q), sort: { by: 'NAME', dir: 'ASC' }, page, pageSize: PEOPLE_PAGE_SIZE };
}
export function teamOptionsQuery(codes: readonly string[], q?: string | null): KpiOptionsQuery {
  return { for: 'KPI', key: codes.join(','), kind: 'TEAM', ...(q ? { q } : {}), page: 1, pageSize: 20 };
}

/** One answer kept on the phone: the tiles and the first page of people (null when the list was not open). */
export type TeamFigures = { values: KpiValues; people: KpiBreakdown | null };
export const teamFiguresSchema = z.object({ values: kpiValuesSchema, people: kpiBreakdownSchema.nullable().catch(null) });
export function parseTeamFigures(raw: unknown): TeamFigures | null {
  const r = teamFiguresSchema.safeParse(raw);
  return r.success ? r.data : null;
}
export function parseBreakdown(raw: unknown): KpiBreakdown | null {
  const r = kpiBreakdownSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** §8.2b FilterOptions; `available: false` → the screen leaves the picker out. Options that do not read are left out. */
const option = z.object({ id: z.string().min(1), code: z.string().nullable().catch(null), name: z.string().catch(''), path: z.string().optional().catch(undefined), inactive: z.literal(true).optional().catch(undefined) });
export const filterOptionsSchema = z.object({
  available: z.boolean(),
  items: z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => {
    const p = option.safeParse(x);
    return p.success ? [p.data] : [];
  })),
  page: z.number().int().catch(1),
  hasMore: z.boolean().catch(false),
});
export type FilterOptions = z.infer<typeof filterOptionsSchema>;
export function parseFilterOptions(raw: unknown): FilterOptions | null {
  const r = filterOptionsSchema.safeParse(raw);
  return r.success ? r.data : null;
}
