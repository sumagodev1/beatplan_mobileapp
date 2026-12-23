/**
 * PHASE10 §2.2 — OS location objects → buffer samples (pure).
 */
import type { BackgroundSample } from '../native/types';

type OsLocation = { timestamp?: number; mocked?: boolean; coords: { latitude: number; longitude: number; accuracy?: number | null; speed?: number | null; heading?: number | null } };

export function samplesOf(locations: readonly OsLocation[] | null | undefined, battery: number | null, provider: BackgroundSample['provider']): BackgroundSample[] {
  return (locations ?? [])
    .filter((l) => l && Number.isFinite(l.coords?.latitude) && Number.isFinite(l.coords?.longitude))
    .map((l) => ({
      t: new Date(l.timestamp || Date.now()).toISOString(),
      lat: l.coords.latitude,
      lng: l.coords.longitude,
      acc: typeof l.coords.accuracy === 'number' && Number.isFinite(l.coords.accuracy) ? Math.round(l.coords.accuracy) : null,
      speed: typeof l.coords.speed === 'number' && l.coords.speed >= 0 ? l.coords.speed : null,
      heading: typeof l.coords.heading === 'number' && l.coords.heading >= 0 ? l.coords.heading : null,
      isMock: l.mocked === true,
      battery,
      provider,
    }));
}

/**
 * Simulator round 4: the code of a background-task error. iOS sends the CLError number — 0 is kCLErrorLocationUnknown
 * ("no fix yet, still trying", common on a simulator), which an `error.code ? … : 'TASK_ERROR'` turned into the
 * meaningless TASK_ERROR. Known numbers get their name; anything else keeps its own code.
 */
const CL_ERRORS: Record<string, string> = { '0': 'LOCATION_UNKNOWN', '1': 'kCLErrorDenied', '2': 'NETWORK' };
export function taskErrorCode(error: { code?: unknown } | null | undefined): string {
  const c = error?.code;
  if (typeof c === 'number' || (typeof c === 'string' && c !== '')) return CL_ERRORS[String(c)] ?? String(c);
  return 'TASK_ERROR';
}
