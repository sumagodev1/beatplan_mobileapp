/**
 * The only file that imports react-native-maps. Loaded on demand by ui/map/PlaceMap, after `mapSupport` said this build
 * can draw a map, so a build without the module (or Expo web) never evaluates it.
 */
import { Paths } from 'expo-file-system';
import { StyleSheet } from 'react-native';
import MapView, { Marker, Polyline, PROVIDER_DEFAULT, UrlTile } from 'react-native-maps';
import { plainPath, TILE_CACHE_DIR, TILE_MAX_AGE_S, type LatLng, type MapPoint, type MapRegion } from '../../core/map/provider';
import { useTheme } from '../theme';

export type NativeMapProps = {
  region: MapRegion;
  points: readonly MapPoint[];
  track?: readonly LatLng[];
  tileUrl: string | null;
  onReady: () => void;
  /** Google (Android) calls it only once the visible tiles are drawn — not with a refused key (P11-M72). */
  onLoaded?: () => void;
  onSelect: (id: string | null) => void;
};

export default function NativeMap({ region, points, track, tileUrl, onReady, onLoaded, onSelect }: NativeMapProps) {
  const theme = useTheme();
  const color = { primary: theme.primary, success: theme.success, warning: theme.warning, danger: theme.danger, neutral: theme.textMuted };
  const at = (p: LatLng) => ({ latitude: p.lat, longitude: p.lng });
  return (
    <MapView
      testID="place-map-view"
      provider={PROVIDER_DEFAULT}
      style={StyleSheet.absoluteFill}
      initialRegion={region}
      // With tiles the platform's own map is not drawn under them (Android: `none`; iOS: shouldReplaceMapContent).
      mapType={tileUrl && process.env.EXPO_OS === 'android' ? 'none' : 'standard'}
      // Sim run 2 L8: over the tile server's map the platform's own place names / buildings are not drawn (Apple's
      // labels appeared on top of the OpenStreetMap tiles).
      showsPointsOfInterests={!tileUrl}
      showsBuildings={!tileUrl}
      showsTraffic={false}
      rotateEnabled={false}
      pitchEnabled={false}
      toolbarEnabled={false}
      onMapReady={onReady}
      onMapLoaded={onLoaded ? () => onLoaded() : undefined}
      onPress={(e) => {
        // Android also reports a marker tap here.
        if ((e.nativeEvent as { action?: string }).action !== 'marker-press') onSelect(null);
      }}
    >
      {tileUrl ? (
        <UrlTile urlTemplate={tileUrl} maximumZ={19} shouldReplaceMapContent tileCachePath={plainPath(`${Paths.cache.uri}${TILE_CACHE_DIR}`)} tileCacheMaxAge={TILE_MAX_AGE_S} />
      ) : null}
      {track && track.length > 1 ? <Polyline coordinates={track.map(at)} strokeColor={theme.primary} strokeWidth={4} /> : null}
      {points.map((p) => (
        <Marker key={p.id} identifier={p.id} coordinate={at(p)} pinColor={color[p.tone ?? 'primary']} onPress={() => onSelect(p.id)} />
      ))}
    </MapView>
  );
}
