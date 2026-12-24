/**
 * Second review of 7eb7d14..db2af86 (must-fix): the repeated wipe (finishUnfinishedWipe — a wipe that left something
 * behind is tried again at the next start without a session or the next sign-in) removed the whole evidence folder
 * without asking whether anybody had taken photos since. Unsent photos of the next person went, and those of the
 * previous person even when the next one cancelled at the "unsent work" question. Now a repeated wipe empties only the
 * temporary folders and then sweeps the evidence folder like an app start: what a draft or an unsent change names
 * stays, and nothing goes when the database cannot be read. Real files (expo-file-system over Node), real SQLite.
 * Model: the reviewer's proof (cases a to d plus the control).
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, fileQueue, useApp } from '../core/app';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import { KEYS, kv } from '../core/storage';
import { queueAs, queuedEntry } from '../testing/queued';
import i18n from '../i18n';
import { pendingWorkList } from '../ui/logout';
type NodeFs = {
  mkdtempSync(p: string): string; mkdirSync(p: string, o: { recursive: boolean }): void; writeFileSync(p: string, b: string): void; existsSync(p: string): boolean;
  rmSync(p: string, o?: { recursive?: boolean; force?: boolean }): void; statSync(p: string): { isDirectory(): boolean; size: number };
  readdirSync(p: string, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[]; copyFileSync(a: string, b: string): void;
};
/* eslint-disable @typescript-eslint/no-require-imports -- Node built-ins, test only (no @types/node in this app) */
const fs = require('node:fs') as NodeFs;
const os = require('node:os') as { tmpdir(): string };
const path = require('node:path') as { join(...p: string[]): string; dirname(p: string): string };
/* eslint-enable @typescript-eslint/no-require-imports */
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

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(60_000);
const has = (n: string) => fs.existsSync(path.join(mockBox.root, 'Documents', 'evidence', n));
/** A photo taken offline: the file in the evidence folder and its row in the upload queue (not sent). */
async function photo(n: string) {
  const f = path.join(mockBox.root, 'Documents', 'evidence', n);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'x');
  await fileQueue.add({ id: n.replace('.jpg', '-0000-4000-8000-000000000000'), purpose: 'VISIT_PHOTO', localUri: `file://${f}`, mime: 'image/jpeg', sizeBytes: 1, sha256: 'a'.repeat(64), parentType: 'visit', parentId: 'v1', ownerEntityId: 'v1' } as never);
}
const signIn = async (mobile: string) => {
  useApp.setState({ online: true });
  await actions.discover('DEMO');
  await actions.passwordLogin(mobile, 'Demo@1234');
  useApp.setState({ online: false }); // the photos are not sent
};
const flag = () => AsyncStorage.getItem(KEYS.wipeUnfinished);
/** A system file in the caches that cannot be read: the wipe leaves something behind and remembers to repeat it. */
const stuckCache = () => {
  mockBox.unreadable = 'aaa-system';
  fs.writeFileSync(path.join(mockBox.root, 'Library/Caches/aaa-system/kept.db'), 'x');
};
const A = '9876543210';
const B = '9876543211';

beforeAll(async () => {
  mockBox.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-wipe-repeat-'));
  for (const d of ['Documents', 'Library/Caches/aaa-system', 'tmp/ReactNative']) fs.mkdirSync(path.join(mockBox.root, d), { recursive: true });
  fs.writeFileSync(path.join(mockBox.root, 'Library/Caches/aaa-system/kept.db'), 'x');
  await warmUpReactNative();
  await actions.start();
  jest.spyOn(api, 'presignUpload').mockRejectedValue(Object.assign(new Error('offline'), { code: 'NETWORK_ERROR', retryable: true }));
}, 60_000);
afterAll(async () => {
  await stopApp();
  fs.rmSync(mockBox.root, { recursive: true, force: true });
});
beforeEach(async () => {
  mockBox.unreadable = '';
  useApp.setState({ previousUserPending: null, online: true });
  if (useApp.getState().session === 'signedIn') await actions.logout(true);
  await AsyncStorage.removeItem(KEYS.wipeUnfinished);
});

