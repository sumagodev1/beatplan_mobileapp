/**
 * P11-M131 (build 9, emulator): with the app lock on, the app was opened, left with Home within 1.3 s and opened again:
 * "Beatplan is locked" stayed, "Unlock" did nothing. Android drops a question that comes while the app is being hidden and
 * never answers it; expo-local-authentication then counts as busy and refuses every later one. The fake below does the same
 * as version 58.0.3 (LocalAuthenticationModule.kt).
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as RN from 'react-native';
import { router } from 'expo-router';
import Unlock from '../app/unlock';
import { actions, useApp } from '../core/app';
import { noteAppState, noteFocus } from '../core/appFront';
import { authenticateBiometric } from '../core/security/biometric';
import { LOCK_POLICY } from '../core/security/lockPolicy';
import { warmUpReactNative } from '../testing/warmUp';

type Answer = { success: boolean; error?: string };
const mockPhone = {
  /** Android has saved the state of the screen: a question is dropped. */
  hidden: false,
  busy: false,
  answer: null as null | ((a: Answer) => void),
  shown: 0,
  ios: false,
};
jest.mock('expo-local-authentication', () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  supportedAuthenticationTypesAsync: jest.fn(async () => [1]),
  authenticateAsync: jest.fn(
    () =>
      new Promise((resolve) => {
        if (mockPhone.busy && !mockPhone.ios) return resolve({ success: false, error: 'app_cancel' });
        mockPhone.busy = true;
        mockPhone.answer = (a) => {
          mockPhone.busy = false;
          resolve(a);
        };
        if (!mockPhone.hidden) mockPhone.shown++;
      }),
  ),
  cancelAuthenticate: jest.fn(async () => {
    if (mockPhone.ios) throw new Error('UNAVAILABLE');
    mockPhone.answer?.({ success: false, error: 'user_cancel' });
    mockPhone.busy = false;
  }),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() }, Redirect: jest.fn(() => null), useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() }, setStatusBarStyle: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const realOS = RN.Platform.OS;
const handlers: { type: string; h: (s?: string) => void }[] = [];
const tell = (type: string, st?: string) => handlers.filter((x) => x.type === type).forEach((x) => x.h(st));
const pass = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
/** As Android reports it: the focus goes first and comes back last. */
const home = () =>
  act(async () => {
    noteFocus(false);
    tell('blur');
    actions.onAppState('background');
    tell('change', 'background');
    mockPhone.hidden = true;
  });
const front = () =>
  act(async () => {
    mockPhone.hidden = false;
    actions.onAppState('active');
    tell('change', 'active');
    await jest.advanceTimersByTimeAsync(0);
  });
