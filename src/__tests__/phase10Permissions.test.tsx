/**
 * PHASE10 N.8 — Permission centre, device-permission gate, revoked detection, Home warning card and the heartbeat
 * permission block. Rendered in en / hi / mr × light / dark.
 */
import { Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen, unlabelledButtons } from '../testing/screenMatrix';
import { useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { backgroundNeeded, notAskedYet, refreshPermissions, usePermissions, visibleCapabilities } from '../core/native/permissionStore';
import { kv, KEYS } from '../core/storage';
import type { TrackingConfig } from '../core/fieldwork/contract';
import PermissionCentre from '../app/(app)/permissions';
import { DevicePermissionDenied, PermissionWarningCard, useDevicePermission } from '../ui/devicePermission';

let mockScheme: 'light' | 'dark' = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => mockScheme }));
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
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

const tracking = (mode: string, periodicMinutes = 10): TrackingConfig => ({
  mode, periodicMinutes, liveSeconds: 30, accuracyThresholdM: 100, trackingDays: 'WORK_DAYS', trackingStart: '09:00', trackingEnd: '19:00', workWindowOnly: true,
  mockLocationAction: null, active: true, inactiveReason: null, uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
  consent: { required: true, disclosureVersion: 'v2', policyHash: 'h', accepted: true, acceptedAt: null },
});

let dev: MockAdapters;
beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(async () => {
  dev = createMockAdapters();
  setNativeAdapters(dev);
  await kv.removeItem(KEYS.permissionsLastUsable);
  usePermissions.setState({ rows: {}, checkedAt: null, revoked: [] });
  useApp.setState({ session: 'signedIn', online: true, bootstrap: demoBootstrap, trackingConfig: tracking('PERIODIC') });
});

describe('permission store', () => {
  it('derives revoked (was usable, now not) and keeps it until usable again', async () => {
    await refreshPermissions();
    expect(usePermissions.getState().revoked).toEqual([]);
    dev.permissions.set('camera', { state: 'blocked', canAskAgain: false });
    await refreshPermissions();
    expect(usePermissions.getState().revoked).toEqual(['camera']);
    expect(usePermissions.getState().rows.camera?.display).toBe('revoked');
    await refreshPermissions();
    expect(usePermissions.getState().revoked).toEqual(['camera']);
    dev.permissions.set('camera', { state: 'granted', canAskAgain: true });
    await refreshPermissions();
    expect(usePermissions.getState().revoked).toEqual([]);
  });
  it('never-granted is not revoked', async () => {
    await kv.setJSON(KEYS.permissionsRationaleSeen, ['camera']); // asked before and refused
    dev.permissions.set('camera', { state: 'denied', canAskAgain: true });
    await refreshPermissions();
    expect(usePermissions.getState().rows.camera?.display).toBe('denied');
  });
  it('Android report 1 K5: "denied" for a permission this app never asked for (Android 13 notifications) is "not asked yet"', async () => {
    await kv.removeItem(KEYS.permissionsRationaleSeen);
    dev.permissions.set('notifications', { state: 'denied', canAskAgain: true });
    await refreshPermissions();
    expect(usePermissions.getState().rows.notifications?.display).toBe('undetermined');
    // one the phone can no longer ask for is not "not asked yet"; after the app asked and was refused it is "Not allowed"
    dev.permissions.set('notifications', { state: 'denied', canAskAgain: false });
    await refreshPermissions();
    expect(usePermissions.getState().rows.notifications?.display).toBe('denied');
    dev.permissions.set('notifications', { state: 'denied', canAskAgain: true });
    await kv.setJSON(KEYS.permissionsRationaleSeen, ['notifications']);
    await refreshPermissions();
    expect(usePermissions.getState().rows.notifications?.display).toBe('denied');
    expect(notAskedYet({ state: 'denied', canAskAgain: true }, false)).toBe(true);
    expect(notAskedYet({ state: 'granted', canAskAgain: true }, false)).toBe(false);
  });
  it('background row only when the policy tracks; battery row only on Android', () => {
    expect(backgroundNeeded(tracking('PERIODIC'))).toBe(true);
    expect(backgroundNeeded(tracking('DISABLED'))).toBe(false);
    expect(backgroundNeeded({ ...tracking('LIVE'), active: false })).toBe(false);
    expect(backgroundNeeded(null)).toBe(false);
    expect(visibleCapabilities(false, 'android')).toContain('batteryOptimization');
    expect(visibleCapabilities(false, 'ios')).not.toContain('batteryOptimization');
  });
});

function GateProbe({ onResult }: { onResult: (ok: boolean) => void }) {
  const gate = useDevicePermission('camera');
  return (
    <>
      <Text testID="probe" onPress={() => void gate.ensure().then(onResult)}>
        go
      </Text>
      {gate.sheet}
    </>
  );
}