describe('a repeated wipe never deletes evidence that a draft or an unsent change names', () => {
  it('(b) the wipe stays unfinished; the next person\'s unsent photo survives that person\'s next sign-in', async () => {
    await signIn(A);
    stuckCache();
    await actions.logout(true);
    expect(await flag()).not.toBeNull();
    await signIn(B);
    await photo('b1.jpg');
    await actions.logout(false); // a session end that keeps the work
    expect(has('b1.jpg')).toBe(true);
    await signIn(B);
    expect(useApp.getState().session).toBe('signedIn');
    expect(has('b1.jpg')).toBe(true);
  });

  it('(a) after a user switch left the flag, the same person\'s next sign-in keeps the photo', async () => {
    await signIn(A);
    stuckCache();
    await actions.logout(false);
    await signIn(B); // another person, nothing unsent: the switch wipe leaves the stuck folder
    expect(await flag()).not.toBeNull();
    mockBox.unreadable = '';
    await photo('b2.jpg');
    await actions.logout(false);
    await signIn(B);
    expect(has('b2.jpg')).toBe(true);
    expect(await flag()).toBeNull(); // the temporary folders are empty now: nothing left to repeat
  });

  it('(c) another person cancels at the "unsent work" question: the previous person\'s photo stays', async () => {
    stuckCache();
    await signIn(A);
    await actions.logout(true);
    await signIn(A);
    await photo('a3.jpg');
    mockBox.unreadable = '';
    await actions.logout(false);
    await expect(signIn(B)).rejects.toMatchObject({ name: 'PreviousUserDataError' });
    expect(useApp.getState().previousUserPending).not.toBeNull();
    expect(has('a3.jpg')).toBe(true);
  });

  it('(d) an app start without a session keeps the photo', async () => {
    stuckCache();
    await signIn(A);
    await actions.logout(true);
    await signIn(A);
    await photo('a4.jpg');
    await actions.logout(false);
    actions.dispose();
    await actions.start();
    expect(has('a4.jpg')).toBe(true);
  });

  it('control: without an unfinished wipe everything is kept as before, and no flag is set', async () => {
    await signIn(A);
    await photo('a5.jpg');
    await actions.logout(false);
    await signIn(A);
    expect(has('a5.jpg')).toBe(true);
    expect(await flag()).toBeNull();
  });

  it('a file that nothing names any more still goes at the repeated wipe (the sweep), the stuck folder is tried again', async () => {
    await signIn(A);
    stuckCache();
    await actions.logout(true);
    const orphan = path.join(mockBox.root, 'Documents', 'evidence', 'orphan.jpg');
    fs.mkdirSync(path.dirname(orphan), { recursive: true });
    fs.writeFileSync(orphan, 'x');
    mockBox.unreadable = '';
    await signIn(A);
    expect(has('orphan.jpg')).toBe(false);
    expect(await flag()).toBeNull();
  });
});

describe('third review of 12f7f38 (8): the "wipe unfinished" note stays until the evidence folder is clean too', () => {
  it('a file nothing names that cannot be deleted keeps the note; once it goes, the note goes', async () => {
    await signIn(A);
    stuckCache();
    await actions.logout(true);
    const orphan = path.join(mockBox.root, 'Documents', 'evidence', 'stuck-orphan.jpg');
    fs.mkdirSync(path.dirname(orphan), { recursive: true });
    fs.writeFileSync(orphan, 'x');
    mockBox.unreadable = ''; // the caches are free again, the orphan is still in use
    mockBox.locked['stuck-orphan.jpg'] = 1;
    await signIn(A);
    expect(has('stuck-orphan.jpg')).toBe(true);
    expect(await flag()).not.toBeNull();
    await actions.logout(false);
    await signIn(A);
    expect(has('stuck-orphan.jpg')).toBe(false);
    expect(await flag()).toBeNull();
  });
});

