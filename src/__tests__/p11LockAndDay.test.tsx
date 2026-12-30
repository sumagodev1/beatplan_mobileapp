/**
 * Phase 11 (owner's phone, 2026-12-29): the fingerprint was locked out after too many tries and the person ended up
 * signed out while checked in. c) the lock screen says what helps and keeps the person signed in; d) the questions
 * before a sign-out and the sign-in screens say that the day stays open and nothing is recorded.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import * as RN from 'react-native';
import { router } from 'expo-router';
import Unlock from '../app/unlock';
import Login from '../app/(auth)/login';
import OrgCode from '../app/(auth)/org-code';
import { actions, orgToday, useApp } from '../core/app';
import i18n from '../i18n';
import { useConfirmLogout } from '../ui/logout';
import { addDays } from '../core/calendar';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() }, Redirect: jest.fn(() => null), useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() }, setStatusBarStyle: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const realOS = RN.Platform.OS;
beforeAll(() => warmUpReactNative(), 30_000);
afterEach(() => {
  RN.Platform.OS = realOS;
  jest.useRealTimers();
  jest.restoreAllMocks();
  useApp.setState({ dayLeftOpen: null });
});

describe('c) too many tries on the lock screen', () => {
  async function lockedOut(os: 'android' | 'ios') {
    RN.Platform.OS = os;
    jest.useFakeTimers();
    useApp.setState({ session: 'signedIn', online: true, locked: true });
    const unlock = jest.spyOn(actions, 'unlock').mockResolvedValue('lockout');
    const out = jest.spyOn(actions, 'lockFallbackToLogin');
    (router.replace as jest.Mock).mockClear();
    const handlers: ((s: string) => void)[] = [];
    jest.spyOn(RN.AppState, 'addEventListener').mockImplementation(((_: string, h: (s: string) => void) => { handlers.push(h); return { remove: () => undefined }; }) as never);
    render(<Unlock />);
    await act(async () => undefined);
    return { unlock, out, away: () => act(async () => handlers.forEach((h) => h('background'))) };
  }
  const button = () => screen.getByTestId('unlock-button');

  it('Android: says what helps, counts the 30 seconds down, then lets the person try again; nobody is signed out', async () => {
    const { unlock, out } = await lockedOut('android');
    expect(screen.getByText(i18n.t('biometric.lockout'))).toBeTruthy();
    expect(screen.getByTestId('unlock-lockout-help')).toHaveTextContent(/PIN, pattern or password/);
    expect(button()).toHaveTextContent(i18n.t('biometric.tryAgainIn', { seconds: 30 }));
    await act(async () => fireEvent.press(button()));
    expect(unlock).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(button()).toHaveTextContent(i18n.t('biometric.tryAgainIn', { seconds: 20 }));
    await act(async () => jest.advanceTimersByTime(20_000));
    expect(button()).toHaveTextContent(i18n.t('biometric.unlock'));
    unlock.mockResolvedValue('success');
    await act(async () => fireEvent.press(button()));
    expect(unlock).toHaveBeenCalledTimes(2);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(out).not.toHaveBeenCalled();
  });

  it('back after unlocking the phone itself: no more waiting', async () => {
    const { away } = await lockedOut('android');
    await away();
    expect(button()).toHaveTextContent(i18n.t('biometric.unlock'));
  });

  it('iPhone: no countdown (the system names no time), the same help', async () => {
    await lockedOut('ios');
    expect(button()).toHaveTextContent(i18n.t('biometric.unlock'));
    expect(screen.getByTestId('unlock-lockout-help')).toBeTruthy();
  });

  it('cancelling the prompt again and again is no failed try', async () => {
    jest.spyOn(actions, 'unlock').mockResolvedValue('cancelled');
    useApp.setState({ session: 'signedIn', online: true, locked: true });
    render(<Unlock />);
    await act(async () => undefined);
    for (let i = 0; i < 4; i++) await act(async () => fireEvent.press(button()));
    expect(screen.queryByTestId('unlock-lockout-help')).toBeNull();
    expect(screen.queryByText(i18n.t('biometric.lockout'))).toBeNull();
  });
});

describe('d) signing out while checked in', () => {
  const none = { ops: 0, files: 0, samples: 0, drafts: 0 };
  it.each([[true, none], [true, { ...none, ops: 2 }], [true, null], [false, none]] as const)('"Log out" with the day open = %s, waiting work = %j', async (open, work) => {
    jest.spyOn(actions, 'dayOpen').mockResolvedValue(open);
    jest.spyOn(actions, 'pendingWork').mockImplementation(async () => { if (!work) throw new Error('x'); return work as never; });
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
    const h = await renderHook(() => useConfirmLogout());
    await act(async () => h.result.current.logout());
    expect(String(alert.mock.calls[0]![1]).includes(i18n.t('biometric.signInAgainDayOpen'))).toBe(open);
  });

  it('the sign-in screens say it, also after midnight, not two days later', async () => {
    useApp.setState({ session: 'signedOut', orgCode: 'DEMO', online: true, dayLeftOpen: orgToday() });
    const login = render(<Login />);
    expect(screen.getByTestId('day-left-open')).toHaveTextContent(i18n.t('auth.dayLeftOpen'));
    login.unmount();
    const org = render(<OrgCode />);
    expect(screen.getByTestId('day-left-open')).toBeTruthy();
    act(() => useApp.setState({ dayLeftOpen: addDays(orgToday(), -1) }));
    expect(screen.getByTestId('day-left-open')).toBeTruthy();
    act(() => useApp.setState({ dayLeftOpen: addDays(orgToday(), -2) }));
    expect(screen.queryByTestId('day-left-open')).toBeNull();
    org.unmount();
  });
});
