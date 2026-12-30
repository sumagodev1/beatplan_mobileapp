/** Phase 11: the screens' own timers stop behind the screen and catch up at once in front (ui/useFrontInterval). */
import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { noteAppState } from '../core/appFront';
import { useFrontInterval } from '../ui/useFrontInterval';
import { warmUpReactNative } from '../testing/warmUp';

beforeAll(() => warmUpReactNative(), 30_000);
let listeners: ((s: string) => void)[] = [];
const go = (s: string) => act(() => { noteAppState(s); [...listeners].forEach((l) => l(s)); });
const original = AppState.addEventListener;
beforeEach(() => {
  listeners = [];
  noteAppState('active');
  AppState.addEventListener = ((_: string, h: (s: string) => void) => { listeners.push(h); return { remove: () => { listeners = listeners.filter((l) => l !== h); } }; }) as never;
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  AppState.addEventListener = original;
  noteAppState(null);
});

it('works in front, stops behind the screen, runs at once on return and goes on; control centre is no reason to stop', async () => {
  const run = jest.fn();
  const h = await renderHook(() => useFrontInterval(run, 1000));
  act(() => jest.advanceTimersByTime(2000));
  expect(run).toHaveBeenCalledTimes(2);
  go('inactive');
  act(() => jest.advanceTimersByTime(1000));
  expect(run).toHaveBeenCalledTimes(3);
  go('background');
  act(() => jest.advanceTimersByTime(60_000));
  expect(run).toHaveBeenCalledTimes(3);
  expect(jest.getTimerCount()).toBe(0);
  go('active');
  expect(run).toHaveBeenCalledTimes(4);
  act(() => jest.advanceTimersByTime(1000));
  expect(run).toHaveBeenCalledTimes(5);
  await h.unmount();
  expect(jest.getTimerCount()).toBe(0);
  expect(listeners).toEqual([]);
});

it('an answer not saved yet keeps it going behind the screen until it is saved', async () => {
  let dirty = true;
  const run = jest.fn(() => { if (run.mock.calls.length === 2) dirty = false; });
  await renderHook(() => useFrontInterval(run, 1000, true, () => dirty));
  go('background');
  act(() => jest.advanceTimersByTime(10_000));
  expect(run).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
});

// Review of 44b442b (S2)
it.each([['control: enabled in front', 'active'], ['enabled behind the screen', 'background']])('%s', async (_n, at) => {
  noteAppState(at);
  const run = jest.fn();
  await renderHook(() => useFrontInterval(run, 2000));
  if (at === 'active') go('background');
  act(() => jest.advanceTimersByTime(10_000));
  run.mockClear();
  go('active');
  act(() => jest.advanceTimersByTime(10_000));
  expect(run.mock.calls.length).toBeGreaterThanOrEqual(5);
});
