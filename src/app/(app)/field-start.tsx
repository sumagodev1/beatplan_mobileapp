import { useState } from 'react';
import { router } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, startFieldWorkStep, useApp } from '../../core/app';
import { getLocation } from '../../core/location';
import { formatTime } from '../../i18n';
import { InlineError } from '../../ui/authComponents';
import { Body, Button, Card, CtaBar, ErrorView, IconChip, Loading, Row, Screen, ScreenHeader } from '../../ui/components';
import { useErrorText, useLocalQuery } from '../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../ui/moduleGate';
import { AllowedGate, useCan, useFieldAction } from '../../ui/permissionGate';
import { TrackingStatusCard } from '../../ui/tracking';
import { spacing } from '../../ui/theme';

/**
 * Start field work (PHASE10 §1.2 #12, S04-457): after check-in, the person says when the field day starts. Queued as
 * attendance ACTION `start_field_work` with the position; tracking and visit check-ins wait for it (server rule,
 * policy `attendance.startFieldWorkStep`). Offline it is saved and sent after the check-in.
 */
export default function FieldStartRoute() {
  const { t } = useTranslation();
  const can = useCan('attendance.mark');
  const step = useApp((s) => startFieldWorkStep(s.bootstrap));
  return (
    <ModuleGate module="attendance">
      <AllowedGate allowed={can} title={t('fieldStart.title')}>
        {step ? <FieldStart /> : <Off />}
      </AllowedGate>
    </ModuleGate>
  );
}

function Off() {
  const { t } = useTranslation();
  return (
    <Screen testID="field-start-screen" header={<ScreenHeader title={t('fieldStart.title')} onBack={goHome} backTestID="field-start-back" />}>
      <InfoNotice testID="field-start-off" title={t('fieldStart.off')} />
    </Screen>
  );
}

function FieldStart() {
  const { t, i18n } = useTranslation();
  const online = useApp((s) => s.online);
  const fieldAction = useFieldAction();
  const errorText = useErrorText();
  const q = useLocalQuery(async () => {
    // P10-S1: the open day, also when it began before midnight.
    const { day } = await actions.workingDay();
    return { day, startedAt: await actions.fieldWorkStartedAt() };
  }, []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const back = () => (router.canGoBack() ? router.back() : goHome());
  const header = <ScreenHeader title={t('fieldStart.title')} onBack={back} backTestID="field-start-back" />;
  if (q.loading && !q.data) return <Screen testID="field-start-screen" header={header}><Loading /></Screen>;
  if (q.error && !q.data) return <Screen testID="field-start-screen" header={header}><ErrorView message={t('common.loadFailed')} onRetry={q.reload} /></Screen>;
  const day = q.data?.day ?? null;
  const startedAt = q.data?.startedAt ?? null;

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      const loc = await getLocation(true);
      if (!loc) return setErr(t('fieldStart.needLocation'));
      await actions.startFieldWork(loc);
      if (!online) setSaved(true);
      await q.reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const canStart = !!day?.checkInAt && !day.checkOutAt && !startedAt;
  return (
    <Screen
      testID="field-start-screen"
      header={header}
      footer={canStart ? <CtaBar testID="field-start-go" icon="route" title={t('fieldStart.start')} loading={busy} onPress={() => fieldAction(() => void start())} /> : undefined}
    >
      <View style={{ gap: spacing.md }}>
        <Card>
          <Row style={{ gap: spacing.md }}>
            <IconChip name="route" tone={startedAt ? 'success' : 'primary'} />
            <View style={{ flex: 1, gap: spacing.xs }}>
              {startedAt ? (
                <Body testID="field-start-started" style={{ fontWeight: '700' }}>{t('fieldStart.startedAt', { time: formatTime(startedAt, i18n.language) })}</Body>
              ) : !day?.checkInAt ? (
                <Body testID="field-start-check-in-first">{t('fieldStart.checkInFirst')}</Body>
              ) : day.checkOutAt ? (
                <Body testID="field-start-closed">{t('fieldStart.dayClosed')}</Body>
              ) : (
                <Body testID="field-start-ready">{t('fieldStart.ready')}</Body>
              )}
              <Body muted>{t('fieldStart.explain')}</Body>
            </View>
          </Row>
          {!day?.checkInAt ? <Button testID="field-start-attendance" variant="secondary" icon="attendance" title={t('home.openAttendance')} onPress={() => router.push('/(app)/attendance')} /> : null}
        </Card>
        {saved ? <InfoNotice testID="field-start-saved" title={t('attendance.savedOffline')} /> : null}
        <InlineError testID="field-start-error" message={err} />
        <TrackingStatusCard testID="field-start-tracking" />
      </View>
    </Screen>
  );
}
