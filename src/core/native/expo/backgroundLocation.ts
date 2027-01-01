/**
 * PHASE10 §2.2 — Expo dev implementation of background tracking: `expo-location` location updates + the task defined
 * in `core/tracking/task.ts`. Production uses the licensed SDK behind the same interface (`licensedSdk.ts`, D-1).
 */
import { requireOptionalNativeModule } from 'expo';
import * as Location from 'expo-location';
import { Platform } from 'react-native';
import type { BackgroundConfig, BackgroundLocationAdapter, BackgroundStatus, RecordingNotices } from '../types';
import { DevicePermissionError } from '../types';
import { normalizePermission, type RawPermission } from '../permissionState';
import { onBackgroundError, onBackgroundSamples } from '../backgroundHub';
import { askEveryMs, plannedIntervalMs } from '../../tracking/readingPlan';
import { BACKGROUND_LOCATION_TASK } from '../../tracking/taskName';

let lastError: string | null = null;

/** modules/tracking-restart (Android only; null on iOS and in builds from before it). */
type TrackingRestart = { setRecordingUntil(until: number): Promise<boolean>; isServiceRunning(waitMs: number): Promise<boolean>; setNotice?(title: string, body: string, waitMs: number, offTitle: string, offBody: string, permissionBody: string): Promise<void>; setServiceNotice?(title: string, body: string): Promise<void>; isNoticeShown?(): Promise<boolean>; setHoursBegin?(at: number, until: number, title: string, body: string): Promise<void>; setKeptNotice?(title: string, body: string): Promise<void>; noteHandled?(): Promise<void> };
const restart = requireOptionalNativeModule<TrackingRestart>('TrackingRestart');

/**
 * Simulator round 3 T1: the longest time the OS holds positions before the app gets them. expo-location keeps held
 * positions in memory and clears them when updates stop (check-out) or the app ends, so a hold of the policy interval
 * (15 min) lost up to 15 minutes of the route. The policy interval stays the density of points (Android: readingPlan.ts;
 * iOS records by distance) and the sending rhythm (core/tracking/buffer.ts); the hold is at most a minute (Android at
 * a minute or more apart: none; below that the first position behind the screen waits for the second). Cost: the app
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
/*
 * P11-C58: the accuracy follows the policy (config.accuracy, core/tracking/tracker.ts trackingAccuracy). High is
 * Location.Accuracy.High: Android PRIORITY_HIGH_ACCURACY, iOS kCLLocationAccuracyNearestTenMeters (not Best /
 * BestForNavigation). Battery on iOS: with High the GPS stays on while updates run; the options that would let iOS
 * switch it off are left as they are on purpose: `pausesUpdatesAutomatically: true` stops updates when the phone
 * stands still and they come back only when the app is opened again (the rest of the day would have no route), and
 * `activityType` only matters for those pauses. `distanceInterval` (50 m) already limits how often the app is woken.
 */
export function expoTaskOptions(config: BackgroundConfig, os: string = Platform.OS): Location.LocationTaskOptions {
  // P11-M106: Android is asked more often than the policy's interval; core/tracking/sink.ts keeps the reading that is due
  const planned = plannedIntervalMs(config, os);
  const ms = planned ? askEveryMs(planned) : Math.max(5, config.intervalSec) * 1000;
  const high = config.mode === 'LIVE' || config.accuracy !== 'BALANCED';
  return {
    accuracy: high ? Location.Accuracy.High : Location.Accuracy.Balanced,
    timeInterval: ms,
    distanceInterval: os === 'android' && config.mode !== 'GEOFENCE' ? 0 : config.distanceFilterM,
    // Android compares a position with the last one it delivered, and the first one after a start with itself: behind the
    // screen that first one waited a whole interval. At a minute or more apart holding back saves nothing.
    deferredUpdatesInterval: os === 'android' && ms >= MAX_HOLD_MS ? 0 : Math.min(ms, MAX_HOLD_MS),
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
    // P11-C58: a running task gets the new options in place (expo-task-manager registers it again → the consumer's
    // setOptions): the positions the task holds back (deferredUpdatesInterval) and the Android foreground service stay.
    // Stopping first would drop the held positions, and a foreground service cannot be started again while the app is
    // in the background (a policy change read by a background sync would end the tracking).
    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, expoTaskOptions(config));
  },
  async stop() {
    // not known → stopped anyway (Phase 11: updates went on after a sign-out)
    if (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => true)) await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
  },
  async status(): Promise<BackgroundStatus> {
    const running = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => null);
    return { running: running === true, ...(running === null ? { unknown: true as const } : {}), provider: 'expo', lastError };
  },
  onSamples: onBackgroundSamples,
  onError(cb) {
    return onBackgroundError((code) => {
      lastError = code;
      cb(code);
    });
  },
  ...(restart
    ? {
        setRestartUntil: async (until: number | null) => {
          await restart.setRecordingUntil(until ?? 0);
        },
        serviceRunning: (waitMs: number) => restart.isServiceRunning(waitMs),
        // not in builds from before P11-M105
        setHandledNotice: async (n: RecordingNotices) => {
          await restart.setServiceNotice?.(n.service.title, n.service.body);
          await restart.setNotice?.(n.title, n.body, n.waitMs, n.off.title, n.off.body, n.permission);
        },
        noteHandled: async () => restart.noteHandled?.(),
        setHoursBegin: async (b: { at: number; until: number | null; title: string; body: string } | null) => {
          await restart.setHoursBegin?.(b?.at ?? 0, b?.until ?? 0, b?.title ?? '', b?.body ?? '');
        },
        setKeptNotice: async (n: { title: string; body: string } | null) => void (await restart.setKeptNotice?.(n?.title ?? '', n?.body ?? '')),
        handledNoticeShown: async () => (await restart.isNoticeShown?.()) === true,
      }
    : {}),
};
