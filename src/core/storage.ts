import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/** Non-sensitive key/value (language, cached version policy, dev settings). */
export const kv = {
  getItem: (k: string) => AsyncStorage.getItem(k),
  setItem: (k: string, v: string) => AsyncStorage.setItem(k, v),
  removeItem: (k: string) => AsyncStorage.removeItem(k),
  async getJSON<T>(k: string): Promise<T | null> {
    const raw = await AsyncStorage.getItem(k);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  },
  setJSON: (k: string, v: unknown) => AsyncStorage.setItem(k, JSON.stringify(v)),
};

/**
 * Second copy of the database key: its own key store entry under its own keychainService — on Android its own
 * Keystore key (alias) and entry, on iPhone its own keychain item; the same protection as the first
 * (AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, never in a backup). Never rename: an installed app could no longer reach it.
 */
export const DB_KEY_COPY_SERVICE = 'beatplan.dbKeyCopy';
/** Entries kept under their own keychainService (every other entry uses the default one). */
/** Review of 5f6e767 (copy 1): the entry the key store is tested with before the copy is read (its own service). */
export const KEY_STORE_PROBE_SERVICE = 'beatplan.keyStoreProbe';
const SERVICE_OF: Readonly<Record<string, string>> = { db_encryption_key_copy: DB_KEY_COPY_SERVICE, key_store_probe: KEY_STORE_PROBE_SERVICE };
const serviceOf = (k: string) => (SERVICE_OF[k] ? { keychainService: SERVICE_OF[k] } : {});

/** Sensitive values (tokens, DB key) in Keychain / Keystore. Never logged. */
export const secure = {
  async get(k: string) {
    if (Platform.OS === 'web') return AsyncStorage.getItem(`secure:${k}`);
    return SERVICE_OF[k] ? SecureStore.getItemAsync(k, serviceOf(k)) : SecureStore.getItemAsync(k);
  },
  async set(k: string, v: string) {
    if (Platform.OS === 'web') return AsyncStorage.setItem(`secure:${k}`, v);
    return SecureStore.setItemAsync(k, v, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, ...serviceOf(k) });
  },
  async remove(k: string) {
    if (Platform.OS === 'web') return AsyncStorage.removeItem(`secure:${k}`);
    return SERVICE_OF[k] ? SecureStore.deleteItemAsync(k, serviceOf(k)) : SecureStore.deleteItemAsync(k);
  },
};

