import type { Bootstrap } from './contracts';

/**
 * 13.B7a-2: what the server says it takes (`bootstrap.capabilities`); an older server sends none.
 * `FOR_USER_ID` (P11-C82) is the phone's name for "takes `forUserId`": no server lists it yet, so the field stays off.
 */
export type ServerCapability = 'CLIENT_IDS' | 'DEVICE_CONSENT_TIME' | 'UNSENT_COUNTS' | 'FOR_USER_ID';

export function serverCan(boot: Pick<Bootstrap, 'capabilities'> | null | undefined, capability: ServerCapability): boolean {
  return Array.isArray(boot?.capabilities) && boot.capabilities.includes(capability);
}

/** P11-C82: the part of a request that names whose work it is; empty for a server that does not know the field. */
export function forPerson(boot: Pick<Bootstrap, 'capabilities'> | null | undefined, person: string | null | undefined): { forUserId?: string } {
  return person && serverCan(boot, 'FOR_USER_ID') ? { forUserId: person } : {};
}
