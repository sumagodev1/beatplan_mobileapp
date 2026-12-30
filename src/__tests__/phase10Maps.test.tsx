/**
 * PHASE10 (audit P10-S3, D-20): maps. The adapter decides which map this build may draw (never an Android map without a
 * key), and the list stays the full version: offline, without positions, when the map fails, and one tap away.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen, smallTouchTargets } from '../testing/screenMatrix';
import { actions, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { hasPosition, mapSupport, OSM_TILE_URL, plainPath, regionOf, thinTrack, tilesReachable } from '../core/map/provider';
import { livePositionsSchema } from '../core/team/reads';
import { PlaceMap, readySignal, setMapSupport } from '../ui/map/PlaceMap';
import OwnDay from '../app/(app)/map';
import TeamMap from '../app/(app)/team/map';
import BeatScreen from '../app/(app)/(tabs)/beat';

let mockScheme: 'light' | 'dark' = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => mockScheme }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => ({
    execAsync: jest.fn(), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  })),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
let mockUuidN = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${++mockUuidN}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
let mockMapCrash = false;
jest.mock('react-native-maps', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native') as typeof import('react-native');
  const el = (name: string) => {
    const C = (p: Record<string, unknown>) => {
      if (name === 'map' && mockMapCrash) throw new Error('no map');
      return <View testID={name} {...p} />;
    };
    return C;
  };
  return { __esModule: true, default: el('map'), Marker: el('marker'), Polyline: el('polyline'), UrlTile: el('tiles'), PROVIDER_DEFAULT: undefined };
});

const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const PERMS = ['gps.live.view', 'gps.timeline.view', 'visit.record.view', 'visit.record.create', 'portal.mobile.access', 'gps.self.track', 'att.record.create', 'mobile.tracking'];
const boot = () => ({ ...demoBootstrap, permissions: [...(demoBootstrap.permissions ?? []), ...PERMS], team: { hasTeam: true, directCount: 2, subtreeCount: 2 } }) as unknown as Bootstrap;
const now = new Date().toISOString();
const SAMPLES = [0, 1, 2].map((i) => ({ id: i + 1, t: now, lat: 19 + i / 100, lng: 73, acc: 10, isMock: false }));
const LIVE = livePositionsSchema.parse([
  { userId: 'u-1', userName: 'Rahul', lat: 19.9, lng: 73.7, recordedAt: now, status: 'LIVE', attendanceState: 'CHECKED_IN', visits: { done: 1, planned: 2 } },
  { userId: 'u-4', userName: 'Priya', status: 'NOT_TRACKING', attendanceState: 'NOT_CHECKED_IN', visits: { done: 0, planned: 3 } },
]);
const VISITS = ['a', 'b'].map((c, i) => ({
  id: `v-${c}`, customerId: `c-${c}`, plannedDate: now.slice(0, 10), sequence: i + 1, status: 'PLANNED', customerName: `Shop ${c}`, customerAddress: null, syncStatus: 'SYNCED', version: 1,
}));
const fetchMock = jest.fn();

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  router.push.mockClear();
  mockMapCrash = false;
  mockScheme = 'light';
  fetchMock.mockReset().mockResolvedValue({ ok: true });
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  setMapSupport({ ok: true, provider: 'osm', tileUrl: OSM_TILE_URL });
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(), me: null });
  jest.spyOn(actions, 'todaysSamples').mockResolvedValue(SAMPLES as never);
  jest.spyOn(actions, 'liveTracking').mockResolvedValue({ cached: { data: LIVE, fetchedAt: Date.now() } } as never);
  jest.spyOn(repos.visits, 'listForDate').mockResolvedValue(VISITS as never);
  jest.spyOn(repos.customers, 'byIds').mockResolvedValue([{ id: 'c-a', lat: 19.1, lng: 73.1 }, { id: 'c-b', lat: null, lng: null }] as never);
  jest.spyOn(repos.plans, 'overlapping').mockResolvedValue([]);
  jest.spyOn(repos.plans, 'itemsForVisits').mockResolvedValue(new Map());
});
afterEach(() => setMapSupport(null));
afterAll(() => i18n.changeLanguage('en'));

describe('map adapter', () => {
  it('configuration, build and Android key decide', () => {
    expect(mapSupport({}, 'ios', true)).toEqual({ ok: false, reason: 'OFF' });
    expect(mapSupport({ mapProvider: 'osm' }, 'ios', true)).toEqual({ ok: true, provider: 'osm', tileUrl: OSM_TILE_URL });
    expect(mapSupport({ mapProvider: 'osm', mapTileUrl: 'https://t/{z}/{x}/{y}' }, 'ios', true)).toMatchObject({ tileUrl: 'https://t/{z}/{x}/{y}' });
    expect(mapSupport({ mapProvider: 'native' }, 'ios', true)).toMatchObject({ provider: 'native', tileUrl: null });
    expect(mapSupport({ mapProvider: 'osm' }, 'ios', false)).toEqual({ ok: false, reason: 'BUILD' });
    // The Google Maps SDK ends the app when the manifest has no key: never mount it.
    expect(mapSupport({ mapProvider: 'osm' }, 'android', true)).toEqual({ ok: false, reason: 'KEY' });
    expect(mapSupport({ mapProvider: 'osm', androidMapsKey: true }, 'android', true)).toMatchObject({ ok: true });
    expect(mapSupport({ mapProvider: 'osm' }, 'web', true)).toEqual({ ok: false, reason: 'BUILD' });
  });
  it('positions, region and long tracks', () => {
    expect([{ lat: 0, lng: 0 }, { lat: null, lng: 1 }, { lat: 95, lng: 1 }, { lat: NaN, lng: 1 }, { lat: 19, lng: 73 }].map(hasPosition)).toEqual([false, false, false, false, true]);
    expect(regionOf([])).toBeNull();
    expect(regionOf([{ lat: 19, lng: 73 }])).toEqual({ latitude: 19, longitude: 73, latitudeDelta: 0.005, longitudeDelta: 0.005 });
    const r = regionOf([{ lat: 19, lng: 73 }, { lat: 20, lng: 75 }])!;
    expect([r.latitude, r.longitude]).toEqual([19.5, 74]);
    expect(r.latitudeDelta).toBeGreaterThan(1);
    const t = thinTrack(Array.from({ length: 5000 }, (_, i) => i), 100);
    expect([t.length, t[0], t[99]]).toEqual([100, 0, 4999]);
  });
  it('one tile tells whether the server answers', async () => {
    const get = jest.fn(async () => ({ ok: true }));
    expect(await tilesReachable(OSM_TILE_URL, get)).toBe(true);
    expect(get).toHaveBeenCalledWith('https://tile.openstreetmap.org/0/0/0.png');
    expect(await tilesReachable(OSM_TILE_URL, async () => { throw new Error('dns'); })).toBe(false);
  });
});

describe('own day', () => {
  it('draws the route with tiles and attribution; the list is one tap away', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    render(<OwnDay />);
    await screen.findByTestId('place-map-view', { includeHiddenElements: true });
    expect(screen.getByTestId('polyline', { includeHiddenElements: true }).props.coordinates).toHaveLength(3);
    expect(screen.getByTestId('tiles', { includeHiddenElements: true }).props.urlTemplate).toBe(OSM_TILE_URL);
    // sim run 2 L8: no Apple / Google place names or buildings over the tile server's map
    const map = screen.getByTestId('place-map-view', { includeHiddenElements: true });
    expect(map.props.showsPointsOfInterests).toBe(false);
    expect(map.props.showsBuildings).toBe(false);
    // Hidden from screen readers, which hear where the same information is.
    expect(screen.queryByTestId('place-map-view')).toBeNull();
    expect(screen.getByText('2 places on the map. The list shows the same information.')).toBeTruthy();
    fireEvent.press(screen.getByText('© OpenStreetMap contributors'));
    expect(open).toHaveBeenCalledWith('https://www.openstreetmap.org/copyright');
    fireEvent.press(screen.getByTestId('map-view-list'));
    expect(screen.getByTestId('map-sample-1')).toBeTruthy();
  });
  it('no map in this build: the list, as before', async () => {
    setMapSupport({ ok: false, reason: 'KEY' });
    render(<OwnDay />);
    expect(await screen.findByTestId('map-sample-1')).toBeTruthy();
    expect(screen.getByTestId('map-list-mode')).toBeTruthy();
    expect(screen.queryByTestId('map-view')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('offline and without points: the list with the reason, no tile request', async () => {
    useApp.setState({ online: false });
    const { unmount } = render(<OwnDay />);
    expect(await screen.findByTestId('map-view-OFFLINE')).toBeTruthy();
    expect(screen.getByTestId('map-sample-1')).toBeTruthy();
    unmount();
    useApp.setState({ online: true });
    jest.spyOn(actions, 'todaysSamples').mockResolvedValue([]);
    render(<OwnDay />);
    expect(await screen.findByTestId('map-view-NO_POINTS')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('tiles that do not load → list with Retry', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false });
    render(<OwnDay />);
    expect(await screen.findByTestId('map-view-FAILED')).toBeTruthy();
    expect(screen.getByTestId('map-sample-1')).toBeTruthy();
    fireEvent.press(screen.getByTestId('map-view-retry'));
    expect(await screen.findByTestId('place-map-view', { includeHiddenElements: true })).toBeTruthy();
  });
  it('review 2 no. 19: a map that never gets ready falls back after 12 s, however often the screen renders', async () => {
    jest.useFakeTimers();
    try {
      const fail = jest.fn();
      const ui = () => <PlaceMap testID="m" points={[{ id: 'a', lat: 19, lng: 73, title: 'A' }]} onFail={() => fail()} />;
      const view = render(ui());
      for (let s = 0; s < 11; s++) {
        await act(async () => void jest.advanceTimersByTime(1000));
        view.rerender(ui());
      }
      expect(fail).not.toHaveBeenCalled();
      await act(async () => void jest.advanceTimersByTime(1100));
      expect(fail).toHaveBeenCalledTimes(1);
      view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });
  it('review 2 no. 19: the tile cache folder is a plain path (Android opens it with `new File`)', async () => {
    expect(plainPath('file:///data/user/0/app/cache/my%20tiles')).toBe('/data/user/0/app/cache/my tiles');
    expect(plainPath('/data/x')).toBe('/data/x');
    render(<OwnDay />);
    await screen.findByTestId('place-map-view', { includeHiddenElements: true });
    expect(screen.getByTestId('tiles', { includeHiddenElements: true }).props.tileCachePath).toMatch(/^(?!file:).*map-tiles$/);
  });
  it('a map that throws never takes the screen down', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockMapCrash = true;
    render(<OwnDay />);
    expect(await screen.findByTestId('map-view-FAILED')).toBeTruthy();
    expect(screen.getByTestId('map-sample-1')).toBeTruthy();
  });
});

describe('team and beat', () => {
  it('team: people without a location are counted; a pin opens a card, the card opens the day', async () => {
    render(<TeamMap />);
    const pin = await screen.findByTestId('marker', { includeHiddenElements: true });
    expect(screen.getByText(/1 has no saved location and is only in the list/)).toBeTruthy();
    act(() => pin.props.onPress());
    expect(screen.getByText('Rahul')).toBeTruthy();
    fireEvent.press(screen.getByTestId('team-place-map-open'));
    expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ userId: 'u-1', name: 'Rahul' }) }));
    fireEvent.press(screen.getByTestId('team-map-view-list'));
    expect(screen.getByTestId('team-map-u-4')).toBeTruthy();
  });
  it('beat opens as a list; the map draws the visits with a saved location and opens one', async () => {
    render(<BeatScreen />);
    expect(await screen.findByTestId('visit-card-0')).toBeTruthy();
    fireEvent.press(screen.getByTestId('beat-map-view-map'));
    const pin = await screen.findByTestId('marker', { includeHiddenElements: true });
    act(() => pin.props.onPress());
    fireEvent.press(screen.getByTestId('beat-map-open'));
    expect(router.push).toHaveBeenCalledWith('/(app)/visit/v-a');
  });
  it.each(MATRIX)('%s / %s: no raw keys, large enough targets', async (lng, scheme) => {
    mockScheme = scheme;
    await act(async () => void (await i18n.changeLanguage(lng)));
    render(<TeamMap />);
    await waitFor(() => expect(screen.getByTestId('marker', { includeHiddenElements: true })).toBeTruthy());
    expect(rawKeysOnScreen()).toEqual([]);
    expect(smallTouchTargets()).toEqual([]);
  });
});

describe('P11-M72: Google on Android — "there" only once tiles are drawn', () => {
  const NATIVE = { ok: true as const, provider: 'native' as const, tileUrl: null };
  const asAndroid = () => jest.replaceProperty(Platform, 'OS', 'android');
  const pts = [{ id: 'a', lat: 19, lng: 73, title: 'A' }];
  const gmap = () => screen.getByTestId('place-map-view', { includeHiddenElements: true });
  const tick = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
  // The map module loads lazily: load it once with real timers, then every render has it at once.
  beforeEach(async () => {
    const warm = render(<PlaceMap testID="warm" points={pts} onFail={() => undefined} />);
    await screen.findByTestId('place-map-view', { includeHiddenElements: true });
    warm.unmount();
  });

  it('which signal counts', () => {
    expect(readySignal(NATIVE, 'android')).toBe('loaded');
    expect(readySignal(NATIVE, 'ios')).toBe('ready');
    expect(readySignal({ ok: true, provider: 'osm', tileUrl: OSM_TILE_URL }, 'android')).toBe('ready');
    expect(readySignal({ ok: false, reason: 'KEY' }, 'android')).toBe('ready');
  });
  it.each(['en', 'hi', 'mr'])('%s: a refused key (ready, never drawn): after 12 s a line says so (the list has everything) over the map, nothing else breaks; "Show the list" falls back', async (lang) => {
    await act(async () => void (await i18n.changeLanguage(lang)));
    asAndroid();
    setMapSupport(NATIVE);
    jest.useFakeTimers();
    try {
      const fail = jest.fn();
      render(<PlaceMap testID="m" points={pts} onFail={fail} />);
      await act(async () => undefined);
      act(() => gmap().props.onMapReady());
      await tick(12_100);
      expect(fail).not.toHaveBeenCalled();
      expect(screen.getByTestId('m-slow')).toHaveTextContent(i18n.t('fieldScreens.map.slow'), { exact: false });
      expect(i18n.t('fieldScreens.map.slow')).not.toBe(i18n.t('fieldScreens.map.slow', { lng: lang === 'en' ? 'hi' : 'en' }));
      expect(gmap()).toBeTruthy();
      expect(rawKeysOnScreen()).toEqual([]);
      fireEvent.press(screen.getByTestId('m-show-list'));
      expect(fail).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      await act(async () => void (await i18n.changeLanguage('en')));
    }
  });
  it('(1) slow connection: tiles after the 12 s bring the map back by themselves (no Retry); (3) moving or zooming later is never a failure', async () => {
    asAndroid();
    setMapSupport(NATIVE);
    jest.useFakeTimers();
    try {
      const fail = jest.fn();
      render(<PlaceMap testID="m" points={pts} onFail={fail} />);
      await act(async () => undefined);
      await tick(20_000);
      expect(screen.getByTestId('m-slow')).toBeTruthy();
      act(() => gmap().props.onMapLoaded());
      expect(screen.queryByTestId('m-slow')).toBeNull();
      // later moves: the map may report loaded again, or take its time — never a failure
      act(() => gmap().props.onRegionChangeComplete?.());
      act(() => gmap().props.onMapLoaded());
      await tick(60_000);
      expect(screen.queryByTestId('m-slow')).toBeNull();
      expect(fail).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('drawn in time: no line, no failure', async () => {
    asAndroid();
    setMapSupport(NATIVE);
    jest.useFakeTimers();
    try {
      const fail = jest.fn();
      render(<PlaceMap testID="m" points={pts} onFail={fail} />);
      await act(async () => undefined);
      await tick(3_000);
      act(() => gmap().props.onMapLoaded());
      await tick(30_000);
      expect(screen.queryByTestId('m-slow')).toBeNull();
      expect(fail).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('(2) offline: Google draws what it has stored — the map is not taken away; drawn → usable; not drawn → the offline line', async () => {
    asAndroid();
    setMapSupport(NATIVE);
    useApp.setState({ online: false });
    const own = render(<OwnDay />);
    await screen.findByTestId('own-day-map');
    expect(screen.queryByTestId('map-view-OFFLINE')).toBeNull();
    own.unmount();
    jest.useFakeTimers();
    try {
      const fail = jest.fn();
      const first = render(<PlaceMap testID="m" points={pts} onFail={fail} />);
      await act(async () => undefined);
      act(() => gmap().props.onMapLoaded());
      await tick(20_000);
      expect(screen.queryByTestId('m-slow')).toBeNull();
      first.unmount();
      render(<PlaceMap testID="m" points={pts} onFail={fail} />);
      await act(async () => undefined);
      await tick(12_100);
      expect(screen.getByTestId('m-slow')).toHaveTextContent(i18n.t('fieldScreens.map.slowOffline'), { exact: false });
      expect(fail).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('elsewhere unchanged: iOS (Apple) and OpenStreetMap still count ready and fall back after 12 s; offline OpenStreetMap shows the list', async () => {
    setMapSupport(NATIVE);
    jest.useFakeTimers();
    try {
      const fail = jest.fn();
      render(<PlaceMap testID="m" points={pts} onFail={fail} />);
      await act(async () => undefined);
      expect(gmap().props.onMapLoaded).toBeUndefined();
      await tick(12_100);
      expect(fail).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('m-slow')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
