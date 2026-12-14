import { evaluateVersionPolicy, parsePolicy, localizedMessage, type PlatformVersionPolicy } from '../core/version/versionPolicy';
import { checkVersion } from '../core/version/versionService';
import { parseBuildNumber } from '../config/buildNumber';

const base: PlatformVersionPolicy = {
  platform: 'android', latestBuild: 20, minimumSupportedBuild: 15, blockedBuilds: [], latestVersionName: '1.4.0',
  storeUrl: 'https://store/app', maintenanceMode: false, configurationVersion: 3,
};

describe('evaluateVersionPolicy (build number based)', () => {
  it('forces update below minimum build', () => {
    expect(evaluateVersionPolicy(14, base)).toMatchObject({ kind: 'FORCE_UPDATE', reason: 'BELOW_MINIMUM', latestVersionName: '1.4.0' });
  });
  it('minimum build itself is allowed (recommended if behind latest)', () => {
    expect(evaluateVersionPolicy(15, base)).toMatchObject({ kind: 'RECOMMENDED_UPDATE', latestBuild: 20 });
  });
  it('latest build is OK', () => {
    expect(evaluateVersionPolicy(20, base)).toEqual({ kind: 'OK' });
    expect(evaluateVersionPolicy(21, base)).toEqual({ kind: 'OK' });
  });
  it('blocked builds are forced even above minimum', () => {
    expect(evaluateVersionPolicy(18, { ...base, blockedBuilds: [18] })).toMatchObject({ kind: 'FORCE_UPDATE', reason: 'BLOCKED_BUILD' });
  });
  it('force update outranks maintenance', () => {
    expect(evaluateVersionPolicy(10, { ...base, maintenanceMode: true }).kind).toBe('FORCE_UPDATE');
  });
  it('maintenance for supported builds', () => {
    expect(evaluateVersionPolicy(20, { ...base, maintenanceMode: true }).kind).toBe('MAINTENANCE');
  });
  it('compares integers, not version strings (build 100 > build 99)', () => {
    expect(evaluateVersionPolicy(99, { ...base, minimumSupportedBuild: 100, latestBuild: 100 }).kind).toBe('FORCE_UPDATE');
    expect(evaluateVersionPolicy(100, { ...base, minimumSupportedBuild: 99, latestBuild: 100 }).kind).toBe('OK');
  });
});

describe('parsePolicy', () => {
  it('accepts a valid payload', () => expect(parsePolicy(base)).toEqual(base));
  it('rejects garbage so a bad payload cannot brick the app', () => {
    expect(parsePolicy(null)).toBeNull();
    expect(parsePolicy({ ...base, minimumSupportedBuild: '15' })).toBeNull();
    expect(parsePolicy({ ...base, platform: 'windows' })).toBeNull();
    expect(parsePolicy({ ...base, latestBuild: -1 })).toBeNull();
  });
  it('normalizes latestBuild to at least minimum and drops bad blocked entries', () => {
    expect(parsePolicy({ ...base, latestBuild: 10, blockedBuilds: [3, 'x', 1.5] })).toMatchObject({ latestBuild: 15, blockedBuilds: [3] });
  });
});

describe('localizedMessage', () => {
  it('falls back to English', () => {
    expect(localizedMessage({ en: 'Hi', hi: 'नमस्ते' }, 'hi')).toBe('नमस्ते');
    expect(localizedMessage({ en: 'Hi' }, 'mr')).toBe('Hi');
    expect(localizedMessage(undefined, 'en')).toBeUndefined();
  });
});

describe('parseBuildNumber', () => {
  it('parses strict positive integers only', () => {
    expect(parseBuildNumber('12')).toBe(12);
    expect(parseBuildNumber(' 7 ')).toBe(7);
    expect(parseBuildNumber('1.0.12')).toBeNull();
    expect(parseBuildNumber('')).toBeNull();
    expect(parseBuildNumber(null)).toBeNull();
  });
});

describe('checkVersion (network first, cache fallback)', () => {
  const cacheStore = () => {
    let c: unknown = null;
    return { readCache: async () => c as never, writeCache: async (v: unknown) => void (c = v) };
  };
  it('uses network and writes cache', async () => {
    const cache = cacheStore();
    const r = await checkVersion({ fetchPolicy: async () => base, ...cache, buildNumber: 20 });
    expect(r).toMatchObject({ source: 'network', decision: { kind: 'OK' } });
    expect(await cache.readCache()).toMatchObject({ policy: base });
  });
  it('offline with cached force update still blocks', async () => {
    const cache = cacheStore();
    await cache.writeCache({ policy: { ...base, minimumSupportedBuild: 25, latestBuild: 25 }, fetchedAt: 1 });
    const r = await checkVersion({ fetchPolicy: async () => { throw new Error('offline'); }, ...cache, buildNumber: 20 });
    expect(r).toMatchObject({ source: 'cache', decision: { kind: 'FORCE_UPDATE' } });
  });
  it('offline with stale maintenance flag does not block field work', async () => {
    const cache = cacheStore();
    await cache.writeCache({ policy: { ...base, maintenanceMode: true }, fetchedAt: 1 });
    const r = await checkVersion({ fetchPolicy: async () => { throw new Error('offline'); }, ...cache, buildNumber: 20 });
    expect(r.decision.kind).toBe('OK');
  });
  it('offline with no cache lets the app start', async () => {
    const cache = cacheStore();
    const r = await checkVersion({ fetchPolicy: async () => { throw new Error('offline'); }, ...cache, buildNumber: 1 });
    expect(r).toMatchObject({ source: 'none', decision: { kind: 'OK' } });
  });
});
