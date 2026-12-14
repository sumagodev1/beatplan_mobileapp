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
