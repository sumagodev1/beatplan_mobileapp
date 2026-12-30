/**
 * PHASE11 §7.2 / §10 / P3: map layers — customers, the day's visits by state, territories, beats and geofences — from
 * `GET /mobile/map`. The map beside a list (PlaceMap): the list is the full version, also for objects without a position,
 * builds without a map and screen readers. Offline the last answer read for this day, person and layers is shown with
 * the time it was read; without one the screen points to the own day's map, which works from the phone. Each layer is
 * the server's: one it leaves out is named with the reason; more than the server sends (`truncated`) and beats without
 * their stops (`stopsHidden`) are said in words. A completed visit shown at its customer says only that (never why: P11-B9-3). No Google Roads.
 */
import { useState } from 'react';
import { router } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { ApiError, isNoAccess } from '../../core/api/types';
import { addDays } from '../../core/calendar';
import {
  cutLayers, DEFAULT_MAP_LAYERS, holdsLayers, MAP_LAYERS, pinsOf, ringsOf, toneOf, withoutPositionCount, type LayerMapAnswer, type MapLayer, type MapLayerAnswer,
} from '../../core/insights/layerMap';
import { hasPosition, type MapLine, type MapOutline } from '../../core/map/provider';
import { formatCount, formatDay } from '../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Row, SectionLabel } from '../components';
import { AsOfNotice, useCachedRead } from '../fieldwork';
import { useErrorText } from '../hooks';
import { InfoNotice } from '../moduleGate';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../theme';
import { MapSwitch, PlaceMap, useMapMode } from './PlaceMap';

const isNetworkError = (e: unknown) => e instanceof ApiError && e.code === 'NETWORK_ERROR';

export function outlinesOf(answer: LayerMapAnswer): MapOutline[] {
  return answer.layers.flatMap((l) =>
    (l.shapes ?? []).flatMap((s): MapOutline[] => {
      if (s.kind === 'CIRCLE') return s.center && s.radiusM && hasPosition(s.center) ? [{ id: `${l.layer}:${s.id}`, kind: 'CIRCLE', center: s.center, radiusM: s.radiusM, tone: toneOf(l.layer) }] : [];
      const rings = ringsOf(s.geometry);
      return rings.length ? [{ id: `${l.layer}:${s.id}`, kind: 'POLYGON', rings, tone: toneOf(l.layer) }] : [];
    }),
  );
}
export function linesOf(answer: LayerMapAnswer): MapLine[] {
  return answer.layers.flatMap((l) => (l.paths ?? []).map((p) => ({ id: `${l.layer}:${p.id}`, points: p.stops.filter(hasPosition), tone: toneOf(l.layer) })));
}

