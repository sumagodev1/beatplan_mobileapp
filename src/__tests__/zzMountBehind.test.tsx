import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { noteAppState } from '../core/appFront';
import { useFrontInterval } from '../ui/useFrontInterval';
import { warmUpReactNative } from '../testing/warmUp';
beforeAll(() => warmUpReactNative(), 30_000);
let listeners: ((s: string) => void)[] = [];
const go = (s: string) => act(() => { noteAppState(s); [...listeners].forEach((l) => l(s)); });
beforeEach(() => {
  listeners = [];
  AppState.addEventListener = ((_: string, h: (s: string) => void) => { listeners.push(h); return { remove: () => undefined }; }) as never;
  jest.useFakeTimers();
});
afterEach(() => { jest.useRealTimers(); noteAppState(null); });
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
