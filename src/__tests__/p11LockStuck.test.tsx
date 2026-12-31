/**
 * P11-M131 (build 9, emulator): with the app lock on, the app was opened, left with Home within 1.3 s and opened again:
 * "Beatplan is locked" stayed, "Unlock" did nothing. Android drops a question that comes while the app is being hidden and
 * never answers it; expo-local-authentication then counts as busy and refuses every later one. The fake below does the same
 * as version 58.0.3 (LocalAuthenticationModule.kt).
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as RN from 'react-native';
import { router } from 'expo-router';
import Unlock from '../app/unlock';
import BiometricSetup from '../app/(app)/biometric-setup';
import { actions, useApp } from '../core/app';
import { noteAppState, noteFocus } from '../core/appFront';
import { authenticateBiometric, getBiometricCapability } from '../core/security/biometric';
import { LOCK_POLICY } from '../core/security/lockPolicy';
import { KEYS, kv } from '../core/storage';
import i18n from '../i18n';
import { useLockGoneNotice } from '../ui/lockGone';
import { warmUpReactNative } from '../testing/warmUp';

type Answer = { success: boolean; error?: string };
const mockPhone = {
  /** Android has saved the state of the screen: a question is dropped. */
  hidden: false,
  busy: false,
  answer: null as null | ((a: Answer) => void),
  shown: 0,
  ios: false,
  /** What isEnrolledAsync / hasHardwareAsync say, and Android's own answer (modules/recents-cover). */
  enrolled: true,
  hardware: true,
  exact: 'SOME' as string | Error,
  /** iPhone: 1 has a code and nothing more, 0 not even that, 3 also a face or fingerprint. */
  level: 1,
};
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireOptionalNativeModule: (n: string) =>
    n === 'RecentsCover'
      ? { setCovered: async () => undefined, enrolment: async () => { if (mockPhone.exact instanceof Error) throw mockPhone.exact; return mockPhone.exact; } }
      : null,
}));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  getEnrolledLevelAsync: jest.fn(async () => mockPhone.level),
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  hasHardwareAsync: jest.fn(async () => mockPhone.hardware),
  isEnrolledAsync: jest.fn(async () => mockPhone.enrolled),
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
  Object.assign(mockPhone, { hidden: false, busy: false, answer: null, shown: 0, ios: false, enrolled: true, hardware: true, exact: 'SOME', level: 1 });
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
  useApp.setState({ session: 'signedIn', online: false, locked: true, lockGone: false, biometric: { ...useApp.getState().biometric, enabled: true, available: true } });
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

