/**
 * Android test 1fd44bb: with the app lock on, the list of recent apps still showed Home and the side menu with the name.
 * The app's own cover is drawn too late there, so the system is told beforehand (modules/recents-cover). What the list
 * really shows can only be seen on a device.
 */
import { Platform } from 'react-native';
import { followLockInRecents, type LockState } from '../core/security/recentsCover';

const mockNative: { module: { setCovered: jest.Mock } | null } = { module: null };
jest.mock('expo', () => ({ requireOptionalNativeModule: (n: string) => (n === 'RecentsCover' ? mockNative.module : null) }));

// No @types/node in this app: a minimal typing for the one fs call used here.
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readFileSync } = require('fs') as { readFileSync(p: string, enc: 'utf8'): string };
const root = `${__dirname}/../..`;

function storeOf(first: LockState) {
  let s = first;
  const subs = new Set<(x: LockState) => void>();
  return {
    getState: () => s,
    subscribe: (cb: (x: LockState) => void) => { subs.add(cb); return () => void subs.delete(cb); },
    set: (p: Partial<LockState>) => { s = { ...s, ...p }; subs.forEach((cb) => cb(s)); },
  };
}
const ON = { enabled: true, available: true };
const OFF = { enabled: false, available: true };
const os = Platform.OS;
const told = () => mockNative.module!.setCovered.mock.calls.map((c) => c[0]);
beforeEach(() => {
  Platform.OS = 'android';
  mockNative.module = { setCovered: jest.fn(async () => undefined) };
});
afterAll(() => { Platform.OS = os; });

it('told at the start, when the lock is switched on and off, and at the sign-out; other changes say nothing', () => {
  const store = storeOf({ session: 'signedIn', biometric: ON });
  followLockInRecents(store);
  expect(told()).toEqual([true]);
  store.set({ session: 'signedIn' });
  store.set({ biometric: OFF });
  store.set({ biometric: ON });
  store.set({ session: 'signedOut', biometric: OFF });
  expect(told()).toEqual([true, false, true, false]);
});
it('the start does not know the session yet, or the storage cannot be read: what the phone kept stays', () => {
  const store = storeOf({ session: 'unknown', biometric: OFF });
  followLockInRecents(store);
  expect(told()).toEqual([]);
  store.set({ session: 'signedIn', biometric: ON });
  expect(told()).toEqual([true]);
});
it('P11-M134: the sensor cannot be used for the moment: the lock applies, and so does this', () => {
  const now = { enabled: true, available: false };
  followLockInRecents(storeOf({ session: 'signedIn', biometric: now }));
  expect(told()).toEqual([true]);
});
it('not taken: told again with the next change', async () => {
  mockNative.module!.setCovered.mockRejectedValueOnce(new Error('no context'));
  const store = storeOf({ session: 'signedIn', biometric: ON });
  followLockInRecents(store);
  await Promise.resolve();
  await Promise.resolve();
  store.set({});
  expect(told()).toEqual([true, true]);
});
it('stops with the app; nothing on an iPhone or in a build without the module', () => {
  const store = storeOf({ session: 'signedIn', biometric: ON });
  followLockInRecents(store)();
  store.set({ biometric: OFF });
  expect(told()).toEqual([true]);
  mockNative.module!.setCovered.mockClear();
  Platform.OS = 'ios';
  followLockInRecents(store);
  expect(told()).toEqual([]);
  Platform.OS = 'android';
  mockNative.module = null;
  expect(() => followLockInRecents(store)()).not.toThrow();
});
it('the app follows the lock from every start, and the native part begins before JavaScript', () => {
  const src = (f: string) => readFileSync(`${root}/modules/recents-cover/android/src/main/java/com/sumago/beatplan/recentscover/${f}.kt`, 'utf8');
  expect(readFileSync(`${root}/src/core/app.ts`, 'utf8')).toContain('disposers.push(followLockInRecents(useApp));');
  // Expo finds the package by its import (as in p11TrackingRestart) and the module by its config
  expect(src('RecentsCoverPackage')).toMatch(/^import expo\.modules\.core\.interfaces\.Package$/m);
  expect(src('RecentsCoverPackage')).toMatch(/override fun onCreate\(activity: Activity[^}]*RecentsCover\.remembered\(activity\)\) RecentsCover\.apply\(activity, true\)/);
  expect(readFileSync(`${root}/modules/recents-cover/expo-module.config.json`, 'utf8')).toContain('com.sumago.beatplan.recentscover.RecentsCoverModule');
  expect(src('RecentsCoverModule')).toMatch(/remember\([\s\S]*RecentsCover\.apply\(it, on\)[\s\S]*runOnQueue\(Queues\.MAIN\)/);
  expect(src('RecentsCover')).toMatch(/SDK_INT >= Build\.VERSION_CODES\.TIRAMISU\) \{\s+activity\.setRecentsScreenshotEnabled\(!on\)/);
});

