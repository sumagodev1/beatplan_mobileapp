/**
 * Foreground location for attendance, visits, customers and expenses. PHASE10 §2.2: behind `LocationAdapter`
 * (`core/native`) — no `expo-location` import here any more; the mock adapter serves Jest and the simulated device.
 *
 * PHASE9 §3.3 / §6.3: `accuracyM` and `isMock` travel with attendance and visit operations as evidence — the server flags
 * LOW_ACCURACY / MOCK_LOCATION by policy; the phone never decides. PHASE10 §2.2: an approximate position (iOS reduced
 * accuracy, Android coarse) is flagged `approximate`; the screen shows "Precise location is off", the op still goes.
 */
import { withFixTime } from './fixTime';
import { native } from './native/registry';
import { isUsable } from './native/permissionState';
import type { GeoFix } from './native/types';

export type Coords = { lat: number; lng: number; accuracyM?: number | null; isMock?: boolean; approximate?: boolean };

/** The evidence fields of a position for an op payload (only what is known). */
export function positionEvidence(loc: Coords | null | undefined): { accuracyM?: number; isMock?: boolean } {
  if (!loc) return {};
  return {
    ...(typeof loc.accuracyM === 'number' && Number.isFinite(loc.accuracyM) ? { accuracyM: Math.round(loc.accuracyM) } : {}),
    ...(typeof loc.isMock === 'boolean' ? { isMock: loc.isMock } : {}),
  };
}

const coordsOf = (f: GeoFix): Coords => withFixTime({
  lat: f.lat, lng: f.lng, accuracyM: f.accuracyM, ...(typeof f.isMock === 'boolean' ? { isMock: f.isMock } : {}), ...(f.approximate ? { approximate: true } : {}),
}, f.capturedAt);

export async function locationPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  const p = await native().permissions.status('location');
  return isUsable(p.state) ? 'granted' : p.state === 'undetermined' || (p.state === 'denied' && p.canAskAgain) ? 'undetermined' : 'denied';
}

/** Ask only after the app explained why (rationale screen). Returns null when denied/unavailable. */
export async function getLocation(ask: boolean): Promise<Coords | null> {
  const f = await native().location.current({ ask }).catch(() => null);
  return f ? coordsOf(f) : null;
}

/** A GPS fix with its accuracy (PHASE7 §4: customer location = lat / lng + accuracy + captured at). */
export type Fix = Coords & { accuracyM: number | null; capturedAt: string };

/**
 * A FRESH position for capturing a place (not the last known one): high accuracy, up to `timeoutMs`. null when the
 * permission is missing or no fix came in time (the screen offers "retry"). Works offline (GPS needs no network).
 */
export async function getFix(ask: boolean, timeoutMs = 20_000): Promise<Fix | null> {
  const f = await native().location.current({ ask, fresh: true, high: true, timeoutMs }).catch(() => null);
  return f ? { ...coordsOf(f), accuracyM: f.accuracyM, capturedAt: f.capturedAt } : null;
}
