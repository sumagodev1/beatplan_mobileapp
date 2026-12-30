/**
 * Phase 11 (emulator round on 230ef76): recording after a restart of the phone or an app update, and a day the server
 * closed while Android had ended the app. The receiver itself is Kotlin (modules/tracking-restart) and is proven on a
 * device; here: what the app tells it, the notice when it could not help, and the parts of Expo it depends on.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample } from '../core/native/types';
import { MemorySampleStore, type BatchAnswer } from '../core/tracking/buffer';
import { clearHeadlessBlock, configureHeadless, deliverHeadless, type HeadlessDeps } from '../core/tracking/headless';
import { configureTrackingSink, loadTrackingWindow, openTrackingWindow, saveReopenText, saveTrackingWindow, TRACKING_WINDOW_KEY } from '../core/tracking/sink';

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readFileSync } = require('fs') as { readFileSync(p: string, e: 'utf8'): string };
const root = `${__dirname}/../..`;

const HOUR = 3_600_000;
const OK: BatchAnswer = { received: 1, stored: 1, active: true, inactiveReason: null };
const CLOSED: BatchAnswer = { received: 1, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' };
let mocks: MockAdapters;
let store: MemorySampleStore;
let running: boolean;
let waits: number[];
let until: (number | null)[];
let answer: BatchAnswer;
let waiting: () => Promise<boolean>;
let user: string | null;
let stopped: jest.SpyInstance;

const deps = (): HeadlessDeps => ({
  now: () => Date.now(), isOnline: async () => true, signedInUser: async () => user, updateRequired: async () => false,
  provider: 'expo', send: async () => answer, attendanceWaiting: () => waiting(),
});
const point = (): BackgroundSample => ({ t: new Date().toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: 0, heading: null, isMock: false, battery: 70, provider: 'expo' });
const deliver = async () => {
  await store.setState({ ...(await store.getState()), lastSentAt: Date.now() - 16 * 60_000 });
  return deliverHeadless([point()]);
};
const open = () => openTrackingWindow({ until: Date.now() + HOUR, userId: 'u-1', from: null });

beforeEach(async () => {
  await AsyncStorage.clear();
  store = new MemorySampleStore();
  configureTrackingSink({ store });
  running = true;
  waits = [];
  until = [];
  answer = OK;
  waiting = async () => false;
  user = 'u-1';
  mocks = createMockAdapters();
  Object.assign(mocks.background, {
    setRestartUntil: async (u: number | null) => void until.push(u),
    serviceRunning: async (ms: number) => (waits.push(ms), running),
  });
  stopped = jest.spyOn(mocks.background, 'stop');
  setNativeAdapters(mocks);
  configureHeadless(deps());
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  setNativeAdapters(null);
  configureHeadless(null);
});

describe('what the phone may do by itself after a restart', () => {
  it('until the end of the open window; nothing once it is closed (check-out, sign-out, consent, hours)', async () => {
    await open();
    expect(until).toEqual([(await loadTrackingWindow()).until]);
    await saveTrackingWindow({ active: false, until: null });
    expect(until.at(-1)).toBeNull();
  });
  it('closed: forgotten before the window is saved, also when saving fails', async () => {
    await open();
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await saveTrackingWindow({ active: false, until: null });
    expect(until.at(-1)).toBeNull();
  });
  it('a window that could not be saved, or without an end, is never restored', async () => {
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await open();
    await openTrackingWindow({ until: null, userId: 'u-1', from: null });
    expect(until.filter((u) => u !== null)).toEqual([]);
  });
  it('no such module (iOS, older build): everything works as before', async () => {
    const plain = createMockAdapters();
    setNativeAdapters(plain);
    await open();
    expect((await loadTrackingWindow()).active).toBe(true);
    await deliver();
    expect(plain.push.local).toEqual([]);
  });
});

describe('the notice "Open the app"', () => {
  it('the service does not run: once, in the saved language; again only after it ran or the app was open', async () => {
    await saveReopenText({ title: 'T', body: 'ॲप उघडा' });
    await open();
    running = false;
    await deliver();
    await deliver();
    expect(mocks.push.local).toHaveLength(1);
    expect(mocks.push.local[0]).toMatchObject({ title: 'T', body: 'ॲप उघडा', data: { eventCode: 'TRACKING_REOPEN' } });
    expect(waits).toEqual([5000, 0]);
    running = true;
    await deliver();
    running = false;
    await deliver();
    expect(mocks.push.local).toHaveLength(2);
    await clearHeadlessBlock(); // the app was opened
    await deliver();
    expect(mocks.push.local).toHaveLength(3);
  });
  it('not when the service runs, or when that cannot be told', async () => {
    await open();
    await deliver();
    Object.assign(mocks.background, { serviceRunning: async () => { throw new Error('gone'); } });
    await deliver();
    expect(mocks.push.local).toEqual([]);
  });
  it.each([
    ['checked out / signed out: the window is closed', async () => saveTrackingWindow({ active: false, until: null })],
    ['the hours are over', async () => saveTrackingWindow({ active: true, until: Date.now() - 1, userId: 'u-1' })],
    ['nobody signed in', async () => void (user = null)],
    ['another person signed in', async () => void (user = 'u-2')],
    ['the server closed the day', async () => void (answer = CLOSED)],
    ['the day is closed while waiting for the service', async () => void Object.assign(mocks.background, { serviceRunning: async () => { await saveTrackingWindow({ active: false, until: null }); return false; } })],
  ])('not when %s', async (_n, arrange) => {
    await open();
    running = false;
    await arrange();
    await deliver();
    expect(mocks.push.local).toEqual([]);
  });
});

describe('Android has ended the app and the server closes the day', () => {
  it('nothing waits on the phone: recording stops, and does not come back after a restart', async () => {
    await open();
    answer = CLOSED;
    expect(await deliver()).toBe('DAY_CLOSED');
    expect((await loadTrackingWindow()).active).toBe(false);
    expect(stopped).toHaveBeenCalled();
    expect(until.at(-1)).toBeNull();
  });
  it.each<[string, () => void]>([
    ['a check-in (or start of field work) waits on the phone', () => void (waiting = async () => true)],
    ['the storage is locked and cannot say it', () => void (waiting = async () => { throw new Error('locked'); })],
    ['the server names another reason', () => void (answer = { ...CLOSED, inactiveReason: 'OUTSIDE_HOURS' })],
  ])('%s: recording goes on and the points stay', async (_n, arrange) => {
    await open();
    answer = CLOSED;
    arrange();
    expect(await deliver()).toBe('SENT');
    await deliver();
    expect((await loadTrackingWindow()).active).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
    expect(until.at(-1)).not.toBeNull();
  });
  it('a window opened while the answer was on its way stays open', async () => {
    await open();
    answer = CLOSED;
    waiting = async () => {
      const w = JSON.parse((await AsyncStorage.getItem(TRACKING_WINDOW_KEY))!);
      await AsyncStorage.setItem(TRACKING_WINDOW_KEY, JSON.stringify({ ...w, openedAt: w.openedAt + 1 }));
      return false;
    };
    await deliver();
    expect((await loadTrackingWindow()).active).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
  });
});

describe('the parts of Expo the receiver depends on', () => {
  const nm = `${root}/node_modules`;
  const version = (p: string) => (JSON.parse(readFileSync(`${nm}/${p}/package.json`, 'utf8')) as { version: string }).version;
  const kotlin = readFileSync(`${root}/modules/tracking-restart/android/src/main/java/com/sumago/beatplan/trackingrestart/RestartReceiver.kt`, 'utf8');
  const loc = `${nm}/expo-location/android/src/main/java/expo/modules/location`;
  const tasks = readFileSync(`${nm}/expo-task-manager/android/src/main/java/expo/modules/taskmanager/TaskService.java`, 'utf8');

  // A new version: read LocationTaskConsumer.maybeStartForegroundService and TaskService's constructor again, try a
  // restart and an update on a device (GAPS "Recording after a restart"), then change the numbers here.
  it('the versions it was checked with', () => {
    expect({ location: version('expo-location'), tasks: version('expo-task-manager') }).toEqual({ location: '58.0.24', tasks: '58.0.17' });
  });
  it('the names it uses are there, and the service still starts only "in front"', () => {
    const consumer = readFileSync(`${loc}/taskConsumers/LocationTaskConsumer.kt`, 'utf8');
    expect(readFileSync(`${loc}/LocationHelpers.kt`, 'utf8')).toMatch(/^object AppForegroundedSingleton \{\s+var isForegrounded = false/m);
    expect(consumer).toContain('isForegrounded: Boolean = AppForegroundedSingleton.isForegrounded');
    expect(consumer).toMatch(/override fun didRegister\(task: TaskInterface\) \{[^}]*maybeStartForegroundService\(\)/);
    expect(readFileSync(`${loc}/services/LocationTaskService.kt`, 'utf8')).toMatch(/^package expo\.modules\.location\.services$/m);
    expect(tasks).toMatch(/public TaskService\(Context context\) \{[\s\S]{0,300}restoreTasks\(\);/);
    for (const name of ['expo.modules.location.AppForegroundedSingleton', 'setForegrounded', 'expo.modules.taskmanager.TaskService', 'expo.modules.location.services.LocationTaskService']) expect(kotlin).toContain(name);
  });
  it('the app is open already (a late broadcast): "in front" is read first and never taken away', () => {
    const body = kotlin.slice(kotlin.indexOf('fun restoreTasksAsInFront'), kotlin.indexOf('internal object Recording'));
    expect(body).toMatch(/val before = type\.getMethod\("isForegrounded"\)\.invoke\(front\) as Boolean/);
    // every write of the flag is behind "not in front before", and what goes back is what was there
    expect(body.match(/set\.invoke\([^)]*\)/g)).toEqual(['set.invoke(front, true)', 'set.invoke(front, before)']);
    expect(body.match(/if \(!before\) set\.invoke/g)).toHaveLength(2);
    expect(body.indexOf('val before')).toBeLessThan(body.indexOf('tasks.newInstance(context)'));
  });
  it('it runs before Expo\'s own receiver, and only once the phone is unlocked', () => {
    const own = readFileSync(`${root}/modules/tracking-restart/android/src/main/AndroidManifest.xml`, 'utf8');
    expect(own).toContain('android:priority="999"');
    expect(own).not.toMatch(/android:directBootAware|LOCKED_BOOT/);
    expect(readFileSync(`${nm}/expo-task-manager/android/src/main/AndroidManifest.xml`, 'utf8')).not.toContain('android:priority');
  });
});
