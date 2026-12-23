/**
 * Simulator run H6 / M13: the signature pad keeps vertical strokes (its sheet does not scroll and the pad never gives
 * the gesture away); sheets keep their title clear of the status bar / Dynamic Island.
 */
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { SignatureSheet } from '../ui/signaturePad';
import { Sheet } from '../ui/forms/pickers';
import { Button, ScreenHeader } from '../ui/components';
import { buildTheme } from '../ui/theme';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(() => ({})) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require('react-native-safe-area-context/jest/mock').default;
  return { ...m, useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) };
});
jest.mock('../core/db/database', () => ({ getDb: jest.fn(), wipeDatabase: jest.fn(), destroyDatabase: jest.fn() }));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

beforeAll(() => warmUpReactNative(), 30_000);

describe('simulator H6: signature strokes', () => {
  it('the sheet does not scroll and the pad never hands the gesture over; a vertical stroke stays one stroke', () => {
    render(<SignatureSheet visible title="Sign" onClose={() => undefined} onDone={() => undefined} request={{ purpose: 'VISIT_SIGNATURE' } as never} testID="sig" />);
    expect(screen.getByTestId('sig-scroll').props.scrollEnabled).toBe(false);
    const pad = screen.getByTestId('sig-pad');
    expect(pad.props.onResponderTerminationRequest()).toBe(false);
    expect(pad.props.onStartShouldSetResponderCapture({ nativeEvent: { touches: [{}] }, touchHistory: { touchBank: [], numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: 0 } })).toBe(true);
    const bank = [{ touchActive: true, startPageX: 0, startPageY: 0, startTimeStamp: 0, currentPageX: 0, currentPageY: 0, currentTimeStamp: 0, previousPageX: 0, previousPageY: 0, previousTimeStamp: 0 }];
    const ev = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y, touches: [{}], changedTouches: [] }, touchHistory: { touchBank: bank, numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: 0 } });
    fireEvent(pad, 'responderGrant', ev(10, 10));
    fireEvent(pad, 'responderMove', ev(10, 120));
    expect(screen.getByTestId('sig-clear').props.accessibilityState?.disabled).toBeFalsy();
  });
});

describe('simulator M13: sheets clear the Dynamic Island', () => {
  it('top padding follows the safe area, footer clears the home indicator; normal sheets still scroll', () => {
    render(<Sheet visible title="T" onClose={() => undefined} testID="s" footer={null}><Text>x</Text></Sheet>);
    const style = screen.getByTestId('s').props.style;
    expect(style.paddingTop).toBeGreaterThanOrEqual(59);
    expect(style.paddingBottom).toBe(34);
    expect(screen.getByTestId('s-scroll').props.scrollEnabled).toBe(true);
  });
});

describe('simulator M4: ghost buttons on the dark header are readable', () => {
  it('inside ScreenHeader a ghost button uses the on-hero colour; elsewhere the primary text colour', () => {
    const theme = buildTheme('light', null);
    render(
      <>
        <ScreenHeader title="Approvals"><Button testID="in-header" variant="ghost" title="Select" onPress={() => undefined} /></ScreenHeader>
        <Button testID="in-body" variant="ghost" title="Select" onPress={() => undefined} />
      </>,
    );
    const colour = (id: string) => screen.getByTestId(id).findAllByType(Text).find((n) => n.props.children === 'Select')!.props.style.color;
    expect(colour('in-header')).toBe(theme.onHero);
    expect(colour('in-body')).toBe(theme.primaryText);
  });
});
