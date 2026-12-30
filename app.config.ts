import type { ConfigContext, ExpoConfig } from 'expo/config';
import { MESSAGE as MAPS_KEY_MISSING } from './plugins/withAndroidMapsKeyCheck';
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

// PHASE10 §6: production must talk to an https API (a misconfigured store build fails here, not on a phone).
const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL;
if (isProd && !(API_BASE_URL ?? '').startsWith('https://')) {
  throw new Error('APP_ENV=production needs EXPO_PUBLIC_API_BASE_URL starting with https://');
}
// Review LOW 2: a store build never runs on the mock API, mock push or a mock location provider.
if (isProd) {
  const want: Record<string, string | undefined> = { EXPO_PUBLIC_API_MODE: 'live' };
  for (const [k, v] of Object.entries(want)) if (process.env[k] !== v) throw new Error(`APP_ENV=production needs ${k}=${v}`);
  for (const k of ['EXPO_PUBLIC_PUSH', 'EXPO_PUBLIC_BG_LOCATION']) if ((process.env[k] ?? 'mock') === 'mock') throw new Error(`APP_ENV=production cannot use ${k}=mock`);
}
// PHASE10 D-20: the public OpenStreetMap tile server is for light development use; a store build names its own provider.
const MAP_PROVIDER = process.env.EXPO_PUBLIC_MAP_PROVIDER ?? (APP_ENV === 'development' ? 'osm' : 'none');
if (isProd && MAP_PROVIDER === 'osm' && !process.env.EXPO_PUBLIC_MAP_TILE_URL) {
  throw new Error('APP_ENV=production with EXPO_PUBLIC_MAP_PROVIDER=osm needs its own EXPO_PUBLIC_MAP_TILE_URL');
}
// Owner's Google Maps key for Android (EAS variable). Absent → nothing added to the manifest and the phone shows lists.
const GOOGLE_MAPS_ANDROID_API_KEY = process.env.GOOGLE_MAPS_ANDROID_API_KEY || null;
// P11-MAP9 (owner): every production Android build carries the owner's Google Maps key. A production build names its map
// on purpose (no silent default), and `none` is the only way to build Android without a map. iOS (Apple Maps) needs no
// key. `eas build` reads this file on the owner's computer first, for iOS too and without a platform: reading alone
// never stops. Without the key it stops where Android is really built: in the Android step of prebuild
// (plugins/withAndroidMapsKeyCheck), on EAS's Android machines, and when Gradle reads the config (Expo's
// getAppConfig.js gets the platform as its argument), so the key cannot be lost between prebuild and Gradle either.
if (isProd && !process.env.EXPO_PUBLIC_MAP_PROVIDER) {
  throw new Error('APP_ENV=production needs EXPO_PUBLIC_MAP_PROVIDER set on purpose (native, osm or none)');
}
const NEEDS_ANDROID_MAPS_KEY = isProd && MAP_PROVIDER !== 'none';
const BUILD_PLATFORM = process.env.EAS_BUILD_PLATFORM ?? (/[\\/]getAppConfig\.js$/.test(process.argv[1] ?? '') ? process.argv[4] : undefined);
if (NEEDS_ANDROID_MAPS_KEY && BUILD_PLATFORM === 'android' && !GOOGLE_MAPS_ANDROID_API_KEY) throw new Error(MAPS_KEY_MISSING);
// Optional EAS project (Expo push tokens) and Firebase / APNs files (owner, EAS file secrets). Absent → nothing added.
const EAS_PROJECT_ID = process.env.EAS_PROJECT_ID || null;
const GOOGLE_SERVICES_JSON = process.env.GOOGLE_SERVICES_JSON || null;
const GOOGLE_SERVICE_INFO_PLIST = process.env.GOOGLE_SERVICE_INFO_PLIST || null;

