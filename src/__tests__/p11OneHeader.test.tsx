/**
 * Look on the simulator (2026-12-30): "My figures" stood under a second header of the system with its route name. Every
 * screen of the group draws its own header, so the system shows none — asked of the REAL layout for every route file
 * there is, so that a screen added later cannot bring a second one unnoticed (specs that render a screen alone never
 * show it).
 */
import { Text } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { router, Slot } from 'expo-router';
import { useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { warmUpReactNative } from '../testing/warmUp';
import AppLayout from '../app/(app)/_layout';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(240_000);

// No @types/node in this app: minimal typings for the two fs calls used here.
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as { readdirSync(p: string, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[]; readFileSync(p: string, enc: 'utf8'): string };

const ROOT = `${__dirname}/../app/(app)`;
const routesIn = (dir: string): string[] => fs.readdirSync(dir ? `${ROOT}/${dir}` : ROOT, { withFileTypes: true }).flatMap((e) => {
  const p = dir ? `${dir}/${e.name}` : e.name;
  if (e.isDirectory()) return e.name === '(tabs)' ? [] : routesIn(p);
  return e.name.endsWith('.tsx') && e.name !== '_layout.tsx' ? [p.replace(/\.tsx$/, '')] : [];
});
const ROUTES = routesIn('').sort();
/** Steps of the first start: no way back by design. */
const NO_WAY_BACK = ['biometric-setup', 'location-disclosure', 'profile-confirm'];

const stub = (name: string) => function Stub() {
  return <Text testID={`stub-${name}`}>{name}</Text>;
};
type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] | null } | string | null;
const HEADER = 'RNSScreenStackHeaderConfig';
/** The system headers in what is drawn (react-native-screens): title and whether it shows. */
function systemHeaders(n: Node | Node[]): { title: string; shown: boolean }[] {
  if (Array.isArray(n)) return n.flatMap(systemHeaders);
  if (!n || typeof n === 'string') return [];
  const mine = n.type === HEADER ? [{ title: String(n.props?.title), shown: !n.props?.hidden }] : [];
  return [...mine, ...systemHeaders((n.children ?? []) as Node[])];
}

beforeAll(() => warmUpReactNative(), 30_000);
// the app itself is never started here; expo-router's renderRouter leaves fake timers behind
afterAll(() => { jest.useRealTimers(); });

it('the system draws no header over any screen of the app', () => {
  useApp.setState({ session: 'signedIn', locked: false, needsProfileConfirm: false, storageUnavailable: false, bootstrap: demoBootstrap });
  renderRouter(
    {
      '(app)/_layout': AppLayout,
      '(app)/(tabs)/_layout': () => <Slot />,
      '(app)/(tabs)/index': stub('home'),
      ...Object.fromEntries(ROUTES.map((r) => [`(app)/${r}`, stub(r)])),
    },
    { initialUrl: '/' },
  );
  expect(ROUTES.length).toBeGreaterThan(50);
  const over: string[] = [];
  let seen = 0;
  for (const r of ROUTES) {
    act(() => router.push(`/${r.replace(/\[(\w+)\]/g, '$1-1').replace(/(^|\/)index$/, '')}` as never));
    expect(screen.getByTestId(`stub-${r}`, { includeHiddenElements: true })).toBeTruthy();
    const headers = systemHeaders(screen.toJSON() as Node);
    seen += headers.length;
    if (headers.some((h) => h.shown)) over.push(r);
    act(() => router.back());
  }
  expect(seen).toBeGreaterThan(0); // the check sees the system's headers at all
  expect(over).toEqual([]);
});

/** Every `<ScreenHeader …>` of a source as written, up to the end of the tag (a `>` inside braces is not the end). */
function headersIn(src: string): string[] {
  return src.split(/<ScreenHeader\b/).slice(1).map((rest) => {
    let depth = 0;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '{') depth++;
      else if (rest[i] === '}') depth--;
      else if (rest[i] === '>' && depth === 0) return rest.slice(0, i);
    }
    return rest;
  });
}
it('every screen brings its own header, and each of its headers has a way back', () => {
  const headers = ROUTES.map((r) => ({ r, tags: headersIn(fs.readFileSync(`${ROOT}/${r}.tsx`, 'utf8')) }));
  expect(headers.filter((h) => !h.tags.length).map((h) => h.r)).toEqual(NO_WAY_BACK);
  expect(headers.filter((h) => h.tags.some((tag) => !/\bonBack=/.test(tag))).map((h) => h.r)).toEqual([]);
});
it('the search for the way back finds a header without one', () => {
  expect(headersIn('<ScreenHeader title={a > b ? x : y}\n  onBack={() => go()} /><ScreenHeader title={t(1)}><B onBack={go} /></ScreenHeader>').map((tag) => /\bonBack=/.test(tag))).toEqual([true, false]);
});
