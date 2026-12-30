/** Emulator test of ce05f66: with the screen off, Home's leave card asked the server again on every network change. */
import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { useApp } from '../core/app';
import { noteAppState } from '../core/appFront';
import { useCachedRead } from '../ui/fieldwork';
import { warmUpReactNative } from '../testing/warmUp';

beforeAll(() => warmUpReactNative(), 30_000);
let listeners: ((s: string) => void)[] = [];
const go = (s: string) => act(async () => { noteAppState(s); [...listeners].forEach((l) => l(s)); });
const network = (online: boolean) => act(async () => useApp.setState({ online }));
const original = AppState.addEventListener;
beforeEach(() => {
  listeners = [];
  noteAppState('active');
  AppState.addEventListener = ((_: string, h: (s: string) => void) => { listeners.push(h); return { remove: () => { listeners = listeners.filter((l) => l !== h); } }; }) as never;
});
afterEach(() => {
  AppState.addEventListener = original;
  noteAppState(null);
});

it('behind the screen a read is not asked again; back in front it is asked once and the last answer stayed', async () => {
  useApp.setState({ online: true });
  let asked = 0;
  const load = jest.fn(async () => ({ cached: { data: ++asked, fetchedAt: 1 } }));
  const h = await renderHook(() => useCachedRead(load, []));
  await act(async () => undefined);
  expect(load).toHaveBeenCalledTimes(1);
  await go('background');
  for (let i = 0; i < 4; i++) {
    await network(false);
    await network(true);
  }
  expect(load).toHaveBeenCalledTimes(1);
  expect(h.result.current.data).toBe(1);
  await network(false);
  await go('active');
  expect(load).toHaveBeenCalledTimes(2);
  expect(h.result.current.data).toBe(2);
  // in front a network change asks at once, as before
  await network(true);
  expect(load).toHaveBeenCalledTimes(3);
  await h.unmount();
  expect(listeners).toHaveLength(0);
});
