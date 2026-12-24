/**
 * Round 5 (6) / round 6 (1): the app storage on this phone (the encrypted database file) could not be read in several
 * app starts in a row. The person is first told to restart and unlock the phone; the reset says what will be lost
 * (maybe another person's work) and runs only after a second, explicit confirmation. Its outcome is always said.
 */
import { useState } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { Body, Button, Card } from './components';

export function DatabaseResetOffer() {
  const { t } = useTranslation();
  const unreadable = useApp((s) => s.dbUnreadable);
  const keyGone = useApp((s) => s.dbKeyGone);
  const [busy, setBusy] = useState(false);
  if (!unreadable && !keyGone) return null;
  // round 6b: a key that is provably gone has its own words (the file itself may be fine; nobody can read it)
  const k = unreadable ? 'dbReset' : 'dbKeyGone';
  const reset = async () => {
    setBusy(true);
    try {
      const outcome = await actions.resetUnreadableDatabase();
      if (outcome === 'RESET') Alert.alert(t('dbReset.doneTitle'), t('dbReset.doneBody'));
      else if (outcome === 'OPENS_AGAIN') Alert.alert(t('dbReset.opensAgainTitle'), t('dbReset.opensAgainBody'));
      else if (outcome === 'NOT_DELETED') Alert.alert(t('dbReset.notDeletedTitle'), t('dbReset.notDeletedBody'));
    } catch {
      Alert.alert(t('dbReset.failedTitle'), t('dbReset.failedBody'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card testID="db-reset">
      <Body style={{ fontWeight: '700' }}>{t(`${k}.title`)}</Body>
      <Body testID="db-reset-body">{t(`${k}.body`)}</Body>
      <Button
        testID="db-reset-button"
        variant="danger"
        title={t('dbReset.button')}
        loading={busy}
        onPress={() =>
          Alert.alert(t(`${k}.confirmTitle`), t(`${k}.confirmBody`), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('dbReset.button'), style: 'destructive', onPress: () => void reset() },
          ])
        }
      />
    </Card>
  );
}
