/**
 * PHASE10 §2.2 — Expo dev implementation of background tracking: `expo-location` location updates + the task defined
 * in `core/tracking/task.ts`. Production uses the licensed SDK behind the same interface (`licensedSdk.ts`, D-1).
 */
import * as Location from 'expo-location';
import type { BackgroundConfig, BackgroundLocationAdapter, BackgroundStatus } from '../types';
import { DevicePermissionError } from '../types';
import { normalizePermission, type RawPermission } from '../permissionState';
import { onBackgroundError, onBackgroundSamples } from '../backgroundHub';
import { BACKGROUND_LOCATION_TASK } from '../../tracking/taskName';

let lastError: string | null = null;

export function expoTaskOptions(config: BackgroundConfig): Location.LocationTaskOptions {
  const ms = Math.max(5, config.intervalSec) * 1000;
  return {
    accuracy: config.mode === 'LIVE' ? Location.Accuracy.High : Location.Accuracy.Balanced,
    timeInterval: ms,
    distanceInterval: config.distanceFilterM,
    deferredUpdatesInterval: ms,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    activityType: Location.ActivityType.Other,
    foregroundService: { notificationTitle: config.notificationTitle, notificationBody: config.notificationBody, notificationColor: '#0F5C57', killServiceOnDestroy: false },
  };
}

export const expoBackgroundLocation: BackgroundLocationAdapter = {
  provider: 'expo',
  async start(config) {
    const fg = normalizePermission((await Location.getForegroundPermissionsAsync()) as RawPermission);
    if (fg.state !== 'granted' && fg.state !== 'reduced') throw new DevicePermissionError('location', fg.state);
    lastError = null;
    if (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, expoTaskOptions(config));
  },
  async stop() {
    if (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
  },
  async status(): Promise<BackgroundStatus> {
    const running = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false);
    return { running, provider: 'expo', lastError };
  },
  onSamples: onBackgroundSamples,
  onError(cb) {
    return onBackgroundError((code) => {
      lastError = code;
      cb(code);
    });
  },
};
