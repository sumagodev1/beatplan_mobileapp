/**
 * Encrypted session values (review L4): the bootstrap (permissions, roles, data scope, effective policy, navigation)
 * and the signed-in user's profile live in the encrypted database (SQLCipher, key in Keychain / Keystore), not in
 * plain AsyncStorage. Values stored by older builds in AsyncStorage are moved here on first read.
 */
import { getDb } from './database';
import { KEYS, kv } from '../storage';

/** Keys kept in the vault instead of AsyncStorage. */
export const VAULT_KEYS: ReadonlySet<string> = new Set<string>([KEYS.bootstrap, KEYS.me, KEYS.pendingDecisions, KEYS.trackingConfig, KEYS.routeSharing, KEYS.notificationsCache]);

export const sessionVault = {
  async getJSON<T>(key: string): Promise<T | null> {
    let raw: string | null = null;
    try {
      const db = await getDb();
      raw = (await db.getFirstAsync<{ value: string }>('SELECT value FROM session_vault WHERE key = ?', [key]))?.value ?? null;
    } catch {
      raw = null; // database not available (locked after a wipe / first start): fall through to the legacy copy
    }
    if (raw === null) {
      // Written by a build before the vault: move it (and never leave it in plain storage).
      const legacy = await kv.getItem(key);
      if (legacy !== null) {
        await kv.removeItem(key);
        await sessionVault.setRaw(key, legacy).catch(() => undefined);
        raw = legacy;
      }
    }
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  },
  /**
   * Vault-only read that THROWS when the database cannot be read (no legacy fallback). For read-modify-write of
   * values that must never be overwritten from a failed read (legacy approval notes, review M1).
   */
  async getJSONStrict<T>(key: string): Promise<T | null> {
    const db = await getDb();
    const raw = (await db.getFirstAsync<{ value: string }>('SELECT value FROM session_vault WHERE key = ?', [key]))?.value ?? null;
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  },
  async setRaw(key: string, value: string): Promise<void> {
    const db = await getDb();
    await db.runAsync('INSERT OR REPLACE INTO session_vault (key, value) VALUES (?, ?)', [key, value]);
  },
  setJSON: (key: string, value: unknown) => sessionVault.setRaw(key, JSON.stringify(value)),
  /**
   * Removes every key that starts with one of `prefixes` (LIKE is not used: "_" and "%" would be wildcards) and the
   * `keys` named in full. Throws when it cannot. One statement: what is written after the call is never taken by it.
   */
  async removeStartingWith(prefixes: readonly string[], keys: readonly string[] = []): Promise<void> {
    const db = await getDb();
    const where = [...prefixes.map(() => 'substr(key, 1, ?) = ?'), ...keys.map(() => 'key = ?')].join(' OR ');
    if (where) await db.runAsync(`DELETE FROM session_vault WHERE ${where}`, [...prefixes.flatMap((p) => [p.length, p]), ...keys]);
  },
  /** Removes the vault row and any legacy plain copy. Never throws (sign-out must always finish). */
  async remove(key: string): Promise<void> {
    await kv.removeItem(key).catch(() => undefined);
    try {
      const db = await getDb();
      await db.runAsync('DELETE FROM session_vault WHERE key = ?', [key]);
    } catch {
      /* database gone / locked: nothing left to remove */
    }
  },
};

/** Remove a stored session value wherever it lives (vault or AsyncStorage). */
export function removeStored(key: string): Promise<void> {
  return VAULT_KEYS.has(key) ? sessionVault.remove(key) : kv.removeItem(key);
}
