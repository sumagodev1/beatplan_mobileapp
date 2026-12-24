/**
 * Which device layer an installed app really gets (native/registry.ts). Jest itself always gets the simulated one, so
 * each case loads the registry as the app does: without JEST_WORKER_ID, with its own env and native modules.
 */
type Env = { apiMode: 'mock' | 'live'; bgLocation: 'expo' | 'licensed' | 'mock'; push: 'mock' | 'expo' | 'fcm-apns'; easProjectId: string | null; apiBaseUrl: string };
const STAGING = 'https://staging-api.example.com/api/v1';
const LOCAL = 'http://localhost:3000/api/v1';
const mockEnv: Env = { apiBaseUrl: STAGING, apiMode: 'live', bgLocation: 'expo', push: 'fcm-apns', easProjectId: null };
let mockMissing: string[] = [];
let mockIsDevice = true;
const mockCapture = jest.fn(async () => ({ uri: 'file:///real.jpg' }));
const mockExpoPush = jest.fn((o: unknown) => ({ real: 'push', o }));

jest.mock('../config/env', () => ({ env: mockEnv }));
jest.mock('expo', () => ({ requireOptionalNativeModule: (n: string) => (mockMissing.includes(n) ? null : {}) }));
jest.mock('../core/native/expo', () => ({
  expoDevice: { facts: () => ({ isDevice: mockIsDevice }) }, expoPermissions: { status: jest.fn(async () => ({ state: 'granted', canAskAgain: true })), request: jest.fn(async () => ({ state: 'granted', canAskAgain: true })) },
  expoLocation: { real: 'location' }, expoCamera: { capture: mockCapture }, expoImages: {}, expoDocuments: {}, expoSignature: {}, createExpoPush: mockExpoPush,
}));
jest.mock('../core/native/expo/backgroundLocation', () => ({ expoBackgroundLocation: { provider: 'expo' } }));
jest.mock('../core/native/expo/files', () => ({ expoFiles: { real: 'files' } }));

type Registry = typeof import('../core/native/registry');
function load(env: Partial<Env> = {}): Registry {
  Object.assign(mockEnv, { apiBaseUrl: STAGING, apiMode: 'live', bgLocation: 'expo', push: 'fcm-apns', easProjectId: null }, env);
  const worker = process.env.JEST_WORKER_ID;
  let r!: Registry;
  delete process.env.JEST_WORKER_ID;
  try {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      r = require('../core/native/registry') as Registry;
    });
  } finally {
    process.env.JEST_WORKER_ID = worker;
  }
  return r;
}
let warn: jest.SpyInstance;
beforeEach(() => {
  mockMissing = [];
  mockIsDevice = true;
  mockCapture.mockClear();
  mockExpoPush.mockClear();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

it('a phone with a live API: the real device layer, picked once', () => {
  const r = load();
  const n = r.native();
  expect(n).toMatchObject({ kind: 'real', location: { real: 'location' }, background: { provider: 'expo' }, files: { real: 'files' }, push: { real: 'push' } });
  expect(r.selectionReason).toBe('real');
  expect(r.native()).toBe(n);
});

it('live API: the "Simulated device" switch does nothing; no made-up positions reach a real server', () => {
  const r = load();
  r.setSimulatedDevice(true);
  expect(r.native().kind).toBe('real');
});

it('mock API: the switch turns the simulated device on and off again; its captures stay real files', () => {
  const r = load({ apiMode: 'mock' });
  expect(r.native().kind).toBe('real');
  r.setSimulatedDevice(true);
  expect(r.native()).toMatchObject({ kind: 'mock', files: { real: 'files' } });
  expect(r.selectionReason).toBe('simulated');
  r.setSimulatedDevice(false);
  expect(r.native().kind).toBe('real');
});

it('a build without a native module: refused against a live API, simulated with a warning against the mock API', () => {
  mockMissing = ['ExpoCamera'];
  expect(() => load().native()).toThrow(/ExpoCamera.*refused/);
  const r = load({ apiMode: 'mock' });
  expect(r.native().kind).toBe('mock');
  expect(r.selectionReason).toBe('missing-modules');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('ExpoCamera'));
});

it('background location follows its setting; the licensed SDK refuses until it is configured', async () => {
  const sim = load({ apiMode: 'mock', bgLocation: 'mock' }).native().background;
  expect(sim.provider).toBe('mock');
  expect(sim.unavailable).toBeUndefined();
  const licensed = load({ bgLocation: 'licensed' }).native().background;
  expect(licensed.provider).toBe('licensed');
  await expect(licensed.start({} as never)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
});

it('P10-MS22: simulated positions against a live API are refused, said in the log, and nothing else takes over', async () => {
  const n = load({ bgLocation: 'mock' }).native();
  expect(n.kind).toBe('real');
  expect(n.background).toMatchObject({ unavailable: 'SIMULATION_REFUSED' });
  const got = jest.fn();
  n.background.onSamples(got);
  await expect(n.background.start({ intervalSec: 5 } as never)).rejects.toThrow(/unavailable/);
  await expect(n.background.status()).resolves.toMatchObject({ running: false, lastError: 'SIMULATION_REFUSED' });
  expect(got).not.toHaveBeenCalled();
  // no OS prompt for something that cannot run; the other capabilities are untouched
  await expect(n.permissions.request('backgroundLocation')).resolves.toMatchObject({ state: 'unavailable', simulationRefused: true });
  await expect(n.permissions.status('location')).resolves.toMatchObject({ state: 'granted' });
  expect(n.location).toEqual({ real: 'location' }); // foreground positions are always the phone's own
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/EXPO_PUBLIC_BG_LOCATION=mock is refused/));
});

