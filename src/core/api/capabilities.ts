import type { Bootstrap } from './contracts';
import { sessionChanged, sessionNumber } from './refreshTurn';
import { ApiError } from './types';

/** 13.B7a-2: what the server says it takes (`bootstrap.capabilities`); an older server sends none. */
export type ServerCapability = 'CLIENT_IDS' | 'DEVICE_CONSENT_TIME' | 'UNSENT_COUNTS' | 'FOR_USER_ID' | 'LATE_SHIFT_CHECK_IN';
type Listed = Pick<Bootstrap, 'capabilities'> | null | undefined;

export function serverCan(boot: Listed, capability: ServerCapability): boolean {
  return Array.isArray(boot?.capabilities) && boot.capabilities.includes(capability);
}

/** The refusal is about the field `forUserId` itself; one about anything else in the request is not. */
function refusesTheName(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_FAILED') return false;
  const d = e.details as unknown;
  return !Array.isArray(d) || !d.length || JSON.stringify(d).includes('forUserId');
}
/** Capability lists that turned out to be out of date: the server was set back since the bootstrap was read. */
const outOfDate = new WeakSet<object>();

/**
 * P11-C82: sends work with the name of the person it belongs to, to a server that lists FOR_USER_ID (none does yet).
 * A server that was set back since the bootstrap was read may refuse the field: the same work goes once more without it,
 * and later work too until the bootstrap is read again (`onRefused`). So the field never makes work count as refused.
 */
export async function sendNamed<T>(boot: Listed, person: string | null | undefined, send: (whose: { forUserId?: string }) => Promise<T>, onRefused?: () => void): Promise<T> {
  const list = boot?.capabilities;
  if (!person || !list || !serverCan(boot, 'FOR_USER_ID') || outOfDate.has(list)) return send({});
  const mine = sessionNumber();
  try {
    return await send({ forUserId: person });
  } catch (e) {
    if (!refusesTheName(e)) throw e;
    outOfDate.add(list);
    onRefused?.();
    // someone else signed in meanwhile: without the name it would be taken as theirs
    if (mine !== sessionNumber()) throw sessionChanged();
    return send({});
  }
}
