/**
 * PHASE10 §6 / §2.6 — app config snapshot: permissions, plist keys, privacy manifest, plugins, per-environment ids,
 * production https rule, no secrets; and the no-HTTP-cache config plugin.
 */
import type { ExpoConfig } from 'expo/config';

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { execFileSync } = require('child_process') as { execFileSync(file: string, args: string[], o: { cwd: string; env: Record<string, string>; encoding: 'utf8'; maxBuffer: number; stdio?: 'pipe' }): string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as { mkdtempSync(p: string): string; readFileSync(p: string, e: 'utf8'): string; rmSync(p: string, o: { recursive: boolean; force: boolean }): void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { tmpdir } = require('os') as { tmpdir(): string };
const resolve = (id: string) => (require as unknown as { resolve(id: string): string }).resolve(id);

type Factory = (ctx: { config: Partial<ExpoConfig> }) => ExpoConfig;

function load(envOver: Record<string, string | undefined>): ExpoConfig {
  const saved = { ...process.env };
  for (const [k, v] of Object.entries(envOver)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    let cfg!: ExpoConfig;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require('../../app.config') as { default: Factory };
      cfg = mod.default({ config: {} });
    });
    return cfg;
  } finally {
    process.env = saved;
  }
}

// P11-MAP9: production names its map; Android carries the key (a placeholder here, never a real one)
const PROD_ENV = { EXPO_PUBLIC_API_MODE: 'live', EXPO_PUBLIC_PUSH: 'fcm-apns', EXPO_PUBLIC_BG_LOCATION: 'expo', EXPO_PUBLIC_MAP_PROVIDER: 'native', GOOGLE_MAPS_ANDROID_API_KEY: 'test-placeholder-not-a-key' };
const base = { APP_ENV: 'development', EXPO_PUBLIC_API_BASE_URL: undefined, EXPO_PUBLIC_API_MODE: undefined, EXPO_PUBLIC_PUSH: undefined, EXPO_PUBLIC_BG_LOCATION: undefined, EAS_PROJECT_ID: undefined, GOOGLE_SERVICES_JSON: undefined, GOOGLE_SERVICE_INFO_PLIST: undefined, EXPO_PUBLIC_MAP_PROVIDER: undefined, EXPO_PUBLIC_MAP_TILE_URL: undefined, GOOGLE_MAPS_ANDROID_API_KEY: undefined, EAS_BUILD_PLATFORM: undefined };
const pluginNames = (c: ExpoConfig) => (c.plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p));

