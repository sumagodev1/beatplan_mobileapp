/**
 * Phase 10 Android report 1 (docs/generated/PHASE10_ANDROID_REPORT1.md), fixed in Phase 11 round 3.
 * K1: the keyboard covered fields and buttons on Android (New Outlet: Save hidden; sign-in ~60 px; the task comment
 * sheet). Simulator report 1 F4: iOS had the same fault and gets the same solution (p11r10Keyboard).
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import * as RN from 'react-native';
import { Screen } from '../ui/components';
import { actions, useApp } from '../core/app';
import Unlock from '../app/unlock';
import { router } from 'expo-router';
import i18n from '../i18n';
import { parseTrackingConfig, type TrackingConfig } from '../core/fieldwork/contract';
import { recordingIntervalSec, trackingSummary } from '../core/fieldwork/tracking';
import { backgroundConfigFor } from '../core/tracking/tracker';
import { useDevicePermission, useWhyText } from '../ui/devicePermission';
import { DrawerContext } from '../ui/drawerContext';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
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

  it('simulator report 1 F4: iOS gets the same measured area and offset (it had the same fault)', async () => {
    await newOutletLike('ios');
    await act(async () => fireEvent(screen.getByTestId('s-keyboard-area'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 600 } } }));
    expect(screen.UNSAFE_getByType(RN.KeyboardAvoidingView).props.keyboardVerticalOffset).toBe(120);
  });

  it('a full-screen sheet (task comment) ends above the keyboard — Android, and since F4 the iPhone too', async () => {
    for (const os of ['android', 'ios'] as const) {
      RN.Platform.OS = os;
      const view = render(<Sheet visible title="Comment" testID="sheet" onClose={() => undefined} footer={<RN.Text>Send</RN.Text>}><RN.TextInput testID="comment" /></Sheet>);
      await act(async () => new Promise((r) => setTimeout(r, 50))); // K4: on Android the sheet shows a frame later
      const before = flat(screen.getByTestId('sheet').props.style).paddingBottom as number;
      await act(async () => RN.DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { screenX: 0, screenY: 480, width: 400, height: 300 }, duration: 0 }));
      const after = flat(screen.getByTestId('sheet').props.style).paddingBottom as number;
      expect(after).toBe(os === 'android' ? before + 300 : Math.max(300, before));
      await act(async () => RN.DeviceEventEmitter.emit('keyboardDidHide', { endCoordinates: { screenX: 0, screenY: 800, width: 400, height: 0 }, duration: 0 }));
      expect(flat(screen.getByTestId('sheet').props.style).paddingBottom).toBe(before);
      view.unmount();
    }
  });
});

describe('K7: "Sign in with OTP or password" on the locked screen', () => {
  const work = { ops: 2, files: 1, samples: 0, drafts: 0 };
  function setUp(impact: { online: boolean; dayOpen: boolean; work: typeof work | null }) {
    useApp.setState({ session: 'signedIn', online: impact.online, locked: true });
    jest.spyOn(actions, 'unlock').mockResolvedValue('cancelled');
    jest.spyOn(actions, 'lockFallbackImpact').mockResolvedValue(impact);
    const out = jest.spyOn(actions, 'lockFallbackToLogin').mockResolvedValue(impact.online ? 'SIGNED_OUT' : 'OFFLINE');
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
    (router.replace as jest.Mock).mockClear();
    return { out, alert };
  }

  it('offline: nothing is signed out; the screen says that signing in needs the internet and that nothing changed', async () => {
    const { out, alert } = setUp({ online: false, dayOpen: true, work });
    render(<Unlock />);
    await act(async () => undefined); // the biometric prompt at open (cancelled)
    await act(async () => fireEvent.press(await screen.findByTestId('unlock-fallback')));
    expect(out).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByTestId('unlock-offline')).toHaveTextContent(/needs the internet/);
    expect(screen.getByTestId('unlock-button')).toBeTruthy(); // the offline unlock stays
  });

  it('online with an open day and unsent work: a warning first; Cancel keeps everything, "Sign in again" signs out', async () => {
    const { out, alert } = setUp({ online: true, dayOpen: true, work });
    render(<Unlock />);
    await act(async () => undefined); // the biometric prompt at open (cancelled)
    await act(async () => fireEvent.press(await screen.findByTestId('unlock-fallback')));
    expect(out).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alert.mock.calls[0] as [string, string, RN.AlertButton[]];
    expect(title).toBe(i18n.t('biometric.signInAgainTitle'));
    expect(body).toContain(i18n.t('biometric.signInAgainDayOpen'));
    expect(body).toMatch(/2 changes/);
    buttons.find((b) => b.style === 'cancel')?.onPress?.();
    expect(out).not.toHaveBeenCalled();
    await act(async () => buttons.find((b) => b.style !== 'cancel')?.onPress?.());
    expect(out).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/(auth)/login');
  });

  it('third review of 12f7f38 (must 2): unsent work that could not be checked → a warning that says so, never straight out', async () => {
    const { out, alert } = setUp({ online: true, dayOpen: false, work: null });
    render(<Unlock />);
    await act(async () => undefined); // the biometric prompt at open (cancelled)
    await act(async () => fireEvent.press(await screen.findByTestId('unlock-fallback')));
    expect(out).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![1]).toContain(i18n.t('biometric.signInAgainUnknown'));
  });

  it('round 5 (1): online but our server does not answer → the screen says so; the button is busy while it checks', async () => {
    const { out } = setUp({ online: true, dayOpen: false, work: { ops: 0, files: 0, samples: 0, drafts: 0 } });
    let answer!: (r: 'UNREACHABLE') => void;
    out.mockReturnValue(new Promise((r) => (answer = r)));
    render(<Unlock />);
    await act(async () => undefined); // the biometric prompt at open (cancelled)
    const button = await screen.findByTestId('unlock-fallback');
    await act(async () => {
      fireEvent.press(button); // not awaited: the server check is still running
    });
    expect(out).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('unlock-fallback')).toHaveProp('accessibilityState', expect.objectContaining({ busy: true }));
    await act(async () => answer('UNREACHABLE'));
    expect(screen.getByTestId('unlock-fallback')).toHaveProp('accessibilityState', expect.objectContaining({ busy: false }));
    expect(screen.getByTestId('unlock-unreachable')).toHaveTextContent(/cannot be reached/);
    expect(screen.queryByTestId('unlock-offline')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('round 5 (2): maintenance or a forced update announced → no help text, no sign-in screen (the gate screen opens)', async () => {
    const { out } = setUp({ online: true, dayOpen: false, work: { ops: 0, files: 0, samples: 0, drafts: 0 } });
    out.mockResolvedValue('BLOCKED');
    render(<Unlock />);
    await act(async () => undefined); // the biometric prompt at open (cancelled)
    await act(async () => fireEvent.press(await screen.findByTestId('unlock-fallback')));
    expect(out).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalledWith('/(auth)/login');
    expect(screen.queryByTestId('unlock-unreachable')).toBeNull();
    expect(screen.queryByTestId('unlock-offline')).toBeNull();
  });

  it('online with nothing open or waiting: signs in again straight away (as before)', async () => {
    const { out, alert } = setUp({ online: true, dayOpen: false, work: { ops: 0, files: 0, samples: 0, drafts: 0 } });
    render(<Unlock />);
    await act(async () => undefined); // the biometric prompt at open (cancelled)
    await act(async () => fireEvent.press(await screen.findByTestId('unlock-fallback')));
    expect(alert).not.toHaveBeenCalled();
    expect(out).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/(auth)/login');
  });
});

describe('K6: the location notice states the real recording interval of the active mode', () => {
  const config = (over: Partial<TrackingConfig> = {}): TrackingConfig =>
    parseTrackingConfig({
      mode: 'LIVE', periodicMinutes: 15, liveSeconds: 60, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: '09:00', trackingEnd: '19:00',
      workWindowOnly: true, mockLocationAction: 'FLAG', active: false, inactiveReason: 'NOT_CHECKED_IN',
      consent: { required: true, disclosureVersion: 'v1', policyHash: 'h1', accepted: false, acceptedAt: null }, uploadEveryMinutes: 1, batchMaxSamples: 500, serverTime: null,
      ...over,
    })!;
  const line = (c: TrackingConfig, os = 'android') => trackingSummary(c, os).find((l) => l.key.startsWith('interval')) ?? null;
  const said = (c: TrackingConfig, os = 'android', lng = 'en') => {
    const l = line(c, os);
    return l ? i18n.t(`tracking.line.${l.text ?? l.key}`, { ...l.params, lng }) : null;
  };

  it('Live: every 60 seconds (as recorded), not the periodic 15 minutes — in en, hi and mr', () => {
    expect(said(config())).toBe('Your location is recorded about every minute.');
    expect(said(config({ liveSeconds: 30 }))).toBe('Your location is recorded about every 30 seconds.');
    expect(said(config({ liveSeconds: 30 }), 'android', 'hi')).toBe('आपकी लोकेशन लगभग हर 30 सेकंड में दर्ज की जाती है।');
    expect(said(config({ liveSeconds: 30 }), 'android', 'mr')).toBe('तुमचे लोकेशन साधारण दर 30 सेकंदांनी नोंदवले जाते.');
    for (const c of [config(), config({ liveSeconds: 30 }), config({ liveSeconds: 5 })]) {
      expect(line(c)!.params.count).toBe(backgroundConfigFor(c, 'LIVE', { title: '', body: '' }).intervalSec % 60 === 0 ? backgroundConfigFor(c, 'LIVE', { title: '', body: '' }).intervalSec / 60 : backgroundConfigFor(c, 'LIVE', { title: '', body: '' }).intervalSec);
    }
    expect(said(config({ liveSeconds: 5 }))).toBe('Your location is recorded about every 10 seconds.'); // the tracker's floor
  });

  it('Periodic and geofence: the minutes the tracker uses (15 when the policy leaves it out); nothing for modes that do not record', () => {
    expect(said(config({ mode: 'PERIODIC', periodicMinutes: 10 }))).toBe('Your location is recorded about every 10 minutes.');
    expect(said(config({ mode: 'PERIODIC', periodicMinutes: 1 }))).toBe('Your location is recorded about every minute.');
    expect(said(config({ mode: 'PERIODIC', periodicMinutes: null }))).toBe('Your location is recorded about every 15 minutes.');
    expect(said(config({ mode: 'GEOFENCE', periodicMinutes: 20 }))).toBe('Your location is recorded about every 20 minutes.');
    expect(line(config({ mode: 'CHECKIN_ONLY' }))).toBeNull();
    expect(line(config({ mode: 'DISABLED' }))).toBeNull();
    expect(recordingIntervalSec(config({ mode: 'CHECKIN_ONLY' }))).toBeNull();
  });

  it('iPhone: by movement, at most as often as the active mode records', () => {
    expect(said(config(), 'ios')).toBe('On iPhone your location is recorded each time you move about 50 metres (at most about once a minute). While you stay in one place, nothing new is recorded.');
    expect(said(config({ mode: 'PERIODIC', periodicMinutes: 15 }), 'ios')).toContain('at most about every 15 minutes');
  });

  it('the permission explanation for background location names the same interval', () => {
    for (const [c, text] of [
      [config(), 'Your location is recorded about every minute.'],
      [config({ mode: 'GEOFENCE', periodicMinutes: 20 }), 'Your location is recorded about every 20 minutes.'],
    ] as const) {
      useApp.setState({ trackingConfig: c });
      const { result, unmount } = renderHook(() => useWhyText());
      expect(result.current('backgroundLocation')).toContain(text);
      unmount();
    }
    useApp.setState({ trackingConfig: config({ mode: 'PERIODIC', periodicMinutes: null }) });
    const { result, unmount } = renderHook(() => useWhyText());
    expect(result.current('backgroundLocation')).toBe(i18n.t('perm.why.backgroundPeriodic', { minutes: 15 }));
    unmount();
    useApp.setState({ trackingConfig: null });
  });
});

describe('K2 / K3: nothing ends behind the navigation bar on Android (edge-to-edge)', () => {
  const insets = jest.requireMock('react-native-safe-area-context').useSafeAreaInsets as jest.Mock;
  beforeEach(() => insets.mockReturnValue({ top: 24, bottom: 48, left: 0, right: 0 }));
  afterEach(() => insets.mockReturnValue({ top: 0, bottom: 0, left: 0, right: 0 }));

  function Probe() {
    const gate = useDevicePermission('camera');
    return (
      <>
        <RN.Text testID="probe" onPress={() => void gate.ensure()}>go</RN.Text>
        {gate.sheet}
      </>
    );
  }
  it('K2: the permission explanation keeps "Not now" above the navigation bar; iOS unchanged', async () => {
    for (const [os, bottom] of [['android', 24 + 48], ['ios', 24]] as const) {
      RN.Platform.OS = os;
      const dev = createMockAdapters();
      dev.permissions.set('camera', { state: 'undetermined', canAskAgain: true });
      setNativeAdapters(dev);
      const view = render(<Probe />);
      await act(async () => fireEvent.press(screen.getByTestId('probe')));
      expect(flat(screen.getByTestId('perm-sheet-rationale').props.style).paddingBottom).toBe(bottom);
      view.unmount();
    }
  });

  const contentBottom = () => flat(screen.UNSAFE_getByType(RN.ScrollView).props.contentContainerStyle).paddingBottom;
  it('K3: a screen without a footer ends its last line above the navigation bar; not in the tabs, not with a footer, not on iOS', () => {
    RN.Platform.OS = 'android';
    let view = render(<Screen testID="s"><RN.Text>last line</RN.Text></Screen>);
    expect(contentBottom()).toBe(32 + 48);
    view.unmount();
    view = render(<DrawerContext.Provider value={{ open: () => undefined, close: () => undefined, isOpen: false }}><Screen testID="s"><RN.Text>tab</RN.Text></Screen></DrawerContext.Provider>);
    expect(contentBottom()).toBe(32); // the tab bar keeps the inset
    view.unmount();
    view = render(<Screen testID="s" footer={<RN.Text>Save</RN.Text>}><RN.Text>x</RN.Text></Screen>);
    expect(contentBottom()).toBe(16); // the footer keeps it
    view.unmount();
    RN.Platform.OS = 'ios';
    view = render(<Screen testID="s"><RN.Text>last line</RN.Text></Screen>);
    expect(contentBottom()).toBe(32);
    view.unmount();
  });
});

describe('K4: a light full-screen sheet gets dark status-bar text before its window exists (Android)', () => {
  const { StatusBar } = jest.requireMock('expo-status-bar') as { StatusBar: { setStyle: jest.Mock } };
  it('Android: the Modal shows only after the colour is set; iOS shows it at once', async () => {
    RN.Platform.OS = 'android';
    StatusBar.setStyle.mockClear();
    const order: string[] = [];
    StatusBar.setStyle.mockImplementation((style: string) => void order.push(`style:${style}`));
    const view = render(<Sheet visible title="Date" testID="sheet" onClose={() => undefined} footer={<RN.Text>OK</RN.Text>}><RN.Text>x</RN.Text></Sheet>);
    const modal = () => screen.UNSAFE_getByType(RN.Modal).props.visible as boolean;
    order.push(`modal:${modal()}`);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    order.push(`modal:${modal()}`);
    expect(order).toEqual(['style:dark', 'modal:false', 'modal:true']);
    view.unmount();
    expect(StatusBar.setStyle).toHaveBeenLastCalledWith('auto', true); // the screen's style back
    RN.Platform.OS = 'ios';
    render(<Sheet visible title="Date" testID="sheet" onClose={() => undefined} footer={<RN.Text>OK</RN.Text>}><RN.Text>x</RN.Text></Sheet>);
    expect(screen.UNSAFE_getByType(RN.Modal).props.visible).toBe(true);
    StatusBar.setStyle.mockImplementation(() => undefined);
  });
});

describe('seen once: the locked screen under Home after signing in again', () => {
  it('reached while not locked (back from Home), it does not show "locked" or ask for the fingerprint: it leaves', async () => {
    const { Redirect } = jest.requireMock('expo-router') as { Redirect: jest.Mock };
    const unlock = jest.spyOn(actions, 'unlock');
    Redirect.mockClear();
    useApp.setState({ session: 'signedIn', locked: false });
    const view = render(<Unlock />);
    expect(screen.queryByTestId('unlock-screen')).toBeNull();
    expect(Redirect.mock.calls.at(-1)![0]).toEqual({ href: actions.nextRoute() });
    expect(unlock).not.toHaveBeenCalled();
    view.unmount();
    useApp.setState({ session: 'signedOut', locked: false });
    render(<Unlock />);
    expect(Redirect.mock.calls.at(-1)![0]).toEqual({ href: '/' });
    unlock.mockRestore();
  });
});
