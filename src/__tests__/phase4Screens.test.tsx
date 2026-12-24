/**
 * Render tests of the Phase 4 screens (UI review M6): location disclosure, permission denied, the account state for a
 * role without the mobile app, the permission-blocked sync card, the tab bar with a server navigation and the Sync
 * badge in the drawer. Asserts testIDs, accessibility roles and en / hi / mr text (with tenant terminology).
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { actions, engine, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap, NavItem } from '../core/api/contracts';
import type { OutboxOperation } from '../core/sync/types';
import LocationDisclosure from '../app/(app)/location-disclosure';
import AccountState from '../app/account-state';
import SyncCentre from '../app/(app)/(tabs)/sync';
import { PermissionDenied, useFieldAction } from '../ui/permissionGate';
import { FloatingTabBar } from '../ui/FloatingTabBar';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Avatar, Body, HEADING_MAX_FONT_SCALE, MenuButton, OFFLINE_BANNER_LINES, OFFLINE_BANNER_MAX_FONT_SCALE, OfflineBanner, ScreenHeader, Title } from '../ui/components';
import { DrawerContext } from '../ui/drawerContext';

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

const { router, useLocalSearchParams } = jest.requireMock('expo-router') as {
  router: Record<'push' | 'replace' | 'back', jest.Mock>;
  useLocalSearchParams: jest.Mock;
};

const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({ ...demoBootstrap, ...over });
const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  useLocalSearchParams.mockReturnValue({});
  setTenantTerminology({});
  await act(async () => {
    await i18n.changeLanguage('en');
  });
  useApp.setState({
    session: 'signedIn', online: true, bootstrap: boot({ mustAcceptLocationDisclosure: true }), authNotice: null,
    disclosureTextUpdated: false, counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 },
  });
});

describe('location disclosure screen', () => {
  it('shows the prominent disclosure with its points, agree / not now buttons (en)', () => {
    render(<LocationDisclosure />);
    expect(screen.getByTestId('location-disclosure-screen')).toBeTruthy();
    for (const k of ['use', 'background', 'sharing', 'choice']) expect(screen.getByTestId(`disclosure-${k}`)).toBeTruthy();
    expect(screen.getByTestId('disclosure-accept').props.accessibilityRole).toBe('button');
    expect(screen.getByTestId('disclosure-not-now')).toBeTruthy();
    expect(screen.getByRole('header', { name: tr('disclosure.title') })).toBeTruthy();
    expect(screen.queryByTestId('disclosure-offline-note')).toBeNull();
  });

  it.each(['hi', 'mr'] as const)('uses tenant terminology for the customer and the visit (%s)', async (lng) => {
    setTenantTerminology({ customer: { en: 'Doctor', hi: 'डॉक्टर', mr: 'डॉक्टर' }, visit: { en: 'Call', hi: 'कॉल', mr: 'कॉल' } });
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    render(<LocationDisclosure />);
    const use = screen.getByTestId('disclosure-use');
    expect(use).toHaveTextContent(/डॉक्टर/);
    expect(use).toHaveTextContent(/कॉल/);
    expect(screen.getByText(i18n.t('disclosure.title'))).toBeTruthy();
  });

  it('offline: says the agreement will be saved if the user agrees (not that it already is)', () => {
    useApp.setState({ online: false });
    render(<LocationDisclosure />);
    expect(screen.getByTestId('disclosure-offline-note')).toHaveTextContent(tr('disclosure.offlineNote'));
    expect(tr('disclosure.offlineNote')).toMatch(/If you agree now/);
  });

  it('"text updated" notice after the server refused an older version', () => {
    useApp.setState({ disclosureTextUpdated: true });
    render(<LocationDisclosure />);
    expect(screen.getByTestId('disclosure-text-updated')).toHaveTextContent(tr('disclosure.textUpdated'));
  });

  it('already agreed (opened from Profile): read-only, with Close and no agree button', () => {
    useApp.setState({ bootstrap: boot({ mustAcceptLocationDisclosure: false }) });
    useLocalSearchParams.mockReturnValue({ from: 'review' });
    render(<LocationDisclosure />);
    expect(screen.getByTestId('disclosure-accepted-note')).toBeTruthy();
    expect(screen.queryByTestId('disclosure-accept')).toBeNull();
    fireEvent.press(screen.getByTestId('disclosure-close'));
    expect(router.back).toHaveBeenCalled();
  });

  it('the field action that opened it continues after "I agree" (no second tap)', async () => {
    const work = jest.fn();
    function Action() {
      const fieldAction = useFieldAction();
      return (
        <Pressable testID="start-visit" onPress={() => fieldAction(work)}>
          <Text>start</Text>
        </Pressable>
      );
    }
    render(<Action />);
    fireEvent.press(screen.getByTestId('start-visit'));
    expect(work).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/location-disclosure', params: { from: 'action' } });
    screen.unmount();

    jest.spyOn(actions, 'acceptLocationDisclosure').mockImplementation(async () => {
      useApp.setState({ bootstrap: boot({ mustAcceptLocationDisclosure: false }) });
      return 'ACCEPTED';
    });
    useLocalSearchParams.mockReturnValue({ from: 'action' });
    jest.useFakeTimers();
    render(<LocationDisclosure />);
    await act(async () => {
      fireEvent.press(screen.getByTestId('disclosure-accept'));
    });
    act(() => jest.runAllTimers());
    jest.useRealTimers();
    expect(router.back).toHaveBeenCalled();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('"Not now" drops the waiting field action', () => {
    const work = jest.fn();
    function Action() {
      const fieldAction = useFieldAction();
      return <Pressable testID="go" onPress={() => fieldAction(work)} />;
    }
    render(<Action />);
    fireEvent.press(screen.getByTestId('go'));
    screen.unmount();
    render(<LocationDisclosure />);
    fireEvent.press(screen.getByTestId('disclosure-not-now'));
    expect(work).not.toHaveBeenCalled();
  });
});

describe('permission denied state', () => {
  it.each(['en', 'hi', 'mr'] as const)('alert with the translated title and body (%s)', async (lng) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    render(<PermissionDenied title="X" />);
    expect(screen.getByTestId('permission-denied')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.props.accessibilityLabel).toBe(`${i18n.t('authz.deniedTitle')}. ${i18n.t('authz.deniedBody')}`);
    expect(screen.getByText(i18n.t('authz.deniedBody'))).toBeTruthy();
    expect(screen.getByTestId('permission-denied-home').props.accessibilityRole).toBe('button');
  });
});

describe('account state: mobile app not available for the role', () => {
  it('channel removed: the channel text', () => {
    useApp.setState({ session: 'signedOut', authNotice: { code: 'CHANNEL_NOT_ALLOWED', details: { allowedChannels: ['WEB'] } } });
    render(<AccountState />);
    expect(screen.getByTestId('account-state-CHANNEL_NOT_ALLOWED')).toBeTruthy();
    expect(screen.getByTestId('account-state-body')).toHaveTextContent(tr('accountState.CHANNEL_NOT_ALLOWED.body'));
  });

  it('mobile access missing at sign-in (Org Admin): the plain text, not "you were signed out"', () => {
    useApp.setState({ session: 'signedOut', authNotice: { code: 'CHANNEL_NOT_ALLOWED', details: { permission: 'portal.mobile.access' } } });
    render(<AccountState />);
    expect(screen.getByTestId('account-state-body')).toHaveTextContent(tr('accountState.CHANNEL_NOT_ALLOWED.body'));
    expect(screen.queryByTestId('account-state-unsynced')).toBeNull();
  });

  it.each(['hi', 'mr'] as const)('mobile access removed mid-session: explains it and that unsynced work is kept (%s)', async (lng) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    useApp.setState({ session: 'signedOut', authNotice: { code: 'CHANNEL_NOT_ALLOWED', details: { permission: 'portal.mobile.access', sessionEnded: true, unsynced: 2 } } });
    render(<AccountState />);
    expect(screen.getByTestId('account-state-body')).toHaveTextContent(i18n.t('accountState.CHANNEL_NOT_ALLOWED.bodyAccess'));
    expect(screen.getByTestId('account-state-unsynced')).toHaveTextContent(i18n.t('accountState.unsyncedKept', { count: 2 }));
    expect(screen.getByRole('header', { name: i18n.t('accountState.CHANNEL_NOT_ALLOWED.title') })).toBeTruthy();
    expect(screen.getByTestId('account-state-back').props.accessibilityRole).toBe('button');
  });
});

describe('account state: deactivated while signed in (PHASE5_CONTRACT §11, 401 ACCOUNT_INACTIVE)', () => {
  it.each([
    ['en', 'Your account has been deactivated. Contact your administrator.'],
    ['hi', 'आपका खाता निष्क्रिय कर दिया गया है। अपने एडमिन से संपर्क करें।'],
    ['mr', 'तुमचे खाते निष्क्रिय करण्यात आले आहे. तुमच्या ॲडमिनशी संपर्क साधा.'],
  ] as const)('says the account was deactivated, not "administrator reset this phone"; unsynced work kept (%s)', async (lng, text) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    useApp.setState({ session: 'signedOut', authNotice: { code: 'ACCOUNT_INACTIVE', details: { status: 'INACTIVE', deactivated: true, unsynced: 3 } } });
    render(<AccountState />);
    expect(screen.getByTestId('account-state-ACCOUNT_INACTIVE')).toBeTruthy();
    expect(screen.getByTestId('account-state-body')).toHaveTextContent(text);
    expect(screen.getByTestId('account-state-body')).not.toHaveTextContent(i18n.t('accountState.SESSION_EXPIRED.bodyRevoked'));
    expect(screen.getByTestId('account-state-unsynced')).toHaveTextContent(i18n.t('accountState.unsyncedKept', { count: 3 }));
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('refused at sign-in (no deactivated flag): the existing "inactive or suspended" text', () => {
    useApp.setState({ session: 'signedOut', authNotice: { code: 'ACCOUNT_INACTIVE', details: { status: 'SUSPENDED' } } });
    render(<AccountState />);
    expect(screen.getByTestId('account-state-body')).toHaveTextContent(i18n.t('accountState.ACCOUNT_INACTIVE.body'));
  });
});

const op = (over: Partial<OutboxOperation>): OutboxOperation => ({
  operationId: 'o1', seq: 1, entity: 'customer', entityId: 'c1', op: 'CREATE', action: null, payload: { name: 'Shree Stores' },
  baseVersion: null, dependsOn: null, status: 'QUEUED', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-15T10:00:00Z',
  createdAt: 1, updatedAt: 1, resolution: null, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, ...over,
} as OutboxOperation);

describe('sync centre: item refused for a missing permission', () => {
  const blocked = op({ status: 'BLOCKED_BY_POLICY', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { permission: 'customer.field.create' } });
  const follower = op({ operationId: 'o2', seq: 2, op: 'UPDATE', status: 'QUEUED', payload: { name: 'Shree Stores 2' } });

  it.each(['en', 'hi'] as const)('Issues card with the reason, the support code and "ask your admin" guidance (%s)', async (lng) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    jest.spyOn(engine, 'listOperations').mockResolvedValue([blocked, follower]);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(screen.getByTestId('sync-tab-failed').props.accessibilityRole).toBe('tab');
    expect(await screen.findByTestId('op-forbidden')).toHaveTextContent(i18n.t('sync.forbiddenPermission'));
    expect(screen.getByTestId('op-error-code')).toHaveTextContent(i18n.t('sync.errorCode', { code: 'FORBIDDEN · customer.field.create' }));
    expect(screen.getByTestId('sync-ask-admin')).toHaveTextContent(i18n.t('sync.askAdmin'));
    expect(screen.getByTestId('retry-op')).toBeTruthy();
  });

  it('the later change of the same record says it waits for the earlier one (review L6)', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([blocked, follower]);
    render(<SyncCentre />);
    expect(await screen.findByTestId('op-waiting-earlier')).toHaveTextContent(tr('sync.waitingEarlier'));
  });
});

const tabRoutes = ['index', 'beat', 'customers', 'sync', 'profile'].map((name) => ({ key: `${name}-k`, name }));
const tabProps = () =>
  ({
    state: { index: 0, routes: tabRoutes },
    emitter: { emit: jest.fn(() => ({ defaultPrevented: false })) },
    navigateToTab: jest.fn(),
    insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }) as unknown as BottomTabBarProps;
const navItem = (key: string, order: number, extra: Partial<NavItem> = {}): NavItem => ({
  key, labels: {}, icon: null, route: key, order, permissionKeys: [], moduleKey: null, children: [], ...extra,
});

describe('tab bar from the server navigation', () => {
  it('a server navigation without Outlets shows no Customers tab; the rest stays', () => {
    useApp.setState({
      bootstrap: boot({ navigation: { tabs: [navItem('home', 1), navItem('today', 2), navItem('sync', 3)], drawer: [navItem('profile', 1)] } }),
    });
    render(<FloatingTabBar {...tabProps()} />);
    expect(screen.queryByTestId('tab-customers')).toBeNull();
    for (const id of ['tab-home', 'tab-beat', 'tab-sync']) expect(screen.getByTestId(id).props.accessibilityRole).toBe('tab');
  });

  it('Sync moved to the drawer by the tab limit: the attention badge is on the menu button', () => {
    useApp.setState({
      bootstrap: boot({ navigation: { tabs: [navItem('home', 1), navItem('today', 2), navItem('outlets', 3), navItem('profile', 4), navItem('sync', 5)], drawer: [] } }),
      counts: { pending: 0, failed: 2, conflicts: 1, blocked: 0, held: 0 },
    });
    render(
      <DrawerContext.Provider value={{ open: jest.fn(), close: jest.fn(), isOpen: false }}>
        <MenuButton />
      </DrawerContext.Provider>,
    );
    expect(screen.getByTestId('drawer-open-badge')).toHaveTextContent('3');
    expect(screen.getByTestId('drawer-open').props.accessibilityLabel).toContain(tr('tabs.badge', { count: 3 }));
  });

  it('Sync is a tab: no badge on the menu button (it is on the tab)', () => {
    useApp.setState({ counts: { pending: 0, failed: 2, conflicts: 0, blocked: 0, held: 0 } });
    render(
      <DrawerContext.Provider value={{ open: jest.fn(), close: jest.fn(), isOpen: false }}>
        <MenuButton />
      </DrawerContext.Provider>,
    );
    expect(screen.queryByTestId('drawer-open-badge')).toBeNull();
  });
});

describe('Dynamic Type at the accessibility sizes (mobile-tester P4)', () => {
  it('headings stop growing at the heading cap; body text keeps full scaling', () => {
    render(
      <>
        <ScreenHeader title="Route plan — Today" subtitle="Tue, 15 Dec" />
        <Title>Use of your location</Title>
        <Body>Your work is saved on this phone.</Body>
      </>,
    );
    for (const h of screen.getAllByRole('header')) expect(h.props.maxFontSizeMultiplier).toBe(HEADING_MAX_FONT_SCALE);
    expect(screen.getByText('Your work is saved on this phone.').props.maxFontSizeMultiplier).toBeUndefined();
  });

  it('the fixed dark header (subtitle too) is capped: at AX5 it covered the whole screen (mobile-tester P5)', () => {
    render(<ScreenHeader title="Profile" subtitle="Your account and app settings" />);
    expect(screen.getByText('Your account and app settings').props.maxFontSizeMultiplier).toBe(HEADING_MAX_FONT_SCALE);
  });

  it('simulator round 4 L2: the offline banner stays a strip at the largest text size (capped scale, at most 3 lines, whole sentence read out)', () => {
    useApp.setState({ online: false });
    render(<OfflineBanner />);
    const text = screen.getByTestId('offline-banner-text');
    expect(text.props.maxFontSizeMultiplier).toBe(OFFLINE_BANNER_MAX_FONT_SCALE);
    expect(OFFLINE_BANNER_MAX_FONT_SCALE).toBeLessThanOrEqual(HEADING_MAX_FONT_SCALE);
    expect(text.props.numberOfLines).toBe(OFFLINE_BANNER_LINES);
    expect(screen.getByTestId('offline-banner').props.accessibilityLabel).toBe(tr('network.offline'));
    useApp.setState({ online: true });
  });

  it('simulator round 4 L2: the Sync tab number keeps its size (never cut at the largest text size); the label says it', () => {
    useApp.setState({ counts: { pending: 0, failed: 120, conflicts: 0, blocked: 0, held: 0 } });
    render(<FloatingTabBar {...tabProps()} />);
    const n = screen.getByTestId('tab-sync-badge-text');
    expect(n.props.allowFontScaling).toBe(false);
    expect(n.props.numberOfLines).toBe(1);
    expect(n).toHaveTextContent('99+');
    expect(screen.getByTestId('tab-sync-badge').props.style).toMatchObject({ minHeight: 18 });
    expect(screen.getByTestId('tab-sync').props.accessibilityLabel).toContain(tr('tabs.badge', { count: 120 }));
  });

  it('avatar initials inside the fixed circle do not scale (they overflowed it)', () => {
    render(<Avatar name="Test Fieldone" />);
    // The circle hides its descendants from accessibility queries on purpose.
    expect(screen.getByText('TF', { includeHiddenElements: true }).props.allowFontScaling).toBe(false);
  });
});
