/**
 * Simulator report 1 with the REAL router (expo-router's renderRouter, the real root / splash / app layouts and lock
 * screen, stubs for the rest):
 *  F5: with the app lock on, nothing of the content shows once the app leaves the foreground, and after more than 5
 *      minutes away the last screen (or a linked one) never shows before the lock — a plain return and a link;
 *      a short absence uncovers it again.
 *  F8: after the unlock the screen the lock replaced (the link) opens, not Home.
 *  F9: "Sign in with OTP or password" on the lock screen goes straight to the remembered organization's sign-in.
 */
import * as React from 'react';
import { Text } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { router } from 'expo-router';
import { gateRedirect } from '../ui/gateRoute';
import { actions, useApp } from '../core/app';
import { KEYS, kv } from '../core/storage';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
const mockAuth = { next: null as null | ((r: string) => void) };
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })),
  authenticateBiometric: jest.fn(() => new Promise((res) => (mockAuth.next = res))),
}));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(240_000);

/** More renders than this in one mount = the screens keep sending each other on (a loop). */
const RENDER_LIMIT = 60;
let renders = 0;
const counted = (C: React.ComponentType) =>
  function Counted() {
    renders += 1;
    if (renders > RENDER_LIMIT) throw new Error(`more than ${RENDER_LIMIT} renders: the redirects do not end`);
    return <C />;
  };
const stub = (name: string) =>
  counted(function Stub() {
    return <Text testID={`stub-${name}`}>{name}</Text>;
  });
const { Stack } = jest.requireActual('expo-router');
const real = (p: string) => jest.requireActual(p);
const routes = () => ({
  _layout: real('../app/_layout'),
  index: { default: counted(real('../app/index').default) },
  language: stub('language'),
  unlock: real('../app/unlock'),
  'account-state': stub('account-state'),
  maintenance: stub('maintenance'),
  'update-required': stub('update-required'),
  'dev-tools': stub('dev-tools'),
  '(auth)/_layout': real('../app/(auth)/_layout'),
  '(auth)/org-code': stub('org-code'),
  '(auth)/login': stub('login'),
  '(app)/_layout': { default: counted(real('../app/(app)/_layout').default) },
  '(app)/(tabs)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
  '(app)/(tabs)/index': stub('home'),
  '(app)/customer/[id]': stub('customer'),
  '(app)/customer-new': counted(function CustomerEdit() {
    const { id } = jest.requireActual('expo-router').useLocalSearchParams();
    return <Text testID="stub-customer-edit">{`edit:${id ?? 'new'}`}</Text>;
  }),
  '(app)/profile-confirm': stub('profile-confirm'),
  '(app)/location-disclosure': stub('location-disclosure'),
  '(app)/biometric-setup': stub('biometric-setup'),
});

const SCREENS = ['stub-home', 'stub-customer', 'stub-org-code', 'stub-login'];
/** what can be seen now: the screens and whether the cover is over them */
const seen = () => ({ screens: SCREENS.filter((i) => screen.queryByTestId(i)), cover: !!screen.queryByTestId('content-cover'), unlock: !!screen.queryByText(/locked/i) });
const wait = (ms = 300) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
/** Visible content: a screen of the app without the cover over it. */
const exposed = (v: ReturnType<typeof seen>) => !v.cover && (v.screens.includes('stub-customer') || v.screens.includes('stub-home'));

beforeAll(async () => {
  await warmUpReactNative();
  await kv.setItem(KEYS.language, 'en');
}, 60_000);
afterAll(stopApp);
let now = 1_000_000_000_000;
beforeEach(() => {
  jest.spyOn(actions, 'start').mockResolvedValue(undefined);
  jest.spyOn(actions, 'checkGate').mockImplementation(async () => useApp.getState().gate!);
  jest.spyOn(actions, 'resumePushOpen').mockResolvedValue(null);
  jest.spyOn(actions, 'syncTracking').mockResolvedValue(undefined as never);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  mockAuth.next = null;
});
afterEach(() => jest.restoreAllMocks());

