/**
 * PHASE10 §2.1 — every native capability behind a TypeScript interface with a mock. Screens and core code talk to
 * these interfaces only (through `registry.ts`); no screen imports an `expo-*` native module directly. Jest, mock mode
 * and the simulator work without licences, store accounts or real hardware.
 */

// ---------------------------------------------------------------------------------------------------------------
// Permissions (§2.7)
// ---------------------------------------------------------------------------------------------------------------

/** Capabilities the Permission centre lists (one row each). */
export const CAPABILITY_KEYS = ['location', 'backgroundLocation', 'camera', 'photos', 'notifications', 'batteryOptimization'] as const;
export type DeviceCapability = (typeof CAPABILITY_KEYS)[number];

/**
 * Normalised OS permission state.
 * - `undetermined`: never asked (rationale → OS prompt).
 * - `denied`: refused but the OS lets us ask again.
 * - `blocked`: refused for good (only the settings app can change it).
 * - `limited`: iOS selected photos only (continue + "select more").
 * - `reduced`: location granted but approximate (continue with a flag + open settings).
 * - `granted`: allowed.
 * - `unavailable`: the device has no such capability (no camera, not Android for battery …).
 * `revoked` is not an OS state: the permission centre derives it (was granted, now not — §2.7).
 */
export type PermissionState = 'granted' | 'undetermined' | 'denied' | 'blocked' | 'limited' | 'reduced' | 'unavailable';

export type PermissionStatus = {
  state: PermissionState;
  canAskAgain: boolean;
  /** Location only: while using the app / always / none. */
  scope?: 'whenInUse' | 'always' | 'none';
  /** iOS / Android 12+: precise (true) or approximate (false) location. */
  precise?: boolean;
  /** `unavailable` because only made-up data could come from it and the API is live (registry.ts, P10-MS22). */
  simulationRefused?: true;
};

