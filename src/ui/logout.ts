import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { actions, pendingWorkTotal, type PendingWork } from '../core/app';

/** "3 changes, 2 photos or files, 40 positions" — only the kinds that are present. */
export function pendingWorkList(t: TFunction, w: Partial<PendingWork>): string {
  const parts: string[] = [];
  if (w.ops) parts.push(t('pendingWork.ops', { count: w.ops }));
  if (w.files) parts.push(t('pendingWork.files', { count: w.files }));
  if (w.samples) parts.push(t('pendingWork.samples', { count: w.samples }));
  if (w.drafts) parts.push(t('pendingWork.drafts', { count: w.drafts }));
  const others = (w.acceptances ?? 0) - (w.routeNo ? 1 : 0);
  if (others > 0) parts.push(t('pendingWork.acceptances', { count: others }));
  if (w.routeNo) parts.push(t('pendingWork.routeNo'));
  return parts.join(', ');
}

const SAY_AFTER_MS = 500;
/**
 * Log out with confirmation. With anything not on the server yet — queued changes, photos / files still uploading,
 * GPS positions, saved drafts (review M1) — the user sees what would be lost, is offered "Sync now", and must
 * explicitly choose "Log out anyway". Shared by the drawer and the Profile screen.
 *
 * `busy`: the last try to send runs (a few seconds) — the button shows it, with `profile.logoutSending` beside it.
 * `stillHere`: false once the person has left the place of the button (drawer closed, other screen): then the question is
 * not asked, it would stand over something else. The same when the button is gone.
 * `logout(show)`: `show` gets the question to open (the drawer closes itself first); without it, it opens at once.
 */
export function useConfirmLogout(stillHere?: () => boolean) {
  const { t } = useTranslation();
  const asking = useRef(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const here = () => mounted.current && stillHere?.() !== false;
  const ask = async () => {
    const work = await actions.pendingWork().catch(() => null);
    const total = work ? pendingWorkTotal(work) : 0;
    // Phase 11: checked in → recording stops with the sign-out while the day stays open
    const day = (await actions.dayOpen().catch(() => false)) ? t('biometric.signInAgainDayOpen') : null;
    // Third review of 12f7f38 (must 2): could not be checked → said so, never "nothing to lose"
    if (!work || work.unknown) {
      Alert.alert(t('profile.logout'), [day, t('profile.logoutUnknown'), total && work ? t('profile.logoutPendingList', { list: pendingWorkList(t, work) }) : null].filter(Boolean).join('\n\n'), [
        { text: t('sync.syncNow'), onPress: () => actions.syncNow(true) },
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.logoutAnyway'), style: 'destructive', onPress: () => actions.logout(true) },
      ]);
    } else if (total > 0) {
      Alert.alert(t('profile.logout'), [day, t('profile.logoutPendingList', { list: pendingWorkList(t, work) })].filter(Boolean).join('\n\n'), [
        { text: t('sync.syncNow'), onPress: () => actions.syncNow(true) },
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.logoutAnyway'), style: 'destructive', onPress: () => actions.logout(true) },
      ]);
    } else {
      Alert.alert(t('profile.logout'), [day, t('profile.logoutConfirm')].filter(Boolean).join('\n\n'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.logout'), style: 'destructive', onPress: () => actions.logout(true) },
      ]);
    }
  };
  // The last try may take a few seconds: a second tap before the question is open must not ask twice.
  const logout = async (show?: (question: () => void) => void) => {
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    // said only when it really takes a moment
    const slow = setTimeout(() => here() && AccessibilityInfo.announceForAccessibility(t('profile.logoutSending')), SAY_AFTER_MS);
    try {
      await actions.lastTryForPoints();
    } finally {
      clearTimeout(slow);
      setBusy(false);
    }
    try {
      if (here()) await (show ? new Promise<void>((done) => show(() => void ask().finally(done))) : ask());
    } finally {
      asking.current = false;
    }
  };
  return { logout, busy };
}