export const KEYS = {
  language: 'pref.language',
  orgCode: 'auth.orgCode',
  deviceId: 'device.id',
  /** Secure storage: sessions ended here the server has not confirmed (security/endedSessions). In no wipe list on purpose. */
  endedSessions: 'auth.endedSessions',
  versionPolicy: 'version.policy.cache',
  dismissedRecommendedBuild: 'version.recommended.dismissed',
  lastSyncAt: 'sync.lastAt',
  /** Review of 7eb7d14 (2): the last wipe of local files left some behind — tried again while nobody is signed in. */
  wipeUnfinished: 'files.wipeUnfinished',
  /** Phase 11: kept copies of answers that the last end of a session could not remove yet — tried again before a sign-in. */
  readsToForget: 'reads.toForget',
  /** Phase 11: the years the server takes for a date, as its last refusal named them (forms/yearRange). */
  yearRange: 'policy.yearRange',
  bootstrap: 'auth.bootstrap',
  devOffline: 'dev.simulateOffline',
  loginMethods: 'auth.loginMethods',
  passwordPolicy: 'auth.passwordPolicy',
  discoverBranding: 'auth.discoverBranding',
  country: 'auth.country',
  me: 'auth.me',
  lastUserId: 'auth.lastUserId',
  /** Review of 5f6e767 (7): app starts in a row whose stored session could not be read. */
  storageUnavailableStarts: 'storage.unavailableStarts',
  needsProfileConfirm: 'auth.needsProfileConfirm',
  pendingProfileConfirm: 'auth.pendingProfileConfirm',
  /** Round 5 (7): a queued confirmation was removed offline — /auth/me decides at the next refresh. */
  profileRecheck: 'auth.profileRecheck',
  configVersion: 'device.configVersion',
  tenantConfigVersion: 'tenant.configVersion',
  /** PHASE4: authorization version the stored bootstrap belongs to (heartbeat authzVersion change → refresh). */
  authzVersion: 'auth.authzVersion',
  /** PHASE7 §11.7.8: when the stored bootstrap was fetched (ms) — refreshed at least daily. */
  bootstrapFetchedAt: 'auth.bootstrapFetchedAt',
  /** Location disclosure accepted offline, waiting to be sent (PHASE4_CONTRACT §7). */
  pendingLocationDisclosure: 'auth.pendingLocationDisclosure',
  biometricEnabled: 'security.biometric.enabled',
  biometricOffered: 'security.biometric.offered',
  authNotice: 'auth.notice',
  /** Phase 11: a sign-out while checked in — the date (YYYY-MM-DD) of that day; said on the sign-in screens. Nobody named. */
  dayLeftOpen: 'auth.dayLeftOpen',
  /** Approval decisions sent without an answer, by request id + version (session vault, review M2). */
  pendingDecisions: 'approvals.pendingDecisions',
  // ---- PHASE9 ----
  /** TrackingConfig of the last fetch (§5.1; session vault). */
  trackingConfig: 'tracking.config',
  /** Tracking consent accepted offline, waiting to be sent ({ disclosureVersion, policyHash, idempotencyKey }). */
  pendingTrackingConsent: 'tracking.pendingConsent',
  /** "Do not send my route to Google" given offline, waiting to be sent (tracking/routeSharing.ts). */
  pendingRouteNo: 'tracking.pendingRouteNo',
  /** The last known answer to that question (session vault: it can be taken back offline). */
  routeSharing: 'tracking.routeSharing',
  /** When "Later" was chosen on the Home card of that question. */
  routeSharingLater: 'tracking.routeSharingLater',
  /** The last consent pair this phone sent (re-acceptance notice: text vs policy changed). */
  lastTrackingConsent: 'tracking.lastConsent',
  /** Push token registration { id, token, userId } (§2, mock provider in Phase 9). */
  pushTokenRegistration: 'notify.pushToken',
  /** Backend 9a47ef3 §11.14: the language the server has for this user { userId, language } (sent / confirmed). */
  languageOnServer: 'prefs.languageOnServer',
  /** Last fetched in-app notifications (session vault: readable offline). */
  notificationsCache: 'notify.cache',
  // ---- PHASE10 ----
  /** §5: a push opened before sign-in / unlock (ids + uid hash only); applied after sign-in for the same person. */
  pushPendingOpen: 'notify.pendingOpen',
  /** §5: notifications opened offline from a push, marked read on the next connection (session). */
  notificationsReadLater: 'notify.readLater',
  /** §2.4: the person answered the Home rationale card for notifications ("Not now" or asked) — not shown again. */
  pushRationaleDone: 'notify.rationaleDone',
  /** Phase 11: before a check-in the notice of the recording was explained once (Android 13+); device-level. */
  trackingNoticeAsked: 'notify.trackingNoticeAsked',
  /** Settings: theme (system | light | dark) — device-level. */
  themePreference: 'device.theme',
  /** Capabilities that were usable on the last check (§2.7 "revoked" = was usable, now not). Device-level, not personal. */
  permissionsLastUsable: 'device.permissions.lastUsable',
  /** Android test 1fd44bb: the build that has tried the files the server had refused again. Device-level, not personal. */
  filesTriedBuild: 'device.filesTriedBuild',
  /** Simulator low: the older build's HTTP response cache (with signed URLs) was removed once on this install. */
  legacyUrlCacheCleared: 'device.legacyUrlCacheCleared',
  /** Rationale shown at least once per capability (§2.7). */
  permissionsRationaleSeen: 'device.permissions.rationaleSeen',
  /** Android report 1 K9: the people this phone already offered background location to (offered once each). */
  backgroundOffered: 'device.permissions.backgroundOffered',
  /** Developer tools (mock mode): "Simulated device" on. */
  devSimulatedDevice: 'dev.simulatedDevice',
  // secure
  accessToken: 'auth_access_token',
  refreshToken: 'auth_refresh_token',
  dbKey: 'db_encryption_key',
  /** The second copy of dbKey (own keychainService, see DB_KEY_COPY_SERVICE). */
  dbKeyCopy: 'db_encryption_key_copy',
  /** Review of 5f6e767 (copy 1): a short-lived test entry (own keychainService), removed right after the test. */
  keyStoreProbe: 'key_store_probe',
} as const;
