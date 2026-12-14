/**
 * Country dialling code shown next to mobile numbers and stripped when users type it.
 * TODO(GAPS: tenant country): neither /auth/discover nor /mobile/bootstrap sends the tenant's country yet, so
 * the app uses this single default. When the backend adds it, derive the code from the tenant country here.
 */
export const DEFAULT_DIAL_CODE = '+91';
/** Dial code without "+", for numbers typed as e.g. 919876543210. */
export const DIAL_DIGITS = DEFAULT_DIAL_CODE.slice(1);

/** "+91 9876543210" for display. */
export function formatMobile(mobile: string): string {
  return `${DEFAULT_DIAL_CODE} ${mobile}`;
}

/** Removes a leading +91 / 91 (12 digits) from an already digits-only string. */
export function stripDialCode(d: string): string {
  if (d.startsWith(DEFAULT_DIAL_CODE)) return d.slice(DEFAULT_DIAL_CODE.length);
  if (d.length === 10 + DIAL_DIGITS.length && d.startsWith(DIAL_DIGITS)) return d.slice(DIAL_DIGITS.length);
  return d;
}
