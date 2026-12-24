/**
 * PHASE10 §2.1 — picks the native adapters once (and again when Developer tools › "Simulated device" changes).
 *
 * Mocks when: running under Jest; mock API mode with "Simulated device" on; or the installed build lacks a native
 * module (an older dev client — a dev warning, never a crash). Otherwise the Expo adapters, with:
 * - background location by `EXPO_PUBLIC_BG_LOCATION` (expo | licensed | mock, D-1);
 * - push by `EXPO_PUBLIC_PUSH` (mock | expo | fcm-apns, D-2; expo without an EAS project id → mock);
 * - the camera on a simulator (no camera hardware) → the bundled test photo; the photo library stays real.
 *
 * Nothing made up is sent as evidence to a real server (P10-MS22): against a live API simulated background positions and
 * the test photo are refused, and tracking / the camera say they are not available (refused.ts). Only a development build
 * against this very computer may send them (simulationPolicy.ts), marked as simulated. A mock push token stays allowed: it
 * is not evidence, and the server knows it by its provider `MOCK`.
 */
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { env } from '../../config/env';
import { createMockAdapters, MockBackgroundLocation, MockCamera, MockPermissions, MockPush, type MockFileResolver } from './mocks';
import { refusedBackgroundLocation, withoutCamera, withoutCapabilities } from './refused';
import { simulationAllowed } from './simulationPolicy';
import type { CameraAdapter, DeviceCapability, FileStoreAdapter, MediaAsset, NativeAdapters } from './types';

/** Native modules the real adapters need (the Android-only intent launcher is checked on Android only). */
export const REQUIRED_NATIVE_MODULES = [
  'ExpoLocation', 'ExpoCamera', 'ExponentImagePicker', 'ExpoImageManipulator', 'ExpoDocumentPicker', 'ExpoPushTokenManager',
  'ExpoNotificationsEmitter', 'ExpoDevice', 'ExpoBattery', 'ExpoTaskManager',
] as const;

export function missingNativeModules(has: (name: string) => boolean = (n) => !!requireOptionalNativeModule(n), platform: string = Platform.OS): string[] {
  const list: string[] = [...REQUIRED_NATIVE_MODULES, ...(platform === 'android' ? ['ExpoIntentLauncher'] : [])];
  return list.filter((n) => !has(n));
}

let simulatedDevice = false;
let current: NativeAdapters | null = null;
let override: NativeAdapters | null = null;
let mockFiles: MockFileResolver | undefined;
/** Why the mocks were chosen (shown in Developer tools). */
export let selectionReason: 'test' | 'simulated' | 'missing-modules' | 'real' = 'real';

const isJest = typeof process !== 'undefined' && !!process.env.JEST_WORKER_ID;

/** The app sets the bundled-file resolver (expo-asset) before the first use; tests keep the fixed strings. */
export function setMockFileResolver(r: MockFileResolver) {
  mockFiles = r;
  if (current?.kind === 'mock') current = null;
}

/** expo-file-system / expo-crypto ship with every build (not part of REQUIRED_NATIVE_MODULES). */
function realFiles(): FileStoreAdapter {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('./expo/files') as typeof import('./expo/files')).expoFiles;
}
/** A simulated device still keeps its captures as real files, so the upload queue can send them on a simulator. */
function withRealFiles(a: NativeAdapters): NativeAdapters {
  return { ...a, files: realFiles() };
}

/**
 * Review LOW 1: simulated GPS / camera / push never talk to a real server. A build without the native modules may
 * fall back to the simulated adapters only against the mock API; against a live API it stops with a clear message.
 */
export function assertSimulationAllowed(missing: readonly string[], apiMode: string): void {
  if (missing.length && apiMode !== 'mock') {
    throw new Error(`[native] this build lacks ${missing.join(', ')}; simulated adapters are refused against a live API. Rebuild the app (npx expo prebuild / eas build).`);
  }
}

/** The server's file contract has no "simulated" field: the file name is what a person reviewing the photo sees. */
export const SIMULATED_PHOTO_NAME = 'simulated-photo.jpg';
const markSimulated = (a: MediaAsset | null): MediaAsset | null => (a ? { ...a, name: SIMULATED_PHOTO_NAME } : null);

