/**
 * Review of e7b22d3: the state "unknown" (the stored session could not be read at the start).
 *  (1) The app lock cannot be passed: nothing inside the app renders, every screen outside it goes to the splash (its
 *      message), a link or a tapped notification opens nothing until the session is known and unlocked.
 *  (2) "Try again" keeps the message until the start ends; a session that reads lands where it belongs (lock / app),
 *      never on the sign-in screen.
 *  (3) A key store locked before the first unlock is unreadable storage, not "nobody signed in"; when the app comes
 *      to the front the start runs again.
 *  (5) A queued answer that cannot be read at the sign-in is not "none"; the old plain copy goes to the last person
 *      when the profile copy is missing.
 * Real SQLite (node), the mock server, the real redirect targets.
 */
import * as React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { actions, engine, QUEUED_ANSWERS_UNKNOWN, STORAGE_HINT_AFTER, useApp } from '../core/app';
import { nativeFs } from '../core/fieldwork/localFiles';
import * as database from '../core/db/database';
import { sessionVault } from '../core/db/sessionVault';
import { KEYS, kv } from '../core/storage';
import { queueAs, queuedEntry, unqueue } from '../testing/queued';
import { FakeSQLiteDatabase } from '../testing/nodeSqlite';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';
import { gateRedirect, pushClear, type GateRouteState } from '../ui/gateRoute';
import { usePushLanding } from '../ui/pushLanding';
import Splash from '../app/index';
import i18n from '../i18n';
import AppLayout from '../app/(app)/_layout';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
const mockBox = { locked: false, href: [] as string[], segments: ['(app)', 'customer', '[id]'] as string[], pushed: [] as unknown[] };
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => {
    if (mockBox.locked) throw new Error('User interaction is not allowed.');
    return mockSecure.get(k) ?? null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn((to: unknown) => mockBox.pushed.push(to)), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: jest.fn(() => ({})),
    useFocusEffect: jest.fn(),
    Redirect: ({ href }: { href: string }) => {
      mockBox.href.push(String(href));
      return null;
    },
    Stack: Object.assign(
      () => {
        mockBox.href.push('STACK RENDERED');
        return null;
      },
      { Screen: () => null },
    ),
    useSegments: () => mockBox.segments,
    Tabs: () => null,
    usePathname: () => '/',
    useUnstableGlobalHref: () => '/',
    Link: () => null,
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(60_000);

const settle = () => new Promise((r) => setTimeout(r, 100));
const A = '9876543210';
async function signIn(mobile = A) {
  useApp.setState({ online: true });
  await actions.discover('DEMO');
  await actions.passwordLogin(mobile, 'Demo@1234');
  useApp.setState({ online: false });
}
/** The app is closed and started again; the first `n` opens of the storage fail with "database is locked". */
async function restart(n: number) {
  actions.dispose();
  await database.newAppStartForTests();
  let left = n;
  const o = FakeSQLiteDatabase.prototype.execAsync;
  const spy = jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
    if (/journal_mode/.test(s) && left-- > 0) return Promise.reject(new Error('Error code 5: database is locked'));
    return o.call(this, s);
  });
  useApp.setState({ session: 'unknown', me: null, bootstrap: null, storageUnavailable: false, locked: false });
  await actions.start();
  await settle();
  return spy;
}
const tokensKept = () => mockSecure.has(KEYS.accessToken) && mockSecure.has(KEYS.refreshToken);
const routeState = (): GateRouteState => {
  const s = useApp.getState();
  return { gate: s.gate, session: s.session, locked: s.locked, notice: s.authNotice, storageUnavailable: s.storageUnavailable };
};
const layoutTarget = () => {
  mockBox.href.length = 0;
  const r = render(<AppLayout />);
  const out = [...mockBox.href];
  r.unmount();
  return out;
};
/** Review of 5f6e767 (2): the app layout shows the splash's message itself (no redirect, nothing of the app). */
const layoutShowsMessage = async () => {
  mockBox.href.length = 0;
  const r = render(<AppLayout />);
  await act(settle);
  const shown = !!screen.queryByTestId('storage-unavailable');
  const out = [...mockBox.href];
  r.unmount();
  return { shown, redirects: out };
};

