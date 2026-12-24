/**
 * Phase 10 Android report 1 (docs/generated/PHASE10_ANDROID_REPORT1.md), fixed in Phase 11 round 3.
 * K1: the keyboard covered fields and buttons on Android (New Outlet: Save hidden; sign-in ~60 px; the task comment
 * sheet). iOS must not change.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as RN from 'react-native';
import { Screen } from '../ui/components';
import { Sheet } from '../ui/forms/pickers';
import * as keyboard from '../ui/keyboard';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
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

describe('K1: the keyboard on Android', () => {
  /** A screen with the dark header and a footer (New Outlet). The keyboard area starts 120 dp down the window. */
  async function newOutletLike(os: 'android' | 'ios') {
    RN.Platform.OS = os;
    jest.spyOn(keyboard, 'measureWindowY').mockImplementation((_v, done) => done(120));
    render(<Screen testID="s" header={<RN.Text>Header</RN.Text>} footer={<RN.Text>Save</RN.Text>}><RN.TextInput testID="address" /></Screen>);
    const kav = screen.UNSAFE_getByType(RN.KeyboardAvoidingView);
    return kav;
  }

  it('Android: the keyboard-avoiding area knows where it starts in the window, so Save ends right above the keyboard', async () => {
    const kav = await newOutletLike('android');
    await act(async () => fireEvent(screen.getByTestId('s-keyboard-area'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 600 } } }));
    expect(screen.UNSAFE_getByType(RN.KeyboardAvoidingView).props.keyboardVerticalOffset).toBe(120);
    // the window is 800 dp: the area runs from 120 to 720 (navigation bar below); the keyboard's top is at 400
    const inst = screen.UNSAFE_getByType(RN.KeyboardAvoidingView).instance as unknown as Kav;
    await act(async () => {
      await inst._onLayout({ persist() {}, nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 600 } } });
      inst._onKeyboardChange({ endCoordinates: { screenX: 0, screenY: 400, width: 400, height: 320 }, duration: 0 });
      await inst._updateBottomIfNecessary();
    });
    // what lies under the keyboard: 120 + 600 − 400 = 320 (without the offset only 200: Save stayed covered)
    expect(inst.state.bottom).toBe(320);
    expect(kav).toBeTruthy();
  });

  it('iOS is unchanged: no measured area, no offset', async () => {
    await newOutletLike('ios');
    expect(screen.queryByTestId('s-keyboard-area')).toBeNull();
    expect(screen.UNSAFE_getByType(RN.KeyboardAvoidingView).props.keyboardVerticalOffset).toBeUndefined();
    expect(keyboard.measureWindowY).not.toHaveBeenCalled();
  });

  it('Android: a full-screen sheet (task comment) ends above the keyboard; iOS keeps its padding', async () => {
    for (const os of ['android', 'ios'] as const) {
      RN.Platform.OS = os;
      const view = render(<Sheet visible title="Comment" testID="sheet" onClose={() => undefined} footer={<RN.Text>Send</RN.Text>}><RN.TextInput testID="comment" /></Sheet>);
      const before = flat(screen.getByTestId('sheet').props.style).paddingBottom as number;
      await act(async () => RN.DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { screenX: 0, screenY: 480, width: 400, height: 300 }, duration: 0 }));
      const after = flat(screen.getByTestId('sheet').props.style).paddingBottom as number;
      expect(after).toBe(os === 'android' ? before + 300 : before);
      await act(async () => RN.DeviceEventEmitter.emit('keyboardDidHide', { endCoordinates: { screenX: 0, screenY: 800, width: 400, height: 0 }, duration: 0 }));
      expect(flat(screen.getByTestId('sheet').props.style).paddingBottom).toBe(before);
      view.unmount();
    }
  });
});
