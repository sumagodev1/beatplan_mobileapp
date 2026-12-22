/**
 * Navigation: tabs, drawer rows, Home quick actions and Home sections (PHASE3_CONTRACT §4 modules, PHASE4_CONTRACT §8
 * server navigation + permissions). Pure data + filters so the gating is unit-tested without rendering.
 *
 * Server navigation (`bootstrap.navigation {tabs, drawer}`, stored offline with the bootstrap) decides WHICH items show
 * and in WHAT order. The app knows HOW to open each item (APP_SCREENS registry): an item the app has no screen for is
 * skipped. Every item is re-checked here against the current permissions and enabled modules. Without server
 * navigation (older server / older cached bootstrap) the platform seed navigation is used, filtered the same way.
 *
 * Home, Sync and Profile are always reachable (offline work, unsynced items and sign-out must never disappear).
 */
import type { Href } from 'expo-router';
import { APPROVAL_INBOX_PERMISSIONS, can, gateAllows, hasAnyPermission, ISSUE_PERMISSIONS, PLAN_VIEW_PERMISSIONS, TARGET_VIEW_PERMISSIONS, type AuthzLike, type Capability } from '../core/authz';
import type { Labels, NavItem } from '../core/api/contracts';
import { isModuleEnabled, type ModuleKey, type ModuleSet } from '../core/modules';
import type { IconName } from './icons';
import { MOBILE_MAX_TABS, seedMobileNavigation } from '../core/navigationSeed';

/** A screen the app can open from navigation. `tab` = route name in the tabs navigator (else a stack route). */
export type AppScreen = {
  key: string;
  icon: IconName;
  labelKey: string;
  testID: string;
  tab?: string;
  href: Href;
  module?: ModuleKey;
  capability?: Capability;
  /** Any-of permission set (fails closed like a gate) for screens that are not field capabilities. */
  anyOf?: readonly string[];
};

export const APP_SCREENS: Record<string, AppScreen> = {
  home: { key: 'home', tab: 'index', href: '/(app)/(tabs)', icon: 'home', labelKey: 'tabs.home', testID: 'tab-home' },
  beat: { key: 'beat', tab: 'beat', href: '/(app)/(tabs)/beat', icon: 'route', labelKey: 'tabs.beat', testID: 'tab-beat', module: 'visits', capability: 'visits.view' },
  customers: { key: 'customers', tab: 'customers', href: '/(app)/(tabs)/customers', icon: 'customers', labelKey: 'tabs.customers', testID: 'tab-customers', module: 'customers', capability: 'customers.view' },
  sync: { key: 'sync', tab: 'sync', href: '/(app)/(tabs)/sync', icon: 'sync', labelKey: 'tabs.sync', testID: 'tab-sync' },
  profile: { key: 'profile', tab: 'profile', href: '/(app)/(tabs)/profile', icon: 'person', labelKey: 'profile.title', testID: 'tab-profile' },
  attendance: { key: 'attendance', href: '/(app)/attendance', icon: 'attendance', labelKey: 'home.attendance', testID: 'tab-attendance', module: 'attendance', capability: 'attendance.view' },
  // PHASE6 §6/§8: shown only when the server navigation lists it (navigation seed item), like every other screen.
  approvals: { key: 'approvals', href: '/(app)/approvals', icon: 'approvals', labelKey: 'tabs.approvals', testID: 'tab-approvals', module: 'approvals', anyOf: APPROVAL_INBOX_PERMISSIONS },
  // PHASE8 §3: shown when the server navigation lists them (and always reachable from Home quick access).
  targets: { key: 'targets', href: '/(app)/targets', icon: 'target', labelKey: 'targets.title', testID: 'tab-targets', module: 'targets', anyOf: TARGET_VIEW_PERMISSIONS },
  // Review M14: the server drawer item `plans` ("My plan") opens the week plan on its own screen.
  plans: { key: 'plans', href: '/(app)/plans', icon: 'calendar', labelKey: 'plan.viewWeek', testID: 'tab-plans', module: 'beat_planning', anyOf: PLAN_VIEW_PERMISSIONS },
  issues: { key: 'issues', href: '/(app)/issues', icon: 'issue', labelKey: 'issues.title', testID: 'tab-issues', module: 'beat_planning', anyOf: ISSUE_PERMISSIONS },
  // PHASE9 §2 / §10.2: my own inbox (own data — no permission key), module `notifications`.
  notifications: { key: 'notifications', href: '/(app)/notifications', icon: 'bell', labelKey: 'notifications.title', testID: 'tab-notifications', module: 'notifications' },
  // PHASE10 §1.4 / §2.7: own device — no permission key (always reachable from Profile too).
  permissions: { key: 'permissions', href: '/(app)/permissions', icon: 'shield', labelKey: 'perm.title', testID: 'tab-permissions' },
};

