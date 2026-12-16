import * as Location from 'expo-location';

export type Coords = { lat: number; lng: number };

export async function locationPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  const p = await Location.getForegroundPermissionsAsync();
  return p.status === 'granted' ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied';
}

/** Ask only after the app explained why (rationale screen). Returns null when denied/unavailable. */
export async function getLocation(ask: boolean): Promise<Coords | null> {
  try {
    let perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted' && ask && perm.canAskAgain) perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return null;
    const last = await Location.getLastKnownPositionAsync({ maxAge: 60_000 });
    const pos = last ?? (await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((r) => setTimeout(() => r(null), 10_000)),
    ]));
    return pos ? { lat: pos.coords.latitude, lng: pos.coords.longitude } : null;
  } catch {
    return null;
  }
}

/** A GPS fix with its accuracy (PHASE7 §4: customer location = lat / lng + accuracy + captured at). */
export type Fix = Coords & { accuracyM: number | null; capturedAt: string };

/**
 * A FRESH position for capturing a place (not the last known one): high accuracy, up to `timeoutMs`. null when the
 * permission is missing or no fix came in time (the screen offers "retry"). Works offline (GPS needs no network).
 */
export async function getFix(ask: boolean, timeoutMs = 20_000): Promise<Fix | null> {
  try {
    let perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted' && ask && perm.canAskAgain) perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return null;
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((r) => setTimeout(() => r(null), timeoutMs)),
    ]);
    if (!pos) return null;
    const acc = pos.coords.accuracy;
    return {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracyM: typeof acc === 'number' && Number.isFinite(acc) ? Math.round(acc) : null,
      capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
    };
  } catch {
    return null;
  }
}
