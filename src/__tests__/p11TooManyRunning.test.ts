/**
 * P11-K81 / P11-M141 (contract "Too much at once"): 429 RATE_LIMITED with reason TOO_MANY_RUNNING on figures, people of a
 * figure, targets, calendar and map: asked once more after the wait the server names, then said in calm words. Every other
 * refusal is as before, and nothing is asked again once somebody else is signed in.
 */
import { describeError } from '../core/api/errorText';
import type { HttpClient } from '../core/api/http';
import { createLiveApi } from '../core/api/liveApi';
import { raiseSessionNumber } from '../core/api/refreshTurn';
import { ApiError } from '../core/api/types';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';

const busy = (details: object = {}) => new ApiError('RATE_LIMITED', 'x', true, { reason: 'TOO_MANY_RUNNING', scope: 'PERSON', max: 4, retryAfterSeconds: 5, ...details }, 429);
const request = jest.fn();
const api = createLiveApi({ request } as unknown as HttpClient, () => 'id');
const CALLS: [string, () => Promise<unknown>][] = [
  ['/mobile/targets/me', () => api.myTargets('MONTH')],
  ['/mobile/kpis/values', () => api.kpiValues({} as never)],
  ['/mobile/kpis/breakdown', () => api.kpiBreakdown({} as never)],
  ['/mobile/calendar', () => api.calendar({} as never)],
  ['/mobile/map', () => api.layerMap({} as never)],
];
/** The call's end, without an unhandled rejection while the clock is moved. */
const ended = (p: Promise<unknown>) => p.then(() => 'answered', (e: unknown) => e);

beforeEach(() => {
  jest.useFakeTimers();
  request.mockReset();
});
afterEach(() => jest.useRealTimers());

it.each(CALLS)('%s: asked once more after the wait, never sooner and never a third time', async (route, call) => {
  const last = busy();
  request.mockRejectedValueOnce(busy()).mockRejectedValueOnce(last).mockResolvedValue({});
  const end = ended(call());
  await jest.advanceTimersByTimeAsync(4_900);
  expect(request).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(200);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
  expect(request.mock.calls[0]![0]).toBe(route);
  expect(await end).toBe(last);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(2);
});

it('what the second try says counts, not the first refusal', async () => {
  request.mockRejectedValueOnce(busy()).mockRejectedValueOnce(new ApiError('NOT_FOUND', 'x', false, undefined, 404));
  const end = ended(api.calendar({} as never));
  await jest.advanceTimersByTimeAsync(5_100);
  expect(await end).toMatchObject({ code: 'NOT_FOUND' });
});

it.each([[60, 10_000], [0, 5_000], [undefined, 5_000], [2, 2_000]])('the server names %s s: waited %s ms', async (retryAfterSeconds, ms) => {
  request.mockRejectedValue(busy({ retryAfterSeconds }));
  const end = ended(api.layerMap({} as never));
  await jest.advanceTimersByTimeAsync(ms - 50);
  expect(request).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(100);
  expect(request).toHaveBeenCalledTimes(2);
  await end;
});

it('any other refusal (an older server\'s plain 429 too) is not asked again', async () => {
  for (const e of [new ApiError('RATE_LIMITED', 'x', true, { retryAfterSeconds: 5 }, 429), new ApiError('FORBIDDEN', 'x', false, undefined, 403), new ApiError('NETWORK_ERROR', 'x', true)]) {
    request.mockReset();
    request.mockRejectedValue(e);
    const end = ended(api.kpiValues({} as never));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(await end).toBe(e);
    expect(request).toHaveBeenCalledTimes(1);
  }
});

it('somebody else signed in during the wait: not asked in their name', async () => {
  request.mockRejectedValueOnce(busy()).mockResolvedValue({});
  const end = ended(api.kpiValues({} as never));
  await jest.advanceTimersByTimeAsync(1_000);
  raiseSessionNumber();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(await end).toMatchObject({ code: 'CONFLICT' });
  expect(request).toHaveBeenCalledTimes(1);
});

it('calm words, without a number of seconds or "requests", in all three languages', () => {
  expect(describeError(busy())).toEqual({ key: 'errors.figuresBusyMine' });
  expect(describeError(busy({ scope: 'SERVER' }))).toEqual({ key: 'errors.figuresBusy' });
  expect(describeError(busy({ scope: undefined }))).toEqual({ key: 'errors.figuresBusy' });
  const texts = [en, hi, mr].flatMap((d) => [d.errors.figuresBusyMine, d.errors.figuresBusy]);
  expect(new Set(texts).size).toBe(6);
  for (const x of texts) expect(x).not.toMatch(/\{\{|request|\d/i);
});
