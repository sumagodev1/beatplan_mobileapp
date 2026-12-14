/** Pure helpers for tenant branding on screens (PHASE3_CONTRACT §5). No React Native imports: unit-tested. */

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
