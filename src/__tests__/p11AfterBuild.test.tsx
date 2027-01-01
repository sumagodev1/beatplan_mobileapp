/**
 * Phase 11, found on the emulator and the owner's phone, after the first build:
 *  - 15-minute interval: behind the screen the first position after a start was held until the next one came;
 *  - the app lock was called "face recognition" on a phone unlocked by fingerprint;
 *  - "no camera" came up under the permission sheet that was still closing.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { Alert, Platform, Pressable } from 'react-native';
import { getBiometricCapability } from '../core/security/biometric';
import { expoTaskOptions } from '../core/native/expo/backgroundLocation';
import { createMockAdapters, type MockPermissions } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundConfig } from '../core/native/types';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { useCapture } from '../ui/fieldwork';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-local-authentication', () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  supportedAuthenticationTypesAsync: jest.fn(async () => []),
}));

const realOS = Platform.OS;
beforeAll(warmUpReactNative, 60_000);
afterEach(() => {
  Platform.OS = realOS;
  setNativeAdapters(null);
  jest.restoreAllMocks();
});

describe('how long the system may hold a position back', () => {
  const config = (intervalSec: number, mode: BackgroundConfig['mode'] = 'PERIODIC') => ({ mode, intervalSec, distanceFilterM: 50, accuracy: 'HIGH', notificationTitle: 't', notificationBody: 'b' }) as BackgroundConfig;
  it.each([60, 600, 900, 1200])('Android, every %i s: not at all — a position a minute or more apart gains nothing from waiting', (sec) => {
    expect(expoTaskOptions(config(sec), 'android').deferredUpdatesInterval).toBe(0);
  });
  it('Android live (30 s) and iPhone: as before', () => {
    expect(expoTaskOptions(config(30, 'LIVE'), 'android').deferredUpdatesInterval).toBe(30_000);
    expect(expoTaskOptions(config(900), 'ios').deferredUpdatesInterval).toBe(60_000);
  });
});

it.each([
  ['android', [1, 2], 'generic'], // the phone only says what it could do, not what was set up
  ['android', [1], 'fingerprint'],
  ['android', [2], 'face'],
  ['ios', [2], 'face'],
  ['ios', [1], 'fingerprint'],
] as const)('name of the app lock, %s with types %j: %s', async (os, types, kind) => {
  Platform.OS = os;
  (LocalAuthentication.supportedAuthenticationTypesAsync as jest.Mock).mockResolvedValue([...types]);
  expect(await getBiometricCapability()).toEqual({ available: true, kind, enrolment: 'SOME' });
});

it('no camera, found out by the permission question: said once the sheet has closed', async () => {
  const mocks = createMockAdapters();
  setNativeAdapters(mocks);
  const perms = mocks.permissions as MockPermissions;
  perms.set('camera', { state: 'undetermined', canAskAgain: true });
  jest.spyOn(perms, 'request').mockImplementation(async () => {
    perms.set('camera', { state: 'unavailable', canAskAgain: false });
    return { state: 'unavailable', canAskAgain: false };
  });
  const closedFor: number[] = [];
  let closedAt = 0;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => void closedFor.push(performance.now() - closedAt));
  function Screen() {
    const { capture, sheet } = useCapture();
    return <><Pressable testID="shoot" onPress={() => void capture({ source: 'camera', purpose: 'ATTENDANCE_SELFIE' })} />{sheet}</>;
  }
  render(<Screen />);
  await act(async () => { fireEvent.press(screen.getByTestId('shoot')); });
  await act(async () => { fireEvent.press(await screen.findByTestId('perm-sheet-primary-camera')); });
  closedAt = performance.now();
  expect(screen.queryByTestId('perm-sheet-primary-camera')).toBeNull();
  expect(alert).not.toHaveBeenCalled();
  await act(async () => new Promise((r) => setTimeout(r, 700)));
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith(i18n.t('media.refusedTitle'), i18n.t('media.refused.NO_CAMERA'), expect.any(Array), { cancelable: false });
  expect(closedFor[0]).toBeGreaterThan(300);
});
