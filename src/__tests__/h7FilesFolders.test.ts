/**
 * Simulator round 7 S1 — after a sign-out without closing the app no signature could be saved: the wipe removed
 * `tmp/ReactNative`, which React Native makes only once per app start (RCTTempFilePath), and view-shot writes the
 * snapshot there. Here the REAL nativeFs and the REAL signature adapter run on real files: expo-file-system is replaced
 * by a Node version over an iOS-shaped app container, and captureRef behaves like React Native (fails when the folder
 * is missing). Nothing of the first person may stay behind.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions } from '../core/app';
import { clearLegacyUrlCache, clearPictureCache, nativeFs, wipeEvidenceFiles } from '../core/fieldwork/localFiles';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { stopApp } from '../testing/stopApp';
import { KEYS } from '../core/storage';

type Dirent = { name: string; parentPath: string; isFile(): boolean; isDirectory(): boolean };
type NodeFs = {
  mkdtempSync(p: string): string; mkdirSync(p: string, o: { recursive: boolean }): void; writeFileSync(p: string, b: string): void; existsSync(p: string): boolean;
  rmSync(p: string, o?: { recursive?: boolean; force?: boolean }): void; statSync(p: string): { isDirectory(): boolean; size: number };
  readdirSync(p: string, o: { withFileTypes: true; recursive?: boolean }): Dirent[]; copyFileSync(a: string, b: string): void;
};
/* eslint-disable @typescript-eslint/no-require-imports -- Node built-ins, test only (no @types/node in this app) */
const fs = require('node:fs') as NodeFs;
const os = require('node:os') as { tmpdir(): string };
const path = require('node:path') as { join(...p: string[]): string; dirname(p: string): string };
/* eslint-enable @typescript-eslint/no-require-imports */

/** React Native's own folder for temporary files (RCTTempFilePath), made once per app start. */
const RN_TMP_DIR = 'ReactNative';
/** `locked`: file name → how many more deletes of it fail (in use by the system). */
const mockBox = { root: '', locked: {} as Record<string, number>, unreadable: '' };
jest.mock('expo-file-system', () => {
  const nfs = jest.requireActual('node:fs') as NodeFs;
  const plain = (u: string) => u.replace(/^file:\/\//, '');
  const join = (parts: unknown[]): string => {
    let out = '';
    for (const p of parts) {
      const s = typeof p === 'string' ? p : (p as { uri: string }).uri;
      out = out ? `${out.replace(/\/$/, '')}/${s.replace(/^\//, '')}` : s;
    }
    return out;
  };
  class File {
    uri: string;
    constructor(...parts: unknown[]) { this.uri = join(parts); }
    get exists() { return nfs.existsSync(plain(this.uri)) && !nfs.statSync(plain(this.uri)).isDirectory(); }
    get size() { return nfs.statSync(plain(this.uri)).size; }
    delete() {
      const name = this.uri.split('/').pop()!;
      if ((mockBox.locked[name] ?? 0) > 0) {
        mockBox.locked[name]! -= 1;
        throw new Error('in use');
      }
      nfs.rmSync(plain(this.uri));
    }
    copySync(to: File) { nfs.copyFileSync(plain(this.uri), plain(to.uri)); }
  }
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) { this.uri = `${join(parts).replace(/\/$/, '')}/`; }
    get exists() { return nfs.existsSync(plain(this.uri)) && nfs.statSync(plain(this.uri)).isDirectory(); }
    list() {
      if (mockBox.unreadable && this.uri.endsWith(`/${mockBox.unreadable}/`)) throw new Error('cannot be read');
      return nfs.readdirSync(plain(this.uri), { withFileTypes: true }).map((e) => (e.isDirectory() ? new Directory(this.uri, e.name) : new File(this.uri, e.name)));
    }
    delete() { nfs.rmSync(plain(this.uri), { recursive: true, force: true }); }
    create() { nfs.mkdirSync(plain(this.uri), { recursive: true }); }
  }
  const Paths = {
    get cache() { return new Directory(`file://${mockBox.root}/Library/Caches/`); },
    get document() { return new Directory(`file://${mockBox.root}/Documents/`); },
  };
  return { File, Directory, Paths };
});

