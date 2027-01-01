/**
 * Emulator round of build 12, F2 (P11-M146): on Android an icon is a letter of a symbol font. It grew with the phone's text
 * size, its box did not, so from 130 % on it was cut off. Both keep the size the screen gives.
 * The library's own Android code runs here (Jest would take its iOS file).
 */
import { act, render, screen } from '@testing-library/react-native';
import { Platform, StyleSheet } from 'react-native';
import { Icon } from '../ui/icons';

jest.mock('expo-font', () => ({ loadAsync: jest.fn(async () => undefined) }));
jest.mock('../../node_modules/expo-symbols/build/utils', () => ({ getFont: () => ({ name: 'Symbols', font: 1 }) }));
jest.mock('expo-symbols', () => ({ SymbolView: jest.requireActual('../../node_modules/expo-symbols/build/SymbolView.js').SymbolView }));

type Drawn = { type: string; props: { allowFontScaling?: boolean; style: object }; children: Drawn[] | null };
const os = Platform.OS;
beforeEach(() => { Platform.OS = 'android'; });
afterEach(() => { Platform.OS = os; });

it.each([[16], [22], [32]])('Android, size %i: the symbol does not grow with the text, and its box has the same size', async (size) => {
  await render(<Icon name="bell" size={size} accessibilityLabel="Notifications" />);
  await act(async () => undefined);
  // what reaches the phone
  const box = screen.toJSON() as unknown as Drawn;
  const glyph = box.children![0]!;
  expect(glyph.type).toBe('Text');
  expect(glyph.props.allowFontScaling).toBe(false);
  expect(StyleSheet.flatten(glyph.props.style)).toMatchObject({ fontFamily: 'Symbols', fontSize: size, lineHeight: size });
  expect(StyleSheet.flatten(box.props.style)).toMatchObject({ width: size, height: size });
});

it('before the font is there the box already has its size', async () => {
  const { loadAsync } = jest.requireMock('expo-font') as { loadAsync: jest.Mock };
  loadAsync.mockImplementationOnce(() => new Promise(() => undefined));
  await render(<Icon name="bell" size={22} accessibilityLabel="Notifications" />);
  const box = screen.getByLabelText('Notifications');
  expect(box.children).toHaveLength(0);
  expect(StyleSheet.flatten(box.props.style)).toMatchObject({ width: 22, height: 22 });
});
