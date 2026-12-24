/**
 * PHASE10 §2.2 — tracker status shown to the person (Home, Start field work, own map, Sync centre): running or why
 * not, samples waiting on the phone, last sent. Wording only; the decision is core/tracking/tracker.ts.
 */
import { router } from 'expo-router';
import { Platform, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { formatCount, formatDateTime } from '../i18n';
import { Body, Button, Card, Pill, Row } from './components';
import { useErrorText } from './hooks';
import { IOS_DISTANCE_FILTER_M } from '../core/fieldwork/tracking';
import { spacing } from './theme';

const REASON_KEYS = ['NO_CONFIG', 'MODE_DISABLED', 'CONSENT_REQUIRED', 'NOT_CHECKED_IN', 'CHECKED_OUT', 'FIELD_WORK_NOT_STARTED', 'NOT_TRACKING_DAY', 'OUTSIDE_HOURS', 'PERMISSION', 'SIMULATION_REFUSED', 'LOGGED_OUT'] as const;

export function TrackingStatusCard({ testID, showSend = false }: { testID: string; showSend?: boolean }) {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const tracker = useApp((s) => s.tracker);
  const online = useApp((s) => s.online);
  const reason = tracker.reason && (REASON_KEYS as readonly string[]).includes(tracker.reason) ? tracker.reason : null;
  return (
    <Card testID={testID}>
      <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Body style={{ fontWeight: '700' }}>{t('tracking.title')}</Body>
        <Pill testID={`${testID}-state`} tone={tracker.running ? 'success' : reason === 'PERMISSION' ? 'danger' : 'neutral'} icon={tracker.running ? 'location' : undefined} label={tracker.running ? t('tracking.on') : t('tracking.off')} />
      </Row>
      {!tracker.running && reason ? <Body muted testID={`${testID}-reason`}>{t(`tracking.reason.${reason}`)}</Body> : null}
      {/* P10-S7: iOS records by movement (about 50 m), not by the organization's interval. */}
      {tracker.running && Platform.OS === 'ios' ? <Body muted testID={`${testID}-ios-movement`}>{t('tracking.iosMovement', { metres: IOS_DISTANCE_FILTER_M })}</Body> : null}
      {reason === 'PERMISSION' ? <Button testID={`${testID}-permissions`} variant="secondary" icon="location" title={t('tracking.openPermissions')} onPress={() => router.push('/(app)/permissions')} /> : null}
      <View style={{ gap: spacing.xs }}>
        <Body muted testID={`${testID}-waiting`}>{t('tracking.waiting', { count: tracker.waiting, n: formatCount(tracker.waiting, i18n.language) })}</Body>
        {/* Simulator round 4 H1: points wait for a check-in not accepted yet; "sent" only for what the server kept. */}
        {/* Code review H1 #6: held per day — for a check-in still on the phone, or for a correction (possible or pending). */}
        {(tracker.held ?? 0) - (tracker.heldForCorrection ?? 0) > 0 ? (
          <Body muted testID={`${testID}-held`}>{t('tracking.heldForCheckIn', { count: tracker.held! - (tracker.heldForCorrection ?? 0), n: formatCount(tracker.held! - (tracker.heldForCorrection ?? 0), i18n.language) })}</Body>
        ) : null}
        {tracker.heldForCorrection ? (
          <Body muted testID={`${testID}-held-correction`}>{t('tracking.heldForCorrection', { count: tracker.heldForCorrection, n: formatCount(tracker.heldForCorrection, i18n.language) })}</Body>
        ) : null}
        {tracker.lastAcceptedAt ? <Body muted testID={`${testID}-last`}>{t('tracking.lastAccepted', { time: formatDateTime(tracker.lastAcceptedAt, i18n.language) })}</Body> : null}
        {tracker.lastResult && tracker.lastResult.stored < tracker.lastResult.received ? (
          <Body muted testID={`${testID}-last-kept`}>
            {t('tracking.lastKept', { count: tracker.lastResult.received, kept: formatCount(tracker.lastResult.stored, i18n.language), n: formatCount(tracker.lastResult.received, i18n.language) })}
          </Body>
        ) : null}
        {tracker.droppedTotal ? <Body muted testID={`${testID}-dropped`}>{t('tracking.dropped', { count: tracker.droppedTotal })}</Body> : null}
        {tracker.uploadError ? <Body muted testID={`${testID}-upload-paused`}>{t('tracking.uploadPaused', { reason: errorText(new ApiError(tracker.uploadError as never, '', false)) })}</Body> : null}
      </View>
      {showSend && tracker.waiting > 0 ? <Button testID={`${testID}-send`} variant="secondary" icon="cloudUpload" title={t('tracking.sendNow')} disabled={!online} onPress={() => void actions.uploadGps(true)} /> : null}
    </Card>
  );
}