// React Native's snapshot: written into tmp/ReactNative, which it made at app start; it does not make it again.
const mockShots: string[] = [];
jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(async () => {
    const nfs = jest.requireActual('node:fs') as NodeFs;
    const dir = `${mockBox.root}/tmp/ReactNative`;
    if (!nfs.existsSync(dir)) throw new Error('Failed to write the snapshot'); // what the phone showed as "File not added"
    const p = `${dir}/sig-${mockShots.length}.png`;
    nfs.writeFileSync(p, 'png');
    mockShots.push(p);
    return `file://${p}`;
  }),
}));
// Only what loading the real adapter module needs (the signature adapter uses none of them).
jest.mock('expo-location', () => ({ Accuracy: {}, ActivityType: {} }));
jest.mock('expo-image-picker', () => ({ CameraType: {} }));
jest.mock('expo-image-manipulator', () => ({ SaveFormat: { JPEG: 'jpeg' }, ImageManipulator: {} }));
jest.mock('expo-document-picker', () => ({}));
jest.mock('expo-notifications', () => ({ AndroidImportance: {} }));
jest.mock('expo-device', () => ({}));
jest.mock('expo-battery', () => ({}));
jest.mock('expo-intent-launcher', () => ({ ActivityAction: {} }));
jest.mock('expo-camera', () => ({ Camera: {} }));
// The sign-out itself (database and secure store as in the auditor's second-person tests).
const mockDb = {
  execAsync: jest.fn(async () => undefined), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()), closeAsync: jest.fn(async () => undefined),
};
jest.mock('../core/db/database', () => ({ getDb: jest.fn(async () => mockDb), wipeDatabase: jest.fn(async () => undefined), destroyDatabase: jest.fn(async () => undefined), lockDatabaseUntilSignIn: jest.fn(), unlockDatabase: jest.fn() }));
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)), deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const real = require('../core/native/expo') as typeof import('../core/native/expo');

let docs = '';
let cache = '';
let tmp = '';
const put = (p: string, body = 'x') => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
};
const filesBelow = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
const isDir = (p: string) => fs.existsSync(p) && fs.statSync(p).isDirectory();

/** A fresh app start: the container exists and React Native has made tmp/ReactNative (once). */
function appStart() {
  mockBox.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-h7-'));
  docs = path.join(mockBox.root, 'Documents');
  cache = path.join(mockBox.root, 'Library', 'Caches');
  tmp = path.join(mockBox.root, 'tmp');
  for (const d of [docs, cache, path.join(tmp, RN_TMP_DIR)]) fs.mkdirSync(d, { recursive: true });
}
/** What the first person leaves in every folder a library writes to. */
function firstPersonFiles() {
  return [
    put(path.join(docs, 'evidence', 'f1.jpg')),
    put(path.join(tmp, RN_TMP_DIR, 'sig-old.png')),
    put(path.join(cache, 'ImagePicker', 'original-with-exif.jpg')),
    put(path.join(cache, 'ImageManipulator', 'resized.jpg')),
    put(path.join(cache, 'DocumentPicker', 'receipt.pdf')),
    put(path.join(cache, 'Camera', 'shot.jpg')),
    put(path.join(cache, 'map-tiles', '15', '23000', '14000.png')),
    put(path.join(cache, 'image_cache', 'v2.ols100.1', '7', 'signed.cnt')),
    put(path.join(cache, 'com.sumago.beatplan', 'fsCachedData', 'old-response')),
    put(path.join(tmp, 'com.sumago.beatplan-Inbox', 'picked.pdf')),
  ];
}

beforeEach(async () => {
  appStart();
  mockShots.length = 0;
  await AsyncStorage.clear();
  mockSecure.clear();
  setNativeAdapters(createMockAdapters());
});
afterEach(() => fs.rmSync(mockBox.root, { recursive: true, force: true }));
afterAll(stopApp);

