/**
 * PHASE11 §7.2 / §10 / P3: map layers on the phone from `GET /mobile/map` (B9) — customers, visits of a day by state,
 * territories, beats and geofences, each with its own key, module and scope on the server (a layer it leaves out comes
 * back in `omitted`). The last answer per day, person and layers is kept for offline (shown with the time it was read;
 * the authz version is in its key, and a no-access answer removes it).
 *
 * A completed visit is drawn where the server puts it. `at: 'CUSTOMER'` means "drawn at the customer's place": it is the
 * same whether the visit had no check-in position or one the caller may not see (§2.8b, P11-B9-3), so the phone says
 * nothing more about it. Google Roads is not used (P11-MAP7). Read leniently: an unknown layer or object is left out.
 */
import { z } from 'zod';
import { hasAnyPermission, type AuthzLike } from '../authz';
import { isModuleEnabled, type ModuleSet } from '../modules';
import type { MapPoint, MapTone } from '../map/provider';

export const MAP_LAYERS = ['customers', 'visits_planned', 'visits_completed', 'visits_pending', 'territories', 'beats', 'geofences'] as const;
export type MapLayer = (typeof MAP_LAYERS)[number];
/** Layers asked for when the screen opens: the day's work and the customers. Shapes are one tap away. */
export const DEFAULT_MAP_LAYERS: readonly MapLayer[] = ['customers', 'visits_planned', 'visits_completed', 'visits_pending'];
/** The view key and the module of each layer, as on the server (§7.2, map-layers.ts); null: no module of its own. */
export const MAP_LAYER_KEYS: Readonly<Record<MapLayer, { key: string; module: string | null }>> = {
  customers: { key: 'customer.record.view', module: 'customers' },
  visits_planned: { key: 'plan.record.view', module: 'beat_planning' },
  visits_completed: { key: 'visit.record.view', module: 'visits' },
  visits_pending: { key: 'plan.record.view', module: 'beat_planning' },
  territories: { key: 'territory.node.view', module: null },
  beats: { key: 'beat.record.view', module: 'beat_planning' },
  geofences: { key: 'geofence.record.view', module: null },
};
/**
 * May this person see at least one layer? Look on the simulator (2026-12-30): somebody without one got "Show on the map"
 * in their own calendar and then a map with nothing but "you don't have access"; their own route is under Map. The way to
 * the map and the map itself ask here.
 */
export function canSeeLayerMap(boot: (AuthzLike & { modules?: ModuleSet }) | null | undefined): boolean {
  return MAP_LAYERS.some((l) => hasAnyPermission(boot, [MAP_LAYER_KEYS[l].key]) && isModuleEnabled(boot?.modules, MAP_LAYER_KEYS[l].module));
}
export const POINT_LAYERS: readonly MapLayer[] = ['customers', 'visits_planned', 'visits_completed', 'visits_pending'];

const layer = z.enum(MAP_LAYERS);
const lenientList = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => {
    const p = item.safeParse(x);
    return p.success ? [p.data as z.infer<T>] : [];
  }));
const num = z.number().finite();
const link = z.object({ kind: z.string(), id: z.string() });