describe('app.config (§2.6, §6)', () => {
  const dev = load(base);

  it('iOS usage texts, background modes and privacy manifest', () => {
    const plist = dev.ios!.infoPlist!;
    for (const k of ['NSLocationWhenInUseUsageDescription', 'NSLocationAlwaysAndWhenInUseUsageDescription', 'NSCameraUsageDescription', 'NSPhotoLibraryUsageDescription']) {
      expect(typeof plist[k]).toBe('string');
    }
    expect(plist.UIBackgroundModes).toEqual(['location', 'remote-notification', 'fetch']);
    // Simulator M6: the per-screen status-bar style (StatusBar.setStyle) only takes effect with this off.
    expect(plist.UIViewControllerBasedStatusBarAppearance).toBe(false);
    const pm = dev.ios!.privacyManifests!;
    expect(pm.NSPrivacyTracking).toBe(false);
    expect(pm.NSPrivacyAccessedAPITypes!.map((a) => [a.NSPrivacyAccessedAPIType, a.NSPrivacyAccessedAPITypeReasons[0]])).toEqual([
      ['NSPrivacyAccessedAPICategoryUserDefaults', 'CA92.1'],
      ['NSPrivacyAccessedAPICategoryFileTimestamp', 'C617.1'],
      ['NSPrivacyAccessedAPICategorySystemBootTime', '35F9.1'],
      ['NSPrivacyAccessedAPICategoryDiskSpace', 'E174.1'],
    ]);
    const collected = (pm as unknown as { NSPrivacyCollectedDataTypes: { NSPrivacyCollectedDataType: string; NSPrivacyCollectedDataTypeTracking: boolean }[] }).NSPrivacyCollectedDataTypes;
    expect(collected.map((c) => c.NSPrivacyCollectedDataType)).toEqual(expect.arrayContaining(['NSPrivacyCollectedDataTypePreciseLocation', 'NSPrivacyCollectedDataTypePhotosorVideos', 'NSPrivacyCollectedDataTypeDeviceID', 'NSPrivacyCollectedDataTypeEmailAddress']));
    expect(collected.every((c) => c.NSPrivacyCollectedDataTypeTracking === false)).toBe(true);
    expect(dev.locales).toEqual({ hi: './assets/locales/hi.json', mr: './assets/locales/mr.json' });
  });

  it('Android permissions: background location + foreground service, no storage / audio / battery request', () => {
    const p = dev.android!.permissions!;
    for (const k of ['ACCESS_FINE_LOCATION', 'ACCESS_BACKGROUND_LOCATION', 'FOREGROUND_SERVICE_LOCATION', 'CAMERA', 'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED']) expect(p).toContain(k);
    expect(p).not.toContain('REQUEST_IGNORE_BATTERY_OPTIMIZATIONS');
    expect(dev.android!.blockedPermissions).toEqual(expect.arrayContaining(['android.permission.RECORD_AUDIO', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS']));
  });

  /**
   * Android report 1 A5: what a build's main AndroidManifest requests, as `expo prebuild` writes it (Expo's template,
   * the config plugins and our lists), read with `expo config --type introspect` — no native folder, nothing written.
   */
  function requested(env: Record<string, string | undefined>): { asked: string[]; removed: string[] } {
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...process.env, ...env })) if (v !== undefined) merged[k] = v;
    const out = execFileSync(process.execPath, [resolve('expo/bin/cli'), 'config', '--type', 'introspect', '--json'], {
      cwd: `${__dirname}/../..`, env: { ...merged, EXPO_NO_TELEMETRY: '1', CI: '1' }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    const json = JSON.parse(out.slice(out.indexOf('{'))) as { _internal: { modResults: { android: { manifest: { manifest: { 'uses-permission'?: { $: Record<string, string> }[] } } } } } };
    const list = json._internal.modResults.android.manifest.manifest['uses-permission'] ?? [];
    const name = (p: { $: Record<string, string> }) => p.$['android:name']!.replace(/^android\.permission\./, '');
    return { asked: list.filter((p) => p.$['tools:node'] !== 'remove').map(name).sort(), removed: list.filter((p) => p.$['tools:node'] === 'remove').map(name).sort() };
  }
  /** What a staging / production build may request: nothing more, nothing less. */
  const ANDROID_ASKED = [
    'ACCESS_BACKGROUND_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION', 'CAMERA', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION',
    'INTERNET', 'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED', 'USE_BIOMETRIC', 'USE_FINGERPRINT', 'VIBRATE',
  ];
  const STAGING = { ...base, APP_ENV: 'staging', EXPO_PUBLIC_API_BASE_URL: 'https://staging.example.test/api/v1' };
  const PRODUCTION = { ...base, ...PROD_ENV, APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'https://api.example.test/api/v1' };

  it.each([['staging', STAGING], ['production', PRODUCTION]])('a %s build requests only the permissions on our list (no "Display over other apps")', (_name, env) => {
    const ours = load(env).android!.permissions!;
    const { asked, removed } = requested(env);
    // Review of 7eb7d14 (7): the lists written out — a permission added to app.config, by a plugin or by Expo's template
    // fails here (never compared only with app.config's own list)
    expect(asked).toEqual(ANDROID_ASKED);
    expect([...ours].sort()).toEqual(ANDROID_ASKED);
    expect(removed).toEqual(['READ_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'RECORD_AUDIO', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'SYSTEM_ALERT_WINDOW', 'WRITE_EXTERNAL_STORAGE']);
  }, 60_000);

  it('a development build keeps "Display over other apps" for React Native\'s developer tools', () => {
    expect(dev.android!.blockedPermissions).not.toContain('android.permission.SYSTEM_ALERT_WINDOW');
  });

  it('plugins: camera without audio, location background, notifications, task manager, no-cache', () => {
    expect(pluginNames(dev)).toEqual(expect.arrayContaining(['expo-camera', 'expo-image-picker', 'expo-location', 'expo-notifications', 'expo-task-manager', './plugins/withNoHttpCache', './plugins/withR8KeepRules', './plugins/withRecentsCover', '@react-native-community/datetimepicker']));
    const cam = (dev.plugins!.find((p) => Array.isArray(p) && p[0] === 'expo-camera') as [string, Record<string, unknown>])[1];
    expect(cam).toEqual(expect.objectContaining({ recordAudioAndroid: false, microphonePermission: false }));
    const loc = (dev.plugins!.find((p) => Array.isArray(p) && p[0] === 'expo-location') as [string, Record<string, unknown>])[1];
    expect(loc).toEqual(expect.objectContaining({ isAndroidBackgroundLocationEnabled: true, isAndroidForegroundServiceEnabled: true, isIosBackgroundLocationEnabled: true }));
    // P10-I18N3: every usage text is ours (no "Allow $(PRODUCT_NAME) to …") and translated.
    for (const k of ['locationAlwaysPermission', 'motionUsagePermission', 'locationFullAccuracyPermission']) expect(loc[k]).toMatch(/^Beatplan /);
    for (const l of [require('../../assets/locales/hi.json'), require('../../assets/locales/mr.json')] as Record<string, string>[]) {
      for (const k of ['NSLocationWhenInUseUsageDescription', 'NSLocationAlwaysUsageDescription', 'NSMotionUsageDescription', 'NSCameraUsageDescription']) expect(l[k]).toMatch(/[ऀ-ॿ]/);
    }
    expect(dev.updates).toEqual({ enabled: false });
  });

  it('per-environment ids; build number from version.json', () => {
    expect(dev.ios!.bundleIdentifier).toBe('com.sumago.beatplan.development');
    const staging = load({ ...base, APP_ENV: 'staging' });
    expect(staging.android!.package).toBe('com.sumago.beatplan.staging');
    const prod = load({ ...base, ...PROD_ENV, APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'https://api.example.invalid/api/v1' });
    expect(prod.ios!.bundleIdentifier).toBe('com.sumago.beatplan');
    expect(prod.name).toBe('Sumago Beatplan');
    const v = require('../../version.json') as { buildNumber: number };
    expect(prod.android!.versionCode).toBe(v.buildNumber);
    expect(prod.ios!.buildNumber).toBe(String(v.buildNumber));
  });

  it('production refuses a non-https API', () => {
    expect(() => load({ ...base, APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'http://10.0.0.1:3000/api/v1' })).toThrow(/https/);
    expect(() => load({ ...base, APP_ENV: 'production' })).toThrow(/https/);
  });

  it('review LOW 2: production refuses the mock API, mock push and a mock location provider', () => {
    const https = { ...base, ...PROD_ENV, APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'https://api.example.invalid/api/v1' };
    expect(() => load(https)).not.toThrow();
    expect(() => load({ ...https, EXPO_PUBLIC_API_MODE: 'mock' })).toThrow(/EXPO_PUBLIC_API_MODE=live/);
    expect(() => load({ ...https, EXPO_PUBLIC_API_MODE: undefined })).toThrow(/EXPO_PUBLIC_API_MODE=live/);
    expect(() => load({ ...https, EXPO_PUBLIC_PUSH: 'mock' })).toThrow(/EXPO_PUBLIC_PUSH=mock/);
    expect(() => load({ ...https, EXPO_PUBLIC_BG_LOCATION: undefined })).toThrow(/EXPO_PUBLIC_BG_LOCATION=mock/);
  });

  describe('P11-MAP9: the Google Maps key of a production Android build', () => {
    const https = { ...base, ...PROD_ENV, APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'https://api.example.invalid/api/v1', EAS_BUILD_PLATFORM: undefined };
    const noKey = { ...https, GOOGLE_MAPS_ANDROID_API_KEY: undefined };
    const CHECK = './plugins/withAndroidMapsKeyCheck';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const check = require('../../plugins/withAndroidMapsKeyCheck') as (c: ExpoConfig) => ExpoConfig;
    /** The Android manifest step of `expo prebuild` as Expo calls it (introspect = only looking, nothing is built). */
    const androidPrebuild = async (c: ExpoConfig, introspect = false) => {
      const withCheck = check(c) as ExpoConfig & { mods: { android: { manifest: (p: unknown) => Promise<unknown> } } };
      return withCheck.mods.android.manifest({ ...c, modResults: { manifest: {} }, modRequest: { platform: 'android', introspect, nextMod: async (x: unknown) => x } });
    };

    it('platform not known (eas build reads the config on the owner\'s computer) and iOS: never stops for the key', () => {
      for (const EAS_BUILD_PLATFORM of [undefined, 'ios']) {
        expect(load({ ...noKey, EAS_BUILD_PLATFORM }).extra!.androidMapsKey).toBe(false);
        expect(() => load({ ...https, EAS_BUILD_PLATFORM })).not.toThrow();
      }
    });
    it('Android on EAS without the key stops, naming the variable only; with the key it does not', () => {
      for (const GOOGLE_MAPS_ANDROID_API_KEY of [undefined, '']) {
        expect(() => load({ ...https, GOOGLE_MAPS_ANDROID_API_KEY, EAS_BUILD_PLATFORM: 'android' })).toThrow(/GOOGLE_MAPS_ANDROID_API_KEY/);
      }
      expect(() => load({ ...https, EAS_BUILD_PLATFORM: 'android' })).not.toThrow();
      // the message never carries a value, also when another check fails first
      let message = '';
      try {
        load({ ...https, EXPO_PUBLIC_PUSH: 'mock' });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/EXPO_PUBLIC_PUSH/);
      expect(message).not.toMatch(/test-placeholder/);
    });
    it('the Android step of prebuild stops without the key wherever it runs; with the key, or only looking, it does not', async () => {
      const c = load(noKey);
      expect(pluginNames(c)).toContain(CHECK);
      await expect(androidPrebuild(c)).rejects.toThrow(/GOOGLE_MAPS_ANDROID_API_KEY/);
      await expect(androidPrebuild(c, true)).resolves.toBeTruthy();
      await expect(androidPrebuild(load(https))).resolves.toBeTruthy();
    });
    it('Expo\'s own Gradle script: Android without the key stops, with it not; the same script for iOS does not', () => {
      const run = (platform: string, env: Record<string, string | undefined>) => {
        const all: Record<string, string> = {};
        for (const [k, v] of Object.entries({ ...process.env, ...env, EXPO_NO_DOTENV: '1' })) if (v !== undefined) all[k] = v;
        const out = fs.mkdtempSync(`${tmpdir()}/app-config-`);
        try {
          execFileSync(process.execPath, [resolve('expo-constants/package.json').replace(/package\.json$/, 'scripts/getAppConfig.js'), `${__dirname}/../..`, out, platform, 'false'], { cwd: `${__dirname}/../..`, env: all, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: 'pipe' });
          return fs.readFileSync(`${out}/app.config`, 'utf8');
        } finally {
          fs.rmSync(out, { recursive: true, force: true });
        }
      };
      expect(() => run('android', noKey)).toThrow(/GOOGLE_MAPS_ANDROID_API_KEY/);
      const withKey = run('android', https);
      expect(withKey).toContain('"androidMapsKey":true');
      expect(withKey).not.toContain('test-placeholder');
      expect(run('ios', noKey)).toContain('"androidMapsKey":false');
    }, 120_000);
    it('no map on purpose, development, test and staging need no key; production names its map', () => {
      const none = load({ ...noKey, EXPO_PUBLIC_MAP_PROVIDER: 'none', EAS_BUILD_PLATFORM: 'android' });
      expect(pluginNames(none)).not.toContain(CHECK);
      expect(() => load({ ...https, EXPO_PUBLIC_MAP_PROVIDER: undefined })).toThrow(/EXPO_PUBLIC_MAP_PROVIDER/);
      for (const env of ['development', 'test', 'staging']) expect(pluginNames(load({ ...base, APP_ENV: env, EAS_BUILD_PLATFORM: 'android' }))).not.toContain(CHECK);
      expect(load({ ...base }).extra!.androidMapsKey).toBe(false);
    });
    it('with the key the Android manifest step gets it (android.config, never a plugin option)', () => {
      expect(load(https).android?.config?.googleMaps?.apiKey).toBe('test-placeholder-not-a-key');
      expect(pluginNames(load(https))).not.toContain('react-native-maps');
    });
  });
  it('P11-MAP9: the store profile names the native map; no key in eas.json', () => {
    const raw = JSON.stringify(require('../../eas.json'));
    expect((require('../../eas.json') as { build: { production: { env: Record<string, string> } } }).build.production.env.EXPO_PUBLIC_MAP_PROVIDER).toBe('native');
    expect(raw).not.toMatch(/GOOGLE_MAPS_ANDROID_API_KEY|AIza/);
  });

  it('review M9: Android backup / device transfer is off', () => {
    expect(dev.android!.allowBackup).toBe(false);
    expect(load({ ...base, ...PROD_ENV, APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'https://a.example.invalid' }).android!.allowBackup).toBe(false);
  });

  it('optional EAS project and Firebase files only when provided', () => {
    expect((dev.extra as Record<string, unknown>).eas).toBeUndefined();
    expect(dev.android!.googleServicesFile).toBeUndefined();
    const withEas = load({ ...base, EAS_PROJECT_ID: 'proj-1', GOOGLE_SERVICES_JSON: './g.json' });
    expect((withEas.extra as { eas: { projectId: string } }).eas.projectId).toBe('proj-1');
    expect(withEas.android!.googleServicesFile).toBe('./g.json');
  });

  it('no secrets in the public config', () => {
    const json = JSON.stringify(dev);
    expect(json).not.toMatch(/(api[_-]?key|secret|password|private[_-]?key|BEGIN )/i);
  });
});

describe('eas.json (§6)', () => {
  type Profile = { developmentClient?: boolean; distribution?: string; channel?: string; extends?: string; autoIncrement?: boolean; env?: Record<string, string>; ios?: Record<string, unknown>; android?: Record<string, unknown> };
  const eas = require('../../eas.json') as { cli: { appVersionSource: string }; build: Record<string, Profile>; submit: { production: { ios?: Record<string, string>; android?: Record<string, string> } } };
  const b = eas.build;

  it('development: dev client, mock API / push, expo background location; simulator variant', () => {
    expect(b.development).toEqual(expect.objectContaining({ developmentClient: true, distribution: 'internal', channel: 'development' }));
    expect(b.development!.env).toEqual({ APP_ENV: 'development', EXPO_PUBLIC_API_MODE: 'mock', EXPO_PUBLIC_BG_LOCATION: 'expo', EXPO_PUBLIC_PUSH: 'mock' });
    expect(b['development-simulator']).toEqual({ extends: 'development', ios: { simulator: true } });
  });

  it('preview: internal apk, live staging placeholder URL, native push', () => {
    expect(b.preview).toEqual(expect.objectContaining({ distribution: 'internal', channel: 'preview', android: { buildType: 'apk' } }));
    expect(b.preview!.env).toEqual(expect.objectContaining({ APP_ENV: 'staging', EXPO_PUBLIC_API_MODE: 'live', EXPO_PUBLIC_PUSH: 'fcm-apns' }));
    expect(b.preview!.env!.EXPO_PUBLIC_API_BASE_URL).toMatch(/^https:\/\/.*\.invalid\//);
  });

  it('production: app bundle, build number only from version.json (no auto increment), placeholders for submit', () => {
    expect(eas.cli.appVersionSource).toBe('local');
    expect(b.production).toEqual(expect.objectContaining({ channel: 'production', autoIncrement: false, android: { buildType: 'app-bundle' } }));
    expect(b.production!.env).toEqual(expect.objectContaining({ APP_ENV: 'production', EXPO_PUBLIC_API_MODE: 'live' }));
    // The real production URL is set by the owner in EAS env (app.config throws without an https URL).
    expect(b.production!.env!.EXPO_PUBLIC_API_BASE_URL).toBeUndefined();
    expect(Object.values({ ...eas.submit.production.ios, ...eas.submit.production.android }).filter((v) => v !== 'internal').every((v) => v.startsWith('OWNER_SETS_'))).toBe(true);
  });

  it('no secrets in eas.json', () => {
    expect(JSON.stringify(eas)).not.toMatch(/(api[_-]?key|secret|password|private[_-]?key|BEGIN |token)/i);
  });
});

describe('withNoHttpCache plugin', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const plugin = require('../../plugins/withNoHttpCache') as { patchSwift: (s: string) => string; patchKotlin: (s: string) => string; MARK: string };
  const swift = 'public override func application(\n    _ application: UIApplication,\n    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil\n  ) -> Bool {\n    let x = 1\n';
  const kotlin = 'class MainApplication {\n  override fun onCreate() {\n    super.onCreate()\n    foo()\n';

  it('iOS: zero-capacity URLCache at launch, once', () => {
    const out = plugin.patchSwift(swift);
    expect(out).toContain('URLCache(memoryCapacity: 0, diskCapacity: 0, diskPath: nil)');
    expect(plugin.patchSwift(out)).toBe(out);
  });
  it('Android: OkHttp client without cache, once', () => {
    const out = plugin.patchKotlin(kotlin);
    expect(out).toContain('createClientBuilder().cache(null).build()');
    expect(out.indexOf(plugin.MARK)).toBeGreaterThan(out.indexOf('super.onCreate()'));
    expect(plugin.patchKotlin(out)).toBe(out);
  });
  it('fails loudly when the template changed', () => {
    expect(() => plugin.patchSwift('nothing')).toThrow();
    expect(() => plugin.patchKotlin('nothing')).toThrow();
  });
});

describe('withR8KeepRules plugin (release crash: WorkDatabase / InputMerger constructors)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const plugin = require('../../plugins/withR8KeepRules') as {
    patchGradleProperties: (p: { type: string; key?: string; value?: string }[]) => { type: string; key?: string; value?: string }[];
    patchProguard: (s: string) => string;
    STRICT_KEY: string;
  };
  const template = '# Add project specific ProGuard rules here.\n-keep class com.swmansion.reanimated.** { *; }\n\n# Add any project specific keep options here:\n';

  it('gradle.properties: strict full mode for keep rules off, exactly once, run twice = same', () => {
    const props = [{ type: 'property', key: 'android.useAndroidX', value: 'true' }, { type: 'property', key: plugin.STRICT_KEY, value: 'true' }];
    const once = plugin.patchGradleProperties(props);
    expect(once.filter((p) => p.key === plugin.STRICT_KEY)).toEqual([{ type: 'property', key: plugin.STRICT_KEY, value: 'false' }]);
    expect(once).toContainEqual({ type: 'property', key: 'android.useAndroidX', value: 'true' });
    expect(plugin.patchGradleProperties(once)).toEqual(once);
  });
  it('proguard-rules.pro: the constructors are kept explicitly; the template stays; run twice = same file', () => {
    const once = plugin.patchProguard(template);
    expect(once.startsWith(template.trimEnd())).toBe(true);
    expect(once).toContain('-keep class * extends androidx.room.RoomDatabase { <init>(); }');
    expect(once).toContain('-keep class * extends androidx.work.InputMerger { <init>(); }');
    expect(plugin.patchProguard(once)).toBe(once);
    expect(plugin.patchProguard('')).toContain('androidx.room.RoomDatabase { <init>(); }');
  });
  it('every keep rule of ours names its members (a member-less rule is the weakness itself)', () => {
    for (const line of plugin.patchProguard('').split('\n').filter((l) => l.startsWith('-keep'))) expect(line).toMatch(/\{ .*<init>\(\); \}$/);
  });
});

describe('maps (D-20)', () => {
  const PROD = { ...base, ...PROD_ENV, APP_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: 'https://api.example.com' };
  it('OpenStreetMap in development only; a store build needs its own tile server', () => {
    expect(load(base).extra).toMatchObject({ mapProvider: 'osm', androidMapsKey: false });
    // P11-MAP9: the store build names its map (native in eas.json); no map only on purpose
    expect(load(PROD).extra).toMatchObject({ mapProvider: 'native', androidMapsKey: true });
    expect(load({ ...PROD, EXPO_PUBLIC_MAP_PROVIDER: 'none', GOOGLE_MAPS_ANDROID_API_KEY: undefined }).extra).toMatchObject({ mapProvider: 'none', androidMapsKey: false });
    expect(() => load({ ...PROD, EXPO_PUBLIC_MAP_PROVIDER: 'osm' })).toThrow(/EXPO_PUBLIC_MAP_TILE_URL/);
    expect(load({ ...PROD, EXPO_PUBLIC_MAP_PROVIDER: 'osm', EXPO_PUBLIC_MAP_TILE_URL: 'https://t.example.com/{z}/{x}/{y}.png' }).extra).toMatchObject({ mapProvider: 'osm' });
  });
  it('the Android key goes to the manifest only, never to the app bundle', () => {
    expect(load(base).android?.config).toBeUndefined();
    const c = load({ ...base, GOOGLE_MAPS_ANDROID_API_KEY: 'placeholder-key' });
    // review of 0b6ee8c #5: a plugin option lands in the public config (the app.config inside the app)
    expect(pluginNames(c)).not.toContain('react-native-maps');
    expect(JSON.stringify(c.plugins)).not.toContain('placeholder-key');
    expect(c.android?.config?.googleMaps?.apiKey).toBe('placeholder-key');
    expect(c.extra).toMatchObject({ androidMapsKey: true });
    expect(JSON.stringify(c.extra)).not.toContain('placeholder-key');
  });
  it('review of 0b6ee8c #5: the public config holds no key; the prebuilt manifest does', () => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...process.env, ...base, GOOGLE_MAPS_ANDROID_API_KEY: 'placeholder-key-xyz' })) if (v !== undefined) env[k] = v;
    const cli = (type: 'public' | 'introspect') =>
      execFileSync(process.execPath, [resolve('expo/bin/cli'), 'config', '--type', type, '--json'], {
        cwd: `${__dirname}/../..`, env: { ...env, EXPO_NO_TELEMETRY: '1', CI: '1' }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      });
    const pub = cli('public');
    expect(pub).toContain('"androidMapsKey":true');
    expect(pub).not.toContain('placeholder-key-xyz');
    const json = JSON.parse(cli('introspect').replace(/^[^{]*/, '')) as { _internal: { modResults: { android: { manifest: { manifest: { application: { 'meta-data'?: { $: Record<string, string> }[] }[] } } } } } };
    const meta = json._internal.modResults.android.manifest.manifest.application[0]!['meta-data'] ?? [];
    expect(meta.find((m) => m.$['android:name'] === 'com.google.android.geo.API_KEY')?.$['android:value']).toBe('placeholder-key-xyz');
  }, 120_000);
});

describe('CI (review of 7eb7d14, 6)', () => {
  it('runs on the Node major of .nvmrc (node:sqlite in the tests needs Node 22)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('fs') as { readFileSync(p: string, e: 'utf8'): string };
    const ci = readFileSync(`${__dirname}/../../.github/workflows/ci.yml`, 'utf8');
    const nvm = readFileSync(`${__dirname}/../../.nvmrc`, 'utf8').trim();
    const majors = [...ci.matchAll(/node-version:\s*'?(\d+)/g)].map((m) => Number(m[1]));
    expect(majors.length).toBeGreaterThan(0);
    expect(majors.every((m) => m === Number(nvm.split('.')[0]) && m >= 22)).toBe(true);
  });
});
