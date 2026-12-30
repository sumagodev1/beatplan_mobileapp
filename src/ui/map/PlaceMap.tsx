/**
 * PHASE10 (audit P10-S3): a map beside a list. The LIST is the full, accessible version of the same data: it is one tap
 * away while the map shows, and it takes over by itself when there is no map (not set up, this build cannot draw one),
 * no connection, nothing with a position, or the map / its tiles do not load. The map itself is hidden from screen
 * readers, which are told to use the list.
 */
import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Linking, Platform, Pressable, Text, TurboModuleRegistry, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { env } from '../../config/env';
import { useApp } from '../../core/app';
import { hasPosition, mapSupport, OSM_COPYRIGHT_URL, outlinePoints, regionOf, thinTrack, tilesReachable, type LatLng, type MapLine, type MapOutline, type MapPoint, type MapSupport } from '../../core/map/provider';
import { Body, Button, Card, Choice, Loading } from '../components';
import { InfoNotice } from '../moduleGate';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../theme';

/** A map that has not started by then is treated as not loading. */
const READY_TIMEOUT_MS = 12_000;
// `require` on first use (like core/native/registry): react-native-maps is never evaluated in a build without a map.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const NativeMap = lazy(async () => require('./NativeMap') as typeof import('./NativeMap'));

let support: MapSupport | null = null;
/** What this build can draw (checked once: configuration and native modules do not change while the app runs). */
export function currentMapSupport(): MapSupport {
  support ??= mapSupport(env, Platform.OS, Platform.OS !== 'web' && !!TurboModuleRegistry.get('RNMapsAirModule'));
  return support;
}
/** Tests only. */
export function setMapSupport(next: MapSupport | null) {
  support = next;
}

/**
 * P11-M72: what counts as "the map is there". Google on Android reports ready as soon as its map object exists — also
 * with a refused key (a grey map, no message) — so there it is the first "tiles drawn" (onMapLoaded). Elsewhere ready.
 */
export function readySignal(s: MapSupport, os: string): 'ready' | 'loaded' {
  return s.ok && s.provider === 'native' && os === 'android' ? 'loaded' : 'ready';
}

export type MapMode = 'list' | 'map';
type Blocked = 'OFF' | 'KEY' | 'BUILD' | 'OFFLINE' | 'NO_POINTS' | 'FAILED';

/** Chosen mode, what may be shown now, and why a map cannot be shown. */
export function useMapMode(positions: number, initial: MapMode) {
  const online = useApp((s) => s.online);
  const s = currentMapSupport();
  const [wanted, setWanted] = useState<MapMode>(initial);
  const [failed, setFailed] = useState(false);
  // P11-M72: Google on Android draws the tiles it has already stored without a connection: offline is no reason to
  // take its map away (the map says when it cannot load; the list has everything).
  const offlineBlocks = readySignal(s, Platform.OS) === 'ready';
  const blocked: Blocked | null = !s.ok ? s.reason : !online && offlineBlocks ? 'OFFLINE' : !positions ? 'NO_POINTS' : failed ? 'FAILED' : null;
  return {
    supported: s.ok,
    blocked,
    mode: (wanted === 'map' && !blocked ? 'map' : 'list') as MapMode,
    wanted,
    choose: (m: MapMode) => {
      setFailed(false);
      setWanted(m);
    },
    fail: () => setFailed(true),
  };
}
export type MapModeState = ReturnType<typeof useMapMode>;

/** List / Map switch + the reason while the wanted map cannot show. Nothing when this build has no map at all. */
export function MapSwitch({ state, testID }: { state: MapModeState; testID: string }) {
  const { t } = useTranslation();
  if (!state.supported) return null;
  return (
    <View style={{ gap: spacing.sm }}>
      <Choice
        label={t('fieldScreens.map.view')}
        hideLabel
        testIDPrefix={testID}
        value={state.wanted}
        onChange={(v) => state.choose(v as MapMode)}
        options={[
          { value: 'map', label: t('fieldScreens.map.map') },
          { value: 'list', label: t('fieldScreens.map.list') },
        ]}
      />
      {state.wanted === 'map' && state.blocked ? (
        <>
          <InfoNotice testID={`${testID}-${state.blocked}`} title={t(`fieldScreens.map.blocked.${state.blocked}`)} />
          {state.blocked === 'FAILED' ? <Button testID={`${testID}-retry`} variant="secondary" title={t('common.retry')} onPress={() => state.choose('map')} /> : null}
        </>
      ) : null}
    </View>
  );
}

class MapBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Points without a position are not drawn; the screen says how many (`missing`) and the list has them all. */
export function PlaceMap({ points, track, outlines, lines, missing = 0, onOpen, onFail, testID }: {
  points: readonly MapPoint[];
  /** Route line, oldest first. */
  track?: readonly LatLng[];
  /** P3 map layers: outlines (territories, geofences) and lines (beats), drawn under the pins. */
  outlines?: readonly MapOutline[];
  lines?: readonly MapLine[];
  missing?: number;
  /** Opens the tapped place (a button on its card, never the pin alone). */
  onOpen?: { title: string; go: (id: string) => void };
  onFail: () => void;
  testID: string;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const s = currentMapSupport();
  const tileUrl = s.ok ? s.tileUrl : null;
  const signal = readySignal(s, Platform.OS);
  const online = useApp((st) => st.online);
  // Once there, the map stays there: moving or zooming later is never a new failure.
  const [ready, setReady] = useState(false);
  // Android + Google: not drawn after the wait. The map stays mounted (late tiles bring it back by themselves, stored
  // tiles stay usable) under a line that says so, with the way to the list.
  const [slow, setSlow] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const drawn = points.filter(hasPosition);
  const line = track ? thinTrack(track.filter(hasPosition)) : undefined;
  // The first region only: a refresh must not move the map under the user's finger.
  const [region] = useState(() => regionOf([...drawn, ...(line ?? []), ...outlinePoints(outlines, lines)]));
  const place = drawn.find((p) => p.id === selected) ?? null;

  // Screens pass a new function on every render: the wait counts from opening the map, not from the last render.
  const fail = useRef(onFail);
  useEffect(() => {
    fail.current = onFail;
  });
  useEffect(() => {
    if (ready) return;
    const id = setTimeout(() => (signal === 'loaded' ? setSlow(true) : fail.current()), READY_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [ready, signal]);
  const there = () => {
    setReady(true);
    setSlow(false);
  };
  useEffect(() => {
    if (!tileUrl) return;
    let alive = true;
    void tilesReachable(tileUrl, (u) => fetch(u)).then((ok) => {
      if (alive && !ok) fail.current();
    });
    return () => {
      alive = false;
    };
  }, [tileUrl]);

  if (!region) return null;
  return (
    <View testID={testID} style={{ flex: 1, minHeight: 280 }}>
      <Body testID={`${testID}-a11y`} muted style={{ fontSize: font.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>
        {[t('fieldScreens.map.summary', { count: drawn.length }), missing ? t('fieldScreens.map.missing', { count: missing }) : null].filter(Boolean).join(' ')}
      </Body>
      <View style={{ flex: 1, overflow: 'hidden', backgroundColor: theme.neutralBg }}>
        <View style={{ flex: 1 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <MapBoundary onError={onFail}>
            <Suspense fallback={<Loading />}>
              <NativeMap region={region} points={drawn} track={line} outlines={outlines} lines={lines} tileUrl={tileUrl} onReady={signal === 'ready' ? there : () => undefined} onLoaded={signal === 'loaded' ? there : undefined} onSelect={setSelected} />
            </Suspense>
          </MapBoundary>
        </View>
        {slow && !ready ? (
          <View testID={`${testID}-slow`} accessibilityLiveRegion="polite" style={{ position: 'absolute', left: spacing.md, right: spacing.md, top: spacing.md, gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: theme.surface }}>
            <Body>{t(online ? 'fieldScreens.map.slow' : 'fieldScreens.map.slowOffline')}</Body>
            <Button testID={`${testID}-show-list`} variant="secondary" title={t('fieldScreens.map.showList')} onPress={() => fail.current()} />
          </View>
        ) : null}
        {tileUrl ? (
          <Pressable
            testID={`${testID}-attribution`}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(OSM_COPYRIGHT_URL)}
            style={{ position: 'absolute', right: 0, bottom: 0, minHeight: TOUCH_MIN, justifyContent: 'flex-end' }}
          >
            <Text style={{ backgroundColor: theme.surface, color: theme.text, fontSize: font.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderTopLeftRadius: radius.sm }}>{t('fieldScreens.map.osmCredit')}</Text>
          </Pressable>
        ) : null}
      </View>
      {place ? (
        <View style={{ padding: spacing.lg }} accessibilityLiveRegion="polite">
          <Card testID={`${testID}-selected`}>
            <Body style={{ fontWeight: '700' }}>{place.title}</Body>
            {place.detail ? <Body muted>{place.detail}</Body> : null}
            {onOpen ? <Button testID={`${testID}-open`} variant="secondary" title={onOpen.title} onPress={() => onOpen.go(place.id)} /> : null}
          </Card>
        </View>
      ) : null}
    </View>
  );
}
