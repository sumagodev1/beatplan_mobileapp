/**
 * After a device wipe (DEVICE_REVOKED + wipe) nothing may re-create the local database until the next sign-in:
 * a late screen load or sync write would otherwise open a fresh file (new key) and write old data into it.
 * Kept in its own module so the lock state survives tests that mock ./database.
 */
export class DatabaseLockedError extends Error {
  readonly code = 'DATABASE_LOCKED';
  constructor() {
    super('Local database is not available until the next sign-in');
    this.name = 'DatabaseLockedError';
  }
}

let lockedUntilSignIn = false;

/** getDb() throws DatabaseLockedError until unlockDatabase() (called when a new sign-in starts). */
export function lockDatabaseUntilSignIn() {
  lockedUntilSignIn = true;
}
export function unlockDatabase() {
  lockedUntilSignIn = false;
}
export function isDatabaseLocked() {
  return lockedUntilSignIn;
}
