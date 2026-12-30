/**
 * PHASE10 §2.1 — the real adapters (Expo modules). Only `registry.ts` loads this file, and only when the installed
 * build has the native modules (an older dev client gets the mocks instead — never a crash).
 */
import { Linking, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as DocumentPicker from 'expo-document-picker';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import * as Device from 'expo-device';
import * as Battery from 'expo-battery';
import * as IntentLauncher from 'expo-intent-launcher';
import { captureRef } from 'react-native-view-shot';
import { Camera } from 'expo-camera';
import { pushDataOf } from '../pushPayload';
import { nativeFs, RN_TMP_DIR } from '../../fieldwork/localFiles';
import type {
  CameraAdapter, CaptureOptions, DeviceCapability, DeviceInfoAdapter, DocumentAdapter, GeoFix, ImageProcessor, LocationAdapter,
  MediaAsset, PermissionAdapter, PermissionStatus, ProcessOptions, PushAdapter, PushOpen, PushToken, SignatureAdapter,
} from '../types';
import { DevicePermissionError } from '../types';
import { isUsable, normalizePermission, type RawPermission } from '../permissionState';

// ---------------------------------------------------------------------------------------------------------------
export const expoPermissions: PermissionAdapter = {
  async status(cap) {
    return statusOf(cap, false);
  },
  async request(cap) {
    if (cap === 'batteryOptimization') {
      await openBatterySettings();
      return statusOf(cap, false);
    }
    return statusOf(cap, true);
  },
  async openSettings(cap) {
    if (cap === 'batteryOptimization' && Platform.OS === 'android') return openBatterySettings();
    await Linking.openSettings();
  },
};

async function openBatterySettings() {
  if (Platform.OS !== 'android') return;
  // D-15: open the system list; never REQUEST_IGNORE_BATTERY_OPTIMIZATIONS (Play policy).
  await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.IGNORE_BATTERY_OPTIMIZATION_SETTINGS).catch(() => Linking.openSettings());
}

async function statusOf(cap: DeviceCapability, ask: boolean): Promise<PermissionStatus> {
  const raw = (r: unknown) => normalizePermission(r as RawPermission);
  switch (cap) {
    case 'location':
      return raw(ask ? await Location.requestForegroundPermissionsAsync() : await Location.getForegroundPermissionsAsync());
    case 'backgroundLocation': {
      // Foreground first (iOS upgrades "When in use" → "Always"; Android 11+ sends the person to settings).
      if (ask) {
        const fg = await Location.getForegroundPermissionsAsync();
        if (fg.status !== 'granted') {
          const r = await Location.requestForegroundPermissionsAsync();
          if (r.status !== 'granted') return raw(r);
        }
      }
      return raw(ask ? await Location.requestBackgroundPermissionsAsync() : await Location.getBackgroundPermissionsAsync());
    }
    case 'camera':
      return raw(ask ? await Camera.requestCameraPermissionsAsync() : await Camera.getCameraPermissionsAsync());
    case 'photos':
      return raw(ask ? await ImagePicker.requestMediaLibraryPermissionsAsync() : await ImagePicker.getMediaLibraryPermissionsAsync());
    case 'notifications':
      return raw(ask ? await Notifications.requestPermissionsAsync() : await Notifications.getPermissionsAsync());
    case 'batteryOptimization': {
      if (Platform.OS !== 'android') return { state: 'unavailable', canAskAgain: false };
      const optimized = await Battery.isBatteryOptimizationEnabledAsync().catch(() => false);
      // "granted" = the app is NOT optimised (tracking keeps running in the background).
      return { state: optimized ? 'denied' : 'granted', canAskAgain: true };
    }
    default:
      return { state: 'unavailable', canAskAgain: false };
  }
}

// ---------------------------------------------------------------------------------------------------------------
const fixOf = (pos: Location.LocationObject, approximate: boolean): GeoFix => ({
  lat: pos.coords.latitude,
  lng: pos.coords.longitude,
  accuracyM: typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
  ...(typeof pos.mocked === 'boolean' ? { isMock: pos.mocked } : {}),
  ...(approximate ? { approximate: true } : {}),
  capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
  speed: pos.coords.speed ?? null,
  heading: pos.coords.heading ?? null,
});

/** `null` when `p` takes longer than `ms`; the timer ends with the race (a fix usually comes long before 10 / 20 s). */
async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

