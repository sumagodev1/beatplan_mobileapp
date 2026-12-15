/**
 * PHASE5_CONTRACT §9: Profile "Position" card from the bootstrap `hierarchy` summary (level label + node name +
 * breadcrumb, reporting and territory), en / hi / mr with tenant terminology; not-placed and pre-Phase-5 states.
 * Also: the mock server returns the demo tree summary, and a sync `resetRequired` asks for a bootstrap refresh.
 */
import { act, render, screen } from '@testing-library/react-native';
import i18n, { formatDateTime, setTenantTerminology } from '../i18n';
import { useApp } from '../core/app';
import { demoBootstrap, demoHierarchy, demoHierarchyFor } from '../core/api/mockData';
import type { Bootstrap, HierarchySummary } from '../core/api/contracts';
import Profile from '../app/(app)/(tabs)/profile';
import { PositionCard, levelText, positionPath } from '../ui/positionCard';
import { parseHierarchySummary, withValidHierarchy } from '../core/hierarchy';
import { sectionLabelStyle } from '../ui/components';
import { SyncEngine } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';

jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: jest.fn(() => ({})),
    useFocusEffect: jest.fn(),
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => ({
    execAsync: jest.fn(), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  })),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));


const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({ ...demoBootstrap, ...over });

beforeEach(async () => {
  setTenantTerminology({});
  await act(async () => {
    await i18n.changeLanguage('en');
  });
  useApp.setState({ session: 'signedIn', online: true, me: null, bootstrap: boot() });
});