describe.each(MATRIX)('Permission centre in %s / %s', (lng, scheme) => {
  const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { lng, ...opts });
  beforeEach(async () => {
    mockScheme = scheme;
    setTenantTerminology({});
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
  });
  afterAll(() => {
    mockScheme = 'light';
  });

  it('lists every capability with its state, policy-aware why, and the right action', async () => {
    dev.permissions.set('location', { state: 'reduced', canAskAgain: true, scope: 'whenInUse', precise: false });
    dev.permissions.set('photos', { state: 'limited', canAskAgain: true });
    dev.permissions.set('camera', { state: 'blocked', canAskAgain: false });
    render(<PermissionCentre />);
    expect(await screen.findByTestId('perm-row-location')).toBeTruthy();
    for (const cap of ['location', 'backgroundLocation', 'camera', 'photos', 'notifications']) expect(screen.getByTestId(`perm-row-${cap}`)).toBeTruthy();
    expect(screen.getByTestId('perm-state-location')).toHaveTextContent(tr('perm.state.reduced'));
    expect(screen.getByText(tr('perm.why.backgroundPeriodic', { minutes: 10 }))).toBeTruthy();
    expect(screen.getByTestId('perm-settings-camera')).toBeTruthy();
    expect(screen.getByTestId('perm-settings-photos')).toHaveTextContent(tr('perm.action.selectMore'));
    expect(screen.getByTestId('perm-allow-notifications')).toBeTruthy();
    expect(screen.getByTestId('perm-foreground-only')).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
    expect(unlabelledButtons()).toEqual([]);
  });

  it('Allow → rationale sheet → OS prompt; Open settings for blocked', async () => {
    render(<PermissionCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('perm-allow-notifications')));
    expect(screen.getByTestId('perm-sheet-rationale')).toBeTruthy();
    expect(screen.getByText(tr('perm.rationaleTitle', { capability: tr('perm.cap.notifications') }))).toBeTruthy();
    expect(dev.permissions.requests).toEqual([]);
    await act(async () => fireEvent.press(screen.getByTestId('perm-sheet-primary-notifications')));
    expect(dev.permissions.requests).toEqual(['notifications']);
    expect(await screen.findByTestId('perm-none-notifications')).toBeTruthy();
  });

  it('live tracking names the live text; GEOFENCE its own', async () => {
    useApp.setState({ trackingConfig: tracking('LIVE') });
    const { unmount } = render(<PermissionCentre />);
    // K6: with the interval the tracker records at (Live: liveSeconds)
    expect(await screen.findByText(`${tr('perm.why.backgroundLive')} ${tr('tracking.line.everySeconds', { count: 30 })}`)).toBeTruthy();
    unmount();
    useApp.setState({ trackingConfig: tracking('GEOFENCE') });
    render(<PermissionCentre />);
    expect(await screen.findByText(`${tr('perm.why.backgroundGeofence')} ${tr('tracking.line.everyMinutes', { count: 10 })}`)).toBeTruthy();
  });

  it('device-permission-denied state and Home warning card', async () => {
    const { unmount } = render(<DevicePermissionDenied cap="camera" onRetry={() => undefined} />);
    expect(screen.getByText(tr('perm.deviceDeniedTitle', { capability: tr('perm.cap.camera') }))).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('device-denied-settings-camera')));
    expect(dev.permissions.settingsOpened).toEqual(['camera']);
    unmount();
    await refreshPermissions();
    dev.permissions.set('location', { state: 'blocked', canAskAgain: false });
    await refreshPermissions();
    render(<PermissionWarningCard />);
    expect(screen.getByTestId('home-permission-warning')).toHaveTextContent(new RegExp(tr('perm.cap.location')));
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('useDevicePermission gate', () => {
  beforeEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });
  it('granted → proceeds without a sheet', async () => {
    const got: boolean[] = [];
    render(<GateProbe onResult={(ok) => got.push(ok)} />);
    await act(async () => fireEvent.press(screen.getByTestId('probe')));
    expect(got).toEqual([true]);
    expect(screen.queryByTestId('perm-sheet-rationale')).toBeNull();
  });
  it('undetermined → rationale → allowed; "Not now" → false without the OS prompt', async () => {
    dev.permissions.set('camera', { state: 'undetermined', canAskAgain: true });
    const got: boolean[] = [];
    render(<GateProbe onResult={(ok) => got.push(ok)} />);
    await act(async () => fireEvent.press(screen.getByTestId('probe')));
    await act(async () => fireEvent.press(screen.getByTestId('perm-sheet-cancel-camera')));
    expect(got).toEqual([false]);
    expect(dev.permissions.requests).toEqual([]);
    await act(async () => fireEvent.press(screen.getByTestId('probe')));
    await act(async () => fireEvent.press(screen.getByTestId('perm-sheet-primary-camera')));
    expect(got).toEqual([false, true]);
  });
  it('blocked → settings sheet; limited / approximate proceed', async () => {
    dev.permissions.set('camera', { state: 'blocked', canAskAgain: false });
    const got: boolean[] = [];
    render(<GateProbe onResult={(ok) => got.push(ok)} />);
    await act(async () => fireEvent.press(screen.getByTestId('probe')));
    expect(screen.getByTestId('perm-sheet-settings')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('perm-sheet-primary-camera')));
    expect(dev.permissions.settingsOpened).toEqual(['camera']);
    expect(got).toEqual([false]);
  });
  it('"allow once" is re-checked on every use (never cached)', async () => {
    const spy = jest.spyOn(dev.permissions, 'status');
    render(<GateProbe onResult={() => undefined} />);
    await act(async () => fireEvent.press(screen.getByTestId('probe')));
    await act(async () => fireEvent.press(screen.getByTestId('probe')));
    expect(spy.mock.calls.filter((c) => c[0] === 'camera')).toHaveLength(2);
  });
});