export const expoLocation: LocationAdapter = {
  async current({ ask, fresh = false, timeoutMs = fresh ? 20_000 : 10_000, maxAgeMs = 60_000, high = fresh }) {
    try {
      let perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted' && ask && perm.canAskAgain) perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') return null;
      const st = normalizePermission(perm as RawPermission);
      const approximate = st.state === 'reduced';
      const last = fresh ? null : await Location.getLastKnownPositionAsync({ maxAge: maxAgeMs });
      const pos = last ?? (await withTimeout(Location.getCurrentPositionAsync({ accuracy: high ? Location.Accuracy.High : Location.Accuracy.Balanced }), timeoutMs));
      return pos ? fixOf(pos, approximate) : null;
    } catch {
      return null;
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------
/**
 * Photos through the system camera / photo picker (D-6: no broad storage permission). On a simulator there is no
 * camera: the registry uses the mock camera there (bundled test photo).
 */
export const expoCamera: CameraAdapter = {
  async capture(opts: CaptureOptions): Promise<MediaAsset | null> {
    const cap = opts.source === 'camera' ? 'camera' : 'photos';
    if (opts.source === 'camera') {
      let st = normalizePermission((await ImagePicker.getCameraPermissionsAsync()) as RawPermission);
      if (!isUsable(st.state) && st.canAskAgain) st = normalizePermission((await ImagePicker.requestCameraPermissionsAsync()) as RawPermission);
      if (!isUsable(st.state)) throw new DevicePermissionError(cap, st.state);
    }
    const options: ImagePicker.ImagePickerOptions = {
      mediaTypes: ['images'], quality: 1, exif: false, allowsEditing: false,
      ...(opts.facing === 'front' ? { cameraType: ImagePicker.CameraType.front } : {}),
    };
    const res = opts.source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
    if (res.canceled || !res.assets?.[0]) return null;
    const a = res.assets[0];
    return { uri: a.uri, mime: a.mimeType ?? 'image/jpeg', width: a.width, height: a.height, sizeBytes: a.fileSize ?? null, name: a.fileName ?? null };
  },
};

export const expoImages: ImageProcessor = {
  async process(asset: MediaAsset, { maxEdge, quality }: ProcessOptions): Promise<MediaAsset> {
    const ctx = ImageManipulator.manipulate(asset.uri);
    const w = asset.width ?? 0;
    const h = asset.height ?? 0;
    if (w > maxEdge || h > maxEdge || !w || !h) ctx.resize(w >= h ? { width: Math.min(maxEdge, w || maxEdge) } : { height: Math.min(maxEdge, h) });
    const ref = await ctx.renderAsync();
    // Re-encoding drops EXIF (location / device data never leave in the file, D-5).
    const out = await ref.saveAsync({ compress: quality, format: SaveFormat.JPEG });
    return { uri: out.uri, mime: 'image/jpeg', width: out.width, height: out.height, sizeBytes: null, name: asset.name ?? null };
  },
};

export const expoDocuments: DocumentAdapter = {
  async pick(types) {
    const res = await DocumentPicker.getDocumentAsync({ type: types?.length ? [...types] : '*/*', copyToCacheDirectory: true, multiple: false });
    if (res.canceled || !res.assets?.[0]) return null;
    const a = res.assets[0];
    return { uri: a.uri, mime: a.mimeType ?? 'application/octet-stream', name: a.name, sizeBytes: a.size ?? null };
  },
};

export const expoSignature: SignatureAdapter = {
  async capture(target: unknown): Promise<MediaAsset> {
    // Round 7 S1: React Native makes tmp/ReactNative only once per app start; if anything removed it, the snapshot
    // would fail until a restart. Made again here (a no-op when it is there, and on Android).
    try {
      nativeFs.ensureDirectory?.('tmp', RN_TMP_DIR);
    } catch {
      // the capture reports its own error
    }
    const uri = await captureRef(target as Parameters<typeof captureRef>[0], { format: 'png', quality: 1, result: 'tmpfile' });
    return { uri, mime: 'image/png', sizeBytes: null };
  },
};

// ---------------------------------------------------------------------------------------------------------------
export function createExpoPush(opts: { expoProjectId: string | null; useExpoToken: boolean }): PushAdapter {
  // Foreground: no system banner — the app shows its own toast and refreshes the inbox (§2.4).
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: false, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: true }),
  });
  // Simulator H5: the fields may sit in content.data, under `body`, or (iOS remote) in the trigger's APNs payload.
  const dataOf = (r: Notifications.NotificationResponse): PushOpen => ({ data: pushDataOf(r.notification.request as never), actionId: r.actionIdentifier });
  return {
    async getToken(): Promise<PushToken | null> {
      const perm = await Notifications.getPermissionsAsync();
      if (perm.status !== 'granted') return null;
      try {
        if (opts.useExpoToken) {
          if (!opts.expoProjectId) return null;
          const t = await Notifications.getExpoPushTokenAsync({ projectId: opts.expoProjectId });
          return { provider: 'EXPO', token: t.data };
        }
        const t = await Notifications.getDevicePushTokenAsync();
        return { provider: Platform.OS === 'ios' ? 'APNS' : 'FCM', token: String(t.data) };
      } catch {
        return null; // simulator without APNs / no google-services file (owner) — the server keeps the old token
      }
    },
    async ensureChannels(names) {
      if (Platform.OS !== 'android') return;
      await Notifications.setNotificationChannelAsync('urgent', { name: names.urgent, importance: AndroidImportance.HIGH });
      await Notifications.setNotificationChannelAsync('default', { name: names.default, importance: AndroidImportance.DEFAULT });
    },
    onReceive(cb) {
      const sub = Notifications.addNotificationReceivedListener((n) => cb(pushDataOf(n.request as never)));
      return () => sub.remove();
    },
    onOpen(cb) {
      const sub = Notifications.addNotificationResponseReceivedListener((r) => cb(dataOf(r)));
      return () => sub.remove();
    },
    async initialOpen() {
      const r = await Notifications.getLastNotificationResponseAsync();
      if (!r) return null;
      await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
      return dataOf(r);
    },
    async setBadge(count) {
      await Notifications.setBadgeCountAsync(Math.max(0, count)).catch(() => false);
    },
    async notifyLocal(title, body, data, id) {
      await Notifications.scheduleNotificationAsync({ ...(id ? { identifier: id } : {}), content: { title, body, ...(data ? { data } : {}) }, trigger: null });
    },
    async dismissLocal(id) {
      await Notifications.dismissNotificationAsync(id);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
export const expoDevice: DeviceInfoAdapter = {
  facts() {
    return { model: Device.modelName ?? null, osName: Device.osName ?? null, osVersion: Device.osVersion ?? null, isDevice: Device.isDevice };
  },
  async batteryPct() {
    const lvl = await Battery.getBatteryLevelAsync().catch(() => -1);
    return lvl >= 0 ? Math.round(lvl * 100) : null;
  },
  async powerSave() {
    return Battery.isLowPowerModeEnabledAsync().catch(() => false);
  },
};
