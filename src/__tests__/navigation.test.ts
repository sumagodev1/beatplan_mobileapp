/**
 * PHASE4_CONTRACT §8: tabs / drawer from the server navigation (stored offline with the bootstrap), filtered by
 * permissions and enabled modules, at most 4 tabs (extra → drawer), static layout when navigation is absent.
 */
import { demoNavigation, FIELD_EMPLOYEE_PERMISSIONS } from '../core/api/mockData';
import type { NavItem } from '../core/api/contracts';
import { hasAnyPermission, holdsKey, isScreenAllowed } from '../core/authz';
import { MAX_TABS, resolveNavigation, visibleHomeSections, visibleQuickActions } from '../ui/navItems';

const ALL_MODULES = ['visits', 'attendance', 'customers'];
/** The backend Field Employee (Mobile only): MOBILE keys only (PHASE4_CONTRACT §11). */
const FIELD = FIELD_EMPLOYEE_PERMISSIONS;
/** A server NavigationItem (every field is sent, PHASE4_CONTRACT §11). */
const item = (p: Partial<NavItem> & { key: string }): NavItem => ({ labels: {}, icon: null, route: null, order: 0, permissionKeys: [], moduleKey: null, children: [], ...p });
const boot = (over: Record<string, unknown> = {}) => ({ modules: ALL_MODULES, permissions: FIELD, authzVersion: 1, navigation: demoNavigation, ...over });
const keys = (l: { key: string }[]) => l.map((e) => e.key);

