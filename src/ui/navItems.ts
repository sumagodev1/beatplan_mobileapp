/**
 * Navigation entries and the module each one needs (PHASE3_CONTRACT §4). Pure data + filters so the gating is
 * unit-tested without rendering. Home, Sync, Profile, Language, security, updates, About, Dev tools and Log out
 * need no module and are always shown.
 */
import { filterByModules, type ModuleKey, type ModuleSet } from '../core/modules';
import type { IconName } from './icons';

export type TabItem = { name: string; icon: IconName; labelKey: string; testID: string; module?: ModuleKey };

/** Bottom tabs, in order. Every other screen in the tabs navigator (e.g. profile) is reached from the drawer. */
export const TAB_ITEMS: TabItem[] = [
  { name: 'index', icon: 'home', labelKey: 'tabs.home', testID: 'tab-home' },
  { name: 'beat', icon: 'route', labelKey: 'tabs.beat', testID: 'tab-beat', module: 'visits' },
  { name: 'customers', icon: 'customers', labelKey: 'tabs.customers', testID: 'tab-customers', module: 'customers' },
  { name: 'sync', icon: 'sync', labelKey: 'tabs.sync', testID: 'tab-sync' },
];

/** Drawer rows that depend on a module (the others are always present). */
export const DRAWER_ITEMS: { key: string; module?: ModuleKey }[] = [
  { key: 'profile' },
  { key: 'attendance', module: 'attendance' },
  { key: 'language' },
  { key: 'security' },
  { key: 'updates' },
  { key: 'about' },
  { key: 'devtools' },
  { key: 'logout' },
];

/** Home "Quick access" tiles. */
export const QUICK_ACTIONS: { key: 'attendance' | 'new-customer' | 'sync' | 'language'; module?: ModuleKey }[] = [
  { key: 'attendance', module: 'attendance' },
  { key: 'new-customer', module: 'customers' },
  { key: 'sync' },
  { key: 'language' },
];

/** Home "Today's overview" stat tiles and cards. */
export const HOME_SECTIONS: { key: 'hero' | 'attendance-card' | 'stat-planned' | 'stat-done' | 'stat-to-sync'; module?: ModuleKey }[] = [
  { key: 'hero', module: 'visits' },
  { key: 'attendance-card', module: 'attendance' },
  { key: 'stat-planned', module: 'visits' },
  { key: 'stat-done', module: 'visits' },
  { key: 'stat-to-sync' },
];

export const visibleTabs = (modules: ModuleSet) => filterByModules(TAB_ITEMS, modules);
export const visibleDrawerKeys = (modules: ModuleSet) => new Set(filterByModules(DRAWER_ITEMS, modules).map((i) => i.key));
export const visibleQuickActions = (modules: ModuleSet) => filterByModules(QUICK_ACTIONS, modules).map((i) => i.key);
export const visibleHomeSections = (modules: ModuleSet) => new Set(filterByModules(HOME_SECTIONS, modules).map((i) => i.key));
