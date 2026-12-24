/** Sim run 2 L1: a light sheet over the dark header shows dark status-bar text while open, then the screen's again. */
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Sheet } from '../ui/forms/pickers';
import { applyStatusBar } from '../ui/statusBar';
import i18n from '../i18n';
import { VisitFormSection, type VisitFormState } from '../ui/visitForm';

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

test('sim run 2 L4: an older form copy says "connect" only offline; online it offers to try again', async () => {
  const retry = jest.fn();
  const state = {
    need: { key: 'visit_order', required: false }, status: 'READY', form: { key: 'visit_order', version: 1, labels: { en: 'Order' }, schema: { schemaVersion: 1, fields: [] } },
    schema: { schemaVersion: 1, fields: [] }, masters: {}, session: { ready: true, restored: false, staleBase: false, fileCtx: null, values: {}, set: jest.fn() }, newer: true, retry,
  } as unknown as VisitFormState;
  const r = await render(<VisitFormSection state={state} showErrors={false} today="2026-12-23" online />);
  expect(screen.getByTestId('visit-form-older-copy')).toHaveTextContent(i18n.t('visitForm.olderCopyOnline'));
  fireEvent.press(screen.getByTestId('visit-form-update'));
  expect(retry).toHaveBeenCalled();
  await r.rerender(<VisitFormSection state={state} showErrors={false} today="2026-12-23" online={false} />);
  expect(screen.getByTestId('visit-form-older-copy')).toHaveTextContent(i18n.t('visitForm.olderCopy'));
  expect(screen.queryByTestId('visit-form-update')).toBeNull();
});

describe('sim run 2 L6: very large text', () => {
  it('a number keeps its word (dates, times, minutes); punctuation may still wrap', () => {
    const { keepTogether } = jest.requireActual('../i18n') as typeof import('../i18n');
    expect(keepTogether('Wed, 23 Dec')).toBe('Wed, 23\u00A0Dec');
    expect(keepTogether('10:30 AM')).toBe('10:30\u00A0AM');
    expect(keepTogether('Dec 23')).toBe('Dec\u00A023');
    expect(keepTogether('बुध, २३ दिस')).toBe('बुध, २३\u00A0दिस');
  });
  it('the count bubble does not grow with the text size (its number was clipped)', async () => {
    const { CountBadge } = jest.requireActual('../ui/components') as typeof import('../ui/components');
    await render(<CountBadge count={3} border="#000" testID="b" />);
    const txt = screen.getByText('3');
    expect(txt.props.allowFontScaling).toBe(false);
    expect(txt.props.numberOfLines).toBe(1);
  });
});
