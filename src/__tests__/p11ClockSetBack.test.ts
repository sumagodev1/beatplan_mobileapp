/** Phase 11: the clock was set back and this run of the app did not open the window (the system started only the task). */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { afterClockSetBack, configureTrackingSink, HANDED_OVER_MS, loadTrackingWindow, persistSamples, saveTrackingWindow } from '../core/tracking/sink';
import { MemorySampleStore } from '../core/tracking/buffer';

const NOW = Date.UTC(2026, 11, 29, 10, 0, 0);
const point = (ms: number) => ({ t: new Date(ms).toISOString(), lat: 1, lng: 1, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'expo' as const });
beforeEach(() => AsyncStorage.clear());

it('the delivery that finds it keeps what is at most five seconds old, the next ones everything', async () => {
  const store = new MemorySampleStore();
  configureTrackingSink({ store });
  await saveTrackingWindow({ active: true, until: null, userId: 'u', from: NOW - 3_600_000, openedAt: NOW + 600_000 });
  await persistSamples([point(NOW - 60_000), point(NOW - 1000)], NOW);
  expect(await store.count()).toBe(1);
  expect((await loadTrackingWindow()).openedAt).toBe(NOW - HANDED_OVER_MS);
  await persistSamples([point(NOW + 1000), point(NOW + 60_000)], NOW + 61_000);
  expect(await store.count()).toBe(3);
});
it('an opening in the past is left alone', () => {
  const w = { active: true, until: null, openedAt: NOW - 1 };
  expect(afterClockSetBack(w, NOW)).toBe(w);
});
