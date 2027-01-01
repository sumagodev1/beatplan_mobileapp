/**
 * PHASE11 §4.2d: a place somebody else filled in, which this person may not see. Server heads before fc1c6cf sent it
 * with its coordinates as null (since then the whole place is null and the record says `positionsHidden`).
 */
const PLACE_KEYS = new Set(['lat', 'lng', 'accuracy', 'capturedAt']);

/** The answer of a place field that has no usable coordinates: never drawn as a position. */
export function isEmptyPlace(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = v as Record<string, unknown>;
  return typeof p.lat !== 'number' || typeof p.lng !== 'number';
}

/** The same in a record without its form: only an object that holds nothing but a place (a name in it is no place). */
export function isClosedPlace(v: unknown): boolean {
  return isEmptyPlace(v) && 'lat' in (v as object) && 'lng' in (v as object) && Object.keys(v as object).every((k) => PLACE_KEYS.has(k));
}
