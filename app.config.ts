import type { ConfigContext, ExpoConfig } from 'expo/config';
import versionInfo from './version.json';

/**
 * Single source of truth for the app's version and build number.
 *
 * `version.json.buildNumber` becomes BOTH android.versionCode and ios.buildNumber,
 * so the server's force-update policy can compare one integer per platform.
 * Bump it with `npm run bump:build` before every store build.
 */
const BUILD_NUMBER = Number(process.env.APP_BUILD_NUMBER ?? versionInfo.buildNumber);
if (!Number.isInteger(BUILD_NUMBER) || BUILD_NUMBER < 1) {
  throw new Error(`Invalid build number "${BUILD_NUMBER}". It must be a positive integer.`);
}

const APP_ENV = process.env.APP_ENV ?? 'development';
const isProd = APP_ENV === 'production';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: isProd ? 'Sumago Beatplan' : `Beatplan (${APP_ENV})`,
  slug: 'beatplan-mobile',
  scheme: 'beatplan',
  version: versionInfo.version,
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  ios: {
    supportsTablet: true,
    bundleIdentifier: isProd ? 'com.sumago.beatplan' : `com.sumago.beatplan.${APP_ENV}`,
    buildNumber: String(BUILD_NUMBER),
    infoPlist: {
      NSLocationWhenInUseUsageDescription:
        'Beatplan uses your location to verify attendance and customer visits during your working hours.',
      NSCameraUsageDescription: 'Beatplan uses the camera to capture visit photos and receipts.',
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: isProd ? 'com.sumago.beatplan' : `com.sumago.beatplan.${APP_ENV}`,
    versionCode: BUILD_NUMBER,
    adaptiveIcon: {
      backgroundColor: '#0F5C57',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    permissions: ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'CAMERA'],
    predictiveBackGestureEnabled: false,
  },
  web: { favicon: './assets/favicon.png' },
  plugins: [
    'expo-router',
    'expo-localization',
    'expo-secure-store',
    // Encrypted local database (SQLCipher) — active in development/production builds, not Expo Go.
    ['expo-sqlite', { useSQLCipher: true }],
    'expo-font',
    [
      'expo-splash-screen',
      {
        // Must match src/ui/BootScreen.tsx (SPLASH_BG, SPLASH_BG_DARK, SPLASH_IMAGE_WIDTH).
        image: './assets/splash-icon.png',
        imageWidth: 160,
        resizeMode: 'contain',
        backgroundColor: '#0F5C57',
        dark: { image: './assets/splash-icon.png', backgroundColor: '#0E1116' },
      },
    ],
    // MB-04 biometric unlock. Adds NSFaceIDUsageDescription (iOS) and USE_BIOMETRIC (Android).
    [
      'expo-local-authentication',
      { faceIDPermission: 'Beatplan uses Face ID to unlock the app quickly and keep your work data private.' },
    ],
    [
      'expo-location',
      {
        locationWhenInUsePermission:
          'Beatplan uses your location to verify attendance and customer visits during your working hours.',
      },
    ],
  ],
  experiments: { typedRoutes: true },
  extra: {
    appEnv: APP_ENV,
    buildNumber: BUILD_NUMBER,
    apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:3000/api/v1',
    apiMode: process.env.EXPO_PUBLIC_API_MODE ?? 'mock',
  },
});