beforeAll(async () => {
  await warmUpReactNative();
  await kv.setItem(KEYS.language, 'en');
  await actions.start();
}, 60_000);
afterAll(stopApp);
beforeEach(async () => {
  jest.restoreAllMocks();
  mockBox.locked = false;
  mockBox.pushed.length = 0;
  mockBox.segments = ['(app)', 'customer', '[id]'];
  useApp.setState({ online: true, storageUnavailable: false, gateChecked: true, gate: { kind: 'OK' } as never, pushNav: null });
  if (useApp.getState().session !== 'signedIn') await signIn();
  await kv.removeItem(KEYS.biometricEnabled);
});

describe('(1) the app lock cannot be passed while the session is not known', () => {
  it('app lock on, the start cannot read the storage: the app layout renders nothing, for every link into the app', async () => {
    await kv.setItem(KEYS.biometricEnabled, '1');
    (await restart(0)).mockRestore();
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', locked: true });
    expect(layoutTarget()).toEqual(['/unlock']); // control: a normal start is locked
    (await restart(99)).mockRestore();
    expect(useApp.getState()).toMatchObject({ session: 'unknown', storageUnavailable: true });
    expect(tokensKept()).toBe(true);
    for (const link of [
      ['(app)', 'customer', '[id]'],
      ['(app)', 'tasks', '[id]'],
      ['(app)', 'approvals', '[id]'],
      ['(app)', '(tabs)', 'customers'],
      ['(app)', 'visit', '[id]'],
      ['(app)', 'profile-confirm'],
    ]) {
      mockBox.segments = link;
      expect(await layoutShowsMessage()).toEqual({ shown: true, redirects: [] });
      expect(gateRedirect(routeState(), link[0])).toBeNull(); // stays: the layout says it
    }
    // the splash shows the message (no redirect anywhere)
    mockBox.href.length = 0;
    render(<Splash />);
    await act(settle);
    expect(screen.getByTestId('storage-unavailable')).toBeTruthy();
    expect(mockBox.href).toEqual([]);
    screen.unmount();
  });

  it('a session not known yet (a start running) renders nothing of the app either', async () => {
    useApp.setState({ session: 'unknown', storageUnavailable: false });
    expect(await layoutShowsMessage()).toEqual({ shown: false, redirects: [] }); // the splash's waiting view
    useApp.setState({ session: 'signedIn' });
  });

  it('every screen outside the app goes to the splash; the update / maintenance screens stay', () => {
    // review of 5f6e767 (1): while the gate blocks no other rule applies; an account notice before the lock
    const k: GateRouteState = { gate: { kind: 'MAINTENANCE' } as never, session: 'signedIn', locked: true, notice: { code: 'X' }, storageUnavailable: true };
    expect(gateRedirect(k, 'maintenance')).toBeNull();
    expect(gateRedirect({ ...k, gate: { kind: 'FORCE_UPDATE' } as never }, 'update-required')).toBeNull();
    expect(gateRedirect(k, 'unlock')).toBe('/maintenance');
    const n: GateRouteState = { gate: { kind: 'OK' } as never, session: 'signedIn', locked: true, notice: { code: 'X' }, storageUnavailable: false };
    expect(gateRedirect(n, 'account-state')).toBeNull();
    expect(gateRedirect(n, 'unlock')).toBe('/account-state');
    expect(gateRedirect(n, '(app)')).toBe('/account-state');
    const s: GateRouteState = { gate: { kind: 'OK' } as never, session: 'unknown', locked: false, notice: null, storageUnavailable: true };
    for (const top of ['(auth)', 'unlock', 'account-state', 'language', 'dev-tools', '+not-found']) expect([top, gateRedirect(s, top)]).toEqual([top, '/']);
    expect(gateRedirect(s, '(app)')).toBeNull(); // the app layout shows the message itself
    expect(gateRedirect(s, undefined)).toBeNull(); // the splash itself
    expect(gateRedirect({ ...s, gate: { kind: 'FORCE_UPDATE' } as never }, 'update-required')).toBeNull();
    expect(gateRedirect({ ...s, gate: { kind: 'MAINTENANCE' } as never }, 'maintenance')).toBeNull();
    expect(gateRedirect(s, 'update-required')).toBe('/'); // lifted
    // an account notice or the lock never wins over the message
    expect(gateRedirect({ ...s, notice: { kind: 'X' }, session: 'signedIn', locked: true }, 'language')).toBe('/');
    // unchanged when the session is known
    expect(gateRedirect({ ...s, storageUnavailable: false, session: 'signedIn', locked: true }, '(app)')).toBe('/unlock');
    expect(gateRedirect({ ...s, storageUnavailable: false, session: 'signedOut' }, '(app)')).toBe('/(auth)/org-code');
    expect(gateRedirect({ ...s, storageUnavailable: false, session: 'signedIn' }, 'language')).toBeNull();
  });

  it('a tapped notification opens nothing while unknown; after the start works and the lock is passed it opens once', async () => {
    await kv.setItem(KEYS.biometricEnabled, '1');
    const spy = await restart(99);
    useApp.setState({ pushNav: { pathname: '/(app)/tasks/[id]', params: { id: 'tk-1' } } });
    jest.spyOn(actions, 'resumePushOpen').mockResolvedValue(null);
    mockBox.segments = ['(app)', '(tabs)'];
    const clear = () => pushClear({ ...routeState(), needsProfileConfirm: useApp.getState().needsProfileConfirm });
    const h = await renderHook(() => usePushLanding(clear()));
    expect(clear()).toBe(false);
    expect(mockBox.pushed).toEqual([]);
    spy.mockRestore();
    await act(async () => actions.retryStart());
    await act(settle);
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', locked: true, storageUnavailable: false });
    await act(async () => h.rerender({}));
    expect(mockBox.pushed).toEqual([]); // locked
    useApp.setState({ locked: false, needsProfileConfirm: false }); // unlocked, past the sign-in steps
    await act(async () => h.rerender({}));
    expect(mockBox.pushed).toEqual([{ pathname: '/(app)/tasks/[id]', params: { id: 'tk-1' } }]);
    h.unmount();
  });
});

