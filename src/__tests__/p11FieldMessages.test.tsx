/**
 * Release test 230ef76 (emulator): after an empty attempt, a field's red message goes as soon as that field changes,
 * not only at the next attempt — sign-in (one-time code and password), organization code, one-time code, forgot and
 * reset password. A field left untouched keeps its message.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n from '../i18n';
import { useApp } from '../core/app';
import Login from '../app/(auth)/login';
import OrgCode from '../app/(auth)/org-code';
import Otp from '../app/(auth)/otp';
import ForgotPassword from '../app/(auth)/forgot-password';
import ResetPassword from '../app/(auth)/reset-password';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) }, useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({ mobile: '9876543210' })), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() }, setStatusBarStyle: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

beforeAll(async () => {
  await warmUpReactNative();
  await i18n.changeLanguage('en');
});
beforeEach(() => useApp.setState({ online: true, orgCode: 'DEMO' }));

const alerts = () => screen.queryAllByRole('alert').map((n) => n.props.children as string);
const attempt = async (id: string) => act(async () => fireEvent.press(screen.getByTestId(id)));
const type = async (id: string, v: string) => act(async () => fireEvent.changeText(screen.getByTestId(id), v));

describe('a field message goes when that field changes', () => {
  it('password sign-in: each field on its own', async () => {
    useApp.setState({ loginMethods: ['PASSWORD'] });
    render(<Login />);
    await attempt('password-sign-in');
    expect(alerts()).toHaveLength(2);
    await type('identifier-input', '9876543210');
    expect(alerts()).toHaveLength(1);
    await type('password-input', 'x');
    expect(alerts()).toHaveLength(0);
  });
  it('one-time code sign-in: the mobile number', async () => {
    useApp.setState({ loginMethods: ['OTP'] });
    render(<Login />);
    await attempt('send-otp');
    expect(alerts()).toHaveLength(1);
    await type('mobile-input', '98');
    expect(alerts()).toHaveLength(0);
  });
  it('organization code', async () => {
    useApp.setState({ orgCode: null });
    render(<OrgCode />);
    await type('org-code-input', '');
    await attempt('org-code-continue');
    expect(alerts()).toHaveLength(1);
    await type('org-code-input', 'D');
    expect(alerts()).toHaveLength(0);
  });
  it('one-time code', async () => {
    render(<Otp />);
    await attempt('verify-otp');
    expect(alerts()).toHaveLength(1);
    await type('otp-input', '1');
    expect(alerts()).toHaveLength(0);
  });
  it('forgot password: the mobile number', async () => {
    render(<ForgotPassword />);
    await attempt('forgot-send');
    expect(alerts()).toHaveLength(1);
    await type('forgot-mobile-input', '9');
    expect(alerts()).toHaveLength(0);
  });
  it('reset password: the code alone; the new password also clears the confirmation', async () => {
    render(<ResetPassword />);
    await attempt('reset-submit');
    const before = alerts().length;
    expect(before).toBeGreaterThanOrEqual(2);
    await type('reset-otp-input', '1');
    expect(alerts().length).toBe(before - 1);
    await type('new-password-input', 'a');
    expect(alerts()).toHaveLength(0);
  });
});
