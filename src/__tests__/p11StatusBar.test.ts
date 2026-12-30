/**
 * Look on the simulator (2026-12-30): the phone turned dark while a screen was open and the clock stayed black on the
 * dark background. 'auto' is worked out again when the phone changes; a drawer's or sheet's own colour stays.
 */
import { Appearance } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { applyStatusBar, followAppearance, overrideStatusBar } from '../ui/statusBar';

jest.mock('expo-router', () => ({ useFocusEffect: jest.fn() }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));

it('the style shown is set again when the phone turns dark or light', () => {
  let change: () => void = () => undefined;
  const remove = jest.fn();
  jest.spyOn(Appearance, 'addChangeListener').mockImplementation((f) => {
    change = () => f({ colorScheme: 'dark' });
    return { remove } as never;
  });
  const set = jest.mocked(StatusBar.setStyle);
  applyStatusBar('auto');
  const unfollow = followAppearance();
  set.mockClear();
  change();
  expect(set.mock.calls).toEqual([['auto', true]]);
  const restore = overrideStatusBar('light');
  set.mockClear();
  change();
  expect(set.mock.calls).toEqual([['light', true]]);
  restore();
  set.mockClear();
  change();
  expect(set.mock.calls).toEqual([['auto', true]]);
  unfollow();
  expect(remove).toHaveBeenCalled();
});
