import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Application from 'expo-application';
import { Platform } from 'react-native';
import { parseBuildNumber } from './buildNumber';

export { parseBuildNumber };

type Extra = { appEnv?: string; buildNumber?: number; apiBaseUrl?: string; apiMode?: string; bgLocation?: string; push?: string; mapProvider?: string; mapTileUrl?: string | null; androidMapsKey?: boolean; eas?: { projectId?: string | null } };
const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

export type AppPlatform = 'android' | 'ios' | 'web';

/**
 * The build number that identifies THIS binary.
 * - Store / dev-client builds: the native value (Android versionCode, iOS CFBundleVersion).
 * - Expo Go: the native value belongs to Expo Go itself, so use the one baked into app.config.
 */
export function resolveBuildNumber(): number {
  const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
  const raw = !isExpoGo && Platform.OS !== 'web' ? Application.nativeBuildVersion : null;
  const parsed = parseBuildNumber(raw ?? String(extra.buildNumber ?? ''));
  return parsed ?? 0;
}

export const env = {
  appEnv: extra.appEnv ?? 'development',
  // EXPO_PUBLIC_* are inlined by Metro at bundle time (must be read with static access), so switching
  // mock <-> live only needs a Metro restart; app.config `extra` is the fallback baked into the binary.
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? extra.apiBaseUrl ?? 'http://localhost:3000/api/v1',
  apiMode: ((process.env.EXPO_PUBLIC_API_MODE ?? extra.apiMode) === 'live' ? 'live' : 'mock') as 'live' | 'mock',
  platform: Platform.OS as AppPlatform,
  /** PHASE10 §2.2 / D-1: background location implementation — expo (dev), licensed (owner SDK), mock. */
  bgLocation: (['expo', 'licensed', 'mock'].includes(process.env.EXPO_PUBLIC_BG_LOCATION ?? extra.bgLocation ?? '') ? (process.env.EXPO_PUBLIC_BG_LOCATION ?? extra.bgLocation) : 'expo') as 'expo' | 'licensed' | 'mock',
  /** PHASE10 §6 / D-2: push transport — mock (default), expo (Expo push tokens), fcm-apns (native device tokens). */
  push: (['mock', 'expo', 'fcm-apns'].includes(process.env.EXPO_PUBLIC_PUSH ?? extra.push ?? '') ? (process.env.EXPO_PUBLIC_PUSH ?? extra.push) : 'mock') as 'mock' | 'expo' | 'fcm-apns',
  /** PHASE10 D-20: which map draws — osm (development default), native (Apple / Google, owner's key), none. */
  mapProvider: (['osm', 'native', 'none'].includes(process.env.EXPO_PUBLIC_MAP_PROVIDER ?? extra.mapProvider ?? '') ? (process.env.EXPO_PUBLIC_MAP_PROVIDER ?? extra.mapProvider) : 'none') as 'osm' | 'native' | 'none',
  /** Tile server of the `osm` provider (absent → the public OpenStreetMap server, light development use only). */
  mapTileUrl: process.env.EXPO_PUBLIC_MAP_TILE_URL ?? extra.mapTileUrl ?? undefined,
  /** This Android build carries a Google Maps key (without one the Maps SDK stops the app, so no map is mounted). */
  androidMapsKey: extra.androidMapsKey === true,
  /** EAS project id (absent → Expo push tokens unavailable, push forced to MOCK). */
  easProjectId: extra.eas?.projectId ?? null,
  appVersion: Constants.expoConfig?.version ?? '0.0.0',
  /** Bundle id / package of this build (null in Expo Go / web). */
  appId: Constants.executionEnvironment !== ExecutionEnvironment.StoreClient && Platform.OS !== 'web' ? (Application.applicationId ?? null) : null,
  /** Mock server latency (undefined = realistic default). Tests set 0. */
  mockLatencyMs: undefined as number | undefined,
  get buildNumber() {
    return resolveBuildNumber();
  },
};
