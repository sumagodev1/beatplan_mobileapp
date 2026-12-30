/** Opening the app while a background upload refreshes: one refresh at a time, so the same token is never used twice. */
import { inRefreshTurn, REFRESH_TURN_MS } from '../core/api/refreshTurn';

it('the second refresh starts after the first and reads the new token; a failed one holds nobody up', async () => {
  let stored = 'r0';
  const used: string[] = [];
  const refresh = (next: string) => async () => {
    const rt = stored;
    used.push(rt);
    await Promise.resolve();
    stored = next;
    return next;
  };
  expect(await Promise.all([inRefreshTurn(refresh('r1')), inRefreshTurn(refresh('r2'))])).toEqual(['r1', 'r2']);
  expect(used).toEqual(['r0', 'r1']);
  await expect(inRefreshTurn(async () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
  expect(await inRefreshTurn(refresh('r3'))).toBe('r3');
});

it('a refresh that never answers holds the next one up for a limited time only, and its own late answer changes nothing', async () => {
  jest.useFakeTimers();
  try {
    let answer!: (v: string) => void;
    const hanging = inRefreshTurn(() => new Promise<string>((r) => { answer = r; }));
    const next = jest.fn(async () => 'next');
    const second = inRefreshTurn(next);
    await jest.advanceTimersByTimeAsync(REFRESH_TURN_MS - 1);
    expect(next).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(await second).toBe('next');
    answer('late');
    expect(await hanging).toBe('late');
    expect(await inRefreshTurn(async () => 'third')).toBe('third');
    await jest.advanceTimersByTimeAsync(0); // the turn ends a moment after the answer
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});