/** PHASE10 §2.6 — usage texts (English; hi / mr through `locales`). */
export const USAGE = {
  locationPrecise: 'Beatplan needs your precise location to confirm that a check-in is at the right place.',
  motion: 'Beatplan can use motion to save battery while it records your work route.',
  locationWhenInUse: 'Beatplan uses your location to verify attendance and customer visits during your working hours.',
  locationAlways:
    'Beatplan records your location in the background only during working hours, when your organization tracks field work and you have agreed to it.',
  camera: 'Beatplan uses the camera for attendance selfies, visit photos, receipts and scanning codes.',
  photos: 'Beatplan lets you attach photos you choose as visit evidence or receipts.',
  faceId: 'Beatplan uses Face ID to unlock the app quickly and keep your work data private.',
} as const;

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
      NSLocationWhenInUseUsageDescription: USAGE.locationWhenInUse,
      NSLocationAlwaysAndWhenInUseUsageDescription: USAGE.locationAlways,
      NSCameraUsageDescription: USAGE.camera,
      NSPhotoLibraryUsageDescription: USAGE.photos,
      UIBackgroundModes: ['location', 'remote-notification', 'fetch'],
      ITSAppUsesNonExemptEncryption: false,
      // Simulator M6: the app sets the status-bar text colour per focused screen (light on the dark brand header).
      // iOS honours that only when the app, not each view controller, owns the status bar.
      UIViewControllerBasedStatusBarAppearance: false,
    },
    // PHASE10 §2.6 privacy manifest (App Store): required-reason APIs and collected data, no tracking.
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
      ],
      NSPrivacyCollectedDataTypes: [
        'NSPrivacyCollectedDataTypePreciseLocation',
        'NSPrivacyCollectedDataTypePhotosorVideos',
        'NSPrivacyCollectedDataTypeName',
        'NSPrivacyCollectedDataTypePhoneNumber',
        // Review LOW 3: the profile (and password sign-in) carries the person's email address.
        'NSPrivacyCollectedDataTypeEmailAddress',
        'NSPrivacyCollectedDataTypeDeviceID',
      ].map((type) => ({
        NSPrivacyCollectedDataType: type,
        NSPrivacyCollectedDataTypeLinked: true,
        NSPrivacyCollectedDataTypeTracking: false,
        NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
      })),
    },
    ...(GOOGLE_SERVICE_INFO_PLIST ? { googleServicesFile: GOOGLE_SERVICE_INFO_PLIST } : {}),
  },
  // PHASE10 §2.6: usage texts in Hindi and Marathi (iOS InfoPlist.strings).
  locales: { hi: './assets/locales/hi.json', mr: './assets/locales/mr.json' },
  android: {
    // Review M9: no Android auto-backup / device transfer of the app's data (evidence files are not encrypted on
    // disk; the DB key lives in the keystore and would not survive a restore anyway).
    allowBackup: false,
    package: isProd ? 'com.sumago.beatplan' : `com.sumago.beatplan.${APP_ENV}`,
    versionCode: BUILD_NUMBER,
    adaptiveIcon: {
      backgroundColor: '#0F5C57',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    // PHASE10 §2.6. No READ_MEDIA_IMAGES: the system photo picker needs none (D-6). No REQUEST_IGNORE_BATTERY_OPTIMIZATIONS (D-15).
    // The full list a store build may request (appConfig.test checks the prebuilt manifest against it): INTERNET is the
    // template's; USE_BIOMETRIC / USE_FINGERPRINT come with expo-local-authentication (biometric unlock).
    permissions: [
      'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_BACKGROUND_LOCATION', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION',
      'CAMERA', 'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED', 'VIBRATE', 'INTERNET', 'USE_BIOMETRIC', 'USE_FINGERPRINT',
    ],
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE', 'android.permission.RECORD_AUDIO',
      'android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VIDEO', 'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
      // Android report 1 A5: "Display over other apps" comes from Expo's Android template (main manifest), not from
      // a feature of the app. Blocked for staging and production; a development (debug) build keeps it for React
      // Native's developer tools (the template's debug manifest declares it for them too).
      ...(APP_ENV === 'development' ? [] : ['android.permission.SYSTEM_ALERT_WINDOW']),
    ],
    ...(GOOGLE_SERVICES_JSON ? { googleServicesFile: GOOGLE_SERVICES_JSON } : {}),
    // P11-MAP9 / review of 0b6ee8c #5: the key goes into the Android manifest only (Expo's own googleMaps step).
    // `android.config` is removed from the public config, so the key is not in the app.config inside the app nor in
    // a published manifest; a plugin option would be (react-native-maps' plugin is not used for that reason).
    ...(GOOGLE_MAPS_ANDROID_API_KEY ? { config: { googleMaps: { apiKey: GOOGLE_MAPS_ANDROID_API_KEY } } } : {}),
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
    ['expo-local-authentication', { faceIDPermission: USAGE.faceId }],
    [
      'expo-location',
      {
        locationWhenInUsePermission: USAGE.locationWhenInUse,
        locationAlwaysAndWhenInUsePermission: USAGE.locationAlways,
        // Without these the plugin writes its own English default ("Allow $(PRODUCT_NAME) to …").
        locationAlwaysPermission: USAGE.locationAlways,
        motionUsagePermission: USAGE.motion,
        locationFullAccuracyPermission: USAGE.locationPrecise,
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      },
    ],
    // We never record video or audio (RECORD_AUDIO blocked); barcode scanning uses the built-in scanner (D-4).
    ['expo-camera', { cameraPermission: USAGE.camera, microphonePermission: false, recordAudioAndroid: false, barcodeScannerEnabled: true }],
    ['expo-image-picker', { photosPermission: USAGE.photos, cameraPermission: USAGE.camera, microphonePermission: false }],
    ['expo-notifications', { color: '#0F5C57', defaultChannel: 'default' }],
    'expo-task-manager',
    '@react-native-community/datetimepicker',
    'expo-asset',
    // GAPS "native HTTP cache off": no URL / OkHttp response cache for API answers.
    './plugins/withNoHttpCache',
    // Round 11 release crash: R8 strict full mode dropped the constructors Room / WorkManager create by reflection.
    './plugins/withR8KeepRules',
    './plugins/withRecentsCover',
    // P11-MAP9: the Android prebuild of a production build with a map stops without the owner's key.
    ...(NEEDS_ANDROID_MAPS_KEY ? ['./plugins/withAndroidMapsKeyCheck'] : []),
  ],
  // D-16: no OTA updates in Phase 10 — force update stays build-number based.
  updates: { enabled: false },
  experiments: { typedRoutes: true },
  extra: {
    appEnv: APP_ENV,
    buildNumber: BUILD_NUMBER,
    apiBaseUrl: API_BASE_URL ?? 'http://localhost:3000/api/v1',
    apiMode: process.env.EXPO_PUBLIC_API_MODE ?? 'mock',
    bgLocation: process.env.EXPO_PUBLIC_BG_LOCATION ?? 'expo',
    push: process.env.EXPO_PUBLIC_PUSH ?? 'mock',
    mapProvider: MAP_PROVIDER,
    // Sim run 2 H3: never null (the embedded iOS config turns null into {}); absent = the default tile server.
    ...(process.env.EXPO_PUBLIC_MAP_TILE_URL ? { mapTileUrl: process.env.EXPO_PUBLIC_MAP_TILE_URL } : {}),
    // Only whether there is a key, never the key itself.
    androidMapsKey: !!GOOGLE_MAPS_ANDROID_API_KEY,
    ...(EAS_PROJECT_ID ? { eas: { projectId: EAS_PROJECT_ID } } : {}),
  },
});
