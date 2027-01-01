import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { Body, Button, Card, IconChip, Row, Screen, Title } from '../../ui/components';
import { InlineError } from '../../ui/authComponents';
import { useErrorText } from '../../ui/hooks';
import { spacing } from '../../ui/theme';
import { needsLocationDisclosure } from '../../core/authz';
import { takePendingFieldAction } from '../../ui/permissionGate';
import { consentReason, needsTrackingConsent, trackingSummary, type ConsentReason } from '../../core/fieldwork/tracking';
import { formatClock } from '../../i18n';

/**
 * Prominent location disclosure (PHASE4_CONTRACT §7; Google Play "prominent disclosure" / App Store purpose text).
 * Shown after sign-in while the bootstrap says mustAcceptLocationDisclosure, and before any field action. "Not now"
 * keeps the app usable for viewing and syncing work already saved on this phone; field actions ask again.
 * The OS location permission prompt is a separate, later step (on the first action that needs a fix).
 * After "I agree" the field action that opened this screen continues. Once agreed, Profile opens it read-only.
 *
 * PHASE9 §5.1: with the tracking module on, the screen also shows the tracking settings in force (mode, interval,
 * hours, days, work window) and "I agree" records the versioned consent (disclosure version + policy hash exactly as
 * the server sent them). A new text or a changed tracking policy asks again, with a notice saying which changed.
 */
export default function LocationDisclosure() {
  const { t, i18n } = useTranslation();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const online = useApp((s) => s.online);
  // Already agreed (opened from Profile): read-only review, nothing to accept.
  const accepted = useApp((s) => !!s.bootstrap && !needsLocationDisclosure(s.bootstrap) && !needsTrackingConsent(s.trackingConfig));
  const textUpdated = useApp((s) => s.disclosureTextUpdated || s.consentStale);
  const tracking = useApp((s) => s.trackingConfig);
  const [reason, setReason] = useState<ConsentReason>('FIRST');
  useEffect(() => {
    if (!tracking) return;
    let alive = true;
    void actions.lastAcceptedConsent().then((last) => alive && setReason(consentReason(tracking, last)), () => undefined);
    return () => {
      alive = false;
    };
  }, [tracking]);
  const [reviewOnly, setReviewOnly] = useState(accepted);
  // open for reading while the policy changes: from now on there is something to agree to (and it stays so while the
  // answer is sent, when `accepted` turns true again)
  if (reviewOnly && !accepted) setReviewOnly(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorText = useErrorText();
  const fromAction = from === 'action' || from === 'review';

  const leave = () => {
    if (fromAction && router.canGoBack()) router.back();
    else router.replace(actions.nextRoute());
  };

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const outcome = await actions.acceptLocationDisclosure();
      // A newer text was published meanwhile: stay, show the notice, the user reads and agrees again.
      if (outcome === 'TEXT_UPDATED') return;
      const resume = takePendingFieldAction();
      leave();
      // Continue the field action that opened this screen (no second tap).
      if (resume) setTimeout(() => void resume(), 0);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function notNow() {
    takePendingFieldAction();
    actions.deferLocationDisclosure();
    leave();
  }

  const points = [
    { key: 'use', icon: 'location' as const },
    { key: 'background', icon: 'clock' as const },
    { key: 'sharing', icon: 'shield' as const },
    { key: 'choice', icon: 'info' as const },
  ];

  return (
    <Screen
      testID="location-disclosure-screen"
      footer={
        reviewOnly ? (
          <Button testID="disclosure-close" title={t('disclosure.close')} variant="secondary" onPress={leave} />
        ) : (
          <View style={{ gap: spacing.sm }}>
            <Button testID="disclosure-accept" title={t('disclosure.accept')} onPress={accept} loading={busy} />
            <Button testID="disclosure-not-now" title={t('disclosure.notNow')} variant="ghost" onPress={notNow} disabled={busy} />
          </View>
        )
      }
    >
      <IconChip name="location" size={64} />
      <Title>{t('disclosure.title')}</Title>
      {textUpdated && !reviewOnly ? (
        <Card testID="disclosure-text-updated">
          <Body>{t('disclosure.textUpdated')}</Body>
        </Card>
      ) : !reviewOnly && reason !== 'FIRST' ? (
        <Card testID={`disclosure-reason-${reason}`}>
          <Body>{t(reason === 'TEXT_CHANGED' ? 'tracking.reasonText' : 'tracking.reasonPolicy')}</Body>
        </Card>
      ) : null}
      <Body>{t('disclosure.intro')}</Body>
      <Card>
        {points.map((p) => (
          <Row key={p.key} style={{ alignItems: 'flex-start', gap: spacing.md }}>
            <IconChip name={p.icon} size={36} />
            <View style={{ flex: 1 }}>
              <Body testID={`disclosure-${p.key}`}>{t(`disclosure.${p.key}`)}</Body>
            </View>
          </Row>
        ))}
      </Card>
      {tracking ? (
        <Card testID="tracking-summary">
          <Body style={{ fontWeight: '700' }}>{t('tracking.summaryTitle')}</Body>
          {trackingSummary(tracking, Platform.OS).map((l) => (
            <Body key={l.key} testID={`tracking-${l.key}`}>
              {t(`tracking.line.${l.text ?? l.key}`, {
                ...l.params,
                mode: l.key === 'mode' ? t(`tracking.mode.${tracking.mode}`, { defaultValue: tracking.mode }) : undefined,
                days: l.key === 'days' && tracking.trackingDays ? t(`tracking.days.${tracking.trackingDays}`, { defaultValue: tracking.trackingDays }) : undefined,
                // Review L10: start / end in the organization's 12 / 24 h clock.
                ...(l.key === 'hours' ? { start: formatClock(String(l.params.start), i18n.language), end: formatClock(String(l.params.end), i18n.language) } : {}),
              })}
            </Body>
          ))}
          {tracking.consent.disclosureVersion ? <Body muted testID="tracking-version">{t('tracking.version', { version: tracking.consent.disclosureVersion })}</Body> : null}
        </Card>
      ) : null}
      {reviewOnly ? <Body muted testID="disclosure-accepted-note">{t('disclosure.acceptedNote')}</Body> : null}
      {!online && !reviewOnly ? <Body muted testID="disclosure-offline-note">{t('disclosure.offlineNote')}</Body> : null}
      <InlineError message={error} />
    </Screen>
  );
}
