/**
 * Third review of 12f7f38 (9): a profile correction request that has only got RESULT_UNKNOWN for about a day. The server
 * forgets its key after 24 hours, so a repeat could add a second request: it is not sent by itself any more, and the
 * person decides here (Sync centre) — send it again, or remove it from the phone.
 */
import { Alert, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions } from '../core/app';
import { formatDateTime } from '../i18n';
import { Body, Button, Card, Pill, Row } from './components';
import { useLocalQuery } from './hooks';
import { spacing } from './theme';

export function UnconfirmedProfileCorrection() {
  const { t, i18n } = useTranslation();
  const entry = useLocalQuery(() => actions.unconfirmedProfileCorrection());
  if (!entry.data) return null;
  return (
    <Card testID="sync-profile-unconfirmed">
      <Row style={{ flexWrap: 'wrap' }}>
        <Pill testID="sync-profile-unconfirmed-state" tone="warning" icon="warning" label={t('sync.unconfirmed.title')} />
        <Body muted>{formatDateTime(new Date(entry.data.since).toISOString(), i18n.language)}</Body>
      </Row>
      <View style={{ gap: spacing.sm }}>
        <Body testID="sync-profile-unconfirmed-body">{t('sync.unconfirmed.profile')}</Body>
        <Row style={{ flexWrap: 'wrap' }}>
          <Button testID="sync-profile-unconfirmed-resend" variant="secondary" title={t('sync.unconfirmed.sendAgain')} onPress={() => void actions.resendProfileCorrection()} />
          <Button
            testID="sync-profile-unconfirmed-discard"
            variant="ghost"
            title={t('sync.discard')}
            // round 5 (5): asks once more — gone for good if the server does not have it
            onPress={() =>
              Alert.alert(t('sync.unconfirmed.removeTitle'), t('sync.unconfirmed.removeProfile'), [
                { text: t('common.cancel'), style: 'cancel' },
                { text: t('sync.discard'), style: 'destructive', onPress: () => void actions.discardProfileCorrection() },
              ])
            }
          />
        </Row>
      </View>
    </Card>
  );
}