function build(): NativeAdapters {
  if (override) return override;
  if (isJest) {
    selectionReason = 'test';
    return createMockAdapters({ files: mockFiles });
  }
  if (env.apiMode === 'mock' && simulatedDevice) {
    selectionReason = 'simulated';
    return withRealFiles(createMockAdapters({ files: mockFiles, autoTimer: true }));
  }
  const missing = missingNativeModules();
  assertSimulationAllowed(missing, env.apiMode);
  if (missing.length) {
    console.warn(`[native] this build lacks ${missing.join(', ')} — using simulated adapters. Rebuild the dev client (npm run ios).`);
    selectionReason = 'missing-modules';
    return withRealFiles(createMockAdapters({ files: mockFiles, autoTimer: true }));
  }
  selectionReason = 'real';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const x = require('./expo') as typeof import('./expo');
  const device = x.expoDevice;
  const live = env.apiMode !== 'mock';
  const isDevice = device.facts().isDevice;
  const maySimulate = simulationAllowed({ apiMode: env.apiMode, apiBaseUrl: env.apiBaseUrl, devBuild: __DEV__, platform: Platform.OS, isDevice });
  const refused: DeviceCapability[] = [];
  if (!maySimulate && env.bgLocation === 'mock') {
    refused.push('backgroundLocation');
    console.warn('[native] EXPO_PUBLIC_BG_LOCATION=mock is refused against this API (only a development build with the API on this computer may use it) — background tracking is not available. Use expo or licensed.');
  }
  if (!maySimulate && !isDevice) {
    refused.push('camera');
    console.warn('[native] no camera on a simulator and the test photo is refused against this API (only a development build with the API on this computer may send it) — the camera is not available. Use the photo library or a phone.');
  }
  const permissions = withoutCapabilities(x.expoPermissions, refused);
  const simCamera = new MockCamera(permissions, mockFiles);
  const camera: CameraAdapter = isDevice
    ? x.expoCamera
    : !maySimulate
      ? withoutCamera(x.expoCamera)
      : { capture: async (o) => (o.source === 'camera' ? markSimulated(await simCamera.capture(o)) : x.expoCamera.capture(o)) };
  const background =
    env.bgLocation === 'licensed'
      ? // eslint-disable-next-line @typescript-eslint/no-require-imports
        (require('./licensedSdk') as typeof import('./licensedSdk')).licensedSdkLocation
      : env.bgLocation === 'mock'
        ? !maySimulate
          ? refusedBackgroundLocation
          : new MockBackgroundLocation(new MockPermissions(), true, live)
        : // eslint-disable-next-line @typescript-eslint/no-require-imports
          (require('./expo/backgroundLocation') as typeof import('./expo/backgroundLocation')).expoBackgroundLocation;
  const useExpoToken = env.push === 'expo' && !!env.easProjectId;
  if (env.push === 'expo' && !env.easProjectId) console.warn('[native] EXPO_PUBLIC_PUSH=expo without EAS_PROJECT_ID — push provider forced to MOCK.');
  const push = env.push === 'mock' || (env.push === 'expo' && !useExpoToken) ? new MockPush(permissions) : x.createExpoPush({ expoProjectId: env.easProjectId, useExpoToken });
  return {
    kind: 'real', permissions, location: x.expoLocation, background, camera, images: x.expoImages, documents: x.expoDocuments,
    signature: x.expoSignature, files: realFiles(), push, device,
  };
}

/** The active adapters. */
export function native(): NativeAdapters {
  current ??= build();
  return current;
}

/** Developer tools (mock mode): switch the whole device layer to the simulated one. */
export function setSimulatedDevice(on: boolean) {
  simulatedDevice = on;
  current = null;
}
export const isSimulatedDevice = () => simulatedDevice;

/** Tests: force an adapter set (null = back to normal selection). */
export function setNativeAdapters(a: NativeAdapters | null) {
  override = a;
  current = null;
}