describe('(2) Try again', () => {
  it('the message stays until the start ends; a session that reads goes to the lock, never to the sign-in screen', async () => {
    await kv.setItem(KEYS.biometricEnabled, '1');
    const spy = await restart(99);
    render(<Splash />);
    await act(settle);
    expect(screen.getByTestId('storage-unavailable')).toBeTruthy();
    mockBox.href.length = 0;
    spy.mockRestore();
    const seen: [string, boolean][] = [];
    const unsub = useApp.subscribe((s) => void seen.push([s.session, s.storageUnavailable]));
    await act(async () => {
      fireEvent.press(screen.getByTestId('storage-retry'));
    });
    await act(settle);
    unsub();
    expect(seen.some(([session, unavailable]) => session === 'unknown' && !unavailable)).toBe(false);
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', storageUnavailable: false, locked: true });
    expect(tokensKept()).toBe(true);
    expect([...new Set(mockBox.href)]).toEqual(['/unlock']);
    screen.unmount();
  });

  it('without the app lock: straight into the app (its next screen)', async () => {
    const spy = await restart(99);
    render(<Splash />);
    await act(settle);
    mockBox.href.length = 0;
    spy.mockRestore();
    await act(async () => {
      fireEvent.press(screen.getByTestId('storage-retry'));
    });
    await act(settle);
    expect(useApp.getState().session).toBe('signedIn');
    expect([...new Set(mockBox.href)]).toEqual([actions.nextRoute()]);
    expect(mockBox.href).not.toContain('/(auth)/org-code');
    screen.unmount();
  });

  it('still unreadable: the message stays (no sign-in screen in between)', async () => {
    const spy = await restart(99);
    render(<Splash />);
    await act(settle);
    mockBox.href.length = 0;
    await act(async () => {
      fireEvent.press(screen.getByTestId('storage-retry'));
    });
    await act(settle);
    expect(useApp.getState()).toMatchObject({ session: 'unknown', storageUnavailable: true });
    expect(screen.getByTestId('storage-unavailable')).toBeTruthy();
    expect(mockBox.href).toEqual([]);
    spy.mockRestore();
    screen.unmount();
    await act(async () => actions.retryStart());
  });
});

