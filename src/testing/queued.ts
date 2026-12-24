/**
 * Round 6 (5) test helpers: queued answers (profile confirmation, tracking consent, location disclosure) live in the
 * encrypted storage with the id of the person who gave them.
 */
import { useApp } from '../core/app';
import { sessionVault } from '../core/db/sessionVault';
import { type QueuedAcceptanceKey, removeQueued, writeQueued } from '../core/queuedAcceptances';

/** Queue `value` as the signed-in person's answer (or `userId`'s). */
export function queueAs(key: QueuedAcceptanceKey, value: object, userId = useApp.getState().me?.user.id): Promise<void> {
  if (!userId) throw new Error('queueAs: nobody is signed in');
  return writeQueued(key, userId, value);
}
/** The stored entry, whoever gave it (null when none). */
export function queuedEntry<T = Record<string, unknown>>(key: QueuedAcceptanceKey): Promise<T | null> {
  return sessionVault.getJSONStrict<T>(key);
}
export const unqueue = (key: QueuedAcceptanceKey) => removeQueued(key);
