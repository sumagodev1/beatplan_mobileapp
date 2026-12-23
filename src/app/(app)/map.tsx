import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { canBeTracked } from '../../core/authz';
import { formatDecimal, formatTime } from '../../i18n';
import { Body, Card, Empty, ErrorView, Loading, Row, Screen, ScreenHeader } from '../../ui/components';
import { hasPosition, type MapPoint } from '../../core/map/provider';
import { MapSwitch, PlaceMap, useMapMode } from '../../ui/map/PlaceMap';
import { useLocalQuery } from '../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../ui/moduleGate';
import { AllowedGate } from '../../ui/permissionGate';
import { TrackingStatusCard } from '../../ui/tracking';
import { spacing } from '../../ui/theme';

/**
 * My day's route (PHASE10 §1.2 #34): the positions recorded on this phone today (GPS buffer, oldest first) and the
 * tracker status, on a map (route line, first and latest point) or as a list. The list is the full version: it shows
 * offline, without points and when this build has no map (D-20, core/map/provider).
 */
export default function MapRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canBeTracked(s.bootstrap));
  return (
    <ModuleGate module="gps_tracking">
      <AllowedGate allowed={allowed} title={t('map.title')}>
        <OwnDay />
      </AllowedGate>
    </ModuleGate>
  );
}

function OwnDay() {
  const { t, i18n } = useTranslation();
  const waiting = useApp((s) => s.tracker.waiting);
  const q = useLocalQuery(() => actions.todaysSamples(), [waiting]);
  const rows = q.data ?? [];
  const track = rows.filter(hasPosition);
  const map = useMapMode(track.length, 'map');
  const atTime = (r: (typeof rows)[number]) => formatTime(r.t, i18n.language);
  const first = track[0];
  const last = track[track.length - 1];
  const ends: MapPoint[] = !first || !last ? [] : [
    ...(first !== last ? [{ id: 'first', lat: first.lat, lng: first.lng, title: t('fieldScreens.map.start'), detail: atTime(first), tone: 'neutral' as const }] : []),
    { id: 'last', lat: last.lat, lng: last.lng, title: t('fieldScreens.map.latest'), detail: atTime(last), tone: 'primary' as const },
  ];
  let body;
  if (q.loading && !q.data) body = <Loading variant="list" />;
  else if (q.error && !q.data) body = <ErrorView message={t('common.loadFailed')} onRetry={q.reload} />;
  else if (map.mode === 'map') {
    body = (
      <View style={{ flex: 1, paddingTop: spacing.lg, gap: spacing.md }}>
        <View style={{ paddingHorizontal: spacing.lg }}><MapSwitch testID="map-view" state={map} /></View>
        <PlaceMap testID="own-day-map" points={ends} track={track} onFail={map.fail} />
      </View>
    );
  } else {
    body = (
      <FlatList
        testID="map-samples"
        data={[...rows].reverse()}
        keyExtractor={(r) => String(r.id)}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxl }}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
            <TrackingStatusCard testID="map-tracking" showSend />
            {map.supported ? <MapSwitch testID="map-view" state={map} /> : <InfoNotice testID="map-list-mode" title={t('map.listMode')} />}
          </View>
        }
        ListEmptyComponent={<Empty icon="map" message={t('map.empty')} />}
        renderItem={({ item }) => (
          <Card testID={`map-sample-${item.id}`}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Body style={{ fontWeight: '700' }}>{formatTime(item.t, i18n.language)}</Body>
              <Body muted>{item.acc != null ? t('map.accuracy', { m: formatDecimal(Math.round(item.acc), i18n.language) }) : '—'}</Body>
            </Row>
            <Body muted>{`${item.lat.toFixed(5)}, ${item.lng.toFixed(5)}`}{item.isMock ? ` · ${t('map.mock')}` : ''}</Body>
          </Card>
        )}
      />
    );
  }
  return (
    <Screen testID="map-screen" scroll={false} padded={false} header={<ScreenHeader title={t('map.title')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="map-back" />}>
      {body}
    </Screen>
  );
}
