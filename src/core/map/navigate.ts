/**
 * Directions to a customer: hands the saved position to the map app that is on the phone. No map key and no native code.
 * Only the coordinates leave the app, never a customer's name or address. Pure apart from the `open` it is given.
 */
import { hasPosition, type LatLng } from './provider';

/** The addresses to try, best first: Google Maps, then the phone's own map app, then Google Maps in the browser. */
export function directionsUrls(to: LatLng, platform: string): string[] {
  const at = `${to.lat},${to.lng}`;
  const web = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(at)}`;
  if (platform === 'ios') return [`comgooglemaps://?daddr=${at}`, `https://maps.apple.com/?daddr=${at}`, web];
  if (platform === 'android') return [`google.navigation:q=${at}`, `geo:${at}?q=${at}`, web];
  return [web];
}

/**
 * Opens the first address the phone accepts. Asking first (`canOpenURL`) needs a list of apps in the native build, so an
 * app that is not installed shows as a refused open and the next one is tried. False = nothing could open it.
 */
export async function openDirections(to: { lat: number | null; lng: number | null }, platform: string, open: (url: string) => Promise<unknown>): Promise<boolean> {
  if (!hasPosition(to)) return false;
  for (const url of directionsUrls(to, platform)) {
    try {
      await open(url);
      return true;
    } catch {
      // Not installed: the next one.
    }
  }
  return false;
}