async function signedInWithLock(url: string) {
  useApp.setState({
    gate: { kind: 'OK' } as never,
    gateChecked: true,
    locked: false,
    covered: false,
    authNotice: null,
    session: 'signedIn',
    storageUnavailable: false,
    needsProfileConfirm: false,
    disclosureDeferred: true,
    biometricOfferPending: false,
    pushNav: null,
    online: false,
    orgCode: 'DEMO',
    biometric: { available: true, kind: 'face', enabled: true },
  });
  renders = 0;
  const r = await renderRouter(routes() as never, { initialUrl: url });
  jest.useRealTimers();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  await wait();
  return r;
}
/** Goes to the background (iOS: inactive first), `minutes` pass, optionally a link opens meanwhile, comes back. */
async function away(minutes: number, link?: string) {
  const views: ReturnType<typeof seen>[] = [];
  act(() => actions.onAppState('inactive'));
  views.push(seen());
  act(() => actions.onAppState('background'));
  views.push(seen());
  now += minutes * 60_000;
  if (link) {
    await act(async () => router.push(link as never));
    views.push(seen());
  }
  act(() => actions.onAppState('active'));
  views.push(seen());
  for (let i = 0; i < 6; i++) {
    await wait(60);
    views.push(seen());
  }
  return views;
}

describe('F5: the content is covered while away and never shows before the lock', () => {
  it('a plain return after more than 5 minutes: covered from the moment it leaves, then the lock — the last screen never shows', async () => {
    const r = await signedInWithLock('/customer/c1');
    expect(seen()).toMatchObject({ screens: ['stub-customer'], cover: false });
    const views = await away(6);
    expect(views.slice(0, 2).every((v) => v.cover)).toBe(true); // the app switcher shows the cover
    expect(views.filter(exposed)).toEqual([]);
    expect(seen()).toMatchObject({ cover: false, unlock: true });
    r.unmount();
  });
  it('a link opened after more than 5 minutes: the linked screen never shows before the lock; after the unlock it opens (F8)', async () => {
    const r = await signedInWithLock('/');
    const views = await away(6, '/customer/c2');
    expect(views.filter(exposed)).toEqual([]);
    expect(seen().unlock).toBe(true);
    await act(async () => mockAuth.next?.('success'));
    await wait();
    expect(seen()).toMatchObject({ screens: ['stub-customer'], cover: false, unlock: false });
    r.unmount();
  });
  it('a short absence (no lock due): covered while away, the same screen again afterwards', async () => {
    const r = await signedInWithLock('/customer/c1');
    const views = await away(1);
    expect(views[1]!.cover).toBe(true);
    expect(seen()).toMatchObject({ screens: ['stub-customer'], cover: false, unlock: false });
    r.unmount();
  });
  it('without the app lock nothing is covered', async () => {
    const r = await signedInWithLock('/customer/c1');
    useApp.setState({ biometric: { available: true, kind: 'face', enabled: false } });
    const views = await away(6);
    expect(views.some((v) => v.cover)).toBe(false);
    expect(seen()).toMatchObject({ screens: ['stub-customer'], unlock: false });
    r.unmount();
  });
});

describe('review of da06dd6 (1): the screen after the unlock keeps its query parameters', () => {
  const editing = () => screen.queryByTestId('stub-customer-edit')?.props.children as string | undefined;
  it('the edit screen of a record (?id=) opens again with that record, not as an empty new one', async () => {
    const r = await signedInWithLock('/customer-new?id=c7');
    expect(editing()).toBe('edit:c7');
    await away(6);
    expect(seen().unlock).toBe(true);
    await act(async () => mockAuth.next?.('success'));
    await wait();
    expect(editing()).toBe('edit:c7');
    r.unmount();
  });
  it('a link with a query parameter opened while locked opens with it after the unlock', async () => {
    const r = await signedInWithLock('/');
    await away(6, '/customer-new?id=c8');
    expect(seen().unlock).toBe(true);
    await act(async () => mockAuth.next?.('success'));
    await wait();
    expect(editing()).toBe('edit:c8');
    r.unmount();
  });
});

describe('F9: signing in again from the lock screen', () => {
  it('goes straight to the remembered organization\'s sign-in, not to the organization code', () => {
    const s = { gate: { kind: 'OK' } as never, session: 'signedOut' as const, locked: false, notice: null, storageUnavailable: false };
    expect(gateRedirect({ ...s, orgKnown: true }, 'unlock')).toBe('/(auth)/login');
    expect(gateRedirect({ ...s, orgKnown: false }, 'unlock')).toBe('/(auth)/org-code');
    expect(gateRedirect({ ...s, orgKnown: true }, '(app)')).toBe('/(auth)/org-code');
  });
});