describe('P11-M134: "not available" is no key', () => {
  const asked = async () => {
    render(<Unlock />);
    await pass(LOCK_POLICY.promptSettleMs);
    await answer({ success: false, error: 'not_available' });
    await pass(LOCK_POLICY.promptSettleMs);
  };
  const stays = (text = 'biometric.notNowAvailable') => {
    expect(useApp.getState()).toMatchObject({ locked: true, lockGone: false, biometric: { enabled: true } });
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByText(i18n.t(text))).toBeTruthy();
    expect(screen.getByTestId('unlock-button')).toBeEnabled();
    expect(screen.getByTestId('unlock-fallback')).toBeEnabled();
  };

  it('Android, the fingerprint was removed: said once it could be a moment of the sensor; said again later: open, switched off, the person will be told', async () => {
    Object.assign(mockPhone, { enrolled: false, exact: 'NONE' });
    await asked();
    stays();
    await press(); // within the same moments
    await pass(LOCK_POLICY.promptSettleMs);
    await answer({ success: false, error: 'not_available' });
    await pass(0);
    stays();
    await pass(LOCK_POLICY.noneAgainAfterMs);
    await press();
    await pass(LOCK_POLICY.promptSettleMs);
    await answer({ success: false, error: 'not_available' });
    await pass(0);
    expect(useApp.getState()).toMatchObject({ locked: false, lockGone: true, biometric: { enabled: false } });
    expect(router.replace).toHaveBeenCalledTimes(1);
  });
  it('Android, NONE, then another answer, then NONE: counted from the start again; said again at a return, it is certain', async () => {
    const none = { enrolled: false, exact: 'NONE' };
    Object.assign(mockPhone, none);
    await asked();
    await pass(LOCK_POLICY.noneAgainAfterMs);
    mockPhone.exact = 'UNKNOWN';
    await act(async () => void (await actions.refreshBiometric()));
    Object.assign(mockPhone, none);
    await act(async () => void (await actions.refreshBiometric()));
    stays();
    await home();
    await pass(LOCK_POLICY.noneAgainAfterMs);
    await front();
    await pass(0);
    expect(useApp.getState()).toMatchObject({ locked: false, lockGone: true, biometric: { enabled: false } });
  });
  it('Android, another app has the sensor: locked, said, and the next try can work', async () => {
    Object.assign(mockPhone, { enrolled: false, exact: 'UNKNOWN' });
    await asked();
    stays();
    await press();
    await pass(LOCK_POLICY.promptSettleMs);
    await answer({ success: true });
    expect(locked()).toBe(false);
  });
  it('Android, the sensor is free again when the enrolment is asked: locked', async () => {
    await asked();
    stays();
  });
  it('Android, the question about the enrolment fails: locked', async () => {
    Object.assign(mockPhone, { enrolled: false, exact: new Error('no context') });
    await asked();
    stays();
  });
  it('Android, the question of the library itself fails: locked', async () => {
    (LocalAuthentication.isEnrolledAsync as jest.Mock).mockRejectedValueOnce(new Error('x'));
    mockPhone.exact = 'NONE';
    await asked();
    stays();
  });
  it('iPhone, nothing set up any more: open and switched off', async () => {
    RN.Platform.OS = 'ios';
    Object.assign(mockPhone, { ios: true, enrolled: false });
    await asked();
    expect(useApp.getState()).toMatchObject({ locked: false, lockGone: true, biometric: { enabled: false } });
  });
  it('iPhone, the phone has no code any more: locked, and said what to do', async () => {
    RN.Platform.OS = 'ios';
    Object.assign(mockPhone, { ios: true, enrolled: false, hardware: false, level: 0 });
    render(<Unlock />);
    await pass(0);
    await answer({ success: false, error: 'passcode_not_set' });
    await pass(0);
    stays('biometric.noPasscode');
  });
  it.each(['unlock', 'setBiometricEnabled'] as const)('Android, NONE for a moment, then a success (%s), hours later NONE for a moment: the lock stays', async (how) => {
    const refresh = () => act(async () => void (await actions.refreshBiometric()));
    await refresh(); // nothing remembered from the test before
    Object.assign(mockPhone, { enrolled: false, exact: 'NONE' });
    await refresh();
    Object.assign(mockPhone, { enrolled: true, exact: 'SOME' });
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => {
      const labels = { prompt: 'p', cancel: 'c', fallback: 'f' };
      done = how === 'unlock' ? actions.unlock(labels) : actions.setBiometricEnabled(true, labels);
      await jest.advanceTimersByTimeAsync(LOCK_POLICY.promptSettleMs);
    });
    await answer({ success: true });
    await expect(done).resolves.toBe('success');
    await pass(3 * 3600_000);
    Object.assign(mockPhone, { enrolled: false, exact: 'NONE' });
    await refresh();
    expect(useApp.getState()).toMatchObject({ lockGone: false, biometric: { enabled: true } });
    // said again later without a success in between: certain
    await pass(LOCK_POLICY.noneAgainAfterMs);
    await refresh();
    expect(useApp.getState()).toMatchObject({ lockGone: true, biometric: { enabled: false } });
  });
  it('iPhone, Face ID not available (also: refused for this app in the settings), or only for a moment: locked', async () => {
    RN.Platform.OS = 'ios';
    Object.assign(mockPhone, { ios: true, enrolled: false, hardware: false });
    (LocalAuthentication.supportedAuthenticationTypesAsync as jest.Mock).mockResolvedValue([2]);
    await actions.refreshBiometric(); // as at the start
    await asked();
    stays('biometric.faceIdRefused');
    // available at the first question, gone at the second
    (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValueOnce(true);
    await expect(getBiometricCapability()).resolves.toMatchObject({ available: false, enrolment: 'UNKNOWN' });
    // "not enrolled", but the phone does not say that it has a code and nothing more
    mockPhone.hardware = true;
    for (const level of [0, 3]) {
      mockPhone.level = level;
      await expect(getBiometricCapability()).resolves.toMatchObject({ enrolment: 'UNKNOWN' });
    }
    mockPhone.level = 1;
    await expect(getBiometricCapability()).resolves.toMatchObject({ kind: 'face', enrolment: 'NONE' });
    (LocalAuthentication.supportedAuthenticationTypesAsync as jest.Mock).mockResolvedValue([1]);
  });
});

