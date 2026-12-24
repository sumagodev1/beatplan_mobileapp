/**
 * Sim run 2 H3: the embedded iOS config of a build turned the null tile URL into `{}`, which was passed on as the tile
 * address — no map loaded. Every `extra` value is read by its type; app.config never writes null.
 */
import { readExtra } from '../config/env';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: { mapTileUrl: {}, apiBaseUrl: {}, eas: { projectId: {} } } } }, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
jest.mock('expo-application', () => ({ nativeBuildVersion: '5', applicationId: 'x' }));

test('an object where a text belongs counts as absent; the env falls back to defaults', () => {
  const e = readExtra({ mapTileUrl: {}, apiBaseUrl: {}, apiMode: {}, push: [], mapProvider: null, buildNumber: {}, androidMapsKey: {}, eas: { projectId: {} }, appEnv: '' });
  expect(e).toEqual({ appEnv: undefined, buildNumber: undefined, apiBaseUrl: undefined, apiMode: undefined, bgLocation: undefined, push: undefined, mapProvider: undefined, mapTileUrl: undefined, androidMapsKey: false });
  expect(readExtra({ mapTileUrl: 'https://tiles.example/{z}/{x}/{y}.png', eas: { projectId: 'p' }, buildNumber: 7 })).toMatchObject({ mapTileUrl: 'https://tiles.example/{z}/{x}/{y}.png', eas: { projectId: 'p' }, buildNumber: 7 });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { env } = require('../config/env') as typeof import('../config/env');
  expect(env.mapTileUrl).toBeUndefined();
  expect(typeof env.apiBaseUrl).toBe('string');
  expect(env.easProjectId).toBeNull();
});

test('app.config writes no null into extra (the tile URL is left out when not set)', () => {
  const prev = process.env.EXPO_PUBLIC_MAP_TILE_URL;
  delete process.env.EXPO_PUBLIC_MAP_TILE_URL;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('../../app.config') as { default: (c: { config: Record<string, unknown> }) => { extra: Record<string, unknown> } };
    const cfg = mod.default({ config: {} });
    const nulls = Object.entries(cfg.extra).filter(([, v]) => v === null).map(([k]) => k);
    expect(nulls).toEqual([]);
    expect(cfg.extra).not.toHaveProperty('mapTileUrl');
  } finally {
    if (prev !== undefined) process.env.EXPO_PUBLIC_MAP_TILE_URL = prev;
  }
});