const focus = () => act(async () => tell('focus'));
const press = () => act(async () => void fireEvent.press(screen.getByTestId('unlock-button')));
const answer = (a: Answer) => act(async () => mockPhone.answer!(a));
const locked = () => useApp.getState().locked;

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.useFakeTimers();
  RN.Platform.OS = 'android';
  Object.assign(mockPhone, { hidden: false, busy: false, answer: null, shown: 0, ios: false });
  handlers.length = 0;
  jest.spyOn(RN.AppState, 'addEventListener').mockImplementation(((type: string, h: (s?: string) => void) => {
    const one = { type, h };
    handlers.push(one);
    return { remove: () => void handlers.splice(handlers.indexOf(one), 1) };
  }) as never);
  jest.spyOn(actions, 'checkGate').mockResolvedValue(undefined as never);
  jest.spyOn(actions, 'syncTracking').mockResolvedValue(undefined as never);
  noteAppState('active');
  noteFocus(true);
  useApp.setState({ session: 'signedIn', online: false, locked: true, biometric: { ...useApp.getState().biometric, enabled: true, available: true } });
  (router.replace as jest.Mock).mockClear();
});
afterEach(() => {
  RN.Platform.OS = realOS;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('a question that Android dropped', () => {
  it('the start behind the screen: no question is asked there; it comes with the focus, once, and its answer unlocks', async () => {
    await home();
    render(<Unlock />);
    await pass(3_000);
    expect(mockPhone.busy).toBe(false);
    await front();
    expect(mockPhone.shown).toBe(0);
    await focus();
    await pass(LOCK_POLICY.promptSettleMs);
    expect(mockPhone.shown).toBe(1);
    await answer({ success: true });
    expect(locked()).toBe(false);
  });

  it('dropped in the moment of leaving: asked anew after coming back, without a tap', async () => {
    mockPhone.hidden = true; // Home was pressed, the app has not heard of it yet
    render(<Unlock />);
    await pass(0);
    expect(mockPhone.busy).toBe(true);
    await home();
    await front();
    await focus();
    await pass(LOCK_POLICY.answerGraceMs + LOCK_POLICY.promptSettleMs);
    expect(mockPhone.shown).toBe(1);
    expect(locked()).toBe(true);
    await answer({ success: true });
    expect(locked()).toBe(false);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it('dropped while the app stays in front: the button is there again after a moment, asks a new one, and time never unlocks', async () => {
    mockPhone.hidden = true;
    render(<Unlock />);
    await pass(0);
    expect(screen.getByTestId('unlock-button')).toBeDisabled();
    mockPhone.hidden = false;
    await pass(LOCK_POLICY.askAgainAfterMs);
    expect(screen.getByTestId('unlock-button')).toBeEnabled();
    await pass(60_000);
    expect(locked()).toBe(true);
    expect(mockPhone.shown).toBe(0);
    await press();
    await pass(LOCK_POLICY.promptSettleMs);
    expect(mockPhone.shown).toBe(1);
    await answer({ success: true });
    expect(locked()).toBe(false);
  });

  it('a question that is shown is left alone: the focus is with it, and its answer may come after the focus', async () => {
    render(<Unlock />);
    await pass(0);
    expect(mockPhone.shown).toBe(1);
    await act(async () => noteFocus(false));
    await pass(30_000);
    await focus();
    await pass(LOCK_POLICY.answerGraceMs / 2);
    await answer({ success: false, error: 'user_cancel' });
    await pass(10_000);
    expect(mockPhone.shown).toBe(1);
    expect(locked()).toBe(true);
  });

  it('two quick taps are one question', async () => {
    render(<Unlock />);
    await pass(0);
    await answer({ success: false, error: 'user_cancel' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('unlock-button'));
      fireEvent.press(screen.getByTestId('unlock-button'));
    });
    await pass(0);
    expect(mockPhone.shown).toBe(2);
  });
});

describe('no way past the lock', () => {
  const labels = { prompt: 'p', cancel: 'c', fallback: 'f' };

  it('the answer to an earlier question is none, also where it cannot be taken back (iPhone)', async () => {
    RN.Platform.OS = 'ios';
    mockPhone.ios = true;
    const first = authenticateBiometric(labels);
    const late = mockPhone.answer!;
    const second = authenticateBiometric(labels);
    late({ success: true });
    await expect(first).resolves.toBe('cancelled');
    mockPhone.answer!({ success: true });
    await expect(second).resolves.toBe('success');
  });

  it('a success that arrives when the app has been away for the time of the lock opens nothing, before and after the return', async () => {
    for (const returned of [false, true]) {
      useApp.setState({ locked: true });
      const result = actions.unlock(labels);
      await pass(0);
      await home();
      await pass(LOCK_POLICY.backgroundTimeoutMs);
      if (returned) await front();
      await answer({ success: true });
      await expect(result).resolves.toBe('cancelled');
      expect(locked()).toBe(true);
      await front();
    }
  });

  it('answered while leaving: unlocked, and the time away still counts', async () => {
    const result = actions.unlock(labels);
    await pass(0);
    await home();
    await answer({ success: true });
    await expect(result).resolves.toBe('success');
    expect(locked()).toBe(false);
    await pass(LOCK_POLICY.backgroundTimeoutMs);
    await front();
    expect(locked()).toBe(true);
  });
});

it('iPhone: asked at once while active, not while it is not active yet; a question without an answer there is not asked again by itself', async () => {
  RN.Platform.OS = 'ios';
  mockPhone.ios = true;
  noteFocus(false); // the iPhone never tells about the focus
  await home();
  render(<Unlock />);
  await pass(1_000);
  expect(mockPhone.shown).toBe(0);
  await front();
  expect(mockPhone.shown).toBe(1);
  await act(async () => tell('change', 'inactive')); // Face ID itself
  await front();
  await pass(10_000);
  expect(mockPhone.shown).toBe(1);
});
