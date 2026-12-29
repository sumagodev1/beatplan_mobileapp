/**
 * PHASE10 (audit P10-S3, D-20, C.2 #44) — map adapter: WHICH map draws, decided by configuration, and whether this
 * build can draw it. Three providers behind one screen component (ui/map/PlaceMap):
 *  - `osm`    OpenStreetMap tiles over react-native-maps (development default; no key, policy: light use only),
 *  - `native` the platform's own map (Apple Maps on iOS; Google Maps on Android, owner's key),
 *  - `none`   no map (default outside development): the screens show their list.
 * Android draws every react-native-maps map with the Google Maps SDK, which stops the app when the binary has no key.
 * So without a key the phone never mounts it and shows the list instead. Pure: unit-tested.
 */
export const MAP_PROVIDERS = ['osm', 'native', 'none'] as const;
export type MapProvider = (typeof MAP_PROVIDERS)[number];

/** https://operations.osmfoundation.org/policies/tiles/ — replaceable by configuration, never hard-wired in a screen. */
export const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
/** Tiles are kept a week (policy: cache, do not refetch). The folder is in the app cache, emptied on every wipe. */
export const TILE_CACHE_DIR = 'map-tiles';
/**
 * react-native-maps opens the cache folder with `new File(path)` on Android, where a `file://` address names no folder and
 * every tile was loaded again; iOS takes both forms.
 */
export function plainPath(uri: string): string {
  return uri.startsWith('file://') ? decodeURIComponent(uri.slice('file://'.length)) : uri;
}
export const TILE_MAX_AGE_S = 7 * 86_400;

export type MapConfig = { mapProvider?: MapProvider; mapTileUrl?: string; androidMapsKey?: boolean };

/** Why no map: OFF = not set up, KEY = Android build without a key, BUILD = this binary has no map module. */
export type MapSupport = { ok: true; provider: 'osm' | 'native'; tileUrl: string | null } | { ok: false; reason: 'OFF' | 'KEY' | 'BUILD' };

export function mapSupport(cfg: MapConfig, platform: string, hasNativeModule: boolean): MapSupport {
  const provider = cfg.mapProvider ?? 'none';
  if (provider === 'none') return { ok: false, reason: 'OFF' };
  if (platform === 'web' || !hasNativeModule) return { ok: false, reason: 'BUILD' };
  if (platform === 'android' && !cfg.androidMapsKey) return { ok: false, reason: 'KEY' };
  return { ok: true, provider, tileUrl: provider === 'osm' ? (cfg.mapTileUrl || OSM_TILE_URL) : null };
}

export type LatLng = { lat: number; lng: number };
export type MapTone = 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
export type MapPoint = LatLng & { id: string; title: string; detail?: string | null; tone?: MapTone };
/** P3 map layers: a territory or geofence outline, drawn under the pins (never tapped: the list names it). */
export type MapOutline = { id: string; tone?: MapTone } & ({ kind: 'POLYGON'; rings: LatLng[][] } | { kind: 'CIRCLE'; center: LatLng; radiusM: number });
/** P3 map layers: a beat as its customers in order. */
export type MapLine = { id: string; points: LatLng[]; tone?: MapTone };
/** Every position of the outlines and lines (for the first region). */
export function outlinePoints(outlines: readonly MapOutline[] = [], lines: readonly MapLine[] = []): LatLng[] {
  return [
    ...outlines.flatMap((o) => (o.kind === 'POLYGON' ? o.rings.flat() : [o.center])),
    ...lines.flatMap((l) => l.points),
  ].filter(hasPosition);
}

/** A usable position: numbers inside the world, and not the 0,0 of an empty GPS fix. */
export function hasPosition(p: { lat: number | null | undefined; lng: number | null | undefined }): p is LatLng {
  const { lat, lng } = p;
  return typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 85 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

export type MapRegion = { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number };
/** About 500 m: a single point is not shown at street-number zoom. */
const MIN_DELTA = 0.005;

/** The region that shows every point with a margin; null without points. */
export function regionOf(points: readonly LatLng[]): MapRegion | null {
  if (!points.length) return null;
  let [n, s, e, w] = [-90, 90, -180, 180];
  for (const p of points) {
    n = Math.max(n, p.lat);
    s = Math.min(s, p.lat);
    e = Math.max(e, p.lng);
    w = Math.min(w, p.lng);
  }
  const pad = (d: number) => Math.max(MIN_DELTA, d * 1.3);
  return { latitude: (n + s) / 2, longitude: (e + w) / 2, latitudeDelta: Math.min(170, pad(n - s)), longitudeDelta: Math.min(360, pad(e - w)) };
}

/** At most `max` points of a long track, first and last always kept (a day can hold thousands of fixes). */
export function thinTrack<T>(track: readonly T[], max = 500): T[] {
  if (track.length <= max) return [...track];
  const step = (track.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => track[Math.round(i * step)]!);
}

/** One small tile answers whether the tile server can be reached (tile errors are not reported by the map itself). */
export async function tilesReachable(tileUrl: string, get: (url: string) => Promise<{ ok: boolean }>): Promise<boolean> {
  try {
    return (await get(tileUrl.replace('{z}', '0').replace('{x}', '0').replace('{y}', '0'))).ok;
  } catch {
    return false;
  }
}
