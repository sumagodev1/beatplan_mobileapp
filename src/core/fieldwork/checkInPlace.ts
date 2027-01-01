/**
 * PHASE11 §4.2d (B6d): what the visit page may say about the place of a check-in. The server decides who sees exact
 * values; the phone only words what came. Somebody without the right to positions gets the distance rounded up
 * (`checkInDistanceRounded`), at most a limit (`checkInDistanceOver`: farther than that), and no position at all
 * (`positionsHidden`). A server before B6d sends none of the three: its distance is exact.
 */
export type CheckInDistance = { kind: 'exact' | 'about' | 'over'; meters: number };
export type CheckInPlace = { distance: CheckInDistance | null; hidden: boolean };

export function checkInPlace(checkInAt: string | null | undefined, extras: Record<string, unknown> | null | undefined): CheckInPlace {
  if (!checkInAt || !extras) return { distance: null, hidden: false };
  const m = extras.checkInDistanceM;
  const known = typeof m === 'number' && Number.isFinite(m) && m >= 0;
  return {
    // `over` first: a value above the limit is a rounded one too, and "about 1 km" would be wrong for 7 km.
    distance: known ? { kind: extras.checkInDistanceOver === true ? 'over' : extras.checkInDistanceRounded === true ? 'about' : 'exact', meters: m } : null,
    // A check-in without any position has its own words (its flag); then only the check-out was left out.
    hidden: extras.positionsHidden === true && !extras.noFixReason,
  };
}