/** At most N bottom tabs (surface MOBILE_TAB maxItems, platform data; BUILD_GUIDE J.3); extra items → drawer. */
export const MAX_TABS = MOBILE_MAX_TABS;
/** Always reachable, whatever the server navigation says. */
const ALWAYS_TABS = ['home'] as const;
const ALWAYS_SOMEWHERE = ['sync', 'profile'] as const;
/** Always reachable while their module is enabled (own data, no permission key). */
const MODULE_ALWAYS = ['notifications'] as const;

/** Fallback when the bootstrap has no navigation: the platform seed (generated from beatplan_back authz-seed.json). */
const SEED_NAVIGATION = seedMobileNavigation();

export type NavEntry = AppScreen & { labels?: Labels };
export type ResolvedNavigation = { tabs: NavEntry[]; drawer: NavEntry[]; source: 'server' | 'static' };

type BootLike = (AuthzLike & { modules?: ModuleSet; navigation?: { tabs?: NavItem[] | null; drawer?: NavItem[] | null } | null }) | null | undefined;

/** Allowed by the enabled modules and the user's permissions (unknown sets → allowed; the server enforces). */
function screenAllowed(s: AppScreen, boot: BootLike): boolean {
  return isModuleEnabled(boot?.modules, s.module) && (!s.capability || can(boot, s.capability)) && (!s.anyOf || gateAllows(boot, s.anyOf));
}

/** `/(app)/(tabs)/beat`, `beat`, `/attendance` … → registry key. */
function screenKeyOfRoute(route: string | null | undefined): string | null {
  if (!route) return null;
  const parts = route.split('/').filter((p) => p && !/^\(.*\)$/.test(p));
  const last = parts[parts.length - 1];
  if (!last || last === 'index') return 'home';
  return last;
}

/**
 * Server navigation keys / routes (beatplan_back navigation_items, surfaces MOBILE_TAB / MOBILE_DRAWER) → app screen.
 * "Today" is the visit list of the day (Beat tab), "Outlets" the customer list (tenant terminology names them).
 */
const SCREEN_ALIASES: Record<string, string> = { today: 'beat', outlets: 'customers', 'my-targets': 'targets', 'my-issues': 'issues', 'my-plan': 'plans' };
const registryKey = (k: string | null | undefined): AppScreen | null => (k ? (APP_SCREENS[SCREEN_ALIASES[k] ?? k] ?? null) : null);

function screenOf(item: NavItem): AppScreen | null {
  return registryKey(item.key) ?? registryKey(screenKeyOfRoute(item.route));
}

/** Server item → entry, or null when the app has no such screen or the item is not allowed any more. */
function entryOf(item: NavItem, boot: BootLike): NavEntry | null {
  const s = screenOf(item);
  if (!s) return null;
  const perms = item.permissionKeys ?? null;
  if (!hasAnyPermission(boot, perms) || !isModuleEnabled(boot?.modules, item.moduleKey)) return null;
  if (!screenAllowed(s, boot)) return null;
  return { ...s, ...(item.labels ? { labels: item.labels } : {}) };
}

const byOrder = (a: NavItem, b: NavItem) => (a.order ?? 0) - (b.order ?? 0);
/** Drawer items may be nested (sections): the phone shows them as one flat list, parents first. */
function flatten(items: readonly NavItem[]): NavItem[] {
  return [...items].sort(byOrder).flatMap((i) => [i, ...flatten(i.children ?? [])]);
}

function dedupe(list: NavEntry[], taken = new Set<string>()): NavEntry[] {
  const out: NavEntry[] = [];
  for (const e of list) {
    if (taken.has(e.key)) continue;
    taken.add(e.key);
    out.push(e);
  }
  return out;
}