describe('(3) a key store locked before the first unlock', () => {
  it('the token read throws: the message, nothing removed; unlocked and back in front: the start runs again', async () => {
    await kv.setItem(KEYS.biometricEnabled, '1');
    actions.dispose();
    await database.newAppStartForTests();
    useApp.setState({ session: 'unknown', me: null, bootstrap: null, storageUnavailable: false, locked: false });
    mockBox.locked = true;
    await expect(actions.start()).resolves.toBeUndefined();
    await settle();
    expect(useApp.getState()).toMatchObject({ session: 'unknown', storageUnavailable: true });
    expect(tokensKept()).toBe(true);
    mockBox.href.length = 0;
    render(<Splash />);
    await act(settle);
    expect(screen.getByTestId('storage-unavailable')).toBeTruthy();
    expect(mockBox.href).toEqual([]);
    expect(gateRedirect(routeState(), '(app)')).toBeNull();
    // the phone is unlocked, the app comes to the front (a start in the background followed by opening the app)
    mockBox.locked = false;
    await act(async () => actions.onResume());
    await act(settle);
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', storageUnavailable: false, locked: true });
    expect(mockBox.href).toContain('/unlock');
    expect(mockBox.href).not.toContain('/(auth)/org-code');
    screen.unmount();
  });

  it('still locked when back in front: the message stays', async () => {
    actions.dispose();
    await database.newAppStartForTests();
    useApp.setState({ session: 'unknown', storageUnavailable: false });
    mockBox.locked = true;
    await actions.start();
    await actions.onResume();
    expect(useApp.getState()).toMatchObject({ session: 'unknown', storageUnavailable: true });
    mockBox.locked = false;
    await actions.onResume();
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', storageUnavailable: false });
  });
});

describe('(5) queued answers at the sign-in', () => {
  it('one that cannot be read stops the sign-in (it can be tried again); the old answer stays and counts', async () => {
    const id = useApp.getState().me!.user.id;
    await queueAs(KEYS.pendingProfileConfirm, { name: 'Old answer', idempotencyKey: 'pk-old' });
    const real = sessionVault.getJSONStrict.bind(sessionVault);
    const read = jest.spyOn(sessionVault, 'getJSONStrict').mockImplementation(async (k: string) => {
      if (k === KEYS.pendingProfileConfirm) throw new Error('Error code 5: database is locked');
      return real(k);
    });
    useApp.setState({ online: true });
    await expect(actions.finishSignIn()).rejects.toMatchObject({ retryable: true, details: { reason: QUEUED_ANSWERS_UNKNOWN } });
    read.mockRestore();
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ name: 'Old answer', idempotencyKey: 'pk-old', userId: id });
    await actions.finishSignIn();
    expect(useApp.getState()).toMatchObject({ needsProfileConfirm: false, profileConfirmQueued: true });
    useApp.setState({ online: false });
    await unqueue(KEYS.pendingProfileConfirm);
  });

  it('the same for the location notice', async () => {
    await queueAs(KEYS.pendingLocationDisclosure, { disclosureVersion: 1, idempotencyKey: 'ld-old' });
    const real = sessionVault.getJSONStrict.bind(sessionVault);
    jest.spyOn(sessionVault, 'getJSONStrict').mockImplementation(async (k: string) => {
      if (k === KEYS.pendingLocationDisclosure) throw new Error('Error code 5: database is locked');
      return real(k);
    });
    useApp.setState({ online: true });
    await expect(actions.finishSignIn()).rejects.toMatchObject({ details: { reason: QUEUED_ANSWERS_UNKNOWN } });
    jest.restoreAllMocks();
    expect(await queuedEntry(KEYS.pendingLocationDisclosure)).toMatchObject({ idempotencyKey: 'ld-old' });
    useApp.setState({ online: false });
    await unqueue(KEYS.pendingLocationDisclosure);
  });

  it('an old plain entry: the last person is its owner when the profile copy is missing', async () => {
    const id = useApp.getState().me!.user.id;
    await kv.setJSON(KEYS.pendingProfileConfirm, { name: 'Plain A', idempotencyKey: 'p1' });
    await sessionVault.remove(KEYS.me);
    expect(await kv.getItem(KEYS.lastUserId)).toBe(id);
    (await restart(0)).mockRestore();
    expect(await kv.getItem(KEYS.pendingProfileConfirm)).toBeNull();
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ name: 'Plain A', userId: id });
    await unqueue(KEYS.pendingProfileConfirm);
  });
});

