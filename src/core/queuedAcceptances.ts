/**
 * Round 6 (5): answers given on this phone and not on the server yet — the profile confirmation (with its correction
 * request), the tracking consent and the location disclosure. They are evidence about one person, so they live in the
 * encrypted storage (BUILD_GUIDE: personal data encrypted at rest), each with the id of the person who gave it:
 *  - an entry is read (and so sent or shown) only for that person; another person's entry found while someone else is
 *    signed in is removed, never sent in their name;
 *  - an answer whose sending ends after the session changed is not written back (the caller checks its session epoch).
 * Entries an older build kept in plain AsyncStorage are moved here once at the start, for the person they belong to.
 */
import { sessionVault } from './db/sessionVault';
import { queueChanged } from './unsent';
import { KEYS, kv } from './storage';

export const QUEUED_ACCEPTANCE_KEYS = [KEYS.pendingProfileConfirm, KEYS.pendingLocationDisclosure, KEYS.pendingTrackingConsent, KEYS.pendingRouteNo] as const;
export type QueuedAcceptanceKey = (typeof QUEUED_ACCEPTANCE_KEYS)[number];
type Owned = { userId?: unknown };

/**
 * The entry of `userId` (null when there is none, or nobody is named). Another person's entry is removed. Throws when
 * the encrypted storage cannot be read: "could not be read" is not "nothing queued".
 */
export async function readQueued<T extends object>(key: QueuedAcceptanceKey, userId: string | null | undefined): Promise<T | null> {
  if (!userId) return null;
  const v = await sessionVault.getJSONStrict<T & Owned>(key);
  if (!v || typeof v !== 'object') return null;
  if (v.userId !== userId) {
    await removeQueued(key);
    return null;
  }
  return v;
}

/** Stores the answer of `userId` (replacing what was there). */
export async function writeQueued(key: QueuedAcceptanceKey, userId: string, value: object): Promise<void> {
  await sessionVault.setJSON(key, { ...value, userId });
  queueChanged();
}

/** Removes the entry (and an older build's plain copy). Never throws. */
export async function removeQueued(key: QueuedAcceptanceKey): Promise<void> {
  await sessionVault.remove(key);
  queueChanged();
}

/** All queued answers on the phone, whoever gave them (throws when the storage cannot be read). */
export async function countQueued(): Promise<number> {
  const all = await Promise.all(QUEUED_ACCEPTANCE_KEYS.map((k) => sessionVault.getJSONStrict<unknown>(k)));
  const plain = await Promise.all(QUEUED_ACCEPTANCE_KEYS.map((k) => kv.getItem(k)));
  return all.filter((v) => v !== null).length + plain.filter((v) => v !== null).length;
}

/**
 * Entries an older build kept in plain AsyncStorage: moved into the encrypted storage for `owner` — the person whose
 * session (or kept work) is on the phone. Nobody known → removed (it can never be told whose they are; the server asks
 * again). The plain copy goes only after the move worked; a failed move is tried at the next start.
 */
export async function moveLegacyQueued(owner: string | null): Promise<void> {
  for (const key of QUEUED_ACCEPTANCE_KEYS) {
    const raw = await kv.getItem(key).catch(() => null);
    if (raw === null) continue;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (owner && parsed && typeof parsed === 'object') {
      try {
        if ((await sessionVault.getJSONStrict<unknown>(key)) === null) await writeQueued(key, owner, parsed);
      } catch {
        continue; // the storage cannot be read now: kept, moved at the next start
      }
    }
    await kv.removeItem(key).catch(() => undefined);
  }
}