export interface PermissionAdapter {
  status(cap: DeviceCapability): Promise<PermissionStatus>;
  /** Shows the OS prompt (only call after the rationale). For battery optimisation: opens the system list. */
  request(cap: DeviceCapability): Promise<PermissionStatus>;
  /** Opens this app's page in the system settings (or the battery-optimisation list on Android). */
  openSettings(cap?: DeviceCapability): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------
// Location (§2.2)
// ---------------------------------------------------------------------------------------------------------------

/** A position with its evidence (PHASE9 §3.3): accuracy, mock-provider flag, approximate (iOS reduced accuracy). */
export type GeoFix = {
  lat: number;
  lng: number;
  accuracyM: number | null;
  isMock?: boolean;
  /** true when the OS gave only an approximate position (the server flags LOW_ACCURACY by policy). */
  approximate?: boolean;
  capturedAt: string;
  speed?: number | null;
  heading?: number | null;
};

export interface LocationAdapter {
  /** A position: the last known one (≤ maxAgeMs) when `fresh` is false, else a new fix. null = no permission / no fix in time. */
  current(opts: { ask: boolean; fresh?: boolean; timeoutMs?: number; maxAgeMs?: number; high?: boolean }): Promise<GeoFix | null>;
}

/** §2.2 Background tracking configuration (from `GET /mobile/tracking/config` + policy). */
export type BackgroundConfig = {
  mode: 'PERIODIC' | 'LIVE' | 'GEOFENCE';
  /** Seconds between samples (PERIODIC: periodicMinutes·60, LIVE: liveSeconds). */
  intervalSec: number;
  distanceFilterM: number;
  /**
   * P11-C58: what the OS is asked for. HIGH (about 10 m, GPS) when the policy's accuracy limit is below what BALANCED
   * aims at (about 100 m, mostly network / Wi-Fi), else BALANCED; LIVE is always HIGH (core/tracking/tracker.ts).
   */
  accuracy: 'HIGH' | 'BALANCED';
  notificationTitle: string;
  notificationBody: string;
};

export type BackgroundSample = {
  t: string;
  lat: number;
  lng: number;
  acc: number | null;
  speed: number | null;
  heading: number | null;
  isMock: boolean;
  battery: number | null;
  provider: 'expo' | 'licensed' | 'mock';
};

/** `unknown`: the system did not answer (then `running` is false and says nothing). */
export type BackgroundStatus = { running: boolean; unknown?: true; provider: BackgroundSample['provider']; lastError?: string | null };

export type RecordingNotices = { title: string; body: string; waitMs: number; off: { title: string; body: string }; permission: string; /** What the notice of the running recording says meanwhile. */ service: { title: string; body: string } };
export interface BackgroundLocationAdapter {
  readonly provider: BackgroundSample['provider'];
  /** Never runs in this build, and why (shown as the tracker's reason); absent = it can run. */
  readonly unavailable?: 'SIMULATION_REFUSED';
  start(config: BackgroundConfig): Promise<void>;
  stop(): Promise<void>;
  status(): Promise<BackgroundStatus>;
  /** Samples delivered by the OS task (or the mock timer). Returns an unsubscribe function. */
  onSamples(cb: (samples: BackgroundSample[]) => void | Promise<void>): () => void;
  /** Errors reported by the background task (e.g. permission revoked while working). */
  onError(cb: (code: string) => void): () => void;
  /**
   * Phase 11, Android: until when recording may come back by itself after a restart of the phone or an app update
   * (null: not at all). Absent: the platform has no such thing.
   */
  setRestartUntil?(until: number | null): Promise<void>;
  /** Phase 11, Android: does the system's recording service run (waits up to `waitMs` for it)? */
  serviceRunning?(waitMs: number): Promise<boolean>;
  /**
   * P11-M105 / P11-C87, Android: what the notice says when no positions come after a restart (and how long to wait for one),
   * when location is switched off, and when the app may not use it all the time. Only the running app calls it.
   */
  setHandledNotice?(notice: RecordingNotices): Promise<void>;
  /** P11-M105, Android: a delivery of the system was handled. */
  noteHandled?(): Promise<void>;
  /** P11-M121, Android: is the notice of that check shown? Then the app does not write a second one. */
  handledNoticeShown?(): Promise<boolean>;
  /**
   * P11-M124, Android: checked in before the hours. Shortly after `at` the phone itself says "open the app" if the app has
   * not begun to record by then (Android had ended or frozen it), and takes that back at `until`. Null: nothing to wait for.
   */
  setHoursBegin?(b: { at: number; until: number | null; title: string; body: string } | null): Promise<void>;
  /** P11-M132, Android: this notice of the app is shown again after a restart of the phone, until null takes it back. */
  setKeptNotice?(notice: { title: string; body: string } | null): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------
// Camera, images, documents, signature (§2.3)
// ---------------------------------------------------------------------------------------------------------------

/** A picked / captured file in app-reachable storage, before it becomes evidence. */
export type MediaAsset = { uri: string; mime: string; width?: number; height?: number; sizeBytes?: number | null; name?: string | null };

export type CaptureSource = 'camera' | 'library';
export type CaptureOptions = { source: CaptureSource; facing?: 'front' | 'back' };

/** Raised when the OS permission is missing; the UI shows the device-permission-denied state. */
export class DevicePermissionError extends Error {
  constructor(public readonly capability: DeviceCapability, public readonly state: PermissionState) {
    super(`${capability}: ${state}`);
    this.name = 'DevicePermissionError';
  }
}

export interface CameraAdapter {
  /** null = the person cancelled. Throws DevicePermissionError when the permission is missing. */
  capture(opts: CaptureOptions): Promise<MediaAsset | null>;
}

export type ProcessOptions = { maxEdge: number; quality: number };
export interface ImageProcessor {
  /** Resize so the long edge ≤ maxEdge, re-encode as JPEG (drops EXIF, D-5). */
  process(asset: MediaAsset, opts: ProcessOptions): Promise<MediaAsset>;
}

export interface DocumentAdapter {
  /** null = cancelled. `types`: mime filters (e.g. ['application/pdf', 'image/*']). */
  pick(types?: readonly string[]): Promise<MediaAsset | null>;
}

/** Strokes → PNG. `target` is the view ref of the drawing pad (real) — the mock ignores it. */
export interface SignatureAdapter {
  capture(target: unknown): Promise<MediaAsset>;
}

/**
 * PHASE10 N.9: the app's own copy of a captured file. `persist` copies the (processed) capture into
 * `<documents>/evidence/<id>.<ext>` — the picker / camera cache may be cleared by the OS before the upload runs — and
 * returns its size; `sha256` hashes the stored bytes (hex, lower case) for presign / complete.
 */
export interface FileStoreAdapter {
  persist(asset: MediaAsset, id: string, ext: string): Promise<{ uri: string; sizeBytes: number }>;
  sha256(uri: string): Promise<string>;
  /** Review M8: drop a temporary copy in the app's cache (a picker original); never touches files outside it. */
  discardTemp?(uri: string): void;
}

// ---------------------------------------------------------------------------------------------------------------
// Push (§2.4, §5)
// ---------------------------------------------------------------------------------------------------------------

export type PushProviderName = 'FCM' | 'APNS' | 'EXPO' | 'MOCK';
export type PushToken = { provider: PushProviderName; token: string };
/** The data block of a push (§5): ids only. */
export type PushData = Record<string, unknown>;
export type PushOpen = { data: PushData; actionId?: string | null };

export interface PushAdapter {
  /** null when the permission is missing or no token can be had (e.g. simulator without APNs). */
  getToken(): Promise<PushToken | null>;
  /** Android channels (`urgent`, `default`) with localised names. */
  ensureChannels(names: { urgent: string; default: string }): Promise<void>;
  /** A notification arrived while the app is in front (shown in-app, not as a system banner). */
  onReceive(cb: (data: PushData) => void): () => void;
  /** The person opened a notification (background / foreground). */
  onOpen(cb: (open: PushOpen) => void): () => void;
  /** The notification that cold-started the app, if any (taken once). */
  initialOpen(): Promise<PushOpen | null>;
  setBadge(count: number): Promise<void>;
  /** A local notification (e.g. "Location is off — tracking paused"). */
  notifyLocal(title: string, body: string, data?: PushData, /** Replaces the one shown under it; `dismissLocal` takes it away, also after a restart. */ id?: string): Promise<void>;
  dismissLocal(id: string): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------
// Device info (§2.1)
// ---------------------------------------------------------------------------------------------------------------

export type DeviceFacts = { model: string | null; osName: string | null; osVersion: string | null; isDevice: boolean };
export interface DeviceInfoAdapter {
  facts(): DeviceFacts;
  /** 0–100, null when unknown. */
  batteryPct(): Promise<number | null>;
  powerSave(): Promise<boolean>;
}

/** The whole set the registry hands out. */
export type NativeAdapters = {
  kind: 'real' | 'mock';
  permissions: PermissionAdapter;
  location: LocationAdapter;
  background: BackgroundLocationAdapter;
  camera: CameraAdapter;
  images: ImageProcessor;
  documents: DocumentAdapter;
  signature: SignatureAdapter;
  files: FileStoreAdapter;
  push: PushAdapter;
  device: DeviceInfoAdapter;
};
