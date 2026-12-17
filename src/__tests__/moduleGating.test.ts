/** Module gating of tabs, drawer, Home quick actions and tiles (PHASE3_CONTRACT §4). */
import { gainedModules, isModuleEnabled, isScreenEnabled, isSubscriptionActive, lostModules, showsSubscriptionInactive } from '../core/modules';
import { visibleDrawerKeys, visibleHomeSections, visibleQuickActions, visibleTabs } from '../ui/navItems';

const ALL = ['beat_planning', 'visits', 'attendance', 'customers', 'notifications', 'reports'];

describe('isModuleEnabled', () => {
  it('needs the key in the list; no module needed → always on', () => {
    expect(isModuleEnabled(ALL, 'visits')).toBe(true);
    expect(isModuleEnabled(['customers'], 'visits')).toBe(false);
    expect(isModuleEnabled([], null)).toBe(true);
  });
  it('empty list (subscription not active) → everything off', () => {
    expect(isModuleEnabled([], 'customers')).toBe(false);
  });
  it('unknown set (bootstrap cached by an older build) → shown; the server still enforces', () => {
    expect(isModuleEnabled(undefined, 'customers')).toBe(true);
    expect(isModuleEnabled(null, 'attendance')).toBe(true);
  });
  it('screens map to their module; Home / Sync / Profile need none', () => {
    expect(isScreenEnabled(['customers'], 'beat')).toBe(false);
    expect(isScreenEnabled(['customers'], 'customer-new')).toBe(true);
    for (const s of ['index', 'sync', 'profile', 'language']) expect(isScreenEnabled([], s)).toBe(true);
  });
  it('lost / gained modules between two bootstraps', () => {
    expect(lostModules(ALL, ['visits'])).toEqual(['beat_planning', 'attendance', 'customers', 'notifications', 'reports']);
    expect(gainedModules(['visits'], ['visits', 'customers'])).toEqual(['customers']);
    expect(lostModules(undefined, ['visits'])).toEqual([]);
    expect(gainedModules(undefined, ['visits'])).toEqual([]);
  });
});

describe('tabs', () => {
  const names = (m: string[] | undefined) => visibleTabs(m).map((t) => t.name);
  it('all modules → 4 tabs', () => expect(names(ALL)).toEqual(['index', 'beat', 'customers', 'sync']));
  it('customers off → 3 tabs', () => expect(names(['visits', 'attendance'])).toEqual(['index', 'beat', 'sync']));
  it('nothing enabled → Home and Sync only (2 tabs)', () => expect(names([])).toEqual(['index', 'sync']));
  it('unknown → all 4', () => expect(names(undefined)).toHaveLength(4));
});

describe('drawer', () => {
  it('attendance row needs the attendance module; the rest always stays', () => {
    expect(visibleDrawerKeys(ALL).has('attendance')).toBe(true);
    const off = visibleDrawerKeys(['visits']);
    expect(off.has('attendance')).toBe(false);
    for (const k of ['profile', 'language', 'security', 'updates', 'about', 'devtools', 'logout']) expect(off.has(k)).toBe(true);
  });
});

describe('Home quick actions and tiles', () => {
  it('quick actions follow attendance / customers; Sync and Language always', () => {
    expect(visibleQuickActions(ALL)).toEqual(['attendance', 'new-customer', 'issues', 'sync', 'language']);
    expect(visibleQuickActions(['visits'])).toEqual(['sync', 'language']);
    expect(visibleQuickActions(['customers'])).toEqual(['new-customer', 'sync', 'language']);
  });
  it('visit hero and planned/done tiles need visits; the to-sync tile always shows', () => {
    const s = visibleHomeSections(['attendance']);
    expect([...s].sort()).toEqual(['attendance-card', 'stat-to-sync']);
    expect(visibleHomeSections(ALL).size).toBe(5);
  });
});

describe('subscription state (decision (a), M-M3)', () => {
  const boot = (modules: string[] | undefined, subscriptionActive?: boolean) => ({ modules, tenant: { subscriptionActive } });
  it('missing subscriptionActive (older server) counts as active', () => {
    expect(isSubscriptionActive(boot(ALL))).toBe(true);
    expect(isSubscriptionActive(null)).toBe(true);
    expect(isSubscriptionActive(boot(ALL, false))).toBe(false);
  });
  it('Home shows the inactive state for subscriptionActive false, or modules [] when the flag is missing', () => {
    expect(showsSubscriptionInactive(boot(ALL, false))).toBe(true);
    expect(showsSubscriptionInactive(boot([]))).toBe(true);
    // §11.9.2: subscription active but every module switched off by the organization → not a subscription problem
    expect(showsSubscriptionInactive(boot([], true))).toBe(false);
    expect(showsSubscriptionInactive(boot(ALL, true))).toBe(false);
    expect(showsSubscriptionInactive(boot(undefined))).toBe(false); // unknown module set (older cached bootstrap)
    expect(showsSubscriptionInactive(null)).toBe(false);
  });
});
