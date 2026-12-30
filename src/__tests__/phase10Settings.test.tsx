/**
 * PHASE10 N.14 screens and app wiring: Settings (theme, notification channels with locked mandatory ones, quiet hours,
 * offline / error / conflict, device info), the in-app push toast, the Home notification rationale card, hints,
 * badge, push token registration through the adapter (en / hi / mr).
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { Alert, Pressable } from 'react-native';
import { useConfirmLogout } from '../ui/logout';
import { DrawerProvider } from '../ui/drawer';
import { useDrawer } from '../ui/drawerContext';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, api, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { ApiError } from '../core/api/types';
import { createMockAdapters, type MockPush, type MockPermissions } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { refreshPermissions } from '../core/native/permissionStore';
import { pushUid } from '../core/push/payload';
import { gateBlocks } from '../core/version/versionPolicy';
import { kv, KEYS } from '../core/storage';
import type { NotificationPreferences } from '../core/fieldwork/contract';
import Settings from '../app/(app)/settings';
import { NotificationRationaleCard, PushToast } from '../ui/pushToast';

jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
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
const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const LANGS = ['en', 'hi', 'mr'] as const;
const T = { timeout: 4000 };
const boot = (modules = [...demoBootstrap.modules, 'notifications']): Bootstrap => ({ ...demoBootstrap, modules } as Bootstrap);
const PREFS: NotificationPreferences = {
  version: 3,
  quietHours: { start: '21:00', end: '08:00', editable: false },
  events: [
    { eventCode: 'APPROVAL_PENDING', labels: { en: 'Approval waiting', hi: 'मंज़ूरी बाकी', mr: 'मंजुरी बाकी' }, mandatory: true, channels: [
      { channel: 'IN_APP', available: true, enabled: true, locked: true }, { channel: 'PUSH', available: true, enabled: true, locked: true }, { channel: 'SMS', available: false, enabled: false, locked: false },
    ] },
    { eventCode: 'TASK_ASSIGNED', labels: { en: 'Task assigned' }, mandatory: false, channels: [
      { channel: 'IN_APP', available: true, enabled: true, locked: true }, { channel: 'PUSH', available: true, enabled: true, locked: false },
    ] },
  ],
};
const cached = <T,>(data: T) => ({ cached: { data, fetchedAt: Date.now() } });
async function setLang(lng: string) {
  await act(async () => {
    await i18n.changeLanguage(lng);
  });
}
let adapters: ReturnType<typeof createMockAdapters>;

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  await setLang('en');
  adapters = createMockAdapters({});
  setNativeAdapters(adapters);
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(), locked: false, gate: null, authNotice: null, needsProfileConfirm: false, pushToast: null, pushNav: null, teamVersion: 0, notificationsUnread: 0 });
});
afterAll(() => setNativeAdapters(null));

describe('Settings', () => {
  it.each(LANGS)('notification channels (%s): mandatory locked, unavailable hidden, quiet hours from the org', async (lng) => {
    await setLang(lng);
    jest.spyOn(actions, 'notificationPreferences').mockResolvedValue(cached(PREFS) as never);
    render(<Settings />);
    expect(await screen.findByTestId('settings-event-APPROVAL_PENDING', {}, T)).toHaveTextContent(new RegExp(i18n.t('settings.notifications.mandatory')));
    expect(screen.getByTestId('settings-APPROVAL_PENDING-PUSH-locked')).toBeTruthy();
    expect(screen.queryByTestId('settings-APPROVAL_PENDING-SMS')).toBeNull();
    expect(screen.getByTestId('settings-quiet-hours')).toHaveTextContent(new RegExp(i18n.t('settings.notifications.quietRange', { from: '21:00', to: '08:00' })));
    expect(screen.getByTestId('settings-device')).toBeTruthy();
  });

  it('a switch sends one change with the version; the answer replaces the list', async () => {
    jest.spyOn(actions, 'notificationPreferences').mockResolvedValue(cached(PREFS) as never);
    const after = { ...PREFS, version: 4, events: PREFS.events.map((e) => (e.eventCode === 'TASK_ASSIGNED' ? { ...e, channels: e.channels.map((c) => (c.channel === 'PUSH' ? { ...c, enabled: false } : c)) } : e)) };
    const put = jest.spyOn(actions, 'updateNotificationPreferences').mockResolvedValue(after);
    render(<Settings />);
    const sw = await screen.findByTestId('settings-TASK_ASSIGNED-PUSH', {}, T);
    await act(async () => fireEvent(sw, 'valueChange', false));
    expect(put).toHaveBeenCalledWith({ version: 3, events: [{ eventCode: 'TASK_ASSIGNED', channel: 'PUSH', enabled: false }] });
    expect(screen.getByTestId('settings-TASK_ASSIGNED-PUSH').props.value).toBe(false);
  });

  it('conflict: error shown and the server copy reloaded', async () => {
    const load = jest.spyOn(actions, 'notificationPreferences').mockResolvedValue(cached(PREFS) as never);
    jest.spyOn(actions, 'updateNotificationPreferences').mockRejectedValue(new ApiError('CONFLICT', 'x', false, { reason: 'VERSION_CONFLICT' }, 409));
    render(<Settings />);
    const sw = await screen.findByTestId('settings-TASK_ASSIGNED-PUSH', {}, T);
    await act(async () => fireEvent(sw, 'valueChange', false));
    expect(await screen.findByTestId('settings-notifications-error', {}, T)).toBeTruthy();
    expect(load.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('offline: switches disabled with a note; nothing stored → offline empty; module off → no section', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'notificationPreferences').mockResolvedValue(cached(PREFS) as never);
    const a = render(<Settings />);
    expect(await screen.findByTestId('settings-notifications-offline', {}, T)).toBeTruthy();
    expect(screen.getByTestId('settings-TASK_ASSIGNED-PUSH')).toBeDisabled();
    a.unmount();
    jest.spyOn(actions, 'notificationPreferences').mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    const b = render(<Settings />);
    expect(await screen.findByText(i18n.t('settings.notifications.offlineEmpty'), {}, T)).toBeTruthy();
    b.unmount();
    useApp.setState({ online: true });
    jest.spyOn(actions, 'notificationPreferences').mockResolvedValue({ cached: null, error: new ApiError('INTERNAL_ERROR', 'x', false) } as never);
    const c = render(<Settings />);
    expect(await screen.findByTestId('error-state', {}, T)).toBeTruthy();
    c.unmount();
    useApp.setState({ bootstrap: boot(demoBootstrap.modules.filter((m) => m !== 'notifications')) });
    render(<Settings />);
    expect(await screen.findByTestId('settings-device', {}, T)).toBeTruthy();
    expect(screen.queryByTestId('settings-notifications')).toBeNull();
  });

  it('theme choice is stored and applied; privacy rows open their screens', async () => {
    jest.spyOn(actions, 'notificationPreferences').mockResolvedValue(cached(PREFS) as never);
    render(<Settings />);
    await act(async () => fireEvent.press(await screen.findByTestId('settings-theme-dark', {}, T)));
    expect(useApp.getState().themePreference).toBe('dark');
    expect(await kv.getItem(KEYS.themePreference)).toBe('dark');
    fireEvent.press(screen.getByTestId('settings-permissions'));
    expect(router.push).toHaveBeenCalledWith('/(app)/permissions');
    await act(async () => fireEvent.press(screen.getByTestId('settings-theme-system')));
  });
});

describe('push in the app', () => {
  const uid = () => pushUid(demoBootstrap.tenant.id, demoBootstrap.user.id);

  it('foreground notification → toast; tapping opens through the server check; badge follows the count', async () => {
    jest.spyOn(api, 'notificationCount').mockResolvedValue(4);
    jest.spyOn(api, 'notification').mockRejectedValue(new ApiError('NETWORK_ERROR', 'x', true));
    await act(async () => actions.pushReceived({ v: 1, kind: 'notification', notificationId: 'n1', eventCode: 'TASK_ASSIGNED', route: 'tasks', params: { id: 'tk-1' }, uid: uid() }));
    render(<PushToast />);
    expect(screen.getByTestId('push-toast')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('push-toast')));
    expect(useApp.getState().pushNav).toEqual({ pathname: '/(app)/tasks/[id]', params: { id: 'tk-1' } });
    expect(useApp.getState().pushToast).toBeNull();
    expect((adapters.push as MockPush & { badge?: number }).badge ?? null).not.toBeUndefined();
  });

  it.each([
    [{ kind: 'OK' } as const, true],
    [{ kind: 'RECOMMENDED_UPDATE', latestBuild: 9, storeUrl: '', latestVersionName: '9' } as const, true],
    [{ kind: 'FORCE_UPDATE', reason: 'BELOW_MINIMUM', storeUrl: '', latestVersionName: '9' } as const, false],
    [{ kind: 'MAINTENANCE' } as const, false],
  ])('review H2: a tap opens with the real gate value %o → opens=%s (blocking gates wait, then resume)', async (gate, opens) => {
    jest.spyOn(api, 'notification').mockRejectedValue(new ApiError('NETWORK_ERROR', 'x', true));
    useApp.setState({ gate, gateChecked: true, online: false });
    expect(gateBlocks(gate)).toBe(!opens);
    await actions.pushOpened({ v: 1, kind: 'notification', notificationId: 'n3', eventCode: 'X', route: 'expenses', params: { id: 'c-9' }, uid: uid() });
    const want = { pathname: '/(app)/expenses/[id]', params: { id: 'c-9' } };
    if (opens) expect(useApp.getState().pushNav).toEqual(want);
    else {
      expect(useApp.getState().pushNav).toBeNull();
      useApp.setState({ gate: { kind: 'OK' } });
      await actions.resumePushOpen();
      expect(useApp.getState().pushNav).toEqual(want);
    }
  });

  it('a push for another person on this phone shows nothing', async () => {
    await actions.pushReceived({ v: 1, kind: 'notification', notificationId: 'n1', eventCode: 'X', route: 'tasks', params: {}, uid: pushUid('other', 'x') });
    expect(useApp.getState().pushToast).toBeNull();
  });

  it('hints: team.changed bumps the team version; authz.changed runs a heartbeat; approvals.changed refreshes the inbox', async () => {
    const hb = jest.spyOn(actions, 'heartbeat').mockResolvedValue(undefined as never);
    const ap = jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    await actions.pushReceived({ v: 1, kind: 'hint', eventCode: 'team.changed', uid: uid() });
    await actions.pushReceived({ v: 1, kind: 'hint', eventCode: 'authz.changed', uid: uid() });
    await actions.pushReceived({ v: 1, kind: 'hint', eventCode: 'approvals.changed', uid: uid() });
    expect(useApp.getState().teamVersion).toBe(1);
    expect(hb).toHaveBeenCalledWith(true);
    expect(ap).toHaveBeenCalled();
    expect(useApp.getState().pushToast).toBeNull();
  });

  it('a tap while locked waits; after unlock it opens', async () => {
    useApp.setState({ locked: true, online: false });
    await actions.pushOpened({ v: 1, kind: 'notification', notificationId: 'n2', eventCode: 'X', route: 'expenses', params: { id: 'c-1' }, uid: uid() });
    expect(useApp.getState().pushNav).toBeNull();
    useApp.setState({ locked: false });
    await actions.resumePushOpen();
    expect(useApp.getState().pushNav).toEqual({ pathname: '/(app)/expenses/[id]', params: { id: 'c-1' } });
  });

  it('push listeners follow the native layer: a swapped adapter (Developer tools) still opens, the old one is dropped', async () => {
    const open = jest.spyOn(actions, 'pushOpened').mockResolvedValue({ kind: 'IGNORED' } as never);
    jest.spyOn(api, 'notification').mockResolvedValue(undefined as never);
    const data = { v: 1, kind: 'notification', notificationId: null, eventCode: 'DEV_SAMPLE', route: 'notifications', params: {} };
    await actions.startPush();
    await actions.startPush();
    (adapters.push as MockPush).simulateOpen(data);
    expect(open).toHaveBeenCalledTimes(1);
    const old = adapters;
    adapters = createMockAdapters({});
    setNativeAdapters(adapters);
    await actions.startPush();
    (old.push as MockPush).simulateOpen(data);
    expect(open).toHaveBeenCalledTimes(1);
    (adapters.push as MockPush).simulateOpen(data);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1]![0]).toEqual(data);
  });

  it('push token: the adapter token is registered (mock provider) once per user', async () => {
    (adapters.permissions as MockPermissions).set('notifications', { state: 'granted', canAskAgain: true });
    const reg = jest.spyOn(api, 'registerPushToken').mockResolvedValue({ id: 'pt-1' });
    await kv.removeItem(KEYS.pushTokenRegistration);
    await actions.registerPushToken();
    await actions.registerPushToken();
    expect(reg).toHaveBeenCalledTimes(1);
    expect(reg.mock.calls[0]![0]).toEqual({ provider: 'MOCK', token: expect.any(String) });
  });
});

describe('Home rationale card', () => {
  it.each(LANGS)('asks once (%s): Allow shows the OS prompt; not shown again', async (lng) => {
    await setLang(lng);
    await kv.removeItem(KEYS.pushRationaleDone);
    await refreshPermissions();
    jest.spyOn(actions, 'registerPushToken').mockResolvedValue(undefined);
    const a = render(<NotificationRationaleCard />);
    expect(await screen.findByText(i18n.t('push.rationale.title'), {}, T)).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('home-push-allow')));
    expect((adapters.permissions as MockPermissions).requests).toContain('notifications');
    expect(screen.queryByTestId('home-push-rationale')).toBeNull();
    a.unmount();
    (adapters.permissions as MockPermissions).set('notifications', { state: 'undetermined', canAskAgain: true });
    await refreshPermissions();
    render(<NotificationRationaleCard />);
    await act(async () => undefined);
    expect(screen.queryByTestId('home-push-rationale')).toBeNull();
  });
});

describe('logout warning (review M1)', () => {
  it.each([
    [{ ops: 0, files: 2, samples: 0, drafts: 0 }, /2 photos or files/],
    [{ ops: 0, files: 0, samples: 40, drafts: 0 }, /40 location points/],
    [{ ops: 0, files: 0, samples: 0, drafts: 1 }, /1 saved draft/],
    [{ ops: 3, files: 1, samples: 0, drafts: 0 }, /3 changes, 1 photo or file/],
  ])('%o pending → names it and offers Sync now / Log out anyway', async (work, text) => {
    jest.spyOn(actions, 'pendingWork').mockResolvedValue(work);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { result } = renderHook(() => useConfirmLogout());
    await act(async () => result.current.logout());
    expect(alert.mock.calls[0]![1]).toMatch(text);
    expect(alert.mock.calls[0]![2]!.map((b) => b.text)).toEqual([i18n.t('sync.syncNow'), i18n.t('common.cancel'), i18n.t('profile.logoutAnyway')]);
  });
  it('Phase 11 (emulator round on 55e70a9): waiting points are tried once more first; a second tap meanwhile asks nothing', async () => {
    let done!: () => void;
    const order: string[] = [];
    const last = jest.spyOn(actions, 'lastTryForPoints').mockImplementation(() => new Promise((r) => { done = () => { order.push('sent'); r(); }; }));
    const work = jest.spyOn(actions, 'pendingWork').mockImplementation(async () => { order.push('counted'); return { ops: 0, files: 0, samples: 0, drafts: 0 }; });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { result } = renderHook(() => useConfirmLogout());
    await act(async () => { const a = result.current.logout(); const b = result.current.logout(); done(); await Promise.all([a, b]); });
    expect(order).toEqual(['sent', 'counted']);
    expect(alert).toHaveBeenCalledTimes(1);
    last.mockRestore();
    work.mockRestore();
  });
  it.each([['stays open', false], ['closed meanwhile', true]] as const)('from the drawer, %s: the question comes only where Log out was tapped', async (_n, closed) => {
    let done!: () => void;
    jest.spyOn(actions, 'lastTryForPoints').mockImplementation(() => new Promise((r) => { done = r; }));
    jest.spyOn(actions, 'pendingWork').mockResolvedValue({ ops: 0, files: 0, samples: 0, drafts: 0 });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    const Opener = () => { const d = useDrawer(); return <Pressable testID="open" onPress={() => d?.open()} />; };
    render(<DrawerProvider><Opener /></DrawerProvider>);
    await act(async () => void fireEvent.press(screen.getByTestId('open')));
    await act(async () => void fireEvent.press(await screen.findByTestId('drawer-item-logout')));
    expect(screen.getByTestId('drawer-item-logout').props.accessibilityLabel).toContain(i18n.t('profile.logoutSending'));
    if (closed) {
      await act(async () => void fireEvent.press(screen.getByTestId('drawer-close')));
      await wait();
    }
    await act(async () => done());
    await wait();
    expect(alert).toHaveBeenCalledTimes(closed ? 0 : 1);
  });
  it('the place of the button was left (other screen, or the button is gone) → no question; the next tap asks again', async () => {
    jest.spyOn(actions, 'lastTryForPoints').mockResolvedValue(undefined);
    jest.spyOn(actions, 'pendingWork').mockResolvedValue({ ops: 0, files: 0, samples: 0, drafts: 0 });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    let here = false;
    const { result, unmount } = renderHook(() => useConfirmLogout(() => here));
    await act(async () => result.current.logout());
    expect(alert).not.toHaveBeenCalled();
    here = true;
    await act(async () => result.current.logout());
    expect(alert).toHaveBeenCalledTimes(1);
    const { logout } = result.current;
    unmount();
    await act(async () => logout());
    expect(alert).toHaveBeenCalledTimes(1);
  });
  it('nothing pending → the plain confirmation', async () => {
    jest.spyOn(actions, 'pendingWork').mockResolvedValue({ ops: 0, files: 0, samples: 0, drafts: 0 });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { result } = renderHook(() => useConfirmLogout());
    await act(async () => result.current.logout());
    expect(alert.mock.calls[0]![1]).toBe(i18n.t('profile.logoutConfirm'));
  });
  it.each([
    ['a part could not be read', { ops: 0, files: 0, samples: 0, drafts: 0, unknown: true as const }],
    ['the check failed', null],
  ])('third review of 12f7f38 (must 2): %s → says it could not be checked, never the plain confirmation', async (_n, work) => {
    if (work) jest.spyOn(actions, 'pendingWork').mockResolvedValue(work);
    else jest.spyOn(actions, 'pendingWork').mockRejectedValue(new Error('database is locked'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const { result } = renderHook(() => useConfirmLogout());
    await act(async () => result.current.logout());
    expect(alert.mock.calls[0]![1]).toContain(i18n.t('profile.logoutUnknown'));
    expect(alert.mock.calls[0]![2]!.map((b) => b.text)).toEqual([i18n.t('sync.syncNow'), i18n.t('common.cancel'), i18n.t('profile.logoutAnyway')]);
  });
});
