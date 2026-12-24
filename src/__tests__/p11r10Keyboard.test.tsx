/**
 * Simulator report 1, F4: the iPhone keyboard covered Save in New Outlet and the button that finishes a visit (P11-M25
 * fixed Android only). One solution for both platforms: every Screen that avoids the keyboard knows where its area
 * starts in the window; every full-screen sheet ends above the keyboard. Small screens and large text included;
 * Android stays as it was.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as RN from 'react-native';
import { KEYBOARD_ROOM_BELOW, Screen } from '../ui/components';
import { Sheet } from '../ui/forms/pickers';
import * as keyboard from '../ui/keyboard';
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
  jest.restoreAllMocks();
});
const flat = (st: unknown): Record<string, unknown> => (Array.isArray(st) ? Object.assign({}, ...st.map(flat)) : ((st as Record<string, unknown>) ?? {}));
type Kav = { _onLayout(e: unknown): Promise<void>; _onKeyboardChange(e: unknown): void; _updateBottomIfNecessary(): Promise<void>; state: { bottom: number } };

/** What lies under the keyboard for a Screen with the dark header and a footer whose area starts `top` down the window. */
async function coveredPart(os: 'ios' | 'android', top: number, areaHeight: number, keyboardTop: number) {
  RN.Platform.OS = os;
  jest.spyOn(keyboard, 'measureWindowY').mockImplementation((_v, done) => done(top));
  const view = render(<Screen testID="s" header={<RN.Text>New Outlet</RN.Text>} footer={<RN.Text>Save</RN.Text>}><RN.TextInput testID="address" /></Screen>);
  const area = screen.queryByTestId('s-keyboard-area');
  if (area) await act(async () => fireEvent(area, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: areaHeight } } }));
  const kav = screen.UNSAFE_getByType(RN.KeyboardAvoidingView);
  const inst = kav.instance as unknown as Kav;
  await act(async () => {
    await inst._onLayout({ persist() {}, nativeEvent: { layout: { x: 0, y: 0, width: 390, height: areaHeight } } });
    inst._onKeyboardChange({ endCoordinates: { screenX: 0, screenY: keyboardTop, width: 390, height: 300 }, duration: 0 });
    await inst._updateBottomIfNecessary();
  });
  const out = { offset: kav.props.keyboardVerticalOffset as number | undefined, bottom: inst.state.bottom, measured: !!area };
  view.unmount();
  return out;
}

describe('F4: Screens with a footer', () => {
  it('iPhone 16 Pro: the area starts below the header (250 pt) — Save ends right above the keyboard', async () => {
    // window 852 pt; area 250 … 818 (home indicator below); keyboard top at 516: 250 + 568 − 516 = 302 lie under it
    expect(await coveredPart('ios', 250, 568, 516)).toEqual({ offset: 250, bottom: 302, measured: true });
  });
  it('a small iPhone (SE, 667 pt) with large text (taller header): the same rule, nothing left under the keyboard', async () => {
    expect(await coveredPart('ios', 300, 333, 451)).toEqual({ offset: 300, bottom: 182, measured: true });
  });
  it('Android stays as it was (K1)', async () => {
    expect(await coveredPart('android', 120, 600, 400)).toEqual({ offset: 120, bottom: 320, measured: true });
  });
  it('an iPhone Screen without a footer keeps the scroll view\'s own keyboard insets (no second adjustment)', () => {
    RN.Platform.OS = 'ios';
    render(<Screen testID="s" header={<RN.Text>Sign in</RN.Text>}><RN.TextInput testID="otp" /></Screen>);
    expect(screen.UNSAFE_queryByType(RN.KeyboardAvoidingView)).toBeNull();
    expect(screen.UNSAFE_getByType(RN.ScrollView).props.automaticallyAdjustKeyboardInsets).toBe(true);
  });
});

describe('F4: iPhone Screens without a footer (a note field and its button)', () => {
  it('the focused field is scrolled up with the scroll view\'s window position and room for a button below it', async () => {
    RN.Platform.OS = 'ios';
    jest.spyOn(keyboard, 'measureWindowY').mockImplementation((_v, done) => done(330));
    render(<Screen testID="s" header={<RN.Text>Task details</RN.Text>}><RN.TextInput testID="note" multiline /></Screen>);
    const sv = screen.UNSAFE_getByType(RN.ScrollView).instance as unknown as { scrollResponderScrollNativeHandleToKeyboard: jest.Mock };
    sv.scrollResponderScrollNativeHandleToKeyboard = jest.fn();
    const field = { focused: true };
    jest.spyOn(RN.TextInput.State, 'currentlyFocusedInput').mockReturnValue(field as never);
    await act(async () => RN.DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { screenX: 0, screenY: 516, width: 390, height: 336 }, duration: 0 }));
    expect(sv.scrollResponderScrollNativeHandleToKeyboard).toHaveBeenCalledWith(field, 330 + KEYBOARD_ROOM_BELOW, true);
  });
  it('nothing focused: nothing scrolls', async () => {
    RN.Platform.OS = 'ios';
    render(<Screen testID="s" header={<RN.Text>Task details</RN.Text>}><RN.TextInput testID="note" /></Screen>);
    const sv = screen.UNSAFE_getByType(RN.ScrollView).instance as unknown as { scrollResponderScrollNativeHandleToKeyboard: jest.Mock };
    sv.scrollResponderScrollNativeHandleToKeyboard = jest.fn();
    jest.spyOn(RN.TextInput.State, 'currentlyFocusedInput').mockReturnValue(null as never);
    await act(async () => RN.DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { screenX: 0, screenY: 516, width: 390, height: 336 }, duration: 0 }));
    expect(sv.scrollResponderScrollNativeHandleToKeyboard).not.toHaveBeenCalled();
  });
});

describe('F4: full-screen sheets (task comment, signature, pickers)', () => {
  it('on the iPhone the sheet ends above the keyboard; when it goes, the home indicator\'s padding is back', async () => {
    RN.Platform.OS = 'ios';
    render(<Sheet visible title="Comment" testID="sheet" onClose={() => undefined} footer={<RN.Text>Send</RN.Text>}><RN.TextInput testID="comment" /></Sheet>);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    const before = flat(screen.getByTestId('sheet').props.style).paddingBottom as number;
    await act(async () => RN.DeviceEventEmitter.emit('keyboardWillShow', { endCoordinates: { screenX: 0, screenY: 516, width: 390, height: 336 }, duration: 0 }));
    expect(flat(screen.getByTestId('sheet').props.style).paddingBottom).toBe(Math.max(336, before));
    await act(async () => RN.DeviceEventEmitter.emit('keyboardWillHide', { endCoordinates: { screenX: 0, screenY: 852, width: 390, height: 0 }, duration: 0 }));
    expect(flat(screen.getByTestId('sheet').props.style).paddingBottom).toBe(before);
  });
  it('the padding rule: iOS the keyboard (it includes the home indicator), Android keyboard + navigation bar', () => {
    expect(keyboard.sheetBottomPadding(34, 336, 'ios')).toBe(336);
    expect(keyboard.sheetBottomPadding(34, 0, 'ios')).toBe(34);
    expect(keyboard.sheetBottomPadding(48, 300, 'android')).toBe(348);
  });
});
