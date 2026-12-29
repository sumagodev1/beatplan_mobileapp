/**
 * Review of da06dd6 (2): a native Modal is its own window above the root cover — sheets, the form's choice list, the
 * side menu and the permission sheet showed customer data in the app switcher / before the lock. Each draws the same
 * cover inside itself.
 */
import { Text } from 'react-native';
import { render, screen, within } from '@testing-library/react-native';
import { act } from 'react';
import { useApp } from '../core/app';
import { Sheet } from '../ui/forms/pickers';

// Same pattern as the other tests that read the source (no @types/node in this project).
type NodeFs = { readdirSync(p: string): string[]; readFileSync(p: string, enc: 'utf8'): string; statSync(p: string): { isDirectory(): boolean } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readdirSync, readFileSync, statSync } = require('fs') as NodeFs;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { join } = require('path') as { join(...p: string[]): string };
declare const __dirname: string;

jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require('react-native-safe-area-context/jest/mock').default;
  return { ...m, useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) };
});

const signedIn = { gate: { kind: 'OK' } as never, session: 'signedIn' as const, locked: false, authNotice: null, storageUnavailable: false, orgCode: 'DEMO' };

describe('an open sheet with the app lock on', () => {
  it('away (covered): the cover is drawn inside the sheet, over its content', () => {
    useApp.setState({ ...signedIn, covered: false });
    render(<Sheet visible title="Customer" onClose={() => undefined} testID="sheet" footer={null}><Text>Shree Ganesh Kirana</Text></Sheet>);
    expect(screen.queryByTestId('content-cover')).toBeNull();
    act(() => useApp.setState({ covered: true }));
    expect(screen.getByTestId('content-cover')).toBeTruthy();
    act(() => useApp.setState({ covered: false, locked: true }));
    expect(screen.getByTestId('content-cover')).toBeTruthy(); // the lock is due: still covered until it shows
    act(() => useApp.setState({ locked: false }));
    expect(screen.queryByTestId('content-cover')).toBeNull();
    expect(within(screen.getByTestId('sheet')).getByText('Shree Ganesh Kirana')).toBeTruthy();
  });
});

describe('every native Modal of the app draws the shared cover as its last child', () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        if (f !== '__tests__') walk(p);
      } else if (p.endsWith('.tsx')) files.push(p);
    }
  };
  walk(join(__dirname, '..'));
  const withModal = files.filter((f) => /<Modal\b/.test(readFileSync(f, 'utf8')));
  it('finds the four places (sheet, choice list, side menu, permission sheet)', () => {
    expect(withModal.map((f) => f.split('/src/')[1]).sort()).toEqual(['ui/devicePermission.tsx', 'ui/drawer.tsx', 'ui/forms/FormRenderer.tsx', 'ui/forms/pickers.tsx']);
  });
  it.each(withModal.map((f) => [f.split('/src/')[1], f]))('%s', (_n, f) => {
    const src = readFileSync(f as string, 'utf8');
    const opens = src.match(/<Modal\b/g)!.length;
    const lastChild = src.match(/<CoverInModal \/>\s*<\/Modal>/g)?.length ?? 0;
    expect(lastChild).toBe(opens);
  });
});
