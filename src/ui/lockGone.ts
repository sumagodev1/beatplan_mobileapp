import { useEffect } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';

/**
 * P11-M134: the app lock was switched off because the phone has no fingerprint or face any more. Said once the app itself
 * is open (`clear`: signed in, no lock, no gate), and again after a restart until the person has read it.
 */
export function useLockGoneNotice(clear: boolean) {
  const { t } = useTranslation();
  const gone = useApp((s) => s.lockGone);
  useEffect(() => {
    if (!clear || !gone) return;
    Alert.alert(t('biometric.goneTitle'), t('biometric.goneBody'), [{ text: t('common.ok'), onPress: () => void actions.lockGoneRead() }], { cancelable: false });
  }, [clear, gone, t]);
}
