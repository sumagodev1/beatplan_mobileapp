/**
 * Review of 5f6e767 (6): the REAL router (expo-router's renderRouter) with the real root, splash and app layouts and
 * stubs for the other screens, over every combination of version gate, app lock, account notice, session and
 * unreadable storage, opened at the splash, through a link into the app and at the lock screen. Each must come to
 * rest on the one screen it belongs on, within a few redirects — the mocked router missed endless redirects twice
 * (maintenance ↔ lock, "/" ↔ "/(app)/(tabs)").
 */
import * as React from 'react';
import { Text } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { actions, useApp } from '../core/app';
import { KEYS, kv } from '../core/storage';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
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
  unlock: stub('unlock'),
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
  '(app)/profile-confirm': stub('profile-confirm'),
  '(app)/location-disclosure': stub('location-disclosure'),
  '(app)/biometric-setup': stub('biometric-setup'),
});
const SCREENS = ['storage-unavailable', 'stub-home', 'stub-customer', 'stub-org-code', 'stub-login', 'stub-unlock', 'stub-dev-tools', 'stub-maintenance', 'stub-update-required', 'stub-account-state', 'stub-language', 'stub-location-disclosure', 'stub-biometric-setup', 'stub-profile-confirm'];
const shown = () => SCREENS.filter((i) => screen.queryByTestId(i));

type Gate = 'OK' | 'MAINTENANCE' | 'FORCE_UPDATE';
type Session = 'signedIn' | 'signedOut' | 'unknown';
type Combo = { gate: Gate; locked: boolean; notice: boolean; session: Session; storage: boolean; url: string };
/** Where a combination must come to rest (null: the splash's waiting view, no screen). */
function expected(c: Combo): string | null {
  if (c.gate === 'FORCE_UPDATE') return 'stub-update-required';
  if (c.gate === 'MAINTENANCE') return 'stub-maintenance';
  if (c.storage) return 'storage-unavailable';
  if (c.notice) return 'stub-account-state';
  if (c.session === 'signedIn' && c.locked) return 'stub-unlock';
  if (c.session === 'signedOut') return 'stub-org-code';
  if (c.url === '/unlock') return 'stub-unlock'; // signed in and unlocked (or a start not finished): the screen itself moves on
  if (c.session === 'unknown') return null;
  return c.url === '/' ? 'stub-home' : 'stub-customer';
}

beforeAll(async () => {
  await warmUpReactNative();
  await kv.setItem(KEYS.language, 'en');
}, 60_000);
afterAll(stopApp);
beforeEach(() => {
  jest.spyOn(actions, 'start').mockResolvedValue(undefined);
  jest.spyOn(actions, 'checkGate').mockImplementation(async () => useApp.getState().gate!);
  jest.spyOn(actions, 'resumePushOpen').mockResolvedValue(null);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

async function land(c: Combo) {
  useApp.setState({
    gate: { kind: c.gate, ...(c.gate === 'OK' ? {} : { latestBuild: 9 }) } as never,
    gateChecked: true,
    locked: c.locked,
    authNotice: c.notice ? ({ code: 'SESSION_EXPIRED' } as never) : null,
    session: c.session,
    storageUnavailable: c.storage,
    needsProfileConfirm: false,
    disclosureDeferred: true,
    biometricOfferPending: false,
    pushNav: null,
  });
  renders = 0;
  const r = await renderRouter(routes() as never, { initialUrl: c.url });
  jest.useRealTimers();
  await act(async () => {
    await new Promise((res) => setTimeout(res, 400));
  });
  const result = { renders, shown: shown() };
  r.unmount();
  return result;
}

const GATES: Gate[] = ['OK', 'MAINTENANCE', 'FORCE_UPDATE'];
describe.each(GATES)('gate %s', (gate) => {
  it('every combination of lock, notice, session and storage, from the splash, a link and the lock screen', async () => {
    const wrong: string[] = [];
    for (const locked of [false, true])
      for (const notice of [false, true])
        for (const session of ['signedIn', 'signedOut', 'unknown'] as Session[])
          for (const storage of [false, true])
            for (const url of ['/', '/customer/c1', '/unlock']) {
              const c: Combo = { gate, locked, notice, session, storage, url };
              const got = await land(c);
              const want = expected(c);
              const ok = got.renders <= RENDER_LIMIT && (want === null ? got.shown.length === 0 : got.shown.length === 1 && got.shown[0] === want);
              if (!ok) wrong.push(`${JSON.stringify(c)} → ${JSON.stringify(got)}, expected ${want}`);
            }
    expect(wrong).toEqual([]);
  });
});

describe('review of 5f6e767 (3): the start itself throws', () => {
  it('the splash says the storage could not be read and offers to try again (no "checking" for ever)', async () => {
    (actions.start as jest.Mock).mockRejectedValue(new Error('boom'));
    useApp.setState({ gate: { kind: 'OK' } as never, gateChecked: true, session: 'unknown', storageUnavailable: false, locked: false, authNotice: null });
    for (const url of ['/', '/customer/c1']) {
      renders = 0;
      const r = await renderRouter(routes() as never, { initialUrl: url });
      jest.useRealTimers();
      await act(async () => {
        await new Promise((res) => setTimeout(res, 400));
      });
      expect([url, shown()]).toEqual([url, ['storage-unavailable']]);
      expect(screen.getByTestId('storage-retry')).toBeTruthy();
      r.unmount();
      useApp.setState({ storageUnavailable: false });
    }
  });
  it('a session that is known stays as it is', async () => {
    (actions.start as jest.Mock).mockRejectedValue(new Error('boom'));
    useApp.setState({ gate: { kind: 'OK' } as never, gateChecked: true, session: 'signedOut', storageUnavailable: false, locked: false, authNotice: null });
    const r = await renderRouter(routes() as never, { initialUrl: '/' });
    jest.useRealTimers();
    await act(async () => {
      await new Promise((res) => setTimeout(res, 400));
    });
    expect(useApp.getState().storageUnavailable).toBe(false);
    expect(shown()).toEqual(['stub-org-code']);
    r.unmount();
  });
});