export function resolveNavigation(boot: BootLike): ResolvedNavigation {
  const fromServer = !!boot?.navigation && Array.isArray(boot.navigation.tabs);
  // Server and seed navigation go through the same checks (permissions, modules, app screen registry).
  const nav = fromServer ? boot!.navigation! : SEED_NAVIGATION;
  const tabCandidates = [...(nav.tabs ?? [])].sort(byOrder).map((i) => entryOf(i, boot)).filter((e): e is NavEntry => !!e);
  const drawerCandidates = flatten(nav.drawer ?? []).map((i) => entryOf(i, boot)).filter((e): e is NavEntry => !!e);
  // A stack screen (e.g. Attendance) cannot be a tab: it goes to the drawer.
  const tabbable = dedupe(tabCandidates.filter((e) => e.tab));
  const nonTab = tabCandidates.filter((e) => !e.tab);
  for (const k of ALWAYS_TABS) if (!tabbable.some((e) => e.key === k)) tabbable.unshift(APP_SCREENS[k]!);
  const tabs = tabbable.slice(0, MAX_TABS);
  const overflow = tabbable.slice(MAX_TABS);
  const taken = new Set(tabs.map((e) => e.key));
  const drawer = dedupe([...overflow, ...nonTab, ...drawerCandidates], taken);
  for (const k of ALWAYS_SOMEWHERE) {
    if (taken.has(k)) continue;
    drawer.push(APP_SCREENS[k]!);
    taken.add(k);
  }
  // PHASE9 §10.2: the inbox is reachable whenever its module is on (the server navigation may not list it yet).
  for (const k of MODULE_ALWAYS) {
    const s = APP_SCREENS[k]!;
    if (taken.has(k) || !screenAllowed(s, boot)) continue;
    drawer.push(s);
    taken.add(k);
  }
  return { tabs, drawer, source: fromServer ? 'server' : 'static' };
}

/** Label of a navigation entry: the app's own translation (it carries tenant terminology, e.g. "Outlets"). */
export function navLabel(e: NavEntry, t: (key: string) => string): string {
  return t(e.labelKey);
}

// ---------------------------------------------------------------------------------------------------------------
// Home quick actions and sections (no server surface for these: modules + permissions decide)
// ---------------------------------------------------------------------------------------------------------------

type Gated<K extends string> = { key: K; module?: ModuleKey; capability?: Capability; anyOf?: readonly string[] };

/** Home "Quick access" tiles. */
export const QUICK_ACTIONS: Gated<'attendance' | 'new-customer' | 'targets' | 'issues' | 'sync' | 'language'>[] = [
  { key: 'attendance', module: 'attendance', capability: 'attendance.view' },
  { key: 'new-customer', module: 'customers', capability: 'customers.create' },
  { key: 'targets', module: 'targets', anyOf: TARGET_VIEW_PERMISSIONS },
  { key: 'issues', module: 'beat_planning', anyOf: ISSUE_PERMISSIONS },
  { key: 'sync' },
  { key: 'language' },
];

/** Home "Today's overview" stat tiles and cards. */
export const HOME_SECTIONS: Gated<'hero' | 'attendance-card' | 'targets-card' | 'stat-planned' | 'stat-done' | 'stat-to-sync'>[] = [
  { key: 'hero', module: 'visits', capability: 'visits.view' },
  { key: 'attendance-card', module: 'attendance', capability: 'attendance.view' },
  { key: 'targets-card', module: 'targets', anyOf: TARGET_VIEW_PERMISSIONS },
  { key: 'stat-planned', module: 'visits', capability: 'visits.view' },
  { key: 'stat-done', module: 'visits', capability: 'visits.view' },
  { key: 'stat-to-sync' },
];

function gate<K extends string>(items: Gated<K>[], modules: ModuleSet, authz: AuthzLike): K[] {
  return items.filter((i) => isModuleEnabled(modules, i.module) && (!i.capability || can(authz, i.capability)) && (!i.anyOf || gateAllows(authz, i.anyOf))).map((i) => i.key);
}

/** Static tab layout filtered by modules (+ permissions when known). Kept for the Phase 3 callers / tests. */
export const visibleTabs = (modules: ModuleSet, authz?: AuthzLike) =>
  resolveNavigation({ ...(authz ?? {}), modules, navigation: null }).tabs.map((e) => ({ ...e, name: e.tab! }));
/** Drawer rows: business rows of the static layout + the always-present system rows. */
export const visibleDrawerKeys = (modules: ModuleSet, authz?: AuthzLike) =>
  new Set([
    ...resolveNavigation({ ...(authz ?? {}), modules, navigation: null }).drawer.map((e) => e.key),
    ...SYSTEM_DRAWER_KEYS,
  ]);
export const SYSTEM_DRAWER_KEYS = ['language', 'security', 'updates', 'about', 'devtools', 'logout'] as const;
export const visibleQuickActions = (modules: ModuleSet, authz?: AuthzLike) => gate(QUICK_ACTIONS, modules, authz);
export const visibleHomeSections = (modules: ModuleSet, authz?: AuthzLike) => new Set(gate(HOME_SECTIONS, modules, authz));
