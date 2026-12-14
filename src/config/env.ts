import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Application from 'expo-application';
import { Platform } from 'react-native';
import { parseBuildNumber } from './buildNumber';

export { parseBuildNumber };

type Extra = { appEnv?: string; buildNumber?: number; apiBaseUrl?: string; apiMode?: string };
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
  appVersion: Constants.expoConfig?.version ?? '0.0.0',
  /** Mock server latency (undefined = realistic default). Tests set 0. */
  mockLatencyMs: undefined as number | undefined,
  get buildNumber() {
    return resolveBuildNumber();
  },
};