describe('round 7 S1: a sign-out keeps the folders libraries made, removes every file in them', () => {
  it('sign-out (wipe) → no file of the first person anywhere, every library folder is still there', async () => {
    const left = firstPersonFiles();
    await actions.logout(true);
    for (const f of left) expect([f, fs.existsSync(f)]).toEqual([f, false]);
    expect([...filesBelow(docs), ...filesBelow(cache), ...filesBelow(tmp)]).toEqual([]);
    for (const d of [path.join(tmp, RN_TMP_DIR), path.join(cache, 'ImagePicker'), path.join(cache, 'image_cache', 'v2.ols100.1', '7')]) expect([d, isDir(d)]).toEqual([d, true]);
  });

  it('the next signature after a sign-out without closing the app is saved (real adapter)', async () => {
    firstPersonFiles();
    await actions.logout(true);
    const shot = await real.expoSignature.capture({});
    expect(shot.uri).toBe(`file://${path.join(tmp, RN_TMP_DIR, 'sig-0.png')}`);
    expect(fs.existsSync(mockShots[0]!)).toBe(true);
  });

  it('the signature adapter makes the folder again when something removed it (the second guard)', async () => {
    fs.rmSync(path.join(tmp, RN_TMP_DIR), { recursive: true, force: true });
    await expect(real.expoSignature.capture({})).resolves.toMatchObject({ mime: 'image/png' });
    expect(isDir(path.join(tmp, RN_TMP_DIR))).toBe(true);
  });

  it('a wipe whose emptying fails still leaves tmp/ReactNative (made again at the end)', () => {
    fs.rmSync(path.join(tmp, RN_TMP_DIR), { recursive: true, force: true }); // e.g. removed by an older build
    expect(wipeEvidenceFiles(nativeFs, [])).toBe(0);
    expect(isDir(path.join(tmp, RN_TMP_DIR))).toBe(true);
  });

  it('the picture cache and the old URL cache: files go, folders stay', () => {
    const pic = put(path.join(cache, 'image_cache', 'v2.ols100.1', '7', 'a.cnt'));
    const old = put(path.join(cache, 'com.sumago.beatplan.dev', 'fsCachedData', 'r'));
    clearPictureCache(nativeFs);
    expect(clearLegacyUrlCache(nativeFs, 'com.sumago.beatplan.dev')).toBe(0);
    expect([fs.existsSync(pic), fs.existsSync(old)]).toEqual([false, false]);
    expect([isDir(path.join(cache, 'image_cache', 'v2.ols100.1', '7')), isDir(path.join(cache, 'com.sumago.beatplan.dev', 'fsCachedData'))]).toEqual([true, true]);
  });
});

describe('Phase 11 (final phone review 1, 2): a wipe counts and retries a file it cannot delete; map tile folders go', () => {
  beforeEach(() => {
    mockBox.locked = {};
    mockBox.unreadable = '';
  });
  it('review of 7eb7d14 (2): one folder that cannot be read never stops the rest; it is counted', () => {
    const later = firstPersonFiles().filter((f) => !f.includes(`${path.join(cache, 'aaa-system')}`));
    put(path.join(cache, 'aaa-system', 'kept.db'));
    mockBox.unreadable = 'aaa-system';
    expect(wipeEvidenceFiles(nativeFs, [])).toBe(1);
    expect(later.filter((f) => fs.existsSync(f))).toEqual([]);
  });
  it('review of 7eb7d14 (2): a sign-out wipe that left something is tried again at the next app start without a session', async () => {
    const stuck = put(path.join(cache, 'aaa-system', 'kept.db'));
    mockBox.unreadable = 'aaa-system';
    await actions.logout(true);
    expect(fs.existsSync(stuck)).toBe(true);
    expect(await AsyncStorage.getItem(KEYS.wipeUnfinished)).toBe('1');
    mockBox.unreadable = '';
    await actions.start();
    expect(fs.existsSync(stuck)).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.wipeUnfinished)).toBeNull();
  });
  it('a file in use a moment is deleted by the second try; one always in use is counted', () => {
    const once = put(path.join(cache, 'ImagePicker', 'busy-once.jpg'));
    const always = put(path.join(tmp, 'busy-always.tmp'));
    mockBox.locked = { 'busy-once.jpg': 1, 'busy-always.tmp': 99 };
    expect(wipeEvidenceFiles(nativeFs, [])).toBe(1);
    expect(fs.existsSync(once)).toBe(false);
    expect(fs.existsSync(always)).toBe(true);
    mockBox.locked = {};
    expect(wipeEvidenceFiles(nativeFs, [])).toBe(0);
    expect(fs.existsSync(always)).toBe(false);
  });
  it('the map tile folders (zoom / x: which areas were shown) are removed, the other folders stay', async () => {
    firstPersonFiles();
    put(path.join(cache, 'map-tiles', '12', '2900', '1800.png'));
    await actions.logout(true);
    expect(fs.existsSync(path.join(cache, 'map-tiles'))).toBe(false);
    expect([isDir(path.join(tmp, RN_TMP_DIR)), isDir(path.join(cache, 'ImagePicker'))]).toEqual([true, true]);
  });
});
