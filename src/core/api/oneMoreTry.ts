import { sessionChanged, sessionNumber } from './refreshTurn';
import { ApiError, detailNumber, detailString } from './types';

/**
 * Contract "Too much at once" (P11-K81): 429 RATE_LIMITED with this reason means that too many figures, calendars or
 * maps are being calculated, by this person (`scope: PERSON`) or on the server (`SERVER`). Nothing was done.
 */
export function isTooManyRunning(e: unknown): boolean {
  return e instanceof ApiError && e.code === 'RATE_LIMITED' && detailString(e, 'reason') === 'TOO_MANY_RUNNING';
}

const WAIT_SECONDS = 5;
const MAX_WAIT_SECONDS = 10;

/** P11-M141: figures, calendar and map are asked for once more after the wait the server names; then the person decides. */
export async function oneMoreTry<T>(ask: () => Promise<T>): Promise<T> {
  const mine = sessionNumber();
  try {
    return await ask();
  } catch (e) {
    if (!isTooManyRunning(e)) throw e;
    const named = detailNumber(e as ApiError, 'retryAfterSeconds');
    const seconds = Math.min(named !== null && named > 0 ? named : WAIT_SECONDS, MAX_WAIT_SECONDS);
    await new Promise((go) => setTimeout(go, seconds * 1000));
    // somebody else signed in meanwhile: the answer would be theirs
    if (mine !== sessionNumber()) throw sessionChanged();
    return ask();
  }
}
