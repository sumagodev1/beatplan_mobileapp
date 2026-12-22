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
