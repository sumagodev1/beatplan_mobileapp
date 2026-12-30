/**
 * A refresh token works once. The app and the sending behind the screen (core/tracking/headlessLive.ts) each have their
 * own connection to the server but the same stored token: when the app is opened while a background upload refreshes,
 * both would present the same one and the server could end the session (REFRESH_TOKEN_REUSE). So one refresh at a time;
 * the next one reads the stored token only when it is its turn. One that never answers holds the others up for
 * REFRESH_TURN_MS at most (a request gives up before that by itself).
 */
import { ApiError } from './types';

export const REFRESH_TURN_MS = 25_000;
let turn: Promise<unknown> = Promise.resolve();

export function inRefreshTurn<T>(refresh: () => Promise<T>): Promise<T> {
  const mine = turn.then(refresh);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // the time counts from its own start, not while it waits
  const tooLong = turn.then(() => new Promise<void>((next) => { timer = setTimeout(next, REFRESH_TURN_MS); }));
  turn = Promise.race([mine.then(() => undefined, () => undefined), tooLong]).finally(() => clearTimeout(timer));
  return mine;
}

/**
 * Which session the app is in: raised whenever one ends or a new one starts. The server knows whose a call is only by
 * its token, so whatever began in one session is never sent, stored or acted on in the next one.
 */
let session = 0;
export const sessionNumber = (): number => session;
export function raiseSessionNumber(): number {
  session += 1;
  return session;
}
/** Nothing is wrong with the work itself: it stays and goes with its own person's next session. */
export const sessionChanged = (): ApiError => new ApiError('CONFLICT', 'The session changed', true);

let storing: Promise<unknown> = Promise.resolve();
/** Token pairs are compared and written one after the other (only the phone's storage: never waits for the network). */
export function inStoreTurn<T>(store: () => Promise<T>): Promise<T> {
  const mine = storing.then(store);
  storing = mine.then(() => undefined, () => undefined);
  return mine;
}
