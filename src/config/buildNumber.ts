/** Strict integer parse. "12" -> 12; "1.0.12" / "" / "abc" -> null. */
export function parseBuildNumber(value: string | null | undefined): number | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

