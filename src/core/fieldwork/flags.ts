/**
 * PHASE9 §3.3 / §6.3 / §11.12: record flags the server raises on attendance days and visits. The phone only SHOWS them
 * (readable label per code, i18n `flags.<CODE>`); it never raises a flag or infers a status / productive from them
 * (server wins). Unknown codes (a newer server) read "Marked for review" (`flags.OTHER`), never the raw code.
 */
export const RECORD_FLAGS = [
  // attendance (§3.3) + §11.12
  'OUTSIDE_GEOFENCE', 'MOCK_LOCATION', 'LOW_ACCURACY', 'CLOCK_SKEW', 'OFFLINE', 'AUTO_CHECKOUT', 'SELFIE_MISSING',
  'EVIDENCE_PENDING_UPLOAD', 'CORRECTED', 'NO_DEVICE_TIME', 'AUTO_CHECKOUT_CAPPED',
  // visits (§6.3) + §11.12 policies FLAG (evidence / short duration) and follow-up date moved
  'OUT_OF_RADIUS', 'NO_CUSTOMER_LOCATION', 'NO_ATTENDANCE', 'EVIDENCE_MISSING', 'UNPLANNED_PENDING_APPROVAL', 'UNPLANNED_REJECTED',
  'SHORT_DURATION', 'FOLLOW_UP_DATE_ADJUSTED',
  // PHASE10 §11.8: check-in without a position; a visit recorded before "Start field work"
  'NO_FIX', 'BEFORE_FIELD_WORK',
] as const;
export type RecordFlag = (typeof RECORD_FLAGS)[number];

/** Flags of a stored server record (`extras`), unique, in the server's order; anything that is not a string is ignored. */
export function flagsOf(record: { flags?: unknown } | null | undefined): string[] {
  const f = Array.isArray(record?.flags) ? (record!.flags as unknown[]) : [];
  return [...new Set(f.filter((x): x is string => typeof x === 'string' && x.length > 0))];
}

export const isKnownFlag = (code: string): code is RecordFlag => (RECORD_FLAGS as readonly string[]).includes(code);
