/**
 * Country dialling code shown next to mobile numbers and stripped when users type it.
 * The organization's country comes from /auth/discover (`country`, ISO 3166-1 alpha-2, PHASE3_CONTRACT §5);
 * the app remembers it with the org code. Unknown / missing country → +91 (BUILD_GUIDE Part C default).
 * Number FORMAT validation is still the 10-digit mobile rule (see validation/schemas.ts).
 */
export const DEFAULT_DIAL_CODE = '+91';

/** Small country → dial code map (markets in scope; add rows as organizations in new countries onboard). */
export const DIAL_CODES: Record<string, string> = {
  IN: '+91',
  NP: '+977',
  BD: '+880',
  LK: '+94',
  AE: '+971',
  SA: '+966',
  QA: '+974',
  OM: '+968',
  KW: '+965',
  BH: '+973',
  SG: '+65',
  MY: '+60',
  ID: '+62',
  TH: '+66',
  KE: '+254',
  NG: '+234',
  ZA: '+27',
  GB: '+44',
  US: '+1',
};

export function dialCodeFor(country: string | null | undefined): string {
  return (country && DIAL_CODES[country.trim().toUpperCase()]) || DEFAULT_DIAL_CODE;
}

let currentDialCode = DEFAULT_DIAL_CODE;

/** Called when the organization is discovered / restored. */
export function setPhoneCountry(country: string | null | undefined): void {
  currentDialCode = dialCodeFor(country);
}
export function getDialCode(): string {
  return currentDialCode;
}

/** "+91 9876543210" for display. */
export function formatMobile(mobile: string): string {
  return `${currentDialCode} ${mobile}`;
}

/** Removes a leading dial code (+91 / 91 for a 10-digit number) from an already digits-only string. */
export function stripDialCode(d: string): string {
  if (d.startsWith(currentDialCode)) return d.slice(currentDialCode.length);
  const digits = currentDialCode.slice(1);
  if (d.length === 10 + digits.length && d.startsWith(digits)) return d.slice(digits.length);
  return d;
}
