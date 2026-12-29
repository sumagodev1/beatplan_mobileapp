/**
 * The separate yes / no "may my route go to Google" (MAP_SETTINGS_CONTRACT §2): who is asked, a yes only with the
 * server, a no also offline and always before the next point (app and background upload), one person's answer never
 * sent for another, and the screens in en / hi / mr × light / dark.
 */
import * as RN from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { actions, api, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import { MATRIX, rawKeysOnScreen, smallTouchTargets } from '../testing/screenMatrix';
import { queueAs, queuedEntry, unqueue } from '../testing/queued';
import i18n from '../i18n';
import { KEYS } from '../core/storage';
import { sessionVault } from '../core/db/sessionVault';
import { afterNo, asksRouteSharing, flushNo, ROUTE_TEXT_VERSION, showsRouteSharing, type RouteSharing } from '../core/tracking/routeSharing';
import RouteSharingScreen from '../app/(app)/route-sharing';
import Settings from '../app/(app)/settings';
import Home from '../app/(app)/(tabs)/index';

jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

jest.setTimeout(30_000);
const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock; back: jest.Mock } };
const ask: RouteSharing = { available: true, textVersion: ROUTE_TEXT_VERSION, accepted: null, at: null };
const offlineError = () => new ApiError('NETWORK_ERROR', 'x', true);
const unknown = () => new ApiError('INTERNAL_ERROR', 'x', false, { reason: 'RESULT_UNKNOWN' }, 503);
const QUEUED = { textVersion: ROUTE_TEXT_VERSION, accepted: false, answeredAt: '2026-12-29T06:00:00.000Z', idempotencyKey: 'no-1' };
let server: RouteSharing;
let read: jest.SpyInstance;
let answer: jest.SpyInstance;
const queued = () => queuedEntry(KEYS.pendingRouteNo);
const me = () => useApp.getState().me!.user.id;

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
}, 60_000);
afterAll(stopApp);
beforeEach(async () => {
  await unqueue(KEYS.pendingRouteNo);
  server = { ...ask };
  read = jest.spyOn(api, 'routeSharing').mockImplementation(async () => server);
  answer = jest.spyOn(api, 'answerRouteSharing').mockImplementation(async (b) => (server = { ...server, accepted: b.accepted, at: '2026-12-29T07:00:00.000Z' }));
  useApp.setState({ online: true, routeSharing: { ...ask }, trackingConfig: useApp.getState().trackingConfig ?? (await api.trackingConfig()) });
  router.push.mockClear();
  read.mockClear();
  answer.mockClear();
});

describe('who is asked', () => {
  it('only when the organization uses it, nobody answered, and this app has the text', () => {
    expect(asksRouteSharing(ask)).toBe(true);
    expect(asksRouteSharing(null)).toBe(false);
    expect(asksRouteSharing({ ...ask, available: false })).toBe(false);
    expect(asksRouteSharing({ ...ask, accepted: false })).toBe(false);
    expect(asksRouteSharing({ ...ask, textVersion: 'newer' })).toBe(false);
  });
  it('a yes can be taken back also after the organization switched it off', () => {
    expect(showsRouteSharing({ ...ask, available: false, accepted: true })).toBe(true);
    expect(showsRouteSharing({ ...ask, available: false })).toBe(false);
  });
  it('a server without the question: nothing is asked; another failure keeps the last known answer', async () => {
    read.mockRejectedValue(offlineError());
    await actions.refreshRouteSharing();
    expect(useApp.getState().routeSharing).toEqual(ask);
    read.mockRejectedValue(new ApiError('NOT_FOUND', 'x', false, undefined, 404));
    await actions.refreshRouteSharing();
    expect(useApp.getState().routeSharing).toBeNull();
  });
});