describe('Profile position card', () => {
  it('shows level + node + breadcrumb for reporting and territory (en)', () => {
    render(<Profile />);
    expect(screen.getByTestId('position-card')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Position' })).toBeTruthy();
    expect(screen.getByText('Nashik Team 1')).toBeTruthy();
    expect(screen.getByText('Team (reporting line)')).toBeTruthy();
    expect(screen.getByText('Path: India › West Zone › Maharashtra › Nashik Area › Nashik Team 1')).toBeTruthy();
    expect(screen.getByText('Nashik City')).toBeTruthy();
    expect(screen.getByText('Territory · City')).toBeTruthy();
    expect(screen.getByTestId('position-territory-path')).toBeTruthy();
  });

  it.each([
    ['hi', 'टीम (रिपोर्टिंग लाइन)', 'क्षेत्र · शहर', 'पथ: '],
    ['mr', 'संघ (रिपोर्टिंग लाइन)', 'क्षेत्र · शहर', 'मार्ग: '],
  ] as const)('translates labels and tenant level names (%s)', async (lng, reporting, territory, pathPrefix) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    render(<PositionCard hierarchy={demoBootstrap.hierarchy} />);
    expect(screen.getByText(reporting)).toBeTruthy();
    expect(screen.getByText(territory)).toBeTruthy();
    expect(screen.getByTestId('position-reporting-path').props.children).toContain(pathPrefix);
  });

  it('uses tenant terminology for "Position" and "Territory"', () => {
    setTenantTerminology({ position: { en: 'Placement' }, territory: { en: 'Beat area' } });
    render(<PositionCard hierarchy={demoBootstrap.hierarchy} />);
    expect(screen.getByRole('header', { name: 'Placement' })).toBeTruthy();
    expect(screen.getByText('Beat area · City')).toBeTruthy();
  });

  it('not placed in the reporting tree: explains it, no territory row', () => {
    render(<PositionCard hierarchy={{ reporting: null, territory: null }} />);
    expect(screen.getByTestId('position-not-placed')).toBeTruthy();
    expect(screen.getByText('Not placed yet')).toBeTruthy();
    expect(screen.getByText('You have not been placed in the reporting line yet. Your own work is not affected.')).toBeTruthy();
    expect(screen.queryByTestId('position-territory')).toBeNull();
  });

  it('server / cached bootstrap without the summary (before Phase 5): no card; /auth/me copy is the fallback', () => {
    const { hierarchy: _h, ...old } = demoBootstrap;
    void _h;
    useApp.setState({ bootstrap: old as Bootstrap });
    render(<Profile />);
    expect(screen.queryByTestId('position-card')).toBeNull();
    screen.unmount();
    useApp.setState({ me: { hierarchy: demoHierarchy['u-2'] } as never });
    render(<Profile />);
    expect(screen.getByText('Nashik Area')).toBeTruthy();
    expect(screen.queryByText('Nashik Team 1')).toBeNull();
  });

  it('path: one screen-reader label with commas, the visual "›" separators are not read aloud', () => {
    render(<PositionCard hierarchy={demoBootstrap.hierarchy} />);
    const path = screen.getByTestId('position-reporting-path');
    expect(path.props.accessibilityLabel).toBe('Path: India, West Zone, Maharashtra, Nashik Area, Nashik Team 1');
    expect(path.props.accessibilityLabel).not.toContain('›');
    expect(screen.getByLabelText('Path: India, West Zone, Maharashtra, Nashik Area, Nashik Team 1')).toBeTruthy();
  });

  it('shows "as of last sync" from the stored sync time, nothing when never synced', () => {
    const at = new Date('2026-12-14T09:30:00Z').getTime();
    render(<PositionCard hierarchy={demoBootstrap.hierarchy} asOf={at} />);
    expect(screen.getByTestId('position-as-of').props.children).toMatch(/^As of last sync, /);
    screen.unmount();
    render(<PositionCard hierarchy={demoBootstrap.hierarchy} asOf={null} />);
    expect(screen.queryByTestId('position-as-of')).toBeNull();
  });

  it.each([
    ['hi', 'अंतिम सिंक के अनुसार, '],
    ['mr', 'शेवटच्या सिंकनुसार, '],
  ] as const)('"as of last sync" is translated (%s)', async (lng, prefix) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    render(<PositionCard hierarchy={demoBootstrap.hierarchy} asOf={Date.now()} />);
    expect(screen.getByTestId('position-as-of').props.children).toContain(prefix);
  });

  it('Profile shows when the summary was fetched (stored with it), not the last data sync (review L13)', () => {
    const fetchedAt = new Date('2026-12-10T08:00:00Z').getTime();
    useApp.setState({ lastSyncAt: Date.now(), bootstrap: boot({ hierarchyFetchedAt: fetchedAt }) });
    render(<Profile />);
    expect(screen.getByTestId('position-as-of').props.children).toBe(
      i18n.t('hierarchy.asOf', { time: formatDateTime(fetchedAt, 'en') }),
    );
    screen.unmount();
    // No fetch time stored (summary cached by an older build): no "as of" line, even after a data sync.
    useApp.setState({ lastSyncAt: Date.now(), bootstrap: boot() });
    render(<Profile />);
    expect(screen.queryByTestId('position-as-of')).toBeNull();
    screen.unmount();
    // /auth/me's copy is the fallback: its own fetch time goes with it.
    const { hierarchy: _h, ...old } = demoBootstrap;
    void _h;
    useApp.setState({ bootstrap: old as Bootstrap, me: { hierarchy: demoHierarchy['u-2'], hierarchyFetchedAt: fetchedAt } as never });
    render(<Profile />);
    expect(screen.getByText('Nashik Area')).toBeTruthy();
    expect(screen.getByTestId('position-as-of')).toBeTruthy();
  });

  it('section header: upper case + letter spacing for English only (Devanagari conjuncts stay intact)', async () => {
    expect(sectionLabelStyle('en')).toMatchObject({ letterSpacing: 0.6, textTransform: 'uppercase' });
    for (const lng of ['hi', 'mr']) {
      expect(sectionLabelStyle(lng).letterSpacing).toBeUndefined();
      expect(sectionLabelStyle(lng).textTransform).toBeUndefined();
    }
    await act(async () => {
      await i18n.changeLanguage('hi');
    });
    render(<PositionCard hierarchy={demoBootstrap.hierarchy} />);
    const flat = [screen.getByTestId('position-card-title').props.style].flat(3).reduce((a, b) => ({ ...a, ...b }), {});
    expect(flat.letterSpacing).toBeUndefined();
    expect(screen.getByRole('header', { name: 'पद' })).toBeTruthy();
  });

  it('level labels: resolved string as is, { en, hi, mr } by language with English fallback', () => {
    expect(levelText('Cluster', 'hi')).toBe('Cluster');
    expect(levelText({ en: 'Area', hi: 'एरिया' }, 'hi')).toBe('एरिया');
    expect(levelText({ en: 'Area' }, 'mr')).toBe('Area');
    expect(levelText(null, 'en')).toBe('');
  });

  it('breadcrumb with or without the node itself gives the same path', () => {
    const pos = demoHierarchy['u-1']!.reporting!;
    expect(positionPath(pos)).toEqual(['India', 'West Zone', 'Maharashtra', 'Nashik Area', 'Nashik Team 1']);
    expect(positionPath({ ...pos, breadcrumb: pos.breadcrumb.slice(0, -1) })).toEqual(positionPath(pos));
  });
});

