/**
 * Phase 11: when a position was taken, kept beside the position (not in it: positions are copied into what is sent).
 * The phone may answer with its last known position, up to a minute or two old; a tracking point needs its real time.
 */
const taken = new WeakMap<object, string>();

export function withFixTime<T extends object>(position: T, capturedAt: string | null | undefined): T {
  if (capturedAt && !Number.isNaN(Date.parse(capturedAt))) taken.set(position, capturedAt);
  return position;
}
export function fixTimeOf(position: object): string | null {
  return taken.get(position) ?? null;
}
