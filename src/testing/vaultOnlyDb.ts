/**
 * Test-only database stand-in for suites that mock `core/db/database`: every table is empty and every write is
 * dropped, except `session_vault` (the encrypted session values: bootstrap, profile, queued answers …), which is kept
 * in memory so a value written can be read again. `wipe()` empties it (what wipeDatabase does on a phone).
 */
export function createVaultOnlyDb() {
  const vault = new Map<string, string>();
  const isVault = (sql: string) => /\bsession_vault\b/.test(sql);
  const args = (a: unknown[]) => (a.length === 1 && Array.isArray(a[0]) ? (a[0] as unknown[]) : a);
  return {
    vault,
    wipe: () => vault.clear(),
    execAsync: jest.fn(async () => undefined),
    getFirstAsync: jest.fn(async (sql: string, ...a: unknown[]) => {
      if (!isVault(sql)) return null;
      const v = vault.get(String(args(a)[0]));
      return v === undefined ? null : { value: v };
    }),
    getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async (sql: string, ...a: unknown[]) => {
      if (isVault(sql)) {
        const [k, v] = args(a);
        if (/^\s*DELETE/i.test(sql)) vault.delete(String(k));
        else vault.set(String(k), String(v));
      }
      return { changes: 0, lastInsertRowId: 0 };
    }),
    withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
    closeAsync: jest.fn(async () => undefined),
  };
}
