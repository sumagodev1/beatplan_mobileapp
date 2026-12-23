import { useMemo } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { hasAnyPermission } from '../../../core/authz';
import { TRACKING_STATUSES, type LivePosition } from '../../../core/team/reads';
import { formatTime } from '../../../i18n';
import { Body, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader } from '../../../ui/components';
import { AsOfNotice, useCachedRead } from '../../../ui/fieldwork';
import { useErrorText } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { AttendancePill, goBackOr, TrackingPill, usePolling } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * Team map (PHASE10 §4 screen 37): live positions by status. Without a map key (GAPS) it is a list: status, last
 * seen, battery, current visit, visits done / planned; tap → that person's timeline when allowed. Refresh every 60 s.
 */
export default function TeamMapRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => hasAnyPermission(s.bootstrap, ['gps.live.view']));
  return (
    <ModuleGate module="gps_tracking">
      <AllowedGate allowed={allowed} title={t('team.map.title')}>
        <TeamMap />
      </AllowedGate>
    </ModuleGate>
  );
}

function TeamMap() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const today = useOrgToday();
  const canTimeline = useApp((s) => hasAnyPermission(s.bootstrap, ['gps.timeline.view']));
  const view = useCachedRead(() => actions.liveTracking(), []);
  usePolling(view.reload);
  const rows = useMemo(() => [...(view.data ?? [])].sort((a, b) => TRACKING_STATUSES.indexOf(a.status) - TRACKING_STATUSES.indexOf(b.status) || a.userName.localeCompare(b.userName)), [view.data]);
  const header = <ScreenHeader title={t('team.map.title')} subtitle={t('team.map.listMode')} onBack={() => goBackOr()} backTestID="team-map-back" />;
  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={4} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else
    body = (
      <FlatList
        testID="team-map-list"
        data={rows}
        keyExtractor={(p) => p.userId}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}
        ListHeaderComponent={<AsOfNotice testID="team-map-as-of" fetchedAt={view.fetchedAt} error={view.error} />}
        ListEmptyComponent={<Empty icon="map" message={t('team.map.empty')} />}
        renderItem={({ item }) => <PositionCard p={item} onPress={canTimeline ? () => router.push({ pathname: '/(app)/team/timeline/[userId]', params: { userId: item.userId, date: today, name: item.userName } }) : undefined} lang={i18n.language} />}
      />
    );
  return (
    <Screen testID="team-map-screen" header={header} scroll={false} padded={false}>
      {body}
    </Screen>
  );
}

function PositionCard({ p, onPress, lang }: { p: LivePosition; onPress?: () => void; lang: string }) {
  const { t } = useTranslation();
  return (
    <Card testID={`team-map-${p.userId}`} onPress={onPress}>
      <Body style={{ fontWeight: '700' }}>{p.userName}</Body>
      <Row style={{ flexWrap: 'wrap' }}>
        <TrackingPill status={p.status} testID={`team-map-${p.userId}-status`} />
        <AttendancePill state={p.attendanceState} />
        {p.batteryPct != null ? <Pill icon="battery" label={t('team.battery', { pct: p.batteryPct })} tone={p.batteryPct < 20 ? 'danger' : 'neutral'} /> : null}
        {p.isMock ? <Pill icon="warning" label={t('team.mockLocation')} tone="danger" /> : null}
      </Row>
      {p.notTrackingReason ? <Body muted>{t(`team.notTracking.${p.notTrackingReason}`, { defaultValue: p.notTrackingReason })}</Body> : null}
      {p.recordedAt ? <Body muted>{t('team.lastSeen', { time: formatTime(p.recordedAt, lang) })}</Body> : null}
      {p.currentVisit ? <Body>{t('team.map.atCustomer', { name: p.currentVisit.customerName })}</Body> : null}
      <Body muted>{t('team.visits', { done: p.visits.done, planned: p.visits.planned })}</Body>
    </Card>
  );
}
