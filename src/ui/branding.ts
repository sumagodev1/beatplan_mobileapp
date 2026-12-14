/** Pure helpers for tenant branding on screens (PHASE3_CONTRACT §5). No React Native imports: unit-tested. */
import type { Branding } from '../core/api/contracts';

/** Logo plate colour: always white so dark / transparent logos stay visible in light AND dark mode (M-L2). */
export const LOGO_PLATE = '#FFFFFF';

/**
 * One source rule for EVERY branding field (M-L4): signed in (a bootstrap exists) → the bootstrap branding only;
 * before sign-in → the /auth/discover branding (cleared at sign-in). Fields are never mixed from both sources.
 */
export function activeBranding(s: { bootstrap?: { tenant?: { branding?: Branding | null } | null } | null; discoverBranding?: Branding | null }): Branding | null {
  return s.bootstrap ? (s.bootstrap.tenant?.branding ?? null) : (s.discoverBranding ?? null);
}

/** Only https logos are loaded (PHASE3_CONTRACT §5: logoUrl is https); anything else → the built-in mark. */
export function usableLogoUrl(url: string | null | undefined): string | null {
  return typeof url === 'string' && /^https:\/\/\S+$/i.test(url.trim()) ? url.trim() : null;
}

/**
 * What the brand row shows (pure, unit-tested): the https logo unless it failed to load or the row is neutral,
 * and the organization's app name, else the product name.
 */
export function brandMarkContent(
  branding: { logoUrl?: string | null; appName?: string | null },
  opts: { neutral?: boolean; failedUrl?: string | null; productName: string },
): { logo: string | null; name: string } {
  const url = opts.neutral ? null : usableLogoUrl(branding.logoUrl);
  return {
    logo: url && url !== opts.failedUrl ? url : null,
    name: (!opts.neutral && branding.appName?.trim()) || opts.productName,
  };
}
