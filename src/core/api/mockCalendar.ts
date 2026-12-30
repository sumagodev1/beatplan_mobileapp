/**
 * PHASE11 §7.1 / §7.2 mock of `GET /mobile/calendar` and `GET /mobile/map` (B9's shapes, docs/openapi.json of
 * phase-11-back-b9). Same rules as the server where the phone can see them: own calendar without keys; another person
 * only in the caller's team (else 404) and each layer with its own key and module (else in `omitted`); no calendar
 * layer at all for another person → 403 (the map: 200 with every layer omitted); at most 42 days; days after today NO_BASE except planned visits and tasks; a completed
 * visit at the customer (`at: 'CUSTOMER'`) unless the caller may see the person's location (own, or gps.timeline.view).
 * Numbers are small and fixed per person and day (a hash, never random). The mock is the server: the phone adds nothing.
 */
import { holdsKey } from '../authz';
import { addDays } from '../calendar';
import { ApiError } from './types';
import { MOCK_TEAM } from './mockTeam';
import { CALENDAR_LAYERS, CALENDAR_MAX_DAYS, isoWeekday, type CalendarAnswer, type CalendarLayer, type CalendarQuery, type PlaceOptionsQuery } from '../insights/calendar';
import { MAP_LAYERS, type LayerMapAnswer, type LayerMapQuery, type MapLayer, type MapLayerAnswer } from '../insights/layerMap';
import type { FilterOptions } from '../insights/teamFigures';

type Caller = { id: string; name: string; permissions: readonly string[] };
type Access = { key: string; module: string };
const CAL_ACCESS: Record<CalendarLayer, Access> = {
  planned_visits: { key: 'plan.record.view', module: 'beat_planning' },
  completed_visits: { key: 'visit.record.view', module: 'visits' },
  pending_visits: { key: 'plan.record.view', module: 'beat_planning' },
  tasks: { key: 'task.record.view', module: 'tasks' },
  leave: { key: 'att.record.view', module: 'attendance' },
  attendance: { key: 'att.record.view', module: 'attendance' },
};
const MAP_ACCESS: Record<MapLayer, { key: string; module: string | null }> = {
  customers: { key: 'customer.record.view', module: 'customers' },
  visits_planned: { key: 'plan.record.view', module: 'beat_planning' },
  visits_pending: { key: 'plan.record.view', module: 'beat_planning' },
  visits_completed: { key: 'visit.record.view', module: 'visits' },
  territories: { key: 'territory.node.view', module: null },
  beats: { key: 'beat.record.view', module: 'beat_planning' },
  geofences: { key: 'geofence.record.view', module: null },
};
/** A national holiday and Sunday off, as the organization's default calendar of the demo. */
const HOLIDAYS: Record<string, string> = { '2027-01-26': 'Republic Day', '2026-08-15': 'Independence Day', '2026-10-02': 'Gandhi Jayanti' };
const WEEKLY_OFF = 7;

function seed(s: string): number {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 9973;
  return h;
}
const days = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to && out.length <= CALENDAR_MAX_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
};
const notFound = () => new ApiError('NOT_FOUND', 'Not found', false, undefined, 404);
const forbidden = () => new ApiError('FORBIDDEN', 'You do not have access to this function', false, undefined, 403);
const invalid = (path: string) => new ApiError('VALIDATION_FAILED', 'Validation failed', false, [{ path, code: 'OUT_OF_RANGE' }], 400);

