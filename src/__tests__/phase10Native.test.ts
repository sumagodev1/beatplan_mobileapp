/**
 * PHASE10 §9.1 — native adapter contract tests. The same cases run against the mock adapters and against the real
 * (Expo) adapters with their native modules stubbed, plus the permission state machine (every §2.7 state), the
 * background hub, sample mapping, the heartbeat report, registry selection and the location facade.
 */
import { createMockAdapters, MOCK_FIX, MockImageProcessor } from '../core/native/mocks';
import { capabilitiesToShow, displayState, gateStep, heartbeatLocation, isUsable, normalizePermission } from '../core/native/permissionState';
import { DevicePermissionError, type NativeAdapters, type PermissionStatus } from '../core/native/types';
import { deliverError, deliverSamples, onBackgroundError, onBackgroundSamples, resetBackgroundHub } from '../core/native/backgroundHub';
import { samplesOf } from '../core/tracking/samples';
import { assertSimulationAllowed, missingNativeModules, native, setNativeAdapters } from '../core/native/registry';
import { devicePermissionReport } from '../core/native/report';
import { getFix, getLocation, locationPermission, positionEvidence } from '../core/location';
import { licensedSdkLocation, NotConfiguredError } from '../core/native/licensedSdk';

// ---------------------------------------------------------------------------------------------------------------
// Stubs of the native modules for the real adapters
// ---------------------------------------------------------------------------------------------------------------
const mockPerm = (status: string, extra: Record<string, unknown> = {}) => ({ status, granted: status === 'granted', canAskAgain: true, expires: 'never', ...extra });
const mockStub = {
  fg: mockPerm('granted', { ios: { scope: 'whenInUse', accuracy: 'full' } }) as Record<string, unknown>,
  bg: mockPerm('undetermined') as Record<string, unknown>,
  camera: mockPerm('granted') as Record<string, unknown>,
  library: mockPerm('granted', { accessPrivileges: 'all' }) as Record<string, unknown>,
  notif: mockPerm('undetermined') as Record<string, unknown>,
  position: { coords: { latitude: 19.99, longitude: 73.78, accuracy: 9.6, speed: 1, heading: 10 }, timestamp: Date.parse('2026-12-22T05:00:00Z'), mocked: false } as unknown,
  picker: { canceled: false, assets: [{ uri: 'file:///cam.jpg', width: 4000, height: 3000, mimeType: 'image/jpeg', fileSize: 3_000_000, fileName: 'cam.jpg' }] } as unknown,
};
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  ActivityType: { Other: 1 },
  getForegroundPermissionsAsync: jest.fn(async () => mockStub.fg),
  requestForegroundPermissionsAsync: jest.fn(async () => mockStub.fg),
  getBackgroundPermissionsAsync: jest.fn(async () => mockStub.bg),
  requestBackgroundPermissionsAsync: jest.fn(async () => mockStub.bg),
  getLastKnownPositionAsync: jest.fn(async () => null),
  getCurrentPositionAsync: jest.fn(async () => mockStub.position),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  startLocationUpdatesAsync: jest.fn(async () => undefined),
  stopLocationUpdatesAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-image-picker', () => ({
  CameraType: { front: 'front', back: 'back' },
  getCameraPermissionsAsync: jest.fn(async () => mockStub.camera),
  requestCameraPermissionsAsync: jest.fn(async () => mockStub.camera),
  getMediaLibraryPermissionsAsync: jest.fn(async () => mockStub.library),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => mockStub.library),
  launchCameraAsync: jest.fn(async () => mockStub.picker),
  launchImageLibraryAsync: jest.fn(async () => mockStub.picker),
}));
const mockManip = { resize: jest.fn(), renderAsync: jest.fn() };
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: { manipulate: jest.fn(() => mockManip) },
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///d.pdf', name: 'd.pdf', mimeType: 'application/pdf', size: 1000 }] })),
}));
jest.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 6, DEFAULT: 5 },
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => mockStub.notif),
  requestPermissionsAsync: jest.fn(async () => mockStub.notif),
  getDevicePushTokenAsync: jest.fn(async () => ({ type: 'ios', data: 'apns-token' })),
  getExpoPushTokenAsync: jest.fn(async () => ({ type: 'expo', data: 'ExponentPushToken[x]' })),
  setNotificationChannelAsync: jest.fn(async () => null),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => ({ actionIdentifier: 'default', notification: { request: { content: { data: { route: 'tasks', params: { id: 't-1' } } } } } })),
  clearLastNotificationResponseAsync: jest.fn(async () => undefined),
  setBadgeCountAsync: jest.fn(async () => true),
  scheduleNotificationAsync: jest.fn(async () => 'n-1'),
  dismissNotificationAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-device', () => ({ modelName: 'iPhone 16', osName: 'iOS', osVersion: '19.0', isDevice: true }));
