/**
 * Round 5 (6): the app storage on this phone (the encrypted database file) could not be opened several times in a row.
 * The person is offered a reset that says what will be lost; it runs only after a second, explicit confirmation.
 */
import { useState } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { Body, Button, Card } from './components';

export function DatabaseResetOffer() {
  const { t } = useTranslation();
  const unreadable = useApp((s) => s.dbUnreadable);
  const [busy, setBusy] = useState(false);
  if (!unreadable) return null;
  const reset = async () => {
    setBusy(true);
    try {
      await actions.resetUnreadableDatabase();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card testID="db-reset">
      <Body style={{ fontWeight: '700' }}>{t('dbReset.title')}</Body>
      <Body testID="db-reset-body">{t('dbReset.body')}</Body>
      <Button
        testID="db-reset-button"
        variant="danger"
        title={t('dbReset.button')}
        loading={busy}
        onPress={() =>
          Alert.alert(t('dbReset.confirmTitle'), t('dbReset.confirmBody'), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('dbReset.button'), style: 'destructive', onPress: () => void reset() },
          ])
        }
      />
    </Card>
  );
}
