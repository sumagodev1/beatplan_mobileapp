/** Sim run 2 L1: a light sheet over the dark header shows dark status-bar text while open, then the screen's again. */
import { render } from '@testing-library/react-native';
import { Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Sheet } from '../ui/forms/pickers';
import { applyStatusBar } from '../ui/statusBar';

jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../core/db/database', () => ({ getDb: jest.fn(), wipeDatabase: jest.fn(), destroyDatabase: jest.fn() }));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: jest.fn(() => 'light') }));

test('open: dark text on the light sheet; closed: the screen style (light on the brand header) is back', async () => {
  applyStatusBar('light');
  const setStyle = StatusBar.setStyle as jest.Mock;
  setStyle.mockClear();
  const ui = (visible: boolean) => (
    <Sheet visible={visible} title="Signature" onClose={() => undefined} testID="s" footer={null}>
      <Text>x</Text>
    </Sheet>
  );
  const r = await render(ui(true));
  expect(setStyle).toHaveBeenLastCalledWith('dark', true);
  await r.rerender(ui(false));
  expect(setStyle).toHaveBeenLastCalledWith('light', true);
});