jest.mock('expo-battery', () => ({
  getBatteryLevelAsync: jest.fn(async () => 0.42),
  isLowPowerModeEnabledAsync: jest.fn(async () => false),
  isBatteryOptimizationEnabledAsync: jest.fn(async () => true),
}));
jest.mock('expo-intent-launcher', () => ({ ActivityAction: { IGNORE_BATTERY_OPTIMIZATION_SETTINGS: 'x' }, startActivityAsync: jest.fn(async () => ({})) }));
jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn(async () => 'file:///sig.png') }));
jest.mock('expo-camera', () => ({
  Camera: { getCameraPermissionsAsync: jest.fn(async () => mockStub.camera), requestCameraPermissionsAsync: jest.fn(async () => mockStub.camera) },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const real = require('../core/native/expo') as typeof import('../core/native/expo');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const realBg = require('../core/native/expo/backgroundLocation') as typeof import('../core/native/expo/backgroundLocation');
const ExpoLocation = jest.requireMock("expo-location") as { [k: string]: jest.Mock };
const Picker = jest.requireMock("expo-image-picker") as { [k: string]: jest.Mock };
const Notif = jest.requireMock("expo-notifications") as { [k: string]: jest.Mock };

beforeEach(() => {
  mockStub.fg = mockPerm('granted', { ios: { scope: 'whenInUse', accuracy: 'full' } });
  mockStub.camera = mockPerm('granted');
  mockStub.notif = mockPerm('undetermined');
  resetBackgroundHub();
  setNativeAdapters(null);
});

// ---------------------------------------------------------------------------------------------------------------
describe('permission state machine (§2.7)', () => {
  it.each([
    [mockPerm('granted'), 'granted'],
    [mockPerm('undetermined'), 'undetermined'],
    [mockPerm('denied'), 'denied'],
    [{ ...mockPerm('denied'), canAskAgain: false }, 'blocked'],
    [mockPerm('granted', { accessPrivileges: 'limited' }), 'limited'],
    [mockPerm('granted', { ios: { scope: 'whenInUse', accuracy: 'reduced' } }), 'reduced'],
    [mockPerm('granted', { android: { accuracy: 'coarse' } }), 'reduced'],
    [null, 'unavailable'],
  ])('normalises %j → %s', (raw, state) => {
    expect(normalizePermission(raw as never).state).toBe(state);
  });

  it('keeps scope and precision', () => {
    expect(normalizePermission(mockPerm('granted', { ios: { scope: 'always', accuracy: 'full' } }))).toEqual({ state: 'granted', canAskAgain: true, scope: 'always', precise: true });
    expect(normalizePermission(mockPerm('granted', { ios: { scope: 'weird' } })).scope).toBeUndefined();
  });

  it('derives revoked only from a usable state', () => {
    expect(displayState('granted', 'denied')).toBe('revoked');
    expect(displayState('reduced', 'blocked')).toBe('revoked');
    expect(displayState('undetermined', 'denied')).toBe('denied');
    expect(displayState('granted', 'unavailable')).toBe('unavailable');
    expect(displayState(null, 'granted')).toBe('granted');
    // simulator low: never asked (again) is not "Turned off"
    expect(displayState('granted', 'undetermined')).toBe('undetermined');
  });

  it.each<[PermissionStatus, boolean, string]>([
    [{ state: 'granted', canAskAgain: true }, false, 'proceed'],
    [{ state: 'limited', canAskAgain: true }, false, 'proceed-flagged'],
    [{ state: 'reduced', canAskAgain: true }, false, 'proceed-flagged'],
    [{ state: 'undetermined', canAskAgain: true }, false, 'rationale'],
    [{ state: 'denied', canAskAgain: true }, false, 'rationale'],
    [{ state: 'denied', canAskAgain: true }, true, 'open-settings'],
    [{ state: 'denied', canAskAgain: false }, false, 'open-settings'],
    [{ state: 'blocked', canAskAgain: false }, false, 'open-settings'],
    [{ state: 'unavailable', canAskAgain: false }, false, 'unavailable'],
  ])('gate step for %j (revoked %s) → %s', (s, revoked, step) => {
    expect(gateStep(s, revoked)).toBe(step);
  });

  it('heartbeat location value', () => {
    const g: PermissionStatus = { state: 'granted', canAskAgain: true, scope: 'whenInUse' };
    expect(heartbeatLocation(g, { state: 'granted', canAskAgain: true })).toBe('always');
    expect(heartbeatLocation(g, { state: 'denied', canAskAgain: true })).toBe('whenInUse');
    expect(heartbeatLocation({ ...g, scope: 'always' }, null)).toBe('always');
    expect(heartbeatLocation({ state: 'reduced', canAskAgain: true }, null)).toBe('reduced');
    expect(heartbeatLocation({ state: 'blocked', canAskAgain: false }, null)).toBe('denied');
  });

  it('lists background and battery rows only when relevant', () => {
    expect(capabilitiesToShow({ platform: 'ios', backgroundNeeded: false })).toEqual(['location', 'camera', 'photos', 'notifications']);
    expect(capabilitiesToShow({ platform: 'android', backgroundNeeded: true })).toEqual(['location', 'backgroundLocation', 'camera', 'photos', 'notifications', 'batteryOptimization']);
    expect(isUsable('limited')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
type Scenario = { name: string; make: () => NativeAdapters; setLocation: (state: 'granted' | 'reduced' | 'denied') => void; setCamera: (state: 'granted' | 'blocked') => void; cancelCamera: () => void };
const scenarios: Scenario[] = [
  (() => {
    let m = createMockAdapters();
    return {
      name: 'mock',
      make: () => (m = createMockAdapters()),
      setLocation: (s) => m.permissions.set('location', s === 'denied' ? { state: 'blocked', canAskAgain: false } : { state: s, canAskAgain: true }),
      setCamera: (s) => m.permissions.set('camera', s === 'blocked' ? { state: 'blocked', canAskAgain: false } : { state: 'granted', canAskAgain: true }),
      cancelCamera: () => {
        m.camera.next = 'cancel';
      },
    };
  })(),
  {
    name: 'real (stubbed)',
    make: () =>
      ({
        kind: 'real', permissions: real.expoPermissions, location: real.expoLocation, background: realBg.expoBackgroundLocation, camera: real.expoCamera,
        images: real.expoImages, documents: real.expoDocuments, signature: real.expoSignature, push: real.createExpoPush({ expoProjectId: null, useExpoToken: false }), device: real.expoDevice,
      }) as NativeAdapters,
    setLocation: (s) => {
      mockStub.fg = s === 'denied' ? { ...mockPerm('denied'), canAskAgain: false } : mockPerm('granted', { ios: { scope: 'whenInUse', accuracy: s === 'reduced' ? 'reduced' : 'full' } });
    },
    setCamera: (s) => {
      mockStub.camera = s === 'blocked' ? { ...mockPerm('denied'), canAskAgain: false } : mockPerm('granted');
    },
    cancelCamera: () => {
      Picker.launchCameraAsync!.mockResolvedValueOnce({ canceled: true, assets: null });
    },
  },
];

describe.each(scenarios)('adapter contract — $name', (sc) => {
  it('location: precise fix with evidence', async () => {
    const n = sc.make();
    const f = await n.location.current({ ask: false, fresh: true });
    expect(f).toEqual(expect.objectContaining({ lat: expect.any(Number), lng: expect.any(Number), accuracyM: expect.any(Number), capturedAt: expect.any(String) }));
    expect(f?.approximate).toBeFalsy();
  });
  it('location: approximate is flagged, not refused', async () => {
    const n = sc.make();
    sc.setLocation('reduced');
    const f = await n.location.current({ ask: false });
    expect(f?.approximate).toBe(true);
  });
  it('location: denied → null (never throws)', async () => {
    const n = sc.make();
    sc.setLocation('denied');
    await expect(n.location.current({ ask: true })).resolves.toBeNull();
  });
  it('permissions: status for every capability', async () => {
    const n = sc.make();
    for (const cap of ['location', 'backgroundLocation', 'camera', 'photos', 'notifications'] as const) {
      const s = await n.permissions.status(cap);
      expect(['granted', 'undetermined', 'denied', 'blocked', 'limited', 'reduced', 'unavailable']).toContain(s.state);
    }
  });
  it('camera: capture, cancel and blocked', async () => {
    const n = sc.make();
    const a = await n.camera.capture({ source: 'camera', facing: 'front' });
    expect(a).toEqual(expect.objectContaining({ uri: expect.stringMatching(/^file:/), mime: 'image/jpeg' }));
    sc.cancelCamera();
    await expect(n.camera.capture({ source: 'camera' })).resolves.toBeNull();
    sc.setCamera('blocked');
    await expect(n.camera.capture({ source: 'camera' })).rejects.toBeInstanceOf(DevicePermissionError);
  });
  it('documents: picked with mime and size', async () => {
    const n = sc.make();
    expect(await n.documents.pick(['application/pdf'])).toEqual(expect.objectContaining({ mime: 'application/pdf', name: expect.any(String) }));
  });
  it('signature: PNG', async () => {
    const n = sc.make();
    expect((await n.signature.capture({})).mime).toBe('image/png');
  });
  it('device facts and battery', async () => {
    const n = sc.make();
    expect(typeof n.device.facts().isDevice).toBe('boolean');
    const b = await n.device.batteryPct();
    expect(b === null || (b >= 0 && b <= 100)).toBe(true);
  });
  it('push: no token without permission', async () => {
    const n = sc.make();
    expect(await n.push.getToken()).toBeNull();
  });
  it('background: refuses to start without location', async () => {
    const n = sc.make();
    sc.setLocation('denied');
    await expect(n.background.start({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: 't', notificationBody: 'b' })).rejects.toBeInstanceOf(DevicePermissionError);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('real adapters — specifics', () => {
  it('foreground selfie uses the front camera, no EXIF, images only', async () => {
    await real.expoCamera.capture({ source: 'camera', facing: 'front' });
    expect(Picker.launchCameraAsync).toHaveBeenLastCalledWith(expect.objectContaining({ cameraType: 'front', exif: false, mediaTypes: ['images'] }));
  });
  it('library pick uses the system picker without asking for camera', async () => {
    Picker.requestCameraPermissionsAsync!.mockClear();
    await real.expoCamera.capture({ source: 'library' });
    expect(Picker.launchImageLibraryAsync).toHaveBeenCalled();
    expect(Picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
  });
  it('image processor resizes the long edge and re-encodes JPEG', async () => {
    const save = jest.fn(async () => ({ uri: 'file:///out.jpg', width: 1600, height: 1200 }));
    mockManip.renderAsync.mockResolvedValue({ saveAsync: save });
    const out = await real.expoImages.process({ uri: 'file:///in.jpg', mime: 'image/jpeg', width: 4000, height: 3000 }, { maxEdge: 1600, quality: 0.7 });
    expect(mockManip.resize).toHaveBeenCalledWith({ width: 1600 });
    expect(save).toHaveBeenCalledWith({ compress: 0.7, format: 'jpeg' });
    expect(out).toEqual(expect.objectContaining({ uri: 'file:///out.jpg', mime: 'image/jpeg', width: 1600 }));
    mockManip.resize.mockClear();
    await real.expoImages.process({ uri: 'file:///in.jpg', mime: 'image/jpeg', width: 800, height: 1200 }, { maxEdge: 1024, quality: 0.7 });
    expect(mockManip.resize).toHaveBeenCalledWith({ height: 1024 });
  });
  it('battery optimisation: on → denied row; request opens the system list (never the request permission)', async () => {
    const RN = jest.requireActual('react-native') as { Platform: { OS: string } };
    const prev = RN.Platform.OS;
    RN.Platform.OS = 'android';
    try {
      expect((await real.expoPermissions.status('batteryOptimization')).state).toBe('denied');
      const IL = jest.requireMock('expo-intent-launcher') as { startActivityAsync: jest.Mock };
      await real.expoPermissions.request('batteryOptimization');
      expect(IL.startActivityAsync).toHaveBeenCalledWith('x');
    } finally {
      RN.Platform.OS = prev;
    }
  });
  it('push: device token by platform, Expo token needs a project id, channels and badge', async () => {
    mockStub.notif = mockPerm('granted');
    const p = real.createExpoPush({ expoProjectId: null, useExpoToken: false });
    expect(await p.getToken()).toEqual({ provider: 'APNS', token: 'apns-token' });
    expect(await real.createExpoPush({ expoProjectId: null, useExpoToken: true }).getToken()).toBeNull();
    expect(await real.createExpoPush({ expoProjectId: 'p', useExpoToken: true }).getToken()).toEqual({ provider: 'EXPO', token: 'ExponentPushToken[x]' });
    await p.setBadge(-3);
    expect(Notif.setBadgeCountAsync).toHaveBeenLastCalledWith(0);
    expect(await p.initialOpen()).toEqual({ data: { route: 'tasks', params: { id: 't-1' } }, actionId: 'default' });
    expect(Notif.clearLastNotificationResponseAsync).toHaveBeenCalled();
    // Foreground: no system banner (§2.4).
    const handler = Notif.setNotificationHandler!.mock.calls.at(-1)?.[0] as { handleNotification: () => Promise<{ shouldShowBanner: boolean }> };
    expect((await handler.handleNotification()).shouldShowBanner).toBe(false);
  });
  it('push: token failure (simulator without APNs) → null', async () => {
    mockStub.notif = mockPerm('granted');
    Notif.getDevicePushTokenAsync!.mockRejectedValueOnce(new Error('no aps-environment'));
    expect(await real.createExpoPush({ expoProjectId: null, useExpoToken: false }).getToken()).toBeNull();
  });
  it('background (expo) starts the task with the §2.2 options and stops it', async () => {
    await realBg.expoBackgroundLocation.start({ mode: 'LIVE', intervalSec: 30, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: 'T', notificationBody: 'B' });
    const [name, opts] = ExpoLocation.startLocationUpdatesAsync!.mock.calls.at(-1)!;
    expect(name).toBe('beatplan-background-location');
    expect(opts).toEqual(expect.objectContaining({ accuracy: 4, timeInterval: 30_000, distanceInterval: 50, pausesUpdatesAutomatically: false, showsBackgroundLocationIndicator: true }));
    expect(opts.foregroundService).toEqual(expect.objectContaining({ notificationTitle: 'T', killServiceOnDestroy: false }));
    expect(realBg.expoTaskOptions({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: '', notificationBody: '' }).accuracy).toBe(3);
    // Review LOW 12: Android is time-driven (a person standing still still sends positions); iOS keeps the filter.
    const periodic = { mode: 'PERIODIC' as const, intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED' as const, notificationTitle: '', notificationBody: '' };
    // P11-M106: asked at an even part of the interval; the reading that is due is kept (p11PlannedReadings)
    expect(realBg.expoTaskOptions(periodic, 'android')).toMatchObject({ timeInterval: 300_000, distanceInterval: 0 });
    // Simulator round 3 T1: the OS holds positions at most a minute (they are lost when updates stop); the policy
    // interval stays the density of points; Android holds nothing at a minute or more apart (p11AfterBuild)
    expect(realBg.expoTaskOptions(periodic, 'ios')).toMatchObject({ timeInterval: 600_000, deferredUpdatesInterval: realBg.MAX_HOLD_MS });
    expect(realBg.expoTaskOptions(periodic, 'android')).toMatchObject({ timeInterval: 300_000, deferredUpdatesInterval: 0 });
    expect(realBg.expoTaskOptions({ ...periodic, mode: 'LIVE' }, 'android').timeInterval).toBe(600_000);
    expect(realBg.MAX_HOLD_MS).toBe(60_000);
    expect(realBg.expoTaskOptions({ ...periodic, mode: 'LIVE', intervalSec: 20 }, 'ios').deferredUpdatesInterval).toBe(20_000);
    expect(realBg.expoTaskOptions(periodic, 'ios')).toMatchObject({ distanceInterval: 50 });
    expect(realBg.expoTaskOptions({ ...periodic, mode: 'GEOFENCE' }, 'android')).toMatchObject({ distanceInterval: 50 });
    ExpoLocation.hasStartedLocationUpdatesAsync!.mockResolvedValueOnce(true);
    await realBg.expoBackgroundLocation.stop();
    expect(ExpoLocation.stopLocationUpdatesAsync).toHaveBeenCalled();
  });
  it('licensed SDK mockStub refuses with NOT_CONFIGURED', async () => {
    await expect(licensedSdkLocation.start({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: '', notificationBody: '' })).rejects.toBeInstanceOf(NotConfiguredError);
    expect(await licensedSdkLocation.status()).toEqual({ running: false, provider: 'licensed', lastError: 'NOT_CONFIGURED' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('mocks — scripting', () => {
  it('image processor accounts sizes', async () => {
    const out = await new MockImageProcessor().process({ uri: 'x', mime: 'image/jpeg', width: 4000, height: 3000, sizeBytes: 3_000_000 }, { maxEdge: 1600, quality: 0.7 });
    expect(out).toEqual(expect.objectContaining({ width: 1600, height: 1200, mime: 'image/jpeg' }));
    expect(out.sizeBytes).toBeLessThan(3_000_000);
  });
  it('permission prompt answers and background upgrade', async () => {
    const m = createMockAdapters();
    m.permissions.answer.camera = { state: 'denied', canAskAgain: true };
    m.permissions.set('camera', { state: 'undetermined', canAskAgain: true });
    await expect(m.camera.capture({ source: 'camera' })).rejects.toBeInstanceOf(DevicePermissionError);
    await m.permissions.request('backgroundLocation');
    expect((await m.permissions.status('location')).scope).toBe('always');
    await m.permissions.openSettings('location');
    expect(m.permissions.settingsOpened).toEqual(['location']);
  });
  it('background mock emits samples only while running, errors reach listeners', async () => {
    const m = createMockAdapters();
    const got: number[] = [];
    m.background.onSamples((s) => void got.push(s.length));
    expect(await m.background.emitSamples(3)).toEqual([]);
    await m.background.start({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: '', notificationBody: '' });
    expect((await m.background.status()).running).toBe(true);
    await m.background.emitSamples(3);
    const errs: string[] = [];
    m.background.onError((c) => void errs.push(c));
    m.background.fail('LOCATION_DENIED');
    await m.background.stop();
    expect(got).toEqual([3]);
    expect(errs).toEqual(['LOCATION_DENIED']);
  });
  it('push mock: token with permission, simulated open / cold start, local notifications', async () => {
    const m = createMockAdapters();
    m.permissions.set('notifications', { state: 'granted', canAskAgain: true });
    expect(await m.push.getToken()).toEqual({ provider: 'MOCK', token: 'mock-push-token' });
    const opened: unknown[] = [];
    m.push.onOpen((o) => void opened.push(o.data));
    m.push.simulateOpen({ route: 'tasks' });
    m.push.simulateColdStart({ route: 'leave' });
    expect(opened).toEqual([{ route: 'tasks' }]);
    expect(await m.push.initialOpen()).toEqual({ data: { route: 'leave' } });
    expect(await m.push.initialOpen()).toBeNull();
    await m.push.notifyLocal('a', 'b');
    expect(m.push.local).toHaveLength(1);
  });
});

it('a notice with a name of its own is shown and taken away under that name; one without gets none', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createExpoPush } = require('../core/native/expo') as typeof import('../core/native/expo');
  const N = jest.requireMock('expo-notifications') as Record<'scheduleNotificationAsync' | 'dismissNotificationAsync', jest.Mock>;
  const push = createExpoPush({ useExpoToken: false } as never);
  await push.notifyLocal('t', 'b', { v: 1 }, 'mine');
  expect(N.scheduleNotificationAsync).toHaveBeenLastCalledWith({ identifier: 'mine', content: { title: 't', body: 'b', data: { v: 1 } }, trigger: null });
  await push.dismissLocal('mine');
  expect(N.dismissNotificationAsync).toHaveBeenLastCalledWith('mine');
  await push.notifyLocal('t', 'b');
  expect(N.scheduleNotificationAsync).toHaveBeenLastCalledWith({ content: { title: 't', body: 'b' }, trigger: null });
});

describe('background hub and samples', () => {
  it('keeps samples until a listener registers, then hands them over', async () => {
    await deliverSamples(samplesOf([{ timestamp: 1, coords: { latitude: 1, longitude: 2, accuracy: 5.4 } }], 50, 'expo'));
    const got: unknown[] = [];
    onBackgroundSamples((s) => void got.push(...s));
    await deliverSamples([]);
    expect(got).toEqual([expect.objectContaining({ lat: 1, lng: 2, acc: 5, battery: 50, provider: 'expo', isMock: false })]);
    const errs: string[] = [];
    onBackgroundError((c) => void errs.push(c));
    deliverError('1');
    expect(errs).toEqual(['1']);
  });
  it('drops malformed positions and negative speed / heading', () => {
    const s = samplesOf([{ coords: { latitude: NaN, longitude: 1 } }, { mocked: true, coords: { latitude: 1, longitude: 1, speed: -1, heading: -1 } }], null, 'expo');
    expect(s).toHaveLength(1);
    expect(s[0]).toEqual(expect.objectContaining({ speed: null, heading: null, isMock: true }));
  });
});

describe('real location: the time limit', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('a fix or an error in time leaves no timer behind', async () => {
    await expect(real.expoLocation.current({ ask: false, fresh: true })).resolves.toMatchObject({ lat: 19.99 });
    expect(jest.getTimerCount()).toBe(0);
    ExpoLocation.getCurrentPositionAsync!.mockRejectedValueOnce(new Error('location services off'));
    await expect(real.expoLocation.current({ ask: false })).resolves.toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });
  it.each([[true, 20_000], [false, 10_000]])('no answer (fresh %s): null after %d ms, not before', async (fresh, ms) => {
    ExpoLocation.getCurrentPositionAsync!.mockReturnValueOnce(new Promise(() => undefined));
    const done = jest.fn();
    void real.expoLocation.current({ ask: false, fresh }).then(done);
    await jest.advanceTimersByTimeAsync(ms - 1);
    expect(done).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith(null);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('registry, location facade and heartbeat report', () => {
  it('Jest gets the mocks; a forced set wins', () => {
    expect(native().kind).toBe('mock');
    const m = createMockAdapters();
    setNativeAdapters(m);
    expect(native()).toBe(m);
  });
  it('missing native modules are listed (older dev client)', () => {
    expect(missingNativeModules(() => true, 'ios')).toEqual([]);
    expect(missingNativeModules((n) => n !== 'ExpoCamera', 'ios')).toEqual(['ExpoCamera']);
    expect(missingNativeModules((n) => n !== 'ExpoIntentLauncher', 'android')).toEqual(['ExpoIntentLauncher']);
    expect(missingNativeModules((n) => n !== 'ExpoIntentLauncher', 'ios')).toEqual([]);
    // Review LOW 1: the simulated fallback is refused against a live API (fake GPS never reaches a real server).
    expect(() => assertSimulationAllowed(['ExpoCamera'], 'live')).toThrow(/ExpoCamera.*refused/);
    expect(() => assertSimulationAllowed(['ExpoCamera'], 'mock')).not.toThrow();
    expect(() => assertSimulationAllowed([], 'live')).not.toThrow();
  });
  it('location facade goes through the adapter', async () => {
    const m = createMockAdapters();
    setNativeAdapters(m);
    expect(await locationPermission()).toBe('granted');
    expect(await getLocation(false)).toEqual(expect.objectContaining({ lat: MOCK_FIX.lat, accuracyM: 12 }));
    expect(await getFix(false)).toEqual(expect.objectContaining({ capturedAt: expect.any(String) }));
    m.permissions.set('location', { state: 'reduced', canAskAgain: true });
    expect((await getLocation(false))?.approximate).toBe(true);
    m.permissions.set('location', { state: 'blocked', canAskAgain: false });
    expect(await locationPermission()).toBe('denied');
    expect(await getLocation(true)).toBeNull();
    m.permissions.set('location', { state: 'undetermined', canAskAgain: true });
    expect(await locationPermission()).toBe('undetermined');
    expect(positionEvidence({ lat: 1, lng: 1, accuracyM: 3.6, isMock: true })).toEqual({ accuracyM: 4, isMock: true });
  });
  it('heartbeat report: location state and battery', async () => {
    const m = createMockAdapters();
    setNativeAdapters(m);
    expect(await devicePermissionReport()).toEqual({ locationPermission: 'whenInUse', batteryLevel: 80 });
    m.permissions.set('location', { state: 'blocked', canAskAgain: false });
    m.device.battery = null;
    expect(await devicePermissionReport()).toEqual({ locationPermission: 'denied' });
  });
});