it('push: device tokens by default; Expo tokens only with a project id, else the mock with a warning', async () => {
  load().native();
  expect(mockExpoPush).toHaveBeenLastCalledWith({ expoProjectId: null, useExpoToken: false });
  load({ push: 'expo', easProjectId: 'proj' }).native();
  expect(mockExpoPush).toHaveBeenLastCalledWith({ expoProjectId: 'proj', useExpoToken: true });
  mockExpoPush.mockClear();
  // allowed against a live API: no evidence, and the token says openly that it is a mock
  await expect(load({ push: 'mock' }).native().push.getToken()).resolves.toMatchObject({ provider: 'MOCK' });
  expect(warn).not.toHaveBeenCalled();
  load({ push: 'expo' }).native();
  expect(mockExpoPush).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('EAS_PROJECT_ID'));
});

it('a simulator with the mock API: the camera gives the test photo, the photo library stays real', async () => {
  mockIsDevice = false;
  const { camera } = load({ apiMode: 'mock' }).native();
  await expect(camera.capture({ source: 'camera' })).resolves.toMatchObject({ mime: 'image/jpeg' });
  expect(mockCapture).not.toHaveBeenCalled();
  await expect(camera.capture({ source: 'library' })).resolves.toEqual({ uri: 'file:///real.jpg' });
});

it('P10-MS22: a simulator with a live API: no test photo as evidence; the library works, a phone has its camera', async () => {
  mockIsDevice = false;
  const n = load().native();
  await expect(n.camera.capture({ source: 'camera' })).rejects.toMatchObject({ capability: 'camera', state: 'unavailable' });
  expect(mockCapture).not.toHaveBeenCalled();
  await expect(n.permissions.status('camera')).resolves.toMatchObject({ state: 'unavailable', simulationRefused: true });
  await expect(n.camera.capture({ source: 'library' })).resolves.toEqual({ uri: 'file:///real.jpg' });
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/test photo is refused/));
  mockIsDevice = true;
  const phone = load().native();
  await phone.camera.capture({ source: 'camera' });
  expect(mockCapture).toHaveBeenCalledTimes(2);
  await expect(phone.permissions.status('camera')).resolves.toMatchObject({ state: 'granted' });
});

describe('P10-MS22: our own development server on this computer', () => {
  const setDev = (v: boolean) => ((globalThis as { __DEV__?: boolean }).__DEV__ = v);
  afterEach(() => setDev(true));

  it('development build + this computer: simulated camera and positions work, marked as simulated', async () => {
    mockIsDevice = false;
    const n = load({ apiBaseUrl: LOCAL, bgLocation: 'mock' }).native();
    await expect(n.camera.capture({ source: 'camera' })).resolves.toMatchObject({ mime: 'image/jpeg', name: 'simulated-photo.jpg' });
    await expect(n.camera.capture({ source: 'library' })).resolves.toEqual({ uri: 'file:///real.jpg' });
    await expect(n.permissions.status('camera')).resolves.toMatchObject({ state: 'granted' });
    const bg = n.background as import('../core/native/mocks').MockBackgroundLocation;
    expect(n.background.unavailable).toBeUndefined();
    await bg.start({ intervalSec: 3600 } as never);
    const [sample] = await bg.emitSamples(1);
    await bg.stop(); // before the checks: a failed one must not leave the timer running
    expect(sample).toMatchObject({ isMock: true, provider: 'mock' });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a release build with localhost', LOCAL, false],
    ['staging', STAGING, true],
    ['a LAN address', 'http://192.168.1.20:3000/api/v1', true],
    ['a look-alike host', 'http://localhost.example.com/api/v1', true],
  ])('%s: both stay refused', async (_n, apiBaseUrl, dev) => {
    mockIsDevice = false;
    setDev(dev);
    const n = load({ apiBaseUrl, bgLocation: 'mock' }).native();
    await expect(n.camera.capture({ source: 'camera' })).rejects.toMatchObject({ capability: 'camera', state: 'unavailable' });
    expect(n.background.unavailable).toBe('SIMULATION_REFUSED');
  });
});
