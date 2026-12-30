/**
 * Phase 11 (owner's phone: a sign-out the server never heard of) — sessions that ended on this phone and that the
 * server has not confirmed yet. Their refresh tokens are kept in secure storage under their own key, only to tell the
 * server "this session is over" (POST /auth/logout): nothing here signs anybody in, and the sign-in reads another key.
 * No wipe removes the key, so it survives a sign-out with a wipe and a restart.
 *
 * Late or repeated sending is safe (server, auth.service `logout`): it looks up the session the token belongs to and
 * ends only that one — also with a token that was exchanged meanwhile, without the reuse check of /auth/refresh. A new
 * sign-in is always a new session. Unknown, expired or already ended sessions are answered with success.
 */
import { ApiError } from '../api/types';

/** Ten sign-outs without the server in between cannot happen (each sign-in needs it); a bound for the storage only. */
export const ENDED_SESSIONS_MAX = 10;
/** The longest life of a refresh token on the server (REFRESH_TOKEN_TTL_DAYS ≤ 180): after that nothing is open. */
export const ENDED_SESSION_KEEP_MS = 180 * 86_400_000;

type Ended = { token: string; at: number };
export type EndedSessionsDeps = {
  load: () => Promise<string | null>;
  save: (value: string | null) => Promise<void>;
  tell: (refreshToken: string) => Promise<unknown>;
  online: () => boolean;
  now?: () => number;
};

function parse(raw: string | null): Ended[] {
  try {
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((e): e is Ended => typeof e?.token === 'string' && !!e.token && typeof e?.at === 'number') : [];
  } catch {
    return [];
  }
}

/** The server refuses the token itself: there is no such open session. Everything else is tried again. */
const isOver = (e: unknown) => e instanceof ApiError && [400, 401, 404, 410, 422].includes(e.status ?? 0);
const noAnswer = (e: unknown) => !(e instanceof ApiError) || e.code === 'NETWORK_ERROR' || e.code === 'TIMEOUT';

export class EndedSessions {
  /** Known to be empty: the minute timer then does not read the key store. */
  private empty = false;
  private tail: Promise<unknown> = Promise.resolve();
  private telling: Promise<void> | null = null;

  constructor(private readonly deps: EndedSessionsDeps) {}

  /** Changes to the stored list run one after the other (a sign-out while an earlier one is being told). */
  private change(fn: (list: Ended[]) => Ended[]): Promise<void> {
    const next = this.tail.then(async () => {
      const list = parse(await this.deps.load());
      const after = fn(list);
      if (JSON.stringify(after) !== JSON.stringify(list)) await this.deps.save(after.length ? JSON.stringify(after) : null);
      this.empty = !after.length;
    });
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** Kept before the session's own tokens are removed. */
  add(token: string): Promise<void> {
    return this.change((list) => (list.some((e) => e.token === token) ? list : [...list, { token, at: this.deps.now?.() ?? Date.now() }].slice(-ENDED_SESSIONS_MAX)));
  }

  /** Tells the server about every kept session, once each; what it did not confirm stays for the next call. */
  flush(): Promise<void> {
    if (this.empty || !this.deps.online()) return Promise.resolve();
    this.telling ??= this.tellAll().finally(() => {
      this.telling = null;
    });
    return this.telling;
  }

  private async tellAll(): Promise<void> {
    const tried = new Set<string>();
    const now = this.deps.now?.() ?? Date.now();
    try {
      await this.change((list) => list.filter((e) => now - e.at < ENDED_SESSION_KEEP_MS));
      for (;;) {
        await this.tail;
        const next = parse(await this.deps.load()).find((e) => !tried.has(e.token));
        if (!next || !this.deps.online()) return;
        tried.add(next.token);
        try {
          await this.deps.tell(next.token);
        } catch (e) {
          if (noAnswer(e)) return;
          if (!isOver(e)) continue;
        }
        await this.change((list) => list.filter((e) => e.token !== next.token));
      }
    } catch {
      // the key store cannot be read now: next time
    }
  }
}
