/**
 * PHASE10 §2.2 — Expo dev implementation of background tracking: `expo-location` location updates + the task defined
 * in `core/tracking/task.ts`. Production uses the licensed SDK behind the same interface (`licensedSdk.ts`, D-1).
 */
import * as Location from 'expo-location';
import { Platform } from 'react-native';
import type { BackgroundConfig, BackgroundLocationAdapter, BackgroundStatus } from '../types';
import { DevicePermissionError } from '../types';
import { normalizePermission, type RawPermission } from '../permissionState';
import { onBackgroundError, onBackgroundSamples } from '../backgroundHub';
import { BACKGROUND_LOCATION_TASK } from '../../tracking/taskName';

let lastError: string | null = null;

/**
 * Simulator round 3 T1: the longest time the OS holds positions before the app gets them. expo-location keeps held
 * positions in memory and clears them when updates stop (check-out) or the app ends, so a hold of the policy interval
 * (15 min) lost up to 15 minutes of the route. The policy interval stays the density of points (Android `timeInterval`;
 * iOS records by distance) and the sending rhythm (core/tracking/buffer.ts); the hold is at most a minute. Cost: the app
 * is woken at most once a minute while points come in (moving), never while the phone stands still.
 */
export const MAX_HOLD_MS = 60_000;

/**
 * Review LOW 12: Android delivers only when BOTH the time and the distance condition hold, so a person standing at a
 * shop for an hour would send nothing and look offline. Android uses the time alone (distance 0) for PERIODIC / LIVE.
 *
 * P10-S7 — iOS records by MOVEMENT, not by the policy interval: `timeInterval` is Android-only in expo-location and iOS
 * has no time-based background mode, so iOS delivers a point each time the phone has moved `distanceFilterM` (50 m);
 * `deferredUpdatesInterval` only batches those. A phone that stays in one place records nothing new on iOS; the
 * server's "last seen" relies on the heartbeat. The iPhone texts say so (tracking.line.intervalIos,
 * tracking.iosMovement); time-based sampling on iOS needs the licensed SDK (GAPS "Background-location SDK licence").
 */
export function expoTaskOptions(config: BackgroundConfig, os: string = Platform.OS): Location.LocationTaskOptions {
  const ms = Math.max(5, config.intervalSec) * 1000;
  return {
    accuracy: config.mode === 'LIVE' ? Location.Accuracy.High : Location.Accuracy.Balanced,
    timeInterval: ms,
    distanceInterval: os === 'android' && config.mode !== 'GEOFENCE' ? 0 : config.distanceFilterM,
    deferredUpdatesInterval: Math.min(ms, MAX_HOLD_MS),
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
