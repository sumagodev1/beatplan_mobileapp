/**
 * Simulator M2 / M3 — the force-update screen: only the server's store address (none hard-coded), the blocked-build
 * text, and "Check again" (the gatekeeper leaves the screen once the block is lifted).
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import i18n from '../i18n';
import { actions, useApp } from '../core/app';
import UpdateRequired from '../app/update-required';
import NotFound from '../app/+not-found';
import { router } from 'expo-router';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require('react-native-safe-area-context/jest/mock').default;
  return { ...m };
});
jest.mock('../core/db/database', () => ({ getDb: jest.fn(), wipeDatabase: jest.fn(), destroyDatabase: jest.fn() }));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'live', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));

beforeAll(() => warmUpReactNative(), 30_000);
afterEach(() => jest.restoreAllMocks());

it('no store address known: no made-up link, says how to update; Check again re-asks the server', async () => {
  useApp.setState({ gate: { kind: 'FORCE_UPDATE', reason: 'SERVER_REJECTED', storeUrl: '', latestVersionName: '' } });
  const check = jest.spyOn(actions, 'checkGate').mockResolvedValue({ kind: 'OK' });
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  render(<UpdateRequired />);
  expect(screen.queryByTestId('update-now')).toBeNull();
  expect(screen.getByTestId('update-store-unknown')).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByTestId('update-recheck')));
  expect(check).toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it('a blocked build says so and opens the server\'s store address', async () => {
  useApp.setState({ gate: { kind: 'FORCE_UPDATE', reason: 'BLOCKED_BUILD', storeUrl: 'https://store.example.invalid/beatplan', latestVersionName: '1.2.0' } });
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  render(<UpdateRequired />);
  expect(screen.getByText(i18n.t('gate.blockedBody'))).toBeTruthy();
  fireEvent.press(screen.getByTestId('update-now'));
  expect(open).toHaveBeenCalledWith('https://store.example.invalid/beatplan');
});

it('sim run 2 L4: the unsent count includes waiting task comments and files', async () => {
  useApp.setState({ gate: { kind: 'FORCE_UPDATE', reason: 'BELOW_MINIMUM', storeUrl: '', latestVersionName: '2' }, counts: { pending: 1, failed: 0, conflicts: 0, synced: 0 } as never, fileCounts: { pending: 1, failed: 1, missing: 0, held: 0 } });
  jest.spyOn(actions, 'queuedComments').mockResolvedValue([{}, {}] as never);
  render(<UpdateRequired />);
  expect(await screen.findByText(i18n.t('gate.pendingWarning', { count: 5 }))).toBeTruthy();
});

describe('simulator low: unknown link', () => {
  it('shows a page in the person\'s language with a way home (not "Unmatched Route")', async () => {
    render(<NotFound />);
    expect(screen.getByText(i18n.t('notFound.body'))).toBeTruthy();
    fireEvent.press(screen.getByText(i18n.t('notFound.home')));
    expect(router.replace).toHaveBeenCalledWith('/');
  });
});
