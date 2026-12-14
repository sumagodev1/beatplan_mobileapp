import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';

/**
 * Log out with confirmation. With unsynced work the user is warned (count), offered "Sync now",
 * and must explicitly choose "Log out anyway" — pending work never disappears silently.
 * Shared by the drawer and the Profile screen.
 */
export function useConfirmLogout() {
  const { t } = useTranslation();
  const unsynced = useApp((s) => s.counts.pending + s.counts.failed + s.counts.conflicts);
  return () => {
    if (unsynced > 0) {
      Alert.alert(t('profile.logout'), t('profile.logoutPending', { count: unsynced }), [
        { text: t('sync.syncNow'), onPress: () => actions.syncNow(true) },
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.logoutAnyway'), style: 'destructive', onPress: () => actions.logout(true) },
      ]);
    } else {
      Alert.alert(t('profile.logout'), t('profile.logoutConfirm'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.logout'), style: 'destructive', onPress: () => actions.logout(true) },
      ]);
    }
  };
}