describe('mock hierarchy summary mirrors the backend demo seed (prisma/seed-hierarchy.ts DEMO_TREES)', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const levels = (p: HierarchySummary['reporting']) => p!.breadcrumb.map((c) => levelText(c.levelLabel, 'en'));
  const names = (p: HierarchySummary['reporting']) => p!.breadcrumb.map((c) => c.name);

  it('reporting: India → West Zone → Maharashtra → Nashik Area → Nashik Team 1; field in the team, manager on the area', () => {
    const field = demoHierarchyFor('u-1').reporting!;
    expect(names(field)).toEqual(['India', 'West Zone', 'Maharashtra', 'Nashik Area', 'Nashik Team 1']);
    expect(levels(field)).toEqual(['Country', 'Zone', 'Region', 'Area', 'Team']);
    expect(field).toMatchObject({ nodeName: 'Nashik Team 1', nodeCode: 'NSK-T1' });
    expect(demoHierarchyFor('u-2').reporting).toMatchObject({ nodeName: 'Nashik Area', nodeCode: 'NSK-A' });
    expect(demoHierarchyFor('u-3').reporting).toMatchObject({ nodeName: 'India', nodeCode: 'IN' });
    // The manager's node is the field employee's parent (team view scope stays on the server).
    expect(field.breadcrumb.map((c) => c.id)).toContain(demoHierarchyFor('u-2').reporting!.nodeId);
  });

  it('territory: Country → State → City; manager on Maharashtra (State), field on Nashik City (City), admin not placed', () => {
    const field = demoHierarchyFor('u-1').territory!;
    expect(names(field)).toEqual(['India', 'Maharashtra', 'Nashik City']);
    expect(levels(field)).toEqual(['Country', 'State', 'City']);
    expect(field).toMatchObject({ nodeName: 'Nashik City', nodeCode: 'NSK', levelLabel: { en: 'City', hi: 'शहर', mr: 'शहर' } });
    const manager = demoHierarchyFor('u-2').territory!;
    expect(manager).toMatchObject({ nodeName: 'Maharashtra', nodeCode: 'MH', levelLabel: { en: 'State' } });
    expect(names(manager)).toEqual(['India', 'Maharashtra']);
    expect(demoHierarchyFor('u-3').territory).toBeNull();
    expect(demoHierarchyFor('nobody')).toEqual({ reporting: null, territory: null });
    expect(demoBootstrap.hierarchy).toEqual(demoHierarchyFor('u-1'));
  });

  it('node ids are UUID-shaped and unique across both trees; every position has a node code', () => {
    const ids = new Set<string>();
    for (const h of Object.values(demoHierarchy)) {
      for (const p of [h.reporting, h.territory]) {
        if (!p) continue;
        expect(p.nodeId).toMatch(UUID);
        expect(p.nodeCode).toEqual(expect.any(String));
        p.breadcrumb.forEach((c) => {
          expect(c.id).toMatch(UUID);
          ids.add(`${c.id}:${c.name}`);
        });
      }
    }
    expect(new Set([...ids].map((x) => x.split(':')[0])).size).toBe(ids.size);
  });
});

