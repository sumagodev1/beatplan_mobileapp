/**
 * The separate yes / no "may my route go to Google" (MAP_SETTINGS_CONTRACT §2): who is asked, a yes only with the
 * server, a no also offline and with the next points, which never wait for it, one person's answer never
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
import { KEYS, kv } from '../core/storage';
import { pendingWorkList } from '../ui/logout';
import { sessionVault } from '../core/db/sessionVault';
import { asksRouteSharing, flushNo, LATER_MS, mayAskNow, routeSharingSchema, ROUTE_TEXT_VERSION, showsRouteSharing, withNo, type RouteSharing } from '../core/tracking/routeSharing';
import RouteSharingScreen from '../app/(app)/route-sharing';
import Settings from '../app/(app)/settings';
import Home from '../app/(app)/(tabs)/index';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- a jest.mock factory runs before imports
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
  it('a yes goes to the server and carries its time; a failure changes nothing', async () => {
    answer.mockRejectedValueOnce(offlineError());
    await expect(actions.answerRouteSharing(true)).rejects.toBeInstanceOf(ApiError);
    expect(useApp.getState().routeSharing?.accepted).toBeNull();
    expect(await queued()).toBeNull();
    await actions.answerRouteSharing(true);
    expect(answer).toHaveBeenLastCalledWith({ textVersion: ROUTE_TEXT_VERSION, accepted: true, answeredAt: expect.any(String), forUserId: useApp.getState().me!.user.id }, expect.any(String));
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
    expect(answer).toHaveBeenLastCalledWith({ textVersion: ROUTE_TEXT_VERSION, accepted: false, answeredAt: q!.answeredAt, forUserId: useApp.getState().me!.user.id }, q!.idempotencyKey);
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

// from the phone review of 2026-12-29
describe('a no is neither lost nor in the way', () => {
  it('the server took it, but its answer has a shape this app does not know: done', async () => {
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    answer.mockImplementationOnce(async () => routeSharingSchema.parse({ available: true }));
    expect(await flushNo(api, me())).toBe('SENT');
    expect(await queued()).toBeNull();
  });
  it.each([['MODULE_NOT_ENABLED', 403], ['NOT_FOUND', 404]] as const)('%s: kept with its key, and named at the sign-out, which would delete it', async (code, status) => {
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    answer.mockRejectedValueOnce(new ApiError(code, 'x', false, undefined, status));
    expect(await flushNo(api, me())).toBe('LATER');
    expect(await queued()).toMatchObject({ idempotencyKey: 'no-1', userId: me() });
    expect(await actions.pendingWork()).toMatchObject({ acceptances: 1, routeNo: true });
    expect(await flushNo(api, me())).toBe('SENT'); // the server knows the question now
    expect(answer).toHaveBeenLastCalledWith(expect.objectContaining({ accepted: false }), 'no-1');
    expect(await queued()).toBeNull();
  });
  it('"Sync now" of the sign-out question sends it; a failure does not stop the sync', async () => {
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    answer.mockRejectedValueOnce(offlineError());
    expect(await actions.syncNow(true)).not.toBeNull();
    expect(await queued()).toMatchObject({ idempotencyKey: 'no-1' });
    await actions.syncNow(true);
    expect(answer).toHaveBeenLastCalledWith(expect.objectContaining({ accepted: false }), 'no-1');
    expect(await queued()).toBeNull();
  });
  it('goes out also while tracking is switched off; nothing is asked then', async () => {
    const config = useApp.getState().trackingConfig;
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    useApp.setState({ trackingConfig: null });
    await actions.refreshRouteSharing();
    useApp.setState({ trackingConfig: config });
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ accepted: false }), 'no-1');
    expect(await queued()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  it('is named where unsent work can be thrown away', () => {
    expect(pendingWorkList(i18n.t, { acceptances: 1, routeNo: true })).toBe(i18n.t('pendingWork.routeNo'));
    expect(pendingWorkList(i18n.t, { acceptances: 2, routeNo: true })).toBe(`${i18n.t('pendingWork.acceptances', { count: 1 })}, ${i18n.t('pendingWork.routeNo')}`);
  });
});

describe('points', () => {
  const batch = { batchId: 'b-1', deviceTime: '2026-12-29T08:00:00.000Z', samples: [] };
  it('carry a waiting no and never wait for it, however the answer itself fails', async () => {
    const send = jest.fn(async () => 'ok');
    const go = withNo(() => me(), send);
    await go(batch);
    expect(send).toHaveBeenLastCalledWith(batch);
    await queueAs(KEYS.pendingRouteNo, QUEUED);
    for (const e of [offlineError(), new ApiError('FORBIDDEN', 'x', false, undefined, 403), new ApiError('CONFLICT', 'x', false, undefined, 409)]) {
      answer.mockRejectedValueOnce(e);
      expect(await flushNo(api, me())).toBe('LATER');
      expect(await go(batch)).toBe('ok');
      expect(send).toHaveBeenLastCalledWith({ ...batch, routeSharingNo: { textVersion: QUEUED.textVersion, answeredAt: QUEUED.answeredAt } });
    }
    expect(answer).toHaveBeenCalledTimes(3); // the upload itself never asks
  });
  it('go without it when the stored answer or the person cannot be read, or it is another person\'s', async () => {
    const send = jest.fn(async () => 'ok');
    await queueAs(KEYS.pendingRouteNo, QUEUED, 'someone-else');
    await withNo(() => me(), send)(batch);
    const broken = jest.spyOn(sessionVault, 'getJSONStrict').mockRejectedValue(new Error('locked'));
    expect(await withNo(() => me(), send)(batch)).toBe('ok');
    broken.mockRestore();
    expect(await withNo(() => Promise.reject(new Error('x')), send)(batch)).toBe('ok');
    expect(send.mock.calls).toEqual([[batch], [batch], [batch]]);
  });
});

describe('screens', () => {
  it('the card is read out with its question; "Later" hides it for three days', async () => {
    const first = render(<Home />);
    expect((await screen.findByTestId('home-route-sharing')).props.accessibilityLabel).toContain(i18n.t('routeSharing.homeHint'));
    await act(async () => fireEvent.press(screen.getByTestId('home-route-later')));
    expect(screen.queryByTestId('home-route-sharing')).toBeNull();
    first.unmount();
    expect(await mayAskNow()).toBe(false);
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LATER_MS + 1);
    expect(await mayAskNow()).toBe(true);
    now.mockRestore();
    await kv.removeItem(KEYS.routeSharingLater);
  });
  it('a yes that the server did not take stays on the screen and says so', async () => {
    answer.mockResolvedValueOnce({ ...ask, accepted: false });
    router.back.mockClear();
    render(<RouteSharingScreen />);
    await act(async () => fireEvent.press(screen.getByTestId('route-sharing-yes')));
    expect(await screen.findByText(i18n.t('routeSharing.notTaken'))).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });
  it('a no given offline says that it is saved and will be sent', async () => {
    useApp.setState({ online: false });
    router.back.mockClear();
    render(<RouteSharingScreen />);
    await act(async () => fireEvent.press(screen.getByTestId('route-sharing-no')));
    expect(await screen.findByTestId('route-sharing-saved')).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });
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
