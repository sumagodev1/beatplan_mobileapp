/**
 * Sim run 2 H4: a push opened while signed out was saved and consumed at sign-in, then the sign-in step's replace to
 * Home threw it away (cold start: 1 of 5). The link now opens only once the app proper is reached, and only for the
 * person it was for.
 */
import { act, renderHook } from '@testing-library/react-native';
import { actions, useApp } from '../core/app';
import { pushLandingReady, usePushLanding } from '../ui/pushLanding';

const mockPush = jest.fn();
let mockSegments: string[] = ['(auth)', 'login'];
jest.mock('expo-router', () => ({ router: { push: (...a: unknown[]) => mockPush(...a) }, useSegments: () => mockSegments }));

beforeEach(() => {
  mockPush.mockClear();
  jest.spyOn(actions, 'resumePushOpen').mockResolvedValue(null);
  useApp.setState({ pushNav: { pathname: '/(app)/tasks/[id]', params: { id: 'tk-1' } } });
});
afterEach(() => jest.restoreAllMocks());

test('waits on the sign-in screen and the sign-in steps; opens once inside the app', async () => {
  mockSegments = ['(auth)', 'login'];
  const h = await renderHook(({ clear }: { clear: boolean }) => usePushLanding(clear), { initialProps: { clear: true } });
  expect(mockPush).not.toHaveBeenCalled();
  for (const step of ['location-disclosure', 'biometric-setup', 'profile-confirm']) {
    mockSegments = ['(app)', step];
    await act(async () => h.rerender({ clear: true }));
    expect(mockPush).not.toHaveBeenCalled();
  }
  mockSegments = ['(app)', '(tabs)'];
  await act(async () => h.rerender({ clear: true }));
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/(app)/tasks/[id]', params: { id: 'tk-1' } });
  expect(useApp.getState().pushNav).toBeNull();
  await act(async () => h.rerender({ clear: true }));
  expect(mockPush).toHaveBeenCalledTimes(1);
});

test('not while the session / gates are not clear', async () => {
  mockSegments = ['(app)', '(tabs)'];
  await renderHook(() => usePushLanding(false));
  expect(mockPush).not.toHaveBeenCalled();
  expect(pushLandingReady(['(app)', 'tasks'])).toBe(true);
  expect(pushLandingReady([])).toBe(false);
});