export function createMockCalendar(deps: { user: () => Promise<Caller>; modules: () => Promise<readonly string[]>; now: () => number }) {
  const today = () => new Date(deps.now()).toISOString().slice(0, 10);
  /** Somebody the caller may look at: the caller, or a member of the caller's team. */
  async function subjectOf(userId: string | undefined) {
    const u = await deps.user();
    if (!userId || userId === u.id) return { u, person: { id: u.id, name: u.name, code: null as string | null }, own: true };
    const p = MOCK_TEAM.find((x) => x.id === userId && x.managerId === u.id);
    if (!p) throw notFound();
    return { u, person: { id: p.id, name: p.name, code: p.employeeCode as string | null }, own: false };
  }

  function counts(userId: string, day: string, now: string) {
    const s = seed(`${userId}:${day}`);
    const off = isoWeekday(day) === WEEKLY_OFF || !!HOLIDAYS[day];
    const planned = off ? 0 : 3 + (s % 4);
    const missed = day < now && !off ? s % 2 : 0;
    const done = day < now ? planned - missed - (s % 3 === 0 ? 1 : 0) : day === now ? Math.min(planned, 1 + (s % 2)) : 0;
    return {
      planned,
      completed: Math.max(0, done),
      pending: day <= now ? Math.max(0, planned - Math.max(0, done)) : 0,
      missed,
      movedOn: day < now && s % 5 === 0 ? 1 : 0,
      tasks: s % 3 === 0 ? 1 : 0,
      leave: !off && s % 17 === 0 ? 1 : 0,
      attended: off || day > now ? 0 : 1,
    };
  }

  return {
    async calendar(q: CalendarQuery): Promise<CalendarAnswer> {
      if (q.from > q.to) throw invalid('to');
      if (days(q.from, q.to).length > CALENDAR_MAX_DAYS) throw invalid('to');
      const { u, person, own } = await subjectOf(q.userId);
      const modules = await deps.modules();
      const wanted = (q.layers ? q.layers.split(',') : [...CALENDAR_LAYERS]).filter((l): l is CalendarLayer => (CALENDAR_LAYERS as readonly string[]).includes(l));
      const omitted: CalendarAnswer['omitted'] = [];
      const layers: CalendarLayer[] = [];
      for (const l of CALENDAR_LAYERS.filter((x) => wanted.includes(x))) {
        const a = CAL_ACCESS[l];
        if (!modules.includes(a.module)) omitted.push({ layer: l, reason: 'MODULE' });
        else if (!own && !holdsKey(u.permissions, a.key)) omitted.push({ layer: l, reason: 'PERMISSION' });
        else layers.push(l);
      }
      if (!own && !layers.length && omitted.some((o) => o.reason === 'PERMISSION')) throw forbidden();
      const now = today();
      const out = days(q.from, q.to).map((date) => {
        const c = counts(person.id, date, now);
        const ahead = date > now;
        const n = (v: number) => String(v);
        const cell = (layer: CalendarLayer): CalendarAnswer['days'][number]['cells'][number] => {
          if (ahead && layer !== 'planned_visits' && layer !== 'tasks') return { layer, count: null, reason: 'NO_BASE' };
          switch (layer) {
            case 'planned_visits':
              return { layer, count: n(c.planned), ...(c.movedOn ? { movedOn: n(c.movedOn) } : {}), items: Array.from({ length: c.planned }, (_, i) => item('PLAN_ITEM', `${person.id}:${date}:p${i}`, `Customer ${1 + ((seed(date) + i) % 12)}`, date, 'PLANNED')) };
            case 'completed_visits':
              return { layer, count: n(c.completed), items: Array.from({ length: c.completed }, (_, i) => item('VISIT', `${person.id}:${date}:v${i}`, `Customer ${1 + ((seed(date) + i) % 12)}`, date, 'COMPLETED', `${date}T0${4 + i}:30:00.000Z`)) };
            case 'pending_visits':
              return { layer, count: n(c.pending), ...(c.missed ? { missed: n(c.missed) } : {}) };
            case 'tasks':
              return { layer, count: n(c.tasks), items: c.tasks ? [item('TASK', `${person.id}:${date}:t`, 'Collect pending payment', date, date < now ? 'DONE' : 'OPEN', `${date}T11:30:00.000Z`)] : [] };
            case 'leave':
              return { layer, count: n(c.leave), items: c.leave ? [item('LEAVE', `${person.id}:${date}:l`, 'Casual leave', date, 'APPROVED')] : [] };
            case 'attendance':
              // like the server: an attendance row has no title of its own, only the state's label
              return { layer, count: n(c.attended), items: c.attended ? [{ ...item('ATTENDANCE', `${person.id}:${date}:a`, '', date, 'PRESENT', `${date}T03:45:00.000Z`), stateLabel: 'Present' }] : [] };
          }
        };
        const offList = [
          ...(isoWeekday(date) === WEEKLY_OFF ? [{ kind: 'WEEKLY_OFF' as const, name: null, half: false, optional: false }] : []),
          ...(HOLIDAYS[date] ? [{ kind: 'HOLIDAY' as const, name: HOLIDAYS[date]!, half: false, optional: false }] : []),
        ];
        return { date, off: offList, cells: layers.map(cell) };
      });
      return {
        subject: own ? { kind: 'ME', id: person.id, code: null, name: person.name } : { kind: 'USER', id: person.id, code: person.code, name: person.name },
        from: q.from, to: q.to, today: now, weekStart: 1, calendarBasis: 'PERSON', mixed: false,
        layers, omitted, asOf: new Date(deps.now()).toISOString(), days: out,
      };
    },

    async layerMap(q: LayerMapQuery): Promise<LayerMapAnswer> {
      const caller = await deps.user();
      const modules = await deps.modules();
      const wanted = q.layers.split(',').filter((l): l is MapLayer => (MAP_LAYERS as readonly string[]).includes(l));
      // S1: module and key first; with none held the answer is the same whether the person exists or not
      const held = wanted.filter((l) => (!MAP_ACCESS[l].module || modules.includes(MAP_ACCESS[l].module!)) && holdsKey(caller.permissions, MAP_ACCESS[l].key));
      if (!held.length)
        return { date: q.date, layers: [], omitted: MAP_LAYERS.filter((l) => wanted.includes(l)).map((l) => ({ layer: l, reason: MAP_ACCESS[l].module && !modules.includes(MAP_ACCESS[l].module!) ? ('MODULE' as const) : ('PERMISSION' as const) })) };
      const { u, person, own } = await subjectOf(q.userId);
      const omitted: LayerMapAnswer['omitted'] = [];
      const layers: MapLayerAnswer[] = [];
      const gps = own || holdsKey(u.permissions, 'gps.timeline.view');
      const base = { lat: 19.9975, lng: 73.7898 };
      const at = (i: number) => ({ lat: base.lat + ((i * 37) % 23) * 0.002, lng: base.lng + ((i * 53) % 29) * 0.002 });
      for (const l of MAP_LAYERS.filter((x) => wanted.includes(x))) {
        const a = MAP_ACCESS[l];
        if (a.module && !modules.includes(a.module)) { omitted.push({ layer: l, reason: 'MODULE' }); continue; }
        if (!holdsKey(u.permissions, a.key)) { omitted.push({ layer: l, reason: 'PERMISSION' }); continue; }
        const none = { count: 0, items: [] as MapLayerAnswer['withoutPosition']['items'] };
        if (l === 'customers') {
          const points = Array.from({ length: 11 }, (_, i) => ({ id: `c-${i + 1}`, ...at(i), title: `Customer ${i + 1}`, link: { kind: 'CUSTOMER', id: `c-${i + 1}` } }));
          layers.push({ layer: l, total: points.length, points, withoutPosition: { count: 1, items: [{ id: 'c-12', title: 'Customer 12', link: { kind: 'CUSTOMER', id: 'c-12' } }] } });
        } else if (l === 'territories') {
          const ring = [[base.lng - 0.01, base.lat - 0.01], [base.lng + 0.06, base.lat - 0.01], [base.lng + 0.06, base.lat + 0.05], [base.lng - 0.01, base.lat + 0.05], [base.lng - 0.01, base.lat - 0.01]];
          layers.push({ layer: l, total: 1, shapes: [{ id: 'terr-nashik', title: 'Nashik', link: { kind: 'TERRITORY', id: 'terr-nashik' }, kind: 'POLYGON', geometry: { type: 'Polygon', coordinates: [ring] } }], withoutPosition: none });
        } else if (l === 'geofences') {
          layers.push({ layer: l, total: 1, shapes: [{ id: 'gf-office', title: 'Office', link: { kind: 'GEOFENCE', id: 'gf-office' }, kind: 'CIRCLE', center: base, radiusM: 150 }], withoutPosition: none });
        } else if (l === 'beats') {
          // B9 5828ac4 (L1): without the customers' key or module the beats come without stops, and the answer says why
          const stopsOpen = holdsKey(u.permissions, MAP_ACCESS.customers.key) && modules.includes(MAP_ACCESS.customers.module!);
          const beat = { id: 'beat-1', title: 'Nashik Road beat', link: { kind: 'BEAT', id: 'beat-1' } };
          layers.push(
            stopsOpen
              ? { layer: l, total: 1, paths: [{ ...beat, stops: [0, 1, 2, 3].map((i) => ({ id: `c-${i + 1}`, ...at(i), title: `Customer ${i + 1}` })) }], withoutPosition: none }
              : { layer: l, total: 0, paths: [], stopsHidden: true, withoutPosition: { count: 1, items: [beat] } },
          );
        } else {
          const c = (() => {
            const s = seed(`${person.id}:${q.date}`);
            return l === 'visits_completed' ? 1 + (s % 3) : l === 'visits_planned' ? 3 + (s % 3) : s % 2;
          })();
          const points = Array.from({ length: c }, (_, i) => {
            const spot = at(i + (l === 'visits_completed' ? 0 : 4));
            const id = `${l}-${person.id}-${i}`;
            if (l !== 'visits_completed') return { id, ...spot, title: `Customer ${i + 5}`, state: l === 'visits_pending' ? 'PENDING' : 'PLANNED', stateLabel: l === 'visits_pending' ? 'Pending' : 'Planned', link: { kind: 'PLAN_ITEM', id } };
            // §2.8b: own or with the timeline key at the check-in; otherwise at the customer (also without any position)
            return gps && i > 0
              ? { id, lat: spot.lat + 0.0004, lng: spot.lng + 0.0003, title: `Customer ${i + 1}`, state: 'COMPLETED', stateLabel: 'Completed', at: 'CHECK_IN' as const, link: { kind: 'VISIT', id } }
              : { id, ...spot, title: `Customer ${i + 1}`, state: 'COMPLETED', stateLabel: 'Completed', at: 'CUSTOMER' as const, link: { kind: 'VISIT', id } };
          });
          layers.push({ layer: l, total: points.length, points, withoutPosition: none });
        }
      }
      // B9 5828ac4 (S1): the map answers 200 with every layer omitted; it never tells whether the person exists
      return { date: q.date, layers, omitted };
    },

    /** §8.2b for=CALENDAR|MAP kind=EMPLOYEE: the people of the caller's team. */
    async personOptions(q: PlaceOptionsQuery): Promise<FilterOptions> {
      const u = await deps.user();
      const term = (q.q ?? '').toLowerCase();
      const people = MOCK_TEAM.filter((p) => p.managerId === u.id && (!term || p.name.toLowerCase().includes(term)));
      return { available: people.length > 0, items: people.map((p) => ({ id: p.id, code: p.employeeCode, name: p.name })), page: 1, hasMore: false };
    },
  };
}

function item(kind: 'VISIT' | 'PLAN_ITEM' | 'TASK' | 'LEAVE' | 'ATTENDANCE', id: string, title: string, date: string, state: string, time: string | null = null) {
  return { id, title, time, state, link: { kind, id, date } };
}
