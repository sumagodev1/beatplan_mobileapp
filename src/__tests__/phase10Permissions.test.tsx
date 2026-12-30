/**
 * PHASE10 N.8 — Permission centre, device-permission gate, revoked detection, Home warning card and the heartbeat
 * permission block. Rendered in en / hi / mr × light / dark.
 */
import { Alert, Text } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen, unlabelledButtons } from '../testing/screenMatrix';
import { actions, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { backgroundNeeded, notAskedYet, refreshPermissions, shouldOfferBackground, usePermissions, visibleCapabilities } from '../core/native/permissionStore';
import { kv, KEYS } from '../core/storage';
import type { TrackingConfig } from '../core/fieldwork/contract';
import PermissionCentre from '../app/(app)/permissions';
import { DevicePermissionDenied, PermissionWarningCard, tellAfterSheet, useBackgroundOffer, useDevicePermission } from '../ui/devicePermission';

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
    // Android report 1 K9: by the policy's mode — also before the check-in (active false), so "Not now" is found again
    expect(backgroundNeeded({ mode: tracking('LIVE').mode, active: false } as never)).toBe(true);
    expect(backgroundNeeded(tracking('CHECKIN_ONLY'))).toBe(false);
    expect(backgroundNeeded(null)).toBe(false);
    expect(visibleCapabilities(false, 'android')).toContain('batteryOptimization');
    expect(visibleCapabilities(false, 'ios')).not.toContain('batteryOptimization');
  });
});

function OfferProbe({ onResult }: { onResult: (ok: boolean) => void }) {
  const o = useBackgroundOffer();
  return (
    <>
      <Text testID="offer" onPress={() => void o.offer().then(onResult)}>
        check in
      </Text>
      {o.sheet}
    </>
  );
}

describe('Android report 1 K9: background location offered once after the check-in', () => {
  const fg = { state: 'granted' as const, canAskAgain: true, scope: 'whenInUse' as const };
  const notYet = { state: 'denied' as const, canAskAgain: true };
  beforeEach(async () => {
    await kv.removeItem(KEYS.backgroundOffered);
    dev.permissions.set('location', fg);
    dev.permissions.set('backgroundLocation', notYet);
  });

  it('the rule: policy tracks, "while using" allowed, background not — and not offered to this person before', () => {
    const base = { tracking: tracking('LIVE'), location: fg, background: notYet, offeredBefore: false };
    expect(shouldOfferBackground(base)).toBe(true);
    expect(shouldOfferBackground({ ...base, offeredBefore: true })).toBe(false);
    expect(shouldOfferBackground({ ...base, tracking: tracking('CHECKIN_ONLY') })).toBe(false);
    expect(shouldOfferBackground({ ...base, location: { state: 'denied', canAskAgain: true } })).toBe(false);
    expect(shouldOfferBackground({ ...base, background: { state: 'granted', canAskAgain: true } })).toBe(false);
    expect(shouldOfferBackground({ ...base, background: { state: 'unavailable', canAskAgain: false } })).toBe(false);
  });

  it('"Not now" is respected: no second offer at the next check-in; the Permission centre still shows the row', async () => {
    const got: boolean[] = [];
    render(<OfferProbe onResult={(ok) => got.push(ok)} />);
    await act(async () => fireEvent.press(screen.getByTestId('offer')));
    expect(screen.getByTestId('perm-sheet-rationale')).toBeTruthy();
    expect(screen.getByText(i18n.t('perm.why.backgroundPeriodic', { minutes: 10 }))).toBeTruthy(); // the explanation
    await act(async () => fireEvent.press(screen.getByTestId('perm-sheet-cancel-backgroundLocation')));
    expect(got).toEqual([false]);
    expect(dev.permissions.requests).toEqual([]);
    await act(async () => fireEvent.press(screen.getByTestId('offer')));
    expect(screen.queryByTestId('perm-sheet-rationale')).toBeNull();
    expect(got).toEqual([false, false]);
    screen.unmount();
    useApp.setState({ trackingConfig: { ...tracking('PERIODIC'), active: false } });
    render(<PermissionCentre />);
    expect(await screen.findByTestId('perm-row-backgroundLocation')).toBeTruthy();
    expect(screen.getByTestId('perm-allow-backgroundLocation')).toBeTruthy();
  });

  it('"Continue" asks the OS and the tracker is decided again', async () => {
    const sync = jest.spyOn(actions, 'syncTracking').mockResolvedValue(undefined);
    const got: boolean[] = [];
    render(<OfferProbe onResult={(ok) => got.push(ok)} />);
    await act(async () => fireEvent.press(screen.getByTestId('offer')));
    await act(async () => fireEvent.press(screen.getByTestId('perm-sheet-primary-backgroundLocation')));
    expect(dev.permissions.requests).toEqual(['backgroundLocation']);
    expect(got).toEqual([true]);
    expect(sync).toHaveBeenCalled();
    sync.mockRestore();
  });

  it('Phase 11 (230ef76): not over the message "no camera" — asked once that is closed', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<OfferProbe onResult={() => undefined} />);
    await act(async () => tellAfterSheet('t', 'b', 'OK'));
    await act(async () => fireEvent.press(screen.getByTestId('offer')));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByTestId('perm-sheet-rationale')).toBeNull();
    expect(await kv.getJSON(KEYS.backgroundOffered)).toBeNull(); // not used up meanwhile
    await act(async () => { alert.mock.calls[0]![2]![0]!.onPress!(); });
    expect(await screen.findByText(i18n.t('perm.why.backgroundPeriodic', { minutes: 10 }))).toBeTruthy();
    alert.mockRestore();
  });

  it('nothing is offered when the policy does not track, or background location is already allowed', async () => {
    const got: boolean[] = [];
    useApp.setState({ trackingConfig: tracking('CHECKIN_ONLY') });
    render(<OfferProbe onResult={(ok) => got.push(ok)} />);
    await act(async () => fireEvent.press(screen.getByTestId('offer')));
    useApp.setState({ trackingConfig: tracking('PERIODIC') });
    dev.permissions.set('backgroundLocation', { state: 'granted', canAskAgain: true });
    await act(async () => fireEvent.press(screen.getByTestId('offer')));
    expect(got).toEqual([false, false]);
    expect(screen.queryByTestId('perm-sheet-rationale')).toBeNull();
    // neither counted as the one offer
    expect(await kv.getJSON(KEYS.backgroundOffered)).toBeNull();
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

  it('a card is one spoken sentence only while it has no button', async () => {
    dev.permissions.set('camera', { state: 'granted', canAskAgain: true });
    dev.permissions.set('notifications', { state: 'blocked', canAskAgain: false });
    render(<PermissionCentre />);
    const camera = await screen.findByTestId('perm-spoken-camera');
    expect(camera).toHaveProp('accessible', true);
    for (const part of [tr('perm.cap.camera'), tr('perm.state.granted'), tr('perm.action.none')]) expect(camera.props.accessibilityLabel).toContain(part);
    expect(within(camera).queryAllByRole('button')).toEqual([]);
    expect(screen.getByTestId('perm-settings-notifications')).toBeTruthy();
    expect(screen.queryByTestId('perm-spoken-notifications')).toBeNull();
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