describe('third review of 12f7f38 (must 2): unsent work that cannot be read is "unknown", never "none"', () => {
  it('another person signs in while the queue cannot be read: nothing is wiped; an error that can be tried again', async () => {
    await signIn(A);
    await photo('a7.jpg');
    await actions.logout(false);
    const counts = jest.spyOn(engine, 'counts').mockRejectedValue(new Error('database is locked'));
    try {
      await expect(signIn(B)).rejects.toMatchObject({ code: 'INTERNAL_ERROR', retryable: true, details: { reason: 'PENDING_WORK_UNKNOWN' } });
    } finally {
      counts.mockRestore();
    }
    expect(has('a7.jpg')).toBe(true);
    expect(useApp.getState().session).not.toBe('signedIn');
    // readable again: the usual question about the previous person's work
    await expect(signIn(B)).rejects.toMatchObject({ name: 'PreviousUserDataError' });
    expect(has('a7.jpg')).toBe(true);
  });
  it('the logout check reports "unknown" when a part cannot be read', async () => {
    await signIn(A);
    const counts = jest.spyOn(engine, 'counts').mockRejectedValue(new Error('database is locked'));
    try {
      expect(await actions.pendingWork()).toMatchObject({ unknown: true });
    } finally {
      counts.mockRestore();
    }
    expect((await actions.pendingWork()).unknown).toBeUndefined();
  });
});

describe('round 5 (3): queued confirmations and consents are unsent work', () => {
  const queued = () => Promise.all(([KEYS.pendingProfileConfirm, KEYS.pendingTrackingConsent, KEYS.pendingLocationDisclosure] as const).map((k) => queuedEntry(k).catch(() => null)));
  async function queueAll() {
    await queueAs(KEYS.pendingProfileConfirm, { name: 'Ravi K', correction: { fields: ['designation'], note: null }, idempotencyKey: 'pk' });
    // the pair the server asks for now (an older pair is dropped on purpose: the screen asks again)
    useApp.setState({ online: true });
    const consent = (await api.trackingConfig())?.consent;
    useApp.setState({ online: false });
    await queueAs(KEYS.pendingTrackingConsent, { disclosureVersion: consent?.disclosureVersion ?? 'v1', policyHash: consent?.policyHash ?? 'h', idempotencyKey: 'ck' });
    await queueAs(KEYS.pendingLocationDisclosure, { accepted: true, textVersion: 'v1', idempotencyKey: 'dk' });
  }
  it('counted, kept by a session end that keeps the work, asked about at another person\'s sign-in', async () => {
    await signIn(A);
    await queueAll();
    expect(await actions.pendingWork()).toMatchObject({ acceptances: 3 });
    await actions.logout(false);
    expect((await queued()).every((v) => v !== null)).toBe(true);
    await expect(signIn(B)).rejects.toMatchObject({ name: 'PreviousUserDataError' });
    expect(useApp.getState().previousUserPending).toMatchObject({ acceptances: 3 });
    expect((await queued()).every((v) => v !== null)).toBe(true);
    // the same person signs in again: each one is sent (or still waits) — none is dropped unsent
    useApp.setState({ previousUserPending: null });
    const sends = [jest.spyOn(api, 'confirmProfile'), jest.spyOn(api, 'trackingConsent'), jest.spyOn(api, 'acceptLocationDisclosure')];
    try {
      await signIn(A);
      useApp.setState({ online: true });
      await actions.flushProfileConfirm();
      useApp.setState({ online: false });
      const left = await queued();
      sends.forEach((spy, i) => expect(left[i] !== null || spy.mock.calls.length > 0).toBe(true));
      expect(sends[0]!.mock.calls[0]?.[1]).toBe('pk'); // with the key it was queued with
    } finally {
      sends.forEach((spy) => spy.mockRestore());
    }
  });
  it('"Log out anyway" (a wipe) removes them', async () => {
    await signIn(A);
    await queueAll();
    await actions.logout(true);
    expect(await queued()).toEqual([null, null, null]);
  });
  it('the logout question names them', () => {
    expect(pendingWorkList(i18n.t, { ops: 0, files: 0, samples: 0, drafts: 0, acceptances: 2 })).toBe('2 confirmations or consents');
  });
});

