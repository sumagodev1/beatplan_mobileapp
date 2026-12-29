import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { Body, Button, Card, IconChip, Pill, Row, Screen, ScreenHeader } from '../../ui/components';
import { InlineError } from '../../ui/authComponents';
import { useErrorText } from '../../ui/hooks';
import { spacing } from '../../ui/theme';
import { ROUTE_TEXT_VERSION, showsRouteSharing } from '../../core/tracking/routeSharing';

/**
 * A question of its own, apart from the location disclosure: may the recorded points go to Google, so that the route
 * can be drawn on roads? Both answers look the same, neither changes attendance, visits or tracking, and the answer
 * can be changed here at any time. The text belongs to ROUTE_TEXT_VERSION: another text needs another version.
 */
export default function RouteSharing() {
  const { t } = useTranslation();
  const state = useApp((s) => s.routeSharing);
  const online = useApp((s) => s.online);
  const errorText = useErrorText();
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waits, setWaits] = useState(false);
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));
  const canAgree = !!state?.available && state.textVersion === ROUTE_TEXT_VERSION;

  async function answer(yes: boolean) {
    setBusy(yes ? 'yes' : 'no');
    setError(null);
    try {
      const r = await actions.answerRouteSharing(yes);
      if (r === 'SENT') return goBack();
      if (r === 'NOT_TAKEN') setError(t('routeSharing.notTaken'));
      else setWaits(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen testID="route-sharing-screen" scroll={false} padded={false} header={<ScreenHeader title={t('routeSharing.title')} onBack={goBack} backTestID="route-sharing-back" />}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}>
        {!showsRouteSharing(state) ? (
          <Body testID="route-sharing-none">{t('routeSharing.none')}</Body>
        ) : (
          <>
            {state!.accepted !== null ? <Pill testID="route-sharing-state" tone="neutral" label={t(state!.accepted ? 'routeSharing.isYes' : 'routeSharing.isNo')} /> : null}
            <Body>{t('routeSharing.intro')}</Body>
            <Card>
              {(['what', 'who', 'free', 'change'] as const).map((k) => (
                <Row key={k} style={{ alignItems: 'flex-start', gap: spacing.md }}>
                  <IconChip name={({ what: 'location', who: 'shield', free: 'info', change: 'clock' } as const)[k]} size={36} />
                  <Body style={{ flex: 1 }}>{t(`routeSharing.${k}`)}</Body>
                </Row>
              ))}
            </Card>
            <Button testID="route-sharing-yes" variant="secondary" title={t('routeSharing.yes')} onPress={() => void answer(true)} loading={busy === 'yes'} disabled={!canAgree || !online || busy !== null || state!.accepted === true} />
            <Button testID="route-sharing-no" variant="secondary" title={t('routeSharing.no')} onPress={() => void answer(false)} loading={busy === 'no'} disabled={busy !== null || state!.accepted === false} />
            {waits && state!.accepted === false ? <View accessibilityLiveRegion="polite"><Body testID="route-sharing-saved">{t('routeSharing.saved')}</Body></View> : null}
            {!online && !waits ? <Body muted testID="route-sharing-offline">{t('routeSharing.offline')}</Body> : null}
          </>
        )}
        <InlineError message={error} />
      </ScrollView>
    </Screen>
  );
}
