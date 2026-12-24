/**
 * Mobile navigation of the platform seed (navigation_items / navigation_surfaces, PHASE4_CONTRACT §8/§11), generated
 * from beatplan_back/docs/authz-seed.json. Used as the fallback when a bootstrap has no navigation (older server /
 * older cached bootstrap) and by the mock server. Pure data, no React Native imports.
 */
import { AUTHZ_SEED } from './api/authzSeed.generated';
import type { Labels, NavItem, Navigation } from './api/contracts';

/** One seeded navigation row (the generated JSON is checked against this shape by tsc). */
type SeedRow = {
  key: string; surface: string; parentKey: string | null; labels: Labels; icon: string | null; route: string | null; order: number;
  permissionKeys: readonly string[]; gateKey: string | null; moduleKey: string | null; pinned?: boolean;
};
const ROWS: readonly SeedRow[] = AUTHZ_SEED.navigation;

function toItem(row: SeedRow, rows: readonly SeedRow[]): NavItem {
  return {
    key: row.key,
    labels: { ...row.labels },
    icon: row.icon,
    route: row.route,
    order: row.order,
    permissionKeys: [...row.permissionKeys],
    moduleKey: row.moduleKey,
    ...(row.pinned ? { pinned: true } : {}),
    children: rows.filter((r) => r.parentKey === row.key && r.surface === row.surface && !failsClosed(r)).map((r) => toItem(r, rows)),
  };
}

/** A gated row whose any-of set is empty / unknown is hidden for everybody (fails closed, as on the server). */
function failsClosed(r: SeedRow): boolean {
  return !!r.gateKey && r.permissionKeys.length === 0;
}

function surfaceItems(surface: string): NavItem[] {
  const rows = ROWS;
  return rows
    .filter((r) => r.surface === surface && !r.parentKey && !failsClosed(r))
    .map((r) => toItem(r, rows))
    .sort((a, b) => a.order - b.order);
}

/** Seeded MOBILE_TAB / MOBILE_DRAWER items, nested, any-of sets resolved. A fresh copy on every call. */
export function seedMobileNavigation(): Navigation {
  return { tabs: surfaceItems('MOBILE_TAB'), drawer: surfaceItems('MOBILE_DRAWER') };
}

const tabSurface = AUTHZ_SEED.surfaces.find((s) => s.key === 'MOBILE_TAB');
/** At most this many bottom tabs (surface MOBILE_TAB maxItems; BUILD_GUIDE J.3 default 4); extra items → drawer. */
export const MOBILE_MAX_TABS: number = typeof tabSurface?.maxItems === 'number' ? tabSurface.maxItems : 4;
