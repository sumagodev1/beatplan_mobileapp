import { useMemo } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { countsOf, visitCountsText } from '../../../ui/visitCounts';
import { hasAnyPermission } from '../../../core/authz';
import { TRACKING_STATUSES, type LivePosition } from '../../../core/team/reads';
import { Body, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader } from '../../../ui/components';
import { AsOfNotice, useCachedRead } from '../../../ui/fieldwork';
import { hasPosition, type MapPoint, type MapTone } from '../../../core/map/provider';
import { MapSwitch, PlaceMap, useMapMode } from '../../../ui/map/PlaceMap';
import { useErrorText } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { AttendancePill, goBackOr, TrackingPill, usePolling, useSeenText } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * Team map (PHASE10 §4 screen 37): live positions by status, on a map or as a list. The list is the full version (also
 * for people without a position, offline and when this build has no map, D-20): status, last seen, battery, current visit, visits done / planned; tap → that person's timeline when allowed. Refresh every 60 s.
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
  const seen = useSeenText();
  const canTimeline = useApp((s) => hasAnyPermission(s.bootstrap, ['gps.timeline.view']));
  const view = useCachedRead(() => actions.liveTracking(), []);
  usePolling(view.reload);
  const rows = useMemo(() => [...(view.data ?? [])].sort((a, b) => TRACKING_STATUSES.indexOf(a.status) - TRACKING_STATUSES.indexOf(b.status) || a.userName.localeCompare(b.userName)), [view.data]);
  const placed = rows.filter(hasPosition);
  const map = useMapMode(placed.length, 'map');
  const points: MapPoint[] = placed.map((p) => ({
    id: p.userId, lat: p.lat!, lng: p.lng!, title: p.userName, tone: STATUS_TONE[p.status],
    detail: [t(`team.track.${p.status}`, { defaultValue: t('common.unknownCode') }), p.recordedAt ? seen.lastSeen(p.recordedAt) : null, p.currentVisit ? t('team.map.atCustomer', { name: p.currentVisit.customerName }) : null].filter(Boolean).join(' · '),
  }));
  const openDay = (userId: string) => router.push({ pathname: '/(app)/team/timeline/[userId]', params: { userId, date: today, name: rows.find((p) => p.userId === userId)?.userName ?? '' } });
  const header = <ScreenHeader title={t('team.map.title')} subtitle={map.supported ? null : t('team.map.listMode')} onBack={() => goBackOr()} backTestID="team-map-back" />;
  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={4} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else if (map.mode === 'map')
    body = (
      <View style={{ flex: 1, paddingTop: spacing.lg, gap: spacing.md }}>
        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
          <MapSwitch testID="team-map-view" state={map} />
          <AsOfNotice testID="team-map-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        </View>
        <PlaceMap testID="team-place-map" points={points} missing={rows.length - placed.length} onFail={map.fail} onOpen={canTimeline ? { title: t('fieldScreens.map.openPerson'), go: openDay } : undefined} />
      </View>
    );
  else
    body = (
      <FlatList
        testID="team-map-list"
        data={rows}
        keyExtractor={(p) => p.userId}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <MapSwitch testID="team-map-view" state={map} />
            <AsOfNotice testID="team-map-as-of" fetchedAt={view.fetchedAt} error={view.error} />
          </View>
        }
        ListEmptyComponent={<Empty icon="map" message={t('team.map.empty')} />}
        renderItem={({ item }) => <PositionCard p={item} onPress={canTimeline ? () => openDay(item.userId) : undefined} lang={i18n.language} />}
      />
    );
  return (
    <Screen testID="team-map-screen" header={header} scroll={false} padded={false}>
      {body}
    </Screen>
  );
}

/** Pin colour = the colour of the status pill in the list. */
const STATUS_TONE: Record<LivePosition['status'], MapTone> = { LIVE: 'success', STALE: 'warning', OFFLINE: 'danger', GPS_OFF: 'danger', NOT_TRACKING: 'neutral' };

function PositionCard({ p, onPress }: { p: LivePosition; onPress?: () => void; lang: string }) {
  const { t, i18n } = useTranslation();
  const seen = useSeenText();
  return (
    <Card testID={`team-map-${p.userId}`} onPress={onPress}>
      <Body style={{ fontWeight: '700' }}>{p.userName}</Body>
      <Row style={{ flexWrap: 'wrap' }}>
        <TrackingPill status={p.status} testID={`team-map-${p.userId}-status`} />
        <AttendancePill state={p.attendanceState} />
        {p.batteryPct != null ? <Pill icon="battery" label={t('team.battery', { pct: p.batteryPct })} tone={p.batteryPct < 20 ? 'danger' : 'neutral'} /> : null}
        {p.isMock ? <Pill icon="warning" label={seen.mock(p.recordedAt)} tone="danger" /> : null}
      </Row>
      {p.notTrackingReason ? <Body muted>{t(`team.notTracking.${p.notTrackingReason}`, { defaultValue: t('common.unknownCode') })}</Body> : null}
      {p.recordedAt ? <Body muted testID={`team-map-${p.userId}-seen`}>{seen.lastSeen(p.recordedAt)}</Body> : null}
      {p.currentVisit ? <Body>{t('team.map.atCustomer', { name: p.currentVisit.customerName })}</Body> : null}
      <Body muted>{t('team.visitsDone', { counts: visitCountsText(t, countsOf(p.visits), i18n.language) })}</Body>
    </Card>
  );
}
