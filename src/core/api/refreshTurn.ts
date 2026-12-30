/**
 * A refresh token works once. The app and the sending behind the screen (core/tracking/headlessLive.ts) each have their
 * own connection to the server but the same stored token: when the app is opened while a background upload refreshes,
 * both would present the same one and the server could end the session (REFRESH_TOKEN_REUSE). So one refresh at a time;
 * the next one reads the stored token only when it is its turn. One that never answers holds the others up for
 * REFRESH_TURN_MS at most (a request gives up before that by itself).
 */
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
