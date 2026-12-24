/**
 * Backend eebae7e: an overloaded server answers 503 INTERNAL_ERROR details.reason SERVER_BUSY with Retry-After (also at
 * sign-in). The phone says "The server is busy, try again in a moment", keeps what was typed, never treats it as a
 * wrong password / OTP, and sync retries it like any temporary fault — after Retry-After plus a random spread, with the
 * same operation id.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { useLocalSearchParams } from 'expo-router';
import i18n from '../i18n';
import { actions, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { describeError, isServerBusy, keepsTypedInput } from '../core/api/errorText';
import { createHttpClient, type HttpContext } from '../core/api/http';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { SyncEngine, TransportError } from '../core/sync/syncEngine';
import { usePasswordSignIn } from '../ui/passwordSignIn';
import OtpScreen from '../app/(auth)/otp';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() }, useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() }, setStatusBarStyle: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const busy = () => new ApiError('INTERNAL_ERROR', 'The server is busy. Please try again in a moment.', true, { reason: 'SERVER_BUSY', retryAfterSeconds: 2 }, 503);
const wrong = () => new ApiError('INVALID_CREDENTIALS', 'Wrong password', false, undefined, 401);

beforeAll(async () => {
  await warmUpReactNative();
  await i18n.changeLanguage('en');
});
afterEach(() => jest.restoreAllMocks());

describe('the words', () => {
  it('"The server is busy, try again in a moment" in en / hi / mr — not the generic server error', () => {
    expect(isServerBusy(busy())).toBe(true);
    expect(describeError(busy())).toEqual({ key: 'errors.serverBusy' });
    expect(i18n.t('errors.serverBusy')).toBe('The server is busy, try again in a moment.');
    for (const lng of ['hi', 'mr']) expect(i18n.t('errors.serverBusy', { lng })).not.toBe(i18n.t('errors.serverBusy'));
    expect(describeError(new ApiError('INTERNAL_ERROR', 'x', true, undefined, 500))).not.toEqual({ key: 'errors.serverBusy' });
  });
  it('a temporary fault keeps the typed input; a refusal of the credentials does not', () => {
    expect(keepsTypedInput(busy())).toBe(true);
    expect(keepsTypedInput(new ApiError('NETWORK_ERROR', 'x', true))).toBe(true);
    expect(keepsTypedInput(wrong())).toBe(false);
    expect(keepsTypedInput(new ApiError('ACCOUNT_LOCKED', 'x', false))).toBe(false);
  });
});

describe('http: Retry-After', () => {
  const ctx = (f: jest.Mock): HttpContext => ({
    baseUrl: 'https://api', platform: 'android', appVersion: '1.0.0', buildNumber: 7, getOrgCode: () => 'DEMO', getDeviceId: () => 'dev-1', getAccessToken: () => 'tok',
    refresh: async () => ({ rejected: true, code: 'UNAUTHENTICATED' }), onBlocked: jest.fn(), uuid: () => 'req-1', fetchImpl: f as unknown as typeof fetch,
  });
  const res503 = (details: Record<string, unknown>, header: string | null) =>
    ({ status: 503, headers: { get: (h: string) => (h === 'Retry-After' ? header : null) }, json: async () => ({ success: false, error: { code: 'INTERNAL_ERROR', message: 'busy', retryable: true, details }, meta: {} }) }) as unknown as Response;
  it('the header fills retryAfterSeconds when the body has none; the body wins when it has one', async () => {
    let f = jest.fn(async () => res503({ reason: 'SERVER_BUSY' }, '3'));
    await expect(createHttpClient(ctx(f)).request('/x')).rejects.toMatchObject({ code: 'INTERNAL_ERROR', retryable: true, status: 503, details: { reason: 'SERVER_BUSY', retryAfterSeconds: 3 } });
    f = jest.fn(async () => res503({ reason: 'SERVER_BUSY', retryAfterSeconds: 2 }, '9'));
    await expect(createHttpClient(ctx(f)).request('/x')).rejects.toMatchObject({ details: { retryAfterSeconds: 2 } });
  });
});

describe('sync: a busy server is a temporary fault', () => {
  function world(answers: ('BUSY' | 'OK')[], busy: { retryAfterSeconds: number; jitter: number } = { retryAfterSeconds: 2, jitter: 0.25 }) {
    let clock = 1_000_000;
    const sent: string[][] = [];
    const store = new MemoryOutboxStore();
    let n = 0;
    const e = new SyncEngine({
      store, uuid: () => `op-${++n}`, now: () => clock, jitter: () => busy.jitter, cursors: new MemoryCursorStore(), datasets: [],
      applier: { async onAccepted() {}, async applyServerRecord() {}, async applyChanges() {}, async resetDataset() {} },
      transport: {
        async push(ops) {
          sent.push(ops.map((o) => o.operationId));
          if (answers.shift() === 'BUSY') throw new TransportError('INTERNAL_ERROR', 'busy', true, { reason: 'SERVER_BUSY', retryAfterSeconds: busy.retryAfterSeconds });
          return ops.map((o) => ({ operationId: o.operationId, status: 'ACCEPTED' as const, serverVersion: 1 }));
        },
        async pull() {
          return { changes: [], nextCursor: '', hasMore: false, resetRequired: false };
        },
      },
    });
    return { e, store, sent, at: (ms: number) => (clock = ms), now: () => clock };
  }
  it('waits Retry-After plus a spread, then sends again with the same operation id; nothing is lost', async () => {
    const w = world(['BUSY', 'OK']);
    const op = await w.e.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: { name: 'A' }, baseVersion: null, clientTime: new Date(w.now()).toISOString() });
    await w.e.syncNow({ pull: false }).catch(() => undefined);
    const after = (await w.store.listAll())[0]!;
    expect(after).toMatchObject({ operationId: op.operationId, status: 'QUEUED', lastErrorCode: 'INTERNAL_ERROR', attempts: 1 });
    // 2 s from the server plus a spread (jitter 0.25 → +0.5 s): not the 1 s of the first exponential step
    expect(after.nextAttemptAt).toBe(1_000_000 + 2_500);
    w.at(1_000_000 + 2_000);
    await w.e.syncNow({ pull: false });
    expect(w.sent).toHaveLength(1); // not before its time
    w.at(1_000_000 + 2_500);
    await w.e.syncNow({ pull: false });
    expect(w.sent).toEqual([[op.operationId], [op.operationId]]);
    expect((await w.store.listAll()).filter((o) => o.status !== 'SYNCED')).toEqual([]);
  });
  it.each([
    [900, 1, 15],
    [3600, 1, 15],
    [600, 1, 15],
    [600, 0, 10],
    [300, 1, 10],
  ])('third review of 12f7f38 (4): Retry-After %i s, spread %f → %i minutes; never more than 15 in all', async (ra, jitter, minutes) => {
    const w = world(['BUSY'], { retryAfterSeconds: ra, jitter });
    await w.e.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: { name: 'A' }, baseVersion: null, clientTime: new Date(w.now()).toISOString() });
    await w.e.syncNow({ pull: false }).catch(() => undefined);
    expect(((await w.store.listAll())[0]!.nextAttemptAt! - 1_000_000) / 60_000).toBe(minutes);
  });
});

describe('sign-in: a busy server keeps what was typed and is not a wrong password / OTP', () => {
  it('password: kept, with the busy words; a wrong password still clears it', async () => {
    const login = jest.spyOn(actions, 'passwordLogin').mockRejectedValueOnce(busy()).mockRejectedValueOnce(wrong());
    const { result } = renderHook(() => usePasswordSignIn());
    act(() => {
      result.current.setIdentifier('9822010000');
      result.current.setPassword('Secret#123');
    });
    await act(async () => result.current.submit());
    expect(result.current.password).toBe('Secret#123');
    expect(result.current.serverError).toEqual({ text: 'The server is busy, try again in a moment.', retryable: true });
    await act(async () => result.current.submit());
    expect(login).toHaveBeenCalledTimes(2);
    expect(result.current.password).toBe('');
    expect(result.current.serverError?.text).not.toBe('The server is busy, try again in a moment.');
  });
  it('OTP: the code stays in its field with the busy words', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ mobile: '9822010000', resend: '30', expires: '300' });
    useApp.setState({ online: true });
    jest.spyOn(actions, 'verifyOtp').mockRejectedValue(busy());
    render(<OtpScreen />);
    fireEvent.changeText(screen.getByTestId('otp-input'), '123456');
    await act(async () => undefined);
    expect(await screen.findByText('The server is busy, try again in a moment.')).toBeTruthy();
    expect(screen.getByTestId('otp-input').props.value).toBe('123456');
  });
});