describe('the plain cover while the list shows the app live (P11-M123); what is really seen there only a device shows', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const plugin = require('../../plugins/withRecentsCover') as { patchKotlin(s: string): string };
  const activity = 'class MainActivity : ReactActivity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(null)\n  }\n}\n';
  const kotlin = (f: string) => readFileSync(`${root}/modules/recents-cover/android/src/main/java/com/sumago/beatplan/recentscover/${f}.kt`, 'utf8');

  it('the activity passes on what only it is told, and everything it opens itself; written once', () => {
    const out = plugin.patchKotlin(activity);
    for (const [fun, call] of [['onTopResumedActivityChanged', 'topResumed(this, isTopResumedActivity)'], ['onMultiWindowModeChanged', 'multiWindow(isInMultiWindowMode)'], ['startActivityForResult', 'opensItself()'], ['startIntentSenderForResult', 'opensItself()'], ['requestPermissions', 'opensItself()']] as const)
      expect(out.replace(/\s+/g, ' ')).toMatch(new RegExp(`override fun ${fun}\\([^{]*\\) \\{ super\\.${fun}\\([^)]*\\) com\\.sumago\\.beatplan\\.recentscover\\.RecentsCover\\.${call.replace(/[()]/g, '\\$&')} \\}`));
    expect(out).toContain('super.onCreate(null)');
    expect(plugin.patchKotlin(out)).toBe(out);
    expect(() => plugin.patchKotlin('class Other')).toThrow();
  });
  it('in the app\'s own background colours, over every window, and gone when the lock is switched off', () => {
    const src = kotlin('RecentsCover');
    const theme = readFileSync(`${root}/src/ui/theme.ts`, 'utf8');
    const colours = [...src.matchAll(/0xFF([0-9A-F]{6})\.toInt/g)].map((m) => `#${m[1]}`);
    expect(colours).toEqual([...theme.matchAll(/^ {2}bg: '(#[0-9A-F]{6})'/gm)].map((m) => m[1]).reverse());
    expect(src).toContain('WindowInspector.getGlobalWindowViews()');
    expect(src).toMatch(/if \(!on\) uncover\(\)/);
  });
});
it('the lock check uses the biometric library in the version of expo-local-authentication, which brings what that library needs', () => {
  const line = (p: string) => {
    const found = readFileSync(`${root}/${p}/android/build.gradle`, 'utf8').split('\n').filter((l) => l.includes('androidx.biometric:biometric:'));
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  const ours = line('modules/recents-cover');
  const expos = line('node_modules/expo-local-authentication');
  const version = (l: string) => /androidx\.biometric:biometric:([^"':]+)["']/.exec(l)?.[1];
  expect(version(expos)).toBeTruthy();
  expect(version(ours)).toBe(version(expos));
  // ours takes the library alone, so Expo's line must bring it with everything it needs
  expect(expos).toMatch(/^\s*(implementation|api)\b/);
  expect(expos).not.toMatch(/transitive|compileOnly/);
});