describe('runtime validation of the hierarchy summary (review L14)', () => {
  const good = demoHierarchyFor('u-1');

  it('a well-formed summary passes unchanged', () => {
    expect(parseHierarchySummary(good)).toEqual(good);
    expect(parseHierarchySummary({ reporting: null, territory: null })).toEqual({ reporting: null, territory: null });
  });

  it('a plain-string level label (cached by an older build) is still shown, as { en }', () => {
    const old = { reporting: { ...good.reporting!, levelLabel: 'Team', breadcrumb: [{ id: 'x', name: 'India', levelLabel: 'Country' }] }, territory: null };
    expect(parseHierarchySummary(old)!.reporting).toMatchObject({ levelLabel: { en: 'Team' }, breadcrumb: [{ levelLabel: { en: 'Country' } }] });
    render(<PositionCard hierarchy={old as never} />);
    expect(screen.getByText('Team (reporting line)')).toBeTruthy();
  });

  it.each([
    ['not an object', 'oops'],
    ['missing territory', { reporting: null }],
    ['position without nodeId', { reporting: { nodeName: 'X', levelLabel: {}, breadcrumb: [] }, territory: null }],
    ['breadcrumb not a list', { reporting: { ...demoHierarchyFor('u-1').reporting!, breadcrumb: 'India' }, territory: null }],
    ['level label a number', { reporting: { ...demoHierarchyFor('u-1').reporting!, levelLabel: 7 }, territory: null }],
  ])('malformed (%s) → treated as absent, no crash', (_name, raw) => {
    expect(parseHierarchySummary(raw)).toBeUndefined();
    render(<PositionCard hierarchy={raw as never} />);
    expect(screen.queryByTestId('position-card')).toBeNull();
  });

  it('withValidHierarchy drops a malformed summary, keeps the rest, stamps the fetch time only with a summary', () => {
    const bad = withValidHierarchy({ ...demoBootstrap, hierarchy: { reporting: 1 } as never }, 123);
    expect(bad.hierarchy).toBeUndefined();
    expect(bad.hierarchyFetchedAt).toBeUndefined();
    expect(bad.user).toEqual(demoBootstrap.user);
    const ok = withValidHierarchy(demoBootstrap, 456);
    expect(ok).toMatchObject({ hierarchy: demoBootstrap.hierarchy, hierarchyFetchedAt: 456 });
    // A cached copy keeps the time it was stored with.
    expect(withValidHierarchy(ok).hierarchyFetchedAt).toBe(456);
    expect(withValidHierarchy(null)).toBeNull();
  });

  it('a malformed cached summary never crashes Profile', () => {
    useApp.setState({ bootstrap: { ...demoBootstrap, hierarchy: { reporting: { nodeId: 5 } } } as never });
    render(<Profile />);
    expect(screen.getByTestId('profile-screen')).toBeTruthy();
    expect(screen.queryByTestId('position-card')).toBeNull();
  });
});

describe('changed position (scope_version → sync resetRequired)', () => {
  it('tells the app (bootstrap refresh) and re-pulls the dataset from scratch', async () => {
    const onResetRequired = jest.fn();
    const pull = jest.fn()
      .mockResolvedValueOnce({ changes: [], nextCursor: '0', hasMore: false, resetRequired: true })
      .mockResolvedValue({ changes: [], nextCursor: '1', hasMore: false, resetRequired: false });
    const cursors = new MemoryCursorStore();
    await cursors.set('customers', 'old');
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(),
      cursors,
      applier: { onAccepted: async () => undefined, applyChanges: async () => undefined, resetDataset: async () => undefined, applyServerRecord: async () => undefined },
      uuid: () => 'op',
      datasets: ['customers'],
      transport: { push: async () => [], pull },
      onResetRequired,
    });
    await engine.syncNow();
    expect(onResetRequired).toHaveBeenCalledWith('customers');
    expect(pull).toHaveBeenLastCalledWith('customers', null);
  });
});