const pointSchema = z.object({
  id: z.string().min(1),
  lat: num,
  lng: num,
  title: z.string().catch(''),
  state: z.string().optional().catch(undefined),
  /** B9: the state in the organization's own words and the caller's language (customer status, visit state) */
  stateLabel: z.string().optional().catch(undefined),
  at: z.enum(['CHECK_IN', 'CUSTOMER']).optional().catch(undefined),
  link,
});
const shapeSchema = z.object({
  id: z.string().min(1),
  title: z.string().catch(''),
  link,
  kind: z.enum(['POLYGON', 'CIRCLE']),
  geometry: z.unknown().optional(),
  center: z.object({ lat: num, lng: num }).optional().catch(undefined),
  radiusM: num.optional().catch(undefined),
});
const pathSchema = z.object({
  id: z.string().min(1),
  title: z.string().catch(''),
  link,
  stops: lenientList(z.object({ id: z.string(), lat: num, lng: num, title: z.string().catch('') })),
});
export const mapLayerSchema = z.object({
  layer,
  /** null: the server's number could not be read ("—" on screen, never 0) */
  total: z.number().int().nullable().catch(null),
  points: lenientList(pointSchema).optional(),
  clusters: lenientList(z.object({ lat: num, lng: num, count: z.number().int() })).optional(),
  shapes: lenientList(shapeSchema).optional(),
  paths: lenientList(pathSchema).optional(),
  /** B9 5828ac4: more than 2 000 shapes or beats in the box; only the first 2 000 by name came, `total` is the true one. */
  truncated: z.literal(true).optional().catch(undefined),
  /** Beats without stops because the caller may not see customers (not because their customers have no position). */
  stopsHidden: z.literal(true).optional().catch(undefined),
  withoutPosition: z
    .object({ count: z.number().int().nullable().catch(null), items: lenientList(z.object({ id: z.string(), title: z.string().catch(''), state: z.string().optional().catch(undefined), stateLabel: z.string().optional().catch(undefined), link })) })
    .catch({ count: null, items: [] }),
});
export type MapLayerAnswer = z.infer<typeof mapLayerSchema>;
export type MapShape = NonNullable<MapLayerAnswer['shapes']>[number];
export type MapPath = NonNullable<MapLayerAnswer['paths']>[number];
export const mapAnswerSchema = z.object({
  date: z.string(),
  layers: lenientList(mapLayerSchema),
  omitted: lenientList(z.object({ layer, reason: z.enum(['PERMISSION', 'MODULE', 'SCOPE']) })),
});
export type LayerMapAnswer = z.infer<typeof mapAnswerSchema>;
export function parseLayerMap(raw: unknown): LayerMapAnswer | null {
  const r = mapAnswerSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export type LayerMapQuery = { layers: string; date: string; userId?: string; bbox?: string };
export function layerMapQuery(layers: readonly MapLayer[], date: string, userId: string | null): LayerMapQuery {
  const ordered = MAP_LAYERS.filter((l) => layers.includes(l));
  return { layers: ordered.join(','), date, ...(userId ? { userId } : {}) };
}

const TONE: Record<MapLayer, MapTone> = {
  customers: 'neutral',
  visits_planned: 'primary',
  visits_completed: 'success',
  visits_pending: 'warning',
  territories: 'neutral',
  beats: 'primary',
  geofences: 'neutral',
};
export function toneOf(l: MapLayer): MapTone {
  return TONE[l];
}

/** The pins of the point layers: one per object, or one per cluster of the server's grid (above 2 000 in the box). */
export function pinsOf(answer: LayerMapAnswer, label: (l: MapLayer, n?: number) => string): MapPoint[] {
  return answer.layers.flatMap((l) => {
    if (l.clusters?.length)
      return l.clusters.map((c, i) => ({ id: `${l.layer}:cluster:${i}`, lat: c.lat, lng: c.lng, title: label(l.layer, c.count), tone: toneOf(l.layer) }));
    // the layer says what it is; the server's text says its state, as the organization names it (never the code)
    return (l.points ?? []).map((p) => ({ id: `${l.layer}:${p.id}`, lat: p.lat, lng: p.lng, title: p.title, detail: p.stateLabel ? `${label(l.layer)} · ${p.stateLabel}` : label(l.layer), tone: toneOf(l.layer) }));
  });
}
/** Does an answer say something about every asked layer (came, or left out with a reason)? */
export function holdsLayers(answer: LayerMapAnswer, layers: readonly MapLayer[]): boolean {
  const known = new Set<MapLayer>([...answer.layers.map((l) => l.layer), ...answer.omitted.map((o) => o.layer)]);
  return layers.every((l) => known.has(l));
}
/** An answer cut to the asked layers: a copy with more layers answers a question with fewer (offline, P3 review). */
export function cutLayers(answer: LayerMapAnswer, layers: readonly MapLayer[]): LayerMapAnswer {
  const asked = (l: { layer: MapLayer }) => layers.includes(l.layer);
  return { ...answer, layers: answer.layers.filter(asked), omitted: answer.omitted.filter(asked) };
}
/** Objects without a position, all layers together (they are only in the list). */
export function withoutPositionCount(answer: LayerMapAnswer): number {
  return answer.layers.reduce((n, l) => n + (l.withoutPosition.count ?? 0), 0);
}
/** A polygon's outer ring as points (GeoJSON Polygon or MultiPolygon, lng/lat); null when it does not read. */
export function ringsOf(geometry: unknown): { lat: number; lng: number }[][] {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  const ring = (r: unknown) => (Array.isArray(r) ? r.flatMap((p) => (Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number' ? [{ lng: p[0] as number, lat: p[1] as number }] : [])) : []);
  if (g?.type === 'Polygon' && Array.isArray(g.coordinates)) return [ring(g.coordinates[0])].filter((r) => r.length >= 3);
  if (g?.type === 'MultiPolygon' && Array.isArray(g.coordinates)) return (g.coordinates as unknown[]).map((p) => ring(Array.isArray(p) ? p[0] : null)).filter((r) => r.length >= 3);
  return [];
}
