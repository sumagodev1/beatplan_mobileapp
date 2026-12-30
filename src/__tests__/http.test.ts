import { createHttpClient, type HttpContext } from '../core/api/http';
import { raiseSessionNumber } from '../core/api/refreshTurn';
import { ApiError } from '../core/api/types';

function res(status: number, body: unknown) {
  return { status, json: async () => body } as unknown as Response;
}
function ctx(fetchImpl: jest.Mock, over: Partial<HttpContext> = {}): HttpContext {
  return {
    baseUrl: 'https://api', platform: 'android', appVersion: '1.0.0', buildNumber: 7,
    getOrgCode: () => 'DEMO', getDeviceId: () => 'dev-1', getAccessToken: () => 'tok',
    refresh: async () => ({ rejected: true, code: 'UNAUTHENTICATED' }), onBlocked: jest.fn(), uuid: () => 'req-1', fetchImpl: fetchImpl as unknown as typeof fetch, ...over,
  };
}

describe('http client', () => {
  it('sends app build headers and unwraps the success envelope', async () => {
    const f = jest.fn(async () => res(200, { success: true, data: { a: 1 }, meta: { requestId: 'x', timestamp: '' } }));
    const http = createHttpClient(ctx(f));
    await expect(http.request('/x', { method: 'POST', body: { b: 2 }, idempotencyKey: 'k1', query: { q: 'a b', n: null } })).resolves.toEqual({ a: 1 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api/x?q=a%20b');
    expect(init.headers).toMatchObject({
      'X-App-Platform': 'android', 'X-App-Build': '7', 'X-App-Version': '1.0.0', 'X-Organization-Code': 'DEMO',
      'X-Device-Id': 'dev-1', 'Idempotency-Key': 'k1', Authorization: 'Bearer tok',
    });
  });
  it('maps error envelope to ApiError', async () => {
    const f = jest.fn(async () => res(422, { success: false, error: { code: 'VALIDATION_FAILED', message: 'bad', retryable: false }, meta: {} }));
    await expect(createHttpClient(ctx(f)).request('/x')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', retryable: false, status: 422 });
  });
  it('FORCE_UPDATE_REQUIRED triggers the gate', async () => {
    const f = jest.fn(async () => res(426, { success: false, error: { code: 'FORCE_UPDATE_REQUIRED', message: 'update', retryable: false }, meta: {} }));
    const c = ctx(f);
    await expect(createHttpClient(c).request('/x')).rejects.toBeInstanceOf(ApiError);
    expect(c.onBlocked).toHaveBeenCalledWith('FORCE_UPDATE_REQUIRED');
  });
  it('network failure → retryable NETWORK_ERROR', async () => {
    const f = jest.fn(async () => { throw new TypeError('Network request failed'); });
    await expect(createHttpClient(ctx(f)).request('/x')).rejects.toMatchObject({ code: 'NETWORK_ERROR', retryable: true });
  });
  it('refreshes once on TOKEN_EXPIRED and retries', async () => {
    const f = jest
      .fn()
      .mockResolvedValueOnce(res(401, { success: false, error: { code: 'TOKEN_EXPIRED', message: '', retryable: false }, meta: {} }))
      .mockResolvedValueOnce(res(200, { success: true, data: 'ok', meta: {} }));
    const refresh = jest.fn(async () => ({ token: 'new' }));
    await expect(createHttpClient(ctx(f, { refresh })).request('/x')).resolves.toBe('ok');
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it('failed refresh signs the user out', async () => {
    const f = jest.fn(async () => res(401, { success: false, error: { code: 'TOKEN_EXPIRED', message: '', retryable: false }, meta: {} }));
    const c = ctx(f);
    await expect(createHttpClient(c).request('/x')).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
    expect(c.onBlocked).toHaveBeenCalledWith('UNAUTHENTICATED');
  });

  const e401 = (code = 'UNAUTHENTICATED', details?: unknown) =>
    res(401, { success: false, error: { code, message: '', retryable: false, details }, meta: {} });

  it('INVALID_CREDENTIALS (401) never triggers a refresh', async () => {
    const f = jest.fn(async () => e401('INVALID_CREDENTIALS'));
    const refresh = jest.fn();
    const c = ctx(f, { refresh });
    await expect(createHttpClient(c).request('/x')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(refresh).not.toHaveBeenCalled();
    expect(c.onBlocked).not.toHaveBeenCalled();
  });
  it('transient refresh failure keeps the session and throws the retryable error', async () => {
    const transient = new ApiError('NETWORK_ERROR', 'offline', true);
    const f = jest.fn(async () => e401());
    const c = ctx(f, { refresh: async () => ({ transient }) });
    await expect(createHttpClient(c).request('/x')).rejects.toBe(transient);
    expect(c.onBlocked).not.toHaveBeenCalled();
  });
  it('account-state rejection is rethrown without a second sign-out', async () => {
    const state = new ApiError('ACCOUNT_INACTIVE', 'inactive', false);
    const f = jest.fn(async () => e401());
    const c = ctx(f, { refresh: async () => ({ rejected: true, code: 'ACCOUNT_INACTIVE', error: state }) });
    await expect(createHttpClient(c).request('/x')).rejects.toBe(state);
    expect(c.onBlocked).not.toHaveBeenCalled();
  });
  it('401 with reason SESSION_REVOKED ends the session without trying a refresh', async () => {
    const f = jest.fn(async () => e401('UNAUTHENTICATED', { reason: 'SESSION_REVOKED' }));
    const refresh = jest.fn();
    const c = ctx(f, { refresh });
    await expect(createHttpClient(c).request('/x')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(refresh).not.toHaveBeenCalled();
    expect(c.onBlocked).toHaveBeenCalledWith('UNAUTHENTICATED', { reason: 'SESSION_REVOKED' });
  });

  it.each([
    ['hangs for ever', () => new Promise(() => undefined)],
    ['is cut off by the abort', (signal: AbortSignal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))))],
  ])('the headers come and the body %s → TIMEOUT that can be tried again, not an empty answer', async (_n, body) => {
    const f = jest.fn(async (_u: string, init: RequestInit) => ({ status: 200, json: () => body(init.signal as AbortSignal) }) as unknown as Response);
    await expect(createHttpClient(ctx(f as unknown as jest.Mock, { timeoutMs: 30 })).request('/x')).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true });
  });
  it('a body that is not JSON: the status decides, as before', async () => {
    const f = jest.fn(async () => ({ status: 502, json: async () => { throw new SyntaxError('<html>'); } }) as unknown as Response);
    await expect(createHttpClient(ctx(f)).request('/x')).rejects.toMatchObject({ code: 'NETWORK_ERROR', retryable: true, status: 502 });
  });

  it('someone else signed in while the refresh ran: the call is not repeated with their token', async () => {
    const f = jest.fn(async () => e401());
    const c = ctx(f, { refresh: async () => { raiseSessionNumber(); return { token: 'next person' }; } });
    await expect(createHttpClient(c).request('/x', { method: 'POST', body: { of: 'the first person' } })).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('the first person\'s refresh still runs: the next person\'s call gets its own, not that answer; calls of one session share one', async () => {
    let answerFirst!: () => void;
    let n = 0;
    const token = { now: 'A' };
    const refresh = jest.fn(async () => {
      n += 1;
      if (n === 1) {
        await new Promise<void>((r) => { answerFirst = r; });
        return { transient: new ApiError('CONFLICT', 'The session changed', true) };
      }
      token.now = 'B2';
      return { token: 'B2' };
    });
    const f = jest.fn(async (_u: string, init: { headers: Record<string, string> }) => (init.headers.Authorization === 'Bearer B2' ? res(200, { success: true, data: 1 }) : e401()));
    const http = createHttpClient(ctx(f as unknown as jest.Mock, { refresh, getAccessToken: () => token.now }));
    const first = http.request('/x').catch((e: ApiError) => e.code);
    await new Promise((r) => setTimeout(r, 0));
    raiseSessionNumber();
    token.now = 'B';
    await expect(Promise.all([http.request('/y'), http.request('/z')])).resolves.toEqual([1, 1]);
    expect(refresh).toHaveBeenCalledTimes(2);
    answerFirst();
    expect(await first).toBe('CONFLICT');
  });
  it.each([undefined, { reason: 'SESSION_REVOKED' }])('a 401 that comes after the session changed neither refreshes nor ends the new one (%p)', async (details) => {
    const refresh = jest.fn();
    const c = ctx(jest.fn(async () => { raiseSessionNumber(); return e401('UNAUTHENTICATED', details); }), { refresh });
    await expect(createHttpClient(c).request('/x')).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });
    expect(refresh).not.toHaveBeenCalled();
    expect(c.onBlocked).not.toHaveBeenCalled();
  });
});