export function LayerMap({ date: firstDate, userId }: { date: string; userId: string | null }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const authz = useApp((s) => s.bootstrap?.authzVersion ?? 0);
  const [date, setDate] = useState(firstDate);
  const [layers, setLayers] = useState<readonly MapLayer[]>(DEFAULT_MAP_LAYERS);
  const read = useCachedRead<LayerMapAnswer>(
    () => (layers.length ? actions.layerMap(layers, date, userId) : Promise.resolve({ cached: null })),
    [layers.join(','), date, userId, authz],
  );
  // P3 review should 3: offline, a layer switched off keeps what the phone already shows of the others (same day,
  // person and rights); the kept copies of the own day do the same after a restart (actions.layerMap)
  const shownFor = `${date}|${userId ?? ''}|${authz}`;
  const [last, setLast] = useState<{ key: string; data: LayerMapAnswer; fetchedAt: number | null } | null>(null);
  if (read.data && (last?.key !== shownFor || last.data !== read.data)) setLast({ key: shownFor, data: read.data, fetchedAt: read.fetchedAt ?? null });
  const kept =
    !read.data && !read.loading && !isNoAccess(read.error) && (!online || isNetworkError(read.error)) && last?.key === shownFor && holdsLayers(last.data, layers)
      ? { data: cutLayers(last.data, layers), fetchedAt: last.fetchedAt }
      : null;
  const data = read.data ?? kept?.data ?? null;
  const fetchedAt = read.data ? read.fetchedAt : (kept?.fetchedAt ?? null);
  const label = (l: MapLayer, n?: number) => (n === undefined ? t(`layerMap.layer.${l}`) : t('layerMap.cluster', { count: n }));
  const pins = data ? pinsOf(data, label) : [];
  const outlines = data ? outlinesOf(data) : [];
  const lines = data ? linesOf(data) : [];
  const map = useMapMode(pins.length + outlines.length + lines.length, 'list');
  const toggle = (l: MapLayer) => setLayers((cur) => (cur.includes(l) ? cur.filter((x) => x !== l) : MAP_LAYERS.filter((x) => x === l || cur.includes(x))));

  let body;
  if (!layers.length) body = <Body muted testID="layer-map-none">{t('layerMap.chooseLayers')}</Body>;
  else if (read.loading && !data) body = <Loading variant="list" count={4} />;
  else if (!data && isNoAccess(read.error)) body = <Empty icon="lock" message={t('layerMap.noAccess')} />;
  else if (!data && !online) {
    body = (
      <Empty
        icon="offline"
        message={t('layerMap.offline')}
        action={{ title: t('map.title'), onPress: () => router.push('/(app)/map') }}
      />
    );
  } else if (!data) body = <ErrorView message={errorText(read.error)} onRetry={() => void read.reload()} />;
  else {
    // P3 review should 4: with every layer left out nothing is known about the day, so "nothing to show" is not said
    const empty = data.layers.length > 0 && data.layers.every((l) => l.total === 0 && l.withoutPosition.count === 0 && !l.withoutPosition.items.length);
    body = (
      <>
        <AsOfNotice testID="layer-map-as-of" fetchedAt={fetchedAt} error={kept ? (read.error ?? new ApiError('NETWORK_ERROR', 'Offline', true)) : read.error} />
        <Omitted answer={data} />
        {empty ? <Body muted testID="layer-map-empty">{t('layerMap.empty')}</Body> : null}
        {map.mode === 'map' ? (
          <View style={{ height: 420, marginHorizontal: -spacing.lg }}>
            <PlaceMap testID="layer-map-view" points={pins} outlines={outlines} lines={lines} missing={withoutPositionCount(data)} onFail={map.fail} />
          </View>
        ) : null}
        {map.mode === 'map' && !empty ? <Body muted testID="layer-map-list-same">{t('layerMap.listSame')}</Body> : null}
        {data.layers.map((l) => <LayerList key={l.layer} layer={l} />)}
      </>
    );
  }

  return (
    <ScrollView
      testID="layer-map"
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
      refreshControl={<RefreshControl refreshing={read.loading && !!data} onRefresh={() => void read.reload()} tintColor={theme.primary} colors={[theme.primary]} />}
    >
      <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Button testID="layer-map-prev" variant="ghost" icon="back" title={t('team.day.prev')} onPress={() => setDate(addDays(date, -1))} />
        <Text accessibilityRole="header" testID="layer-map-date" style={{ color: theme.text, fontSize: font.md, fontWeight: '800', flexShrink: 1, textAlign: 'center' }}>{formatDay(date, i18n.language)}</Text>
        <Button testID="layer-map-next" variant="ghost" icon="chevronRight" title={t('team.day.next')} onPress={() => setDate(addDays(date, 1))} />
      </Row>
      <View accessibilityRole="none" accessibilityLabel={t('layerMap.layersTitle')} style={{ gap: spacing.xs }}>
        <Text style={{ color: theme.text, fontSize: font.sm, fontWeight: '700' }}>{t('layerMap.layersTitle')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {MAP_LAYERS.map((l) => {
            const on = layers.includes(l);
            return (
              <Pressable
                key={l}
                testID={`layer-map-layer-${l}`}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={t(`layerMap.layer.${l}`)}
                onPress={() => toggle(l)}
                style={{ minHeight: TOUCH_MIN, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.pill, borderWidth: 1.5, borderColor: on ? theme.primary : theme.border, backgroundColor: on ? theme.primaryBg : theme.surface }}
              >
                <Text style={{ color: theme.text, fontWeight: on ? '700' : '500' }}>{`${on ? '✓ ' : ''}${t(`layerMap.layer.${l}`)}`}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {online && data && layers.length ? <MapSwitch testID="layer-map-mode" state={map} /> : null}
      {body}
    </ScrollView>
  );
}

function Omitted({ answer }: { answer: LayerMapAnswer }) {
  const { t } = useTranslation();
  const of = (module: boolean) => answer.omitted.filter((o) => (o.reason === 'MODULE') === module).map((o) => t(`layerMap.layer.${o.layer}`)).join(', ');
  const access = of(false);
  const module = of(true);
  return (
    <>
      {access ? <InfoNotice testID="layer-map-omitted" title={t('workCalendar.omitted', { layers: access })} /> : null}
      {module ? <InfoNotice testID="layer-map-omitted-module" title={t('workCalendar.omittedModule', { layers: module })} /> : null}
    </>
  );
}

/** Rows of one layer's list at first and per "Show more", as the web's lists (P3 review should 5). */
export const LAYER_LIST_PAGE = 100;

/** One layer as a list: what the map shows, plus what it cannot (no position). */
function LayerList({ layer: l }: { layer: MapLayerAnswer }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const [limit, setLimit] = useState(LAYER_LIST_PAGE);
  const name = t(`layerMap.layer.${l.layer}`);
  const shown = (l.points?.length ?? 0) + (l.shapes?.length ?? 0) + (l.paths?.length ?? 0);
  const where = (at: string | undefined) => (at === 'CUSTOMER' ? t('layerMap.atCustomer') : at === 'CHECK_IN' ? t('layerMap.atCheckIn') : null);
  // the state as the organization names it (server text), then where a completed visit is drawn
  const detailOf = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ') || null;
  const row = (key: string, title: string, detail: string | null) => (
    <View key={key} testID={`layer-map-row-${key}`} style={{ minHeight: TOUCH_MIN, justifyContent: 'center', borderTopWidth: 1, borderTopColor: theme.border, paddingVertical: spacing.xs }}>
      <Text style={{ color: theme.text, fontSize: font.md }}>{title}</Text>
      {detail ? <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{detail}</Text> : null}
    </View>
  );
  // rows are made only for what is shown: up to 2 000 objects per layer can come
  const objects = [
    ...(l.points ?? []).map((p) => () => row(`${l.layer}-${p.id}`, p.title, detailOf(p.stateLabel, l.layer === 'visits_completed' ? where(p.at) : null))),
    ...(l.shapes ?? []).map((s) => () => row(`${l.layer}-${s.id}`, s.title, s.kind === 'CIRCLE' && s.radiusM ? t('layerMap.circle', { m: formatCount(s.radiusM, i18n.language) }) : t('layerMap.area'))),
    ...(l.paths ?? []).map((p) => () => row(`${l.layer}-${p.id}`, p.title, t('layerMap.stops', { count: p.stops.length }))),
  ];
  const rows = objects.length + l.withoutPosition.items.length;
  return (
    <Card testID={`layer-map-list-${l.layer}`}>
      <SectionLabel text={`${name} · ${l.total === null ? t('layerMap.totalUnknown') : t('layerMap.total', { count: l.total })}`} />
      {l.truncated && l.total !== null ? (
        <InfoNotice
          testID={`layer-map-truncated-${l.layer}`}
          title={t('layerMap.truncated', { layer: name, total: formatCount(l.total, i18n.language), shown: formatCount(shown, i18n.language) })}
        />
      ) : null}
      {l.stopsHidden ? <Body muted testID={`layer-map-stops-hidden-${l.layer}`}>{t('layerMap.stopsHidden')}</Body> : null}
      {l.clusters?.length ? (
        <>
          <Body muted testID={`layer-map-clustered-${l.layer}`}>{t('layerMap.clustered')}</Body>
          {l.clusters.map((c, i) => row(`${l.layer}-cluster-${i}`, t('layerMap.cluster', { count: c.count }), null))}
        </>
      ) : null}
      {objects.slice(0, limit).map((o) => o())}
      {l.withoutPosition.count || (l.withoutPosition.count === null && l.withoutPosition.items.length) ? (
        <>
          <Body muted testID={`layer-map-without-${l.layer}`}>
            {l.withoutPosition.count === null ? t('layerMap.withoutUnknown') : t('layerMap.without', { count: l.withoutPosition.count })}
          </Body>
          {l.withoutPosition.items.slice(0, Math.max(0, limit - objects.length)).map((w) => row(`${l.layer}-nopos-${w.id}`, w.title, detailOf(w.stateLabel)))}
        </>
      ) : null}
      {rows > limit ? (
        <>
          <Body muted testID={`layer-map-showing-${l.layer}`}>{t('layerMap.showing', { shown: formatCount(limit, i18n.language), count: formatCount(rows, i18n.language) })}</Body>
          <Button testID={`layer-map-more-${l.layer}`} variant="secondary" title={t('insights.more')} onPress={() => setLimit((n) => n + LAYER_LIST_PAGE)} />
        </>
      ) : null}
    </Card>
  );
}
