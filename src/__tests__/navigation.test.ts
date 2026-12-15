/**
 * PHASE4_CONTRACT §8: tabs / drawer from the server navigation (stored offline with the bootstrap), filtered by
 * permissions and enabled modules, at most 4 tabs (extra → drawer), static layout when navigation is absent.
 */
import { demoNavigation } from '../core/api/mockData';
import type { NavItem } from '../core/api/contracts';
import { MAX_TABS, resolveNavigation, visibleHomeSections, visibleQuickActions } from '../ui/navItems';

const ALL_MODULES = ['visits', 'attendance', 'customers'];
const FIELD = ['customer.record.view', 'customer.record.create', 'bpl.plan.view', 'att.record.view', 'att.record.mark', 'visit.record.view', 'visit.record.create'];
const boot = (over: Record<string, unknown> = {}) => ({ modules: ALL_MODULES, permissions: FIELD, authzVersion: 1, navigation: demoNavigation, ...over });
const keys = (l: { key: string }[]) => l.map((e) => e.key);

describe('server navigation', () => {
  it('renders the server tabs and drawer in server order', () => {
    const nav = resolveNavigation(boot());
    expect(nav.source).toBe('server');
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance']);
  });

  it('order comes from `order`, not from the array position', () => {
    const tabs = [...demoNavigation.tabs].reverse();
    expect(keys(resolveNavigation(boot({ navigation: { tabs, drawer: [] } })).tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
  });

  it('re-checks permissions: no customer.record.view → no Customers tab', () => {
    const nav = resolveNavigation(boot({ permissions: FIELD.filter((k) => k !== 'customer.record.view') }));
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'sync']);
  });

  it('re-checks modules: attendance off → no Attendance row', () => {
    expect(keys(resolveNavigation(boot({ modules: ['visits', 'customers'] })).drawer)).toEqual(['profile']);
  });

  it('items the app has no screen for are skipped; routes are matched when the key is unknown', () => {
    const tabs: NavItem[] = [
      { key: 'home', order: 1 },
      { key: 'expenses', route: '/(app)/expenses', order: 2 },
      { key: 'outlets', route: '/(app)/(tabs)/customers', order: 3 },
    ];
    expect(keys(resolveNavigation(boot({ navigation: { tabs, drawer: [] } })).tabs)).toEqual(['home', 'customers']);
  });

  it(`keeps at most ${MAX_TABS} tabs; extra tab items and stack screens move to the drawer`, () => {
    const tabs: NavItem[] = ['home', 'beat', 'customers', 'sync', 'profile', 'attendance'].map((key, i) => ({ key, order: i }));
    const nav = resolveNavigation(boot({ navigation: { tabs, drawer: [] } }));
    expect(nav.tabs).toHaveLength(MAX_TABS);
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance']);
  });

  it('Home is always a tab; Sync and Profile are always reachable (offline work never hidden)', () => {
    const nav = resolveNavigation(boot({ navigation: { tabs: [{ key: 'customers', order: 1 }], drawer: [] } }));
    expect(keys(nav.tabs)).toEqual(['home', 'customers']);
    expect(keys(nav.drawer)).toEqual(['sync', 'profile']);
  });

  it('nested drawer items are flattened, parents first, without duplicates', () => {
    const drawer: NavItem[] = [{ key: 'profile', order: 1, children: [{ key: 'attendance', order: 1 }, { key: 'profile', order: 2 }] }];
    expect(keys(resolveNavigation(boot({ navigation: { tabs: demoNavigation.tabs, drawer } })).drawer)).toEqual(['profile', 'attendance']);
  });

  it('item permissionKeys / moduleKey from the server are honoured too', () => {
    const tabs: NavItem[] = [{ key: 'home', order: 1 }, { key: 'sync', order: 2, permissionKeys: ['portal.mobile.access'] }];
    expect(keys(resolveNavigation(boot({ navigation: { tabs, drawer: [] } })).tabs)).toEqual(['home']);
    const tabs2: NavItem[] = [{ key: 'home', order: 1 }, { key: 'sync', order: 2, moduleKey: 'reports' }];
    expect(keys(resolveNavigation(boot({ navigation: { tabs: tabs2, drawer: [] } })).tabs)).toEqual(['home']);
  });
});

describe('fallback (no server navigation)', () => {
  it('older bootstrap → today\'s static layout', () => {
    const nav = resolveNavigation(boot({ navigation: undefined }));
    expect(nav.source).toBe('static');
    expect(keys(nav.tabs)).toEqual(['home', 'beat', 'customers', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance']);
  });
  it('the static layout is filtered by permissions too', () => {
    const nav = resolveNavigation(boot({ navigation: undefined, permissions: ['att.record.mark'] }));
    expect(keys(nav.tabs)).toEqual(['home', 'sync']);
    expect(keys(nav.drawer)).toEqual(['profile', 'attendance']);
  });
  it('unknown permission set (pre-Phase-4 server) hides nothing', () => {
    expect(keys(resolveNavigation({ modules: ALL_MODULES, permissions: ['attendance.self.mark'] }).tabs)).toHaveLength(4);
  });
});

describe('Home quick actions and sections follow permissions', () => {
  it('no customer.record.create → no "Add customer" quick action', () => {
    const a = { permissions: FIELD.filter((k) => k !== 'customer.record.create'), authzVersion: 1 };
    expect(visibleQuickActions(ALL_MODULES, a)).toEqual(['attendance', 'sync', 'language']);
  });
  it('no beat permission → no visit hero / planned / done tiles', () => {
    const s = visibleHomeSections(ALL_MODULES, { permissions: ['att.record.mark'], authzVersion: 1 });
    expect([...s].sort()).toEqual(['attendance-card', 'stat-to-sync']);
  });
});
