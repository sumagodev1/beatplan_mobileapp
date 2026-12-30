/**
 * P11-C58: the accuracy the background task asks the OS for follows the policy's limit (gps.accuracyThresholdM, sent
 * with the tracking configuration): under 100 m → High, 100 m or more → Balanced, LIVE always High, a missing limit
 * High. Per system the same accuracy, iOS without automatic pauses. A running task gets new options in place (no stop:
 * the positions it holds back and the Android foreground service stay).
 */
import { backgroundConfigFor, BALANCED_AIM_M, trackingAccuracy } from '../core/tracking/tracker';
import { trackingConfigSchema, type TrackingConfig } from '../core/fieldwork/contract';
import type { BackgroundConfig } from '../core/native/types';

const mockRunning = { value: false };
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  ActivityType: { Other: 1 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true, canAskAgain: true, expires: 'never' })),
  hasStartedLocationUpdatesAsync: jest.fn(async () => mockRunning.value),
  startLocationUpdatesAsync: jest.fn(async () => undefined),
  stopLocationUpdatesAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Location = require('expo-location') as Record<string, jest.Mock>;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bg = require('../core/native/expo/backgroundLocation') as typeof import('../core/native/expo/backgroundLocation');

const CONFIG: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 15, liveSeconds: 60, accuracyThresholdM: 50, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const T = { title: 'T', body: 'B' };
const cfg = (mode: BackgroundConfig['mode'], limit: number | null) => backgroundConfigFor({ ...CONFIG, mode, accuracyThresholdM: limit }, mode, T);

describe('accuracy per mode and limit', () => {
  it.each([
    ['PERIODIC', 50, 'HIGH'],
    ['PERIODIC', 99, 'HIGH'],
    ['PERIODIC', 100, 'BALANCED'],
    ['PERIODIC', 250, 'BALANCED'],
    ['PERIODIC', null, 'HIGH'],
    ['LIVE', 50, 'HIGH'],
    ['LIVE', 500, 'HIGH'],
    ['GEOFENCE', 50, 'HIGH'],
    ['GEOFENCE', 150, 'BALANCED'],
  ] as const)('%s with a limit of %s m → %s', (mode, limit, want) => {
    expect(trackingAccuracy(mode, limit)).toBe(want);
    expect(cfg(mode, limit).accuracy).toBe(want);
  });
  it('Balanced aims at 100 m; the limit is read from the tracking configuration, not fixed in the app', () => {
    expect(BALANCED_AIM_M).toBe(100);
    expect(trackingConfigSchema.parse({ ...CONFIG, accuracyThresholdM: 75 }).accuracyThresholdM).toBe(75);
    expect(trackingConfigSchema.parse({ ...CONFIG, accuracyThresholdM: 'x' }).accuracyThresholdM).toBeNull();
    expect(trackingAccuracy('PERIODIC', Number.NaN)).toBe('HIGH');
  });
});

describe('OS options per system', () => {
  it.each(['android', 'ios'])('%s: High (4) under 100 m, Balanced (3) from 100 m, LIVE High', (os) => {
    expect(bg.expoTaskOptions(cfg('PERIODIC', 50), os).accuracy).toBe(4);
    expect(bg.expoTaskOptions(cfg('PERIODIC', 100), os).accuracy).toBe(3);
    expect(bg.expoTaskOptions(cfg('LIVE', 500), os).accuracy).toBe(4);
    // a config without the field (older caller) keeps High
    const { accuracy: _a, ...old } = cfg('PERIODIC', 100);
    expect(bg.expoTaskOptions(old as BackgroundConfig, os).accuracy).toBe(4);
  });
  it('iOS keeps updates running (no automatic pause: the route would end until the app is opened), 50 m filter', () => {
    expect(bg.expoTaskOptions(cfg('PERIODIC', 50), 'ios')).toMatchObject({ pausesUpdatesAutomatically: false, distanceInterval: 50, activityType: 1 });
    expect(bg.expoTaskOptions(cfg('PERIODIC', 50), 'android')).toMatchObject({ distanceInterval: 0, timeInterval: 300_000 });
  });
});

describe('restart of a running task', () => {
  beforeEach(() => jest.clearAllMocks());
  it('running: the new options are given in place, nothing is stopped (held positions and the foreground service stay)', async () => {
    mockRunning.value = true;
    await bg.expoBackgroundLocation.start(cfg('PERIODIC', 100));
    await bg.expoBackgroundLocation.start(cfg('PERIODIC', 50));
    expect(Location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(2);
    expect(Location.startLocationUpdatesAsync!.mock.calls[1]![1]).toMatchObject({ accuracy: 4 });
  });
  it('not running: started; stop still stops', async () => {
    mockRunning.value = false;
    await bg.expoBackgroundLocation.start(cfg('PERIODIC', 100));
    expect(Location.startLocationUpdatesAsync!.mock.calls[0]![1]).toMatchObject({ accuracy: 3 });
    mockRunning.value = true;
    await bg.expoBackgroundLocation.stop();
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  });
});