it('P11-M134: that the lock is off is said once the app is open, and is over when it was read', async () => {
  const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
  useApp.setState({ lockGone: true, locked: false });
  await kv.setItem(KEYS.biometricEnabled, 'GONE');
  const view = renderHook(({ clear }: { clear: boolean }) => useLockGoneNotice(clear), { initialProps: { clear: false } });
  expect(alert).not.toHaveBeenCalled();
  view.rerender({ clear: true });
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0]!.slice(0, 2)).toEqual([i18n.t('biometric.goneTitle'), i18n.t('biometric.goneBody')]);
  await act(async () => alert.mock.calls[0]![2]![0]!.onPress!());
  await pass(0);
  expect(useApp.getState().lockGone).toBe(false);
  expect(await kv.getItem(KEYS.biometricEnabled)).toBe('0');
  expect(alert).toHaveBeenCalledTimes(1);
});

describe('P11-M134: the offer after the first sign-in', () => {
  beforeEach(async () => {
    await kv.removeItem(KEYS.biometricEnabled);
    useApp.setState({ locked: false, biometricOfferPending: true, biometric: { ...useApp.getState().biometric, enabled: false } });
    render(<BiometricSetup />);
    await pass(0);
  });
  const tap = (id: string) => act(async () => void fireEvent.press(screen.getByTestId(id)));

  it('a dropped question holds the buttons for a moment only; "Not now" takes it back, and a late success switches nothing on', async () => {
    mockPhone.hidden = true;
    await tap('biometric-continue');
    await pass(0);
    const late = mockPhone.answer!;
    await home();
    await front();
    await pass(LOCK_POLICY.askAgainAfterMs);
    await tap('biometric-not-now');
    await pass(0);
    expect(router.replace).toHaveBeenCalledTimes(1);
    late({ success: true });
    await pass(1_000);
    expect(useApp.getState().biometric.enabled).toBe(false);
    expect(await kv.getItem(KEYS.biometricEnabled)).toBe('0');
    expect(screen.queryByTestId('biometric-error')).toBeNull();
    expect(router.replace).toHaveBeenCalledTimes(1);
  });
  it('the same on an iPhone, where the old question cannot be taken back', async () => {
    RN.Platform.OS = 'ios';
    mockPhone.ios = true;
    await tap('biometric-continue');
    await pass(LOCK_POLICY.askAgainAfterMs);
    const late = mockPhone.answer!;
    await tap('biometric-not-now');
    await pass(0);
    late({ success: true });
    await pass(1_000);
    expect(useApp.getState().biometric.enabled).toBe(false);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });
  it('"Continue" once more asks a new question; the overtaken one says nothing', async () => {
    mockPhone.hidden = true;
    await tap('biometric-continue');
    await pass(LOCK_POLICY.askAgainAfterMs);
    mockPhone.hidden = false;
    await tap('biometric-continue');
    await pass(LOCK_POLICY.promptSettleMs);
    expect(mockPhone.shown).toBe(1);
    expect(screen.queryByTestId('biometric-error')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    await answer({ success: true });
    await pass(0);
    expect(useApp.getState().biometric.enabled).toBe(true);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });
});
