import { useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../../core/app';
import { hasAnyPermission } from '../../../../core/authz';
import { timelineEntries, type TimelineEntry } from '../../../../core/team/reads';
import { formatDecimal, formatTime } from '../../../../i18n';
import { Body, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, StatTile } from '../../../../ui/components';
import { AsOfNotice, useCachedRead } from '../../../../ui/fieldwork';
import { formatDateValue } from '../../../../ui/forms/pickers';
import { useErrorText } from '../../../../ui/hooks';
import { ModuleGate } from '../../../../ui/moduleGate';
import { AllowedGate } from '../../../../ui/permissionGate';
import { goBackOr } from '../../../../ui/team';
import { spacing, useTheme } from '../../../../ui/theme';

/**
 * Member timeline (PHASE10 §4 screen 37): the day's path as a list (no map key on the phone yet — GAPS): visits
 * with distance from the customer, stops, gaps (no data / offline / GPS off) and geofence events, plus distance and
 * check-in / out. The server writes a location_access_audit row for every read (channel MOBILE).
 */
export default function TimelineRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => hasAnyPermission(s.bootstrap, ['gps.timeline.view']));
  return (
    <ModuleGate module="gps_tracking">
      <AllowedGate allowed={allowed} title={t('team.timeline.title')}>
        <TimelineScreen />
      </AllowedGate>
    </ModuleGate>
  );
}

function TimelineScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const { userId = '', date = '', name } = useLocalSearchParams<{ userId: string; date: string; name?: string }>();
  const view = useCachedRead(() => actions.trackingTimeline(userId, date), [userId, date]);
  const header = <ScreenHeader title={t('team.timeline.title')} subtitle={[view.data?.userName ?? name, formatDateValue(date, i18n.language)].filter(Boolean).join(' · ')} onBack={() => goBackOr()} backTestID="timeline-back" />;
  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={4} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data && (view.error as { code?: string } | null)?.code === 'NOT_FOUND') body = <Empty icon="lock" message={t('team.notAvailable')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else {
    const tl = view.data;
    const entries = timelineEntries(tl);
    body = (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }} refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}>
        <AsOfNotice testID="timeline-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <Body muted testID="timeline-list-mode">{t('team.timeline.listMode')}</Body>
        <Row style={{ flexWrap: 'wrap' }}>
          <StatTile testID="timeline-distance" icon="route" value={t('team.timeline.km', { km: formatDecimal(tl.distanceKm, i18n.language) })} label={t('team.timeline.distance')} />
          <StatTile icon="pin" value={String(tl.filteredCount)} label={t('team.timeline.points')} />
        </Row>
        {tl.attendance?.checkInAt ? <Body>{t('team.day.inOut', { in: formatTime(tl.attendance.checkInAt, i18n.language), out: tl.attendance.checkOutAt ? formatTime(tl.attendance.checkOutAt, i18n.language) : '—' })}</Body> : null}
        {!entries.length ? <Empty icon="route" message={t('team.timeline.empty')} /> : entries.map((e, i) => <Entry key={`${e.kind}-${e.at}-${i}`} e={e} i={i} />)}
      </ScrollView>
    );
  }
  return (
    <Screen testID="timeline-screen" header={header} scroll={false} padded={false}>
      {body}
    </Screen>
  );
}

function Entry({ e, i }: { e: TimelineEntry; i: number }) {
  const { t, i18n } = useTranslation();
  const time = (a: string | null) => (a ? formatTime(a, i18n.language) : '—');
  switch (e.kind) {
    case 'visit':
      return (
        <Card testID={`timeline-entry-${i}`}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Body style={{ fontWeight: '700' }}>{e.customerName ?? t('common.notAvailable')}</Body>
            <Pill icon="visit" label={t('team.timeline.visit')} tone="info" />
          </Row>
          <Body muted>{`${time(e.at)} – ${time(e.to)}`}</Body>
          {e.distanceM != null ? <Body muted>{t('team.timeline.fromCustomer', { m: Math.round(e.distanceM) })}</Body> : null}
        </Card>
      );
    case 'stop':
      return (
        <Card testID={`timeline-entry-${i}`}>
          <Body style={{ fontWeight: '700' }}>{t('team.timeline.stop', { min: Math.round(e.durationMin) })}</Body>
          <Body muted>{`${time(e.at)} – ${time(e.to)}`}</Body>
        </Card>
      );
    case 'gap':
      return (
        <Card testID={`timeline-entry-${i}`}>
          <Pill icon="warning" tone="warning" label={t(`team.timeline.gap.${e.reason}`, { defaultValue: t('common.unknownCode') })} />
          <Body muted>{`${time(e.at)} – ${time(e.to)}`}</Body>
        </Card>
      );
    case 'geofence':
      return (
        <Card testID={`timeline-entry-${i}`}>
          <Body>{t(`team.timeline.geo.${e.event}`, { name: e.name })}</Body>
          <Body muted>{time(e.at)}</Body>
        </Card>
      );
  }
}
