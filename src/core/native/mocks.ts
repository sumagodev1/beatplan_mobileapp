/**
 * PHASE10 §2.1 — mock adapters. Used by Jest, by mock mode with Developer tools › "Simulated device" on, and whenever a
 * native module is missing from the installed build (older dev client — the app never crashes). Every mock is
 * scriptable so tests and the Developer tools can put it in any state (permission states incl. limited / approximate /
 * revoked, camera cancel, push open, background samples).
 */
import type {
  BackgroundConfig, BackgroundLocationAdapter, BackgroundSample, BackgroundStatus, CameraAdapter, CaptureOptions, DeviceCapability,
  DeviceFacts, DeviceInfoAdapter, DocumentAdapter, FileStoreAdapter, GeoFix, ImageProcessor, LocationAdapter, MediaAsset, NativeAdapters,
  PermissionAdapter, PermissionStatus, ProcessOptions, PushAdapter, PushData, PushOpen, PushToken, SignatureAdapter,
} from './types';
import { DevicePermissionError } from './types';
import { isUsable } from './permissionState';

type Listener<T> = (v: T) => void;
function emitter<T>() {
  const set = new Set<Listener<T>>();
  return {
    on(cb: Listener<T>) {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit(v: T) {
      for (const cb of [...set]) cb(v);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
export class MockPermissions implements PermissionAdapter {
  private states: Record<DeviceCapability, PermissionStatus> = {
    location: { state: 'granted', canAskAgain: true, scope: 'whenInUse', precise: true },
    backgroundLocation: { state: 'undetermined', canAskAgain: true },
    camera: { state: 'granted', canAskAgain: true },
    photos: { state: 'granted', canAskAgain: true },
    notifications: { state: 'undetermined', canAskAgain: true },
    batteryOptimization: { state: 'granted', canAskAgain: true },
  };
  /** What the "OS prompt" answers (default: allow). */
  answer: Partial<Record<DeviceCapability, PermissionStatus>> = {};
  readonly requests: DeviceCapability[] = [];
  readonly settingsOpened: (DeviceCapability | undefined)[] = [];

  set(cap: DeviceCapability, status: PermissionStatus) {
    this.states[cap] = status;
  }
  async status(cap: DeviceCapability): Promise<PermissionStatus> {
    return { ...this.states[cap] };
  }
  async request(cap: DeviceCapability): Promise<PermissionStatus> {
    this.requests.push(cap);
    const cur = this.states[cap];
    if (cur.state === 'blocked') return { ...cur };
    const next = this.answer[cap] ?? (cap === 'location' ? { state: 'granted', canAskAgain: true, scope: 'whenInUse', precise: true } : { state: 'granted', canAskAgain: true });
    this.states[cap] = next;
    if (cap === 'backgroundLocation' && isUsable(next.state)) this.states.location = { ...this.states.location, scope: 'always' };
    return { ...next };
  }
  async openSettings(cap?: DeviceCapability) {
    this.settingsOpened.push(cap);
  }
}

// ---------------------------------------------------------------------------------------------------------------
/** Default mock position: Nashik (the DEMO tenant's area). */
export const MOCK_FIX: GeoFix = { lat: 19.9975, lng: 73.7898, accuracyM: 12, isMock: false, capturedAt: '2026-12-22T04:30:00.000Z' };

export class MockLocation implements LocationAdapter {
  /** Scripted fixes (taken in order; the last one repeats). null = no fix in time. */
  fixes: (GeoFix | null)[] = [MOCK_FIX];
  constructor(private readonly perms: MockPermissions, private readonly now: () => Date = () => new Date()) {}
  async current(opts: { ask: boolean }): Promise<GeoFix | null> {
    let st = await this.perms.status('location');
    if (!isUsable(st.state) && opts.ask && st.canAskAgain) st = await this.perms.request('location');
    if (!isUsable(st.state)) return null;
    const next = this.fixes.length > 1 ? this.fixes.shift()! : this.fixes[0] ?? null;
    if (!next) return null;
    return { ...next, capturedAt: this.now().toISOString(), ...(st.state === 'reduced' ? { approximate: true, accuracyM: Math.max(next.accuracyM ?? 0, 1500) } : {}) };
  }
}

// ---------------------------------------------------------------------------------------------------------------
/** Emits a synthetic track (a small walk around the mock point) every `intervalSec` while started. */
export class MockBackgroundLocation implements BackgroundLocationAdapter {
  readonly provider = 'mock' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private samples = emitter<BackgroundSample[]>();
  private errors = emitter<string>();
  private step = 0;
  config: BackgroundConfig | null = null;
  /** `flagged`: samples say `isMock` (they go to a live development server, P10-MS22). */
  constructor(private readonly perms: MockPermissions, private readonly autoTimer = false, private readonly flagged = false) {}

  async start(config: BackgroundConfig) {
    const st = await this.perms.status('location');
    if (!isUsable(st.state)) throw new DevicePermissionError('location', st.state);
    this.config = config;
    if (this.autoTimer && !this.timer) this.timer = setInterval(() => void this.emitSamples(1), Math.max(5, config.intervalSec) * 1000);
  }
  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.config = null;
  }
  async status(): Promise<BackgroundStatus> {
    return { running: !!this.config, provider: 'mock' };
  }
  onSamples(cb: (s: BackgroundSample[]) => void) {
    return this.samples.on(cb);
  }
  onError(cb: (code: string) => void) {
    return this.errors.on(cb);
  }
  /** Developer tools / tests: emit `n` synthetic samples now (only while running). */
  async emitSamples(n: number, at: Date = new Date()): Promise<BackgroundSample[]> {
    if (!this.config) return [];
    const out: BackgroundSample[] = [];
    for (let i = 0; i < n; i++) {
      this.step += 1;
      out.push({
        t: new Date(at.getTime() + i * 1000).toISOString(), lat: MOCK_FIX.lat + this.step * 0.0002, lng: MOCK_FIX.lng + this.step * 0.0001,
        acc: 15, speed: 1.2, heading: 45, isMock: this.flagged, battery: 80, provider: 'mock',
      });
    }
    this.samples.emit(out);
    return out;
  }
  /** Tests: the background task failed (e.g. location revoked while working). */
  fail(code: string) {
    this.errors.emit(code);
  }
}

// ---------------------------------------------------------------------------------------------------------------
/** Resolves the bundled test files to a local URI (expo-asset in the app; a fixed string in Jest). */
export type MockFileResolver = (kind: 'photo' | 'signature' | 'document') => Promise<string>;
export const fixedMockFiles: MockFileResolver = async (kind) =>
  kind === 'photo' ? 'file:///mock/mock-photo.jpg' : kind === 'signature' ? 'file:///mock/mock-signature.png' : 'file:///mock/mock-document.pdf';

export class MockCamera implements CameraAdapter {
  /** Next answer: 'photo' (default), 'cancel'. */
  next: 'photo' | 'cancel' = 'photo';
  readonly calls: CaptureOptions[] = [];
  /** Developer tools: the next capture is cancelled by the person. */
  cancelNext() {
    this.next = 'cancel';
  }
  constructor(private readonly perms: Pick<PermissionAdapter, 'status' | 'request'>, private readonly files: MockFileResolver = fixedMockFiles) {}
  async capture(opts: CaptureOptions): Promise<MediaAsset | null> {
    this.calls.push(opts);
    const cap = opts.source === 'camera' ? 'camera' : 'photos';
    let st = await this.perms.status(cap);
    if (!isUsable(st.state) && st.canAskAgain && st.state !== 'blocked') st = await this.perms.request(cap);
    if (!isUsable(st.state)) throw new DevicePermissionError(cap, st.state);
    if (this.next === 'cancel') {
      this.next = 'photo';
      return null;
    }
    return { uri: await this.files('photo'), mime: 'image/jpeg', width: 320, height: 320, sizeBytes: 9456 };
  }
}

export class MockImageProcessor implements ImageProcessor {
  async process(asset: MediaAsset, opts: ProcessOptions): Promise<MediaAsset> {
    const w = asset.width ?? opts.maxEdge;
    const h = asset.height ?? opts.maxEdge;
    const scale = Math.min(1, opts.maxEdge / Math.max(w, h));
    const width = Math.round(w * scale);
    const height = Math.round(h * scale);
    // Size accounting only: a JPEG at quality q is roughly w·h·q/4 bytes (never larger than the source).
    const estimate = Math.round((width * height * opts.quality) / 4);
    const sizeBytes = asset.sizeBytes ? Math.min(asset.sizeBytes, estimate) : estimate;
    // A new file, as the real manipulator writes (the original is then discarded by the capture pipeline).
    return { ...asset, uri: `${asset.uri.replace(/\.[a-z0-9]+$/i, '')}-processed.jpg`, mime: 'image/jpeg', width, height, sizeBytes };
  }
}

export class MockDocuments implements DocumentAdapter {
  next: MediaAsset | null = { uri: 'file:///mock/mock-document.pdf', mime: 'application/pdf', name: 'receipt.pdf', sizeBytes: 48_000 };
  async pick(): Promise<MediaAsset | null> {
    return this.next ? { ...this.next } : null;
  }
}

export class MockSignature implements SignatureAdapter {
  constructor(private readonly files: MockFileResolver = fixedMockFiles) {}
  async capture(): Promise<MediaAsset> {
    return { uri: await this.files('signature'), mime: 'image/png', width: 200, height: 200, sizeBytes: 2802 };
  }
}

/** In-memory evidence store: deterministic uri / hash, size from the asset (Jest + simulated device). */
export class MockFileStore implements FileStoreAdapter {
  readonly stored = new Map<string, MediaAsset>();
  readonly discarded: string[] = [];
  failNext = false;
  discardTemp(uri: string) {
    this.discarded.push(uri);
  }
  async persist(asset: MediaAsset, id: string, ext: string) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('STORAGE_FULL');
    }
    const uri = `file:///mock/documents/evidence/${id}.${ext}`;
    this.stored.set(uri, asset);
    return { uri, sizeBytes: asset.sizeBytes ?? 1024 };
  }
  async sha256(uri: string) {
    // FNV-1a over the uri, repeated to 64 hex chars: stable per file, never a real digest.
    let h = 0x811c9dc5;
    for (let i = 0; i < uri.length; i += 1) h = Math.imul(h ^ uri.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(16).padStart(8, '0').repeat(8);
  }
}

// ---------------------------------------------------------------------------------------------------------------
export class MockPush implements PushAdapter {
  private received = emitter<PushData>();
  private opened = emitter<PushOpen>();
  private pendingInitial: PushOpen | null = null;
  badge = 0;
  readonly local: { title: string; body: string; data?: PushData }[] = [];
  /** Of the notices with an id: what can still be seen (`local` is everything ever said). */
  readonly shown = new Map<string, string>();
  channels: { urgent: string; default: string } | null = null;
  constructor(private readonly perms: Pick<PermissionAdapter, 'status'>, private readonly tokenOf: () => Promise<string> = async () => 'mock-push-token') {}

  async getToken(): Promise<PushToken | null> {
    const st = await this.perms.status('notifications');
    if (!isUsable(st.state)) return null;
    return { provider: 'MOCK', token: await this.tokenOf() };
  }
  async ensureChannels(names: { urgent: string; default: string }) {
    this.channels = names;
  }
  onReceive(cb: (d: PushData) => void) {
    return this.received.on(cb);
  }
  onOpen(cb: (o: PushOpen) => void) {
    return this.opened.on(cb);
  }
  async initialOpen() {
    const o = this.pendingInitial;
    this.pendingInitial = null;
    return o;
  }
  async setBadge(count: number) {
    this.badge = Math.max(0, count);
  }
  async notifyLocal(title: string, body: string, data?: PushData, id?: string) {
    this.local.push({ title, body, ...(data ? { data } : {}) });
    if (id) this.shown.set(id, body);
  }
  async dismissLocal(id: string) {
    this.shown.delete(id);
  }
  /** Developer tools / tests: simulate a push arriving / being opened / having cold-started the app. */
  simulateReceive(data: PushData) {
    this.received.emit(data);
  }
  simulateOpen(data: PushData) {
    this.opened.emit({ data });
  }
  simulateColdStart(data: PushData) {
    this.pendingInitial = { data };
  }
}

export class MockDevice implements DeviceInfoAdapter {
  battery: number | null = 80;
  lowPower = false;
  facts(): DeviceFacts {
    return { model: 'Simulated phone', osName: 'mock', osVersion: '1', isDevice: false };
  }
  async batteryPct() {
    return this.battery;
  }
  async powerSave() {
    return this.lowPower;
  }
}

export type MockAdapters = NativeAdapters & {
  kind: 'mock';
  permissions: MockPermissions;
  location: MockLocation;
  background: MockBackgroundLocation;
  camera: MockCamera;
  images: MockImageProcessor;
  documents: MockDocuments;
  signature: MockSignature;
  files: MockFileStore;
  push: MockPush;
  device: MockDevice;
};

export function createMockAdapters(opts: { files?: MockFileResolver; autoTimer?: boolean } = {}): MockAdapters {
  const permissions = new MockPermissions();
  return {
    kind: 'mock',
    permissions,
    location: new MockLocation(permissions),
    background: new MockBackgroundLocation(permissions, opts.autoTimer ?? false),
    camera: new MockCamera(permissions, opts.files),
    images: new MockImageProcessor(),
    documents: new MockDocuments(),
    signature: new MockSignature(opts.files),
    files: new MockFileStore(),
    push: new MockPush(permissions),
    device: new MockDevice(),
  };
}
