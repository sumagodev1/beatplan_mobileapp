/**
 * PHASE11 §4.2d: a place somebody else filled in, which this person may not see. The server keeps the answer and sends
 * its coordinates as null (an unfilled place is no object at all), so the screen can say it instead of "Not filled".
 */
export function isClosedPlace(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = v as Record<string, unknown>;
  return 'lat' in p && 'lng' in p && (p.lat === null || p.lng === null);
}