describe('answers', () => {
  it('a yes goes to the server and carries no phone time; a failure changes nothing', async () => {
    answer.mockRejectedValueOnce(offlineError());
    await expect(actions.answerRouteSharing(true)).rejects.toBeInstanceOf(ApiError);
    expect(useApp.getState().routeSharing?.accepted).toBeNull();
    expect(await queued()).toBeNull();
    await actions.answerRouteSharing(true);
    expect(answer).toHaveBeenLastCalledWith({ textVersion: ROUTE_TEXT_VERSION, accepted: true }, expect.any(String));
    expect(useApp.getState().routeSharing?.accepted).toBe(true);
    expect(await sessionVault.getJSON(KEYS.routeSharing)).toMatchObject({ accepted: true });
  });
  it('a no offline counts at once, waits with its time, and wins over the server until it is sent', async () => {
    server = { ...ask, accepted: true };
    useApp.setState({ online: false, routeSharing: server });
    expect(await actions.answerRouteSharing(false)).toBe('QUEUED');
    expect(answer).not.toHaveBeenCalled();
    const q = await queued();
    expect(q).toMatchObject({ accepted: false, answeredAt: expect.any(String), userId: me() });
    useApp.setState({ online: true });
    answer.mockRejectedValueOnce(offlineError());
    await actions.refreshRouteSharing();
    expect(useApp.getState().routeSharing?.accepted).toBe(false);
    await actions.refreshRouteSharing();
    expect(answer).toHaveBeenLastCalledWith({ textVersion: ROUTE_TEXT_VERSION, accepted: false, answeredAt: q!.answeredAt }, q!.idempotencyKey);
    expect(await queued()).toBeNull();
    expect(server.accepted).toBe(false);
  });
  it('a yes after a waiting no: the no goes first, and no yes is sent while the no cannot go', async () => {
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    answer.mockRejectedValueOnce(offlineError());
    await expect(actions.answerRouteSharing(true)).rejects.toBeInstanceOf(ApiError);
    expect(answer).toHaveBeenCalledTimes(1);
    await actions.answerRouteSharing(true);
    expect(answer.mock.calls.slice(1).map((c) => c[0].accepted)).toEqual([false, true]);
    expect(await queued()).toBeNull();
  });
  it('never dropped while a yes stands: refused or unknown → the server is asked, the yes is taken back', async () => {
    for (const e of [unknown(), new ApiError('VALIDATION_FAILED', 'x', false, [], 400)]) {
      server = { ...ask, accepted: true, textVersion: 'server-text' };
      await queueAs(KEYS.pendingRouteNo, QUEUED);
      answer.mockRejectedValueOnce(e);
      expect(await flushNo(api, me())).toBe('SENT');
      expect(answer).toHaveBeenLastCalledWith({ textVersion: 'server-text', accepted: false }, expect.any(String));
      expect(server.accepted).toBe(false);
      expect(await queued()).toBeNull();
    }
    server = { ...ask, accepted: true };
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    answer.mockRejectedValueOnce(unknown());
    read.mockRejectedValueOnce(offlineError());
    expect(await flushNo(api, me())).toBe('LATER');
    expect(await queued()).toMatchObject({ idempotencyKey: 'no-1' });
  });
  it("another person's waiting no is never sent in this person's name", async () => {
    await queueAs(KEYS.pendingRouteNo, QUEUED, 'someone-else');
    expect(await flushNo(api, me())).toBe('NONE');
    expect(answer).not.toHaveBeenCalled();
  });
});

describe('points', () => {
  it('a waiting no goes before the points; when it cannot go, no point goes', async () => {
    const order: string[] = [];
    const send = jest.fn(async () => void order.push('points'));
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    answer.mockRejectedValueOnce(offlineError());
    const go = afterNo(api, () => me(), send);
    await expect(go({})).rejects.toMatchObject({ code: 'NETWORK_ERROR', retryable: true });
    expect(send).not.toHaveBeenCalled();
    answer.mockImplementationOnce(async () => (order.push('no'), { ...ask, accepted: false }));
    await go({});
    await go({});
    expect(order).toEqual(['no', 'points', 'points']);
  });
});

describe('screens', () => {
  it('home asks, settings shows the state, a no closes the question', async () => {
    const home = render(<Home />);
    fireEvent.press(await screen.findByTestId('home-route-sharing'));
    expect(router.push).toHaveBeenCalledWith('/(app)/route-sharing');
    home.unmount();
    const set = render(<Settings />);
    expect(await screen.findByText(i18n.t('routeSharing.isOpen'))).toBeTruthy();
    set.unmount();
    render(<RouteSharingScreen />);
    await act(async () => fireEvent.press(screen.getByTestId('route-sharing-no')));
    await waitFor(() => expect(router.back).toHaveBeenCalled());
    expect(asksRouteSharing(useApp.getState().routeSharing)).toBe(false);
  });
  it('offline: no works, yes is not offered; a failed yes shows why', async () => {
    useApp.setState({ online: false });
    const v = render(<RouteSharingScreen />);
    expect(screen.getByTestId('route-sharing-yes').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('route-sharing-no').props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId('route-sharing-offline')).toBeTruthy();
    v.unmount();
    useApp.setState({ online: true });
    answer.mockRejectedValueOnce(offlineError());
    router.back.mockClear();
    render(<RouteSharingScreen />);
    await act(async () => fireEvent.press(screen.getByTestId('route-sharing-yes')));
    expect(router.back).not.toHaveBeenCalled();
    expect(screen.getByTestId('route-sharing-screen')).toBeTruthy();
    expect(useApp.getState().routeSharing?.accepted).toBeNull();
  });
  it.each(MATRIX)('%s %s: texts complete, targets large enough', async (lng, scheme) => {
    const spy = jest.spyOn(RN, 'useColorScheme').mockReturnValue(scheme);
    await act(async () => void (await i18n.changeLanguage(lng)));
    for (const accepted of [null, true, false]) {
      useApp.setState({ routeSharing: { ...ask, accepted } });
      const v = render(<RouteSharingScreen />);
      expect(rawKeysOnScreen()).toEqual([]);
      expect(smallTouchTargets()).toEqual([]);
      v.unmount();
    }
    spy.mockRestore();
    await act(async () => void (await i18n.changeLanguage('en')));
  });
});
