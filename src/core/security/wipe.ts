/**
 * Device revoked / sign-out clean-up (PHASE2_CONTRACT §4).
 *
 * wipe = true  → destroy the SQLCipher database file AND its key, all secure storage (tokens),
 *                cached session data and the remembered organization. The app returns to org code.
 * wipe = false → sign out and keep nothing sensitive in plain storage: tokens, cached profile /
 *                bootstrap, biometric setting and pending profile confirmation are removed. The
 *                encrypted DB (unsynced work) stays, protected by its Keychain key; if a DIFFERENT
 *                user signs in next, it is wiped before their data loads (see app.ts finishSignIn).
 */
export type WipeDeps = {
  destroyDatabase: () => Promise<void>;
  clearDatabase: () => Promise<void>;
  removeSecure: (key: string) => Promise<void>;
  removeKv: (key: string) => Promise<void>;
};

export type WipeKeys = {
  /** Always removed (tokens). */
  sessionSecure: readonly string[];
  /** Removed only on full wipe (DB key). */
  wipeSecure: readonly string[];
  /** Always removed (cached profile / bootstrap / session flags). */
  sessionKv: readonly string[];
  /** Removed only on full wipe (org code, last user, sync markers). */
  wipeKv: readonly string[];
};

export async function clearLocalData(wipe: boolean, deps: WipeDeps, keys: WipeKeys): Promise<{ dbDestroyed: boolean }> {
  let dbDestroyed = false;
  if (wipe) {
    try {
      await deps.destroyDatabase();
      dbDestroyed = true;
    } catch {
      // Could not delete the file (e.g. locked): at least remove every row.
      await deps.clearDatabase().catch(() => undefined);
    }
  }
  const secureKeys = wipe ? [...keys.sessionSecure, ...keys.wipeSecure] : [...keys.sessionSecure];
  const kvKeys = wipe ? [...keys.sessionKv, ...keys.wipeKv] : [...keys.sessionKv];
  // Never let one failing key stop the others from being removed.
  await Promise.all([...secureKeys.map((k) => deps.removeSecure(k).catch(() => undefined)), ...kvKeys.map((k) => deps.removeKv(k).catch(() => undefined))]);
  return { dbDestroyed };
}