describe('server navigation', () => {
  it('renders the server tabs and drawer in server order', () => {
    const nav = resolveNavigation(boot());
    expect(nav.source).toBe('server');
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance', 'leave', 'calendar', 'activity', 'permissions', 'settings']);
  });

  it('order comes from `order`, not from the array position', () => {
    const tabs = [...demoNavigation.tabs].reverse();
    expect(keys(resolveNavigation(boot({ navigation: { tabs, drawer: [] } })).tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
  });

  it('server keys "today" / "outlets" open the Beat (today\'s visits) and Customers screens', () => {
    // PHASE10 §11.1 seed: manager tabs Team + Approvals sit between Home and Today (hidden for a field user).
    expect(demoNavigation.tabs.map((t) => t.key)).toEqual(['home', 'team', 'approvals', 'today', 'outlets', 'sync']);
    expect(keys(resolveNavigation(boot()).tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
  });

  it('re-checks permissions with the §11 any-of sets', () => {
    // Outlets: customer.record.view | customer.field.create | visit.record.create — one is enough.
    const noFieldCreate = FIELD.filter((k) => k !== 'customer.field.create');
    expect(keys(resolveNavigation(boot({ permissions: noFieldCreate })).tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
    // Without any visit / customer key: neither Today nor Outlets.
    const nav = resolveNavigation(boot({ permissions: ['portal.mobile.access', 'att.record.mark'] }));
    expect(keys(nav.tabs)).toEqual(['home', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance', 'leave', 'calendar', 'activity', 'permissions', 'settings']);
    // A web-style viewer (BOTH keys) sees them too.
    expect(keys(resolveNavigation(boot({ permissions: ['visit.record.view', 'customer.record.view'] })).tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
  });

  it('a visit.record.view-only role sees Today and may open a visit (review H4: visit detail uses the visits gate)', () => {
    const viewer = boot({ permissions: ['portal.mobile.access', 'visit.record.view'] });
    expect(keys(resolveNavigation(viewer).tabs)).toEqual(['home', 'beat', 'sync']);
    expect(isScreenAllowed(viewer, 'visit')).toBe(true);
    // bpl.plan.view alone is not a visits key: no Today tab, no visit detail.
    const planner = boot({ permissions: ['portal.mobile.access', 'bpl.plan.view'] });
    expect(keys(resolveNavigation(planner).tabs)).toEqual(['home', 'sync']);
    expect(isScreenAllowed(planner, 'visit')).toBe(false);
  });

  it('re-checks modules: attendance off → no Attendance row', () => {
    expect(keys(resolveNavigation(boot({ modules: ['visits', 'customers'] })).drawer)).toEqual(['profile', 'calendar', 'activity', 'permissions', 'settings']);
  });

  it('items the app has no screen for are skipped; routes are matched when the key is unknown', () => {
    const tabs: NavItem[] = [
      item({ key: 'home', order: 1 }),
      item({ key: 'expenses', route: 'expenses', order: 2 }),
      item({ key: 'shops', route: '/(app)/(tabs)/customers', order: 3 }),
    ];
    expect(keys(resolveNavigation(boot({ navigation: { tabs, drawer: [] } })).tabs)).toEqual(['home', 'customers']);
  });

  it(`keeps at most ${MAX_TABS} tabs; extra tab items and stack screens move to the drawer`, () => {
    const tabs: NavItem[] = ['home', 'beat', 'customers', 'sync', 'profile', 'attendance'].map((key, i) => item({ key, order: i }));
    const nav = resolveNavigation(boot({ navigation: { tabs, drawer: [] } }));
    expect(nav.tabs).toHaveLength(MAX_TABS);
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance']);
  });

  it('Home is always a tab; Sync and Profile are always reachable (offline work never hidden)', () => {
    const nav = resolveNavigation(boot({ navigation: { tabs: [item({ key: 'customers', order: 1 })], drawer: [] } }));
    expect(keys(nav.tabs)).toEqual(['home', 'customers']);
    expect(keys(nav.drawer)).toEqual(['sync', 'profile']);
  });

  it('nested drawer items are flattened, parents first, without duplicates', () => {
    const drawer: NavItem[] = [item({ key: 'profile', order: 1, children: [item({ key: 'attendance', order: 1 }), item({ key: 'profile', order: 2 })] })];
    expect(keys(resolveNavigation(boot({ navigation: { tabs: demoNavigation.tabs, drawer } })).drawer)).toEqual(['profile', 'attendance']);
  });

  it('item permissionKeys / moduleKey from the server are honoured too', () => {
    const tabs: NavItem[] = [item({ key: 'home', order: 1 }), item({ key: 'sync', order: 2, permissionKeys: ['portal.manager.access'] })];
    expect(keys(resolveNavigation(boot({ navigation: { tabs, drawer: [] } })).tabs)).toEqual(['home']);
    const tabs2: NavItem[] = [item({ key: 'home', order: 1 }), item({ key: 'sync', order: 2, moduleKey: 'reports' })];
    expect(keys(resolveNavigation(boot({ navigation: { tabs: tabs2, drawer: [] } })).tabs)).toEqual(['home']);
  });
});

describe('fallback (no server navigation)', () => {
  it('older bootstrap → today\'s static layout', () => {
    const nav = resolveNavigation(boot({ navigation: undefined }));
    expect(nav.source).toBe('static');
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance', 'leave', 'calendar', 'activity', 'permissions', 'settings']);
  });
  it('the static layout is filtered by permissions too', () => {
    const nav = resolveNavigation(boot({ navigation: undefined, permissions: ['att.record.mark'] }));
    expect(keys(nav.tabs)).toEqual(['home', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance', 'leave', 'calendar', 'activity', 'permissions', 'settings']);
  });
  it('unknown permission set (pre-Phase-4 server) hides nothing', () => {
    expect(keys(resolveNavigation({ modules: ALL_MODULES, permissions: ['attendance.self.mark'] }).tabs)).toHaveLength(4);
  });
});

describe('Home quick actions and sections follow permissions', () => {
  it('no customer.field.create / customer.record.create → no "Add customer" quick action', () => {
    expect(visibleQuickActions(ALL_MODULES, { permissions: FIELD, authzVersion: 1 })).toEqual(['attendance', 'new-customer', 'sync', 'language']);
    const a = { permissions: FIELD.filter((k) => k !== 'customer.field.create'), authzVersion: 1 };
    expect(visibleQuickActions(ALL_MODULES, a)).toEqual(['attendance', 'sync', 'language']);
  });
  it('no visit permission → no visit hero / planned / done tiles', () => {
    const s = visibleHomeSections(ALL_MODULES, { permissions: ['att.record.mark'], authzVersion: 1 });
    expect([...s].sort()).toEqual(['attendance-card', 'stat-to-sync']);
  });
});

describe('PHASE10 §11.1 navigation', () => {
  const MANAGER = [...FIELD, 'gps.live.view', 'att.record.view', 'approval.inbox.view'];
  const team = { hasTeam: true, directCount: 3, subtreeCount: 5 };
  const mgr = (over: Record<string, unknown> = {}) => boot({ permissions: MANAGER, modules: [...ALL_MODULES, 'approvals'], team, ...over });

  it('a manager with a team: pinned Home + Sync keep their slots, Team + Approvals fill the rest, Today / Customers go to the top of the drawer', () => {
    const nav = resolveNavigation(mgr());
    expect(keys(nav.tabs)).toEqual(['home', 'team', 'approvals', 'sync']);
    expect(keys(nav.drawer).slice(0, 2)).toEqual(['beat', 'customers']);
    // Approvals is a tab — the drawer copy is dropped.
    expect(keys(nav.drawer)).not.toContain('approvals');
  });

  it('no team (or no team block) → Team hidden, a field layout again', () => {
    expect(keys(resolveNavigation(mgr({ team: { hasTeam: false, directCount: 0, subtreeCount: 0 } })).tabs)).not.toContain('team');
    expect(keys(resolveNavigation(mgr({ team: undefined })).tabs)).not.toContain('team');
  });

  it('a navigation without pinned items (older server) keeps the first four in order', () => {
    const tabs = ['home', 'today', 'outlets', 'approvals', 'sync'].map((key, i) => item({ key, order: i }));
    const nav = resolveNavigation(mgr({ navigation: { tabs, drawer: [] } }));
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'customers', 'approvals']);
  });

  it('wildcard keys: entity.*.view matches one segment only', () => {
    expect(holdsKey(['entity.asset.view'], 'entity.*.view')).toBe(true);
    expect(holdsKey(['entity.asset.sub.view'], 'entity.*.view')).toBe(false);
    expect(holdsKey(['entity.asset.edit'], 'entity.*.view')).toBe(false);
    expect(hasAnyPermission({ permissions: ['entity.asset.view'], authzVersion: 1 }, ['entity.*.view'])).toBe(true);
    const nav = (perms: string[]) => keys(resolveNavigation(boot({ permissions: perms, modules: [...ALL_MODULES, 'dynamic_entities'] })).drawer);
    expect(nav([...FIELD, 'entity.asset.view'])).toContain('records');
    expect(nav([...FIELD])).not.toContain('records');
  });

  it('module gates of the new items: records / forms need dynamic_entities', () => {
    const perms = [...FIELD, 'entity.asset.view', 'form.submission.create'];
    expect(keys(resolveNavigation(boot({ permissions: perms })).drawer)).not.toContain('records');
    expect(keys(resolveNavigation(boot({ permissions: perms, modules: [...ALL_MODULES, 'dynamic_entities'] })).drawer)).toEqual(expect.arrayContaining(['records', 'forms']));
  });
});