describe('review of 5f6e767 (4, 5, 7): the start\'s listeners, the sweep in a retry, a key store that fails at every start', () => {
  it('(4) the sync engine listener of a start is removed with it: starts in a row do not add up', async () => {
    const listeners = (engine as unknown as { listeners: Set<unknown> }).listeners;
    (await restart(0)).mockRestore();
    const after1 = listeners.size;
    for (let i = 0; i < 3; i++) (await restart(0)).mockRestore();
    expect(listeners.size).toBe(after1);
    actions.dispose();
    expect(listeners.size).toBe(after1 - 1);
    (await restart(0)).mockRestore();
  });

  it('(5) the orphan sweep runs at a cold start, not in a retry of the start', async () => {
    const D = 'file:///mock/document/evidence/';
    jest.spyOn(nativeFs, 'listDirectory').mockReturnValue([`${D}orphan.jpg`]);
    const del = jest.spyOn(nativeFs, 'deleteFile').mockImplementation(() => undefined);
    (await restart(0)).mockRestore();
    expect(del.mock.calls.map((c) => c[0])).toContain(`${D}orphan.jpg`);
    del.mockClear();
    const spy = await restart(99);
    spy.mockRestore();
    await actions.retryStart();
    await settle();
    expect(useApp.getState().session).toBe('signedIn');
    expect(del).not.toHaveBeenCalled();
  });

  it('(7) the storage cannot be read at every start: from the third a hint (restart, administrator), no reset; retries do not count', async () => {
    await kv.removeItem(KEYS.storageUnavailableStarts);
    mockBox.locked = true;
    const hints: boolean[] = [];
    for (let i = 0; i < STORAGE_HINT_AFTER; i++) {
      actions.dispose();
      await database.newAppStartForTests();
      useApp.setState({ session: 'unknown', storageUnavailable: false });
      await actions.start();
      hints.push(useApp.getState().storageHint);
      if (i === 0) {
        await actions.retryStart(); // a retry is not a start
        expect(useApp.getState().storageHint).toBe(false);
      }
    }
    expect(hints).toEqual([false, false, true]);
    mockBox.href.length = 0;
    render(<Splash />);
    await act(settle);
    expect(screen.getByTestId('storage-hint')).toHaveTextContent(i18n.t('storage.repeatedHint'));
    expect(screen.queryByTestId('db-reset-button')).toBeNull();
    screen.unmount();
    for (const lng of ['hi', 'mr']) expect(i18n.t('storage.repeatedHint', { lng })).not.toBe('storage.repeatedHint');
    // a start that reads: the count and the hint are gone
    mockBox.locked = false;
    await actions.retryStart();
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', storageHint: false });
    expect(await kv.getItem(KEYS.storageUnavailableStarts)).toBeNull();
  });
});
