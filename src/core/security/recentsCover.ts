/**
 * P11-M109, Android: with the app lock on, the list of recent apps shows nothing of the content. The cover drawn by the
 * app (ContentCover) comes too late there: the system has already taken its picture. So the system is told as soon as the
 * lock is on (modules/recents-cover, which also keeps it for the next start). iPhone: the app's own cover does it.
 */
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { lockApplies } from './lockPolicy';

type RecentsCover = { setCovered(on: boolean): Promise<void> };
export type LockState = { session: string; biometric: { enabled: boolean; available: boolean } };

/** Follows the lock from now on; returns the end of it. */
export function followLockInRecents(store: { getState(): LockState; subscribe(cb: (s: LockState) => void): () => void }): () => void {
  // a build from before this module has none
  const native = Platform.OS === 'android' ? requireOptionalNativeModule<RecentsCover>('RecentsCover') : null;
  if (!native) return () => undefined;
  let told: boolean | null = null;
  const tell = (s: LockState) => {
    // not known yet (or the storage cannot be read): what the phone kept stays
    if (s.session === 'unknown') return;
    const on = lockApplies({ signedIn: s.session === 'signedIn', biometricEnabled: s.biometric.enabled, biometricAvailable: s.biometric.available });
    if (on === told) return;
    told = on;
    // not taken: told again with the next change
    native.setCovered(on).catch(() => { if (told === on) told = null; });
  };
  tell(store.getState());
  return store.subscribe(tell);
}
