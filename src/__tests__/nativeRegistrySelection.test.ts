/**
 * Which device layer an installed app really gets (native/registry.ts). Jest itself always gets the simulated one, so
 * each case loads the registry as the app does: without JEST_WORKER_ID, with its own env and native modules.
 */
type Env = { apiMode: 'mock' | 'live'; bgLocation: 'expo' | 'licensed' | 'mock'; push: 'mock' | 'expo' | 'fcm-apns'; easProjectId: string | null };
const mockEnv: Env = { apiMode: 'live', bgLocation: 'expo', push: 'fcm-apns', easProjectId: null };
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
  Object.assign(mockEnv, { apiMode: 'live', bgLocation: 'expo', push: 'fcm-apns', easProjectId: null }, env);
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
  expect(load({ bgLocation: 'mock' }).native().background.provider).toBe('mock');
  const licensed = load({ bgLocation: 'licensed' }).native().background;
  expect(licensed.provider).toBe('licensed');
  await expect(licensed.start({} as never)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
});

it('push: device tokens by default; Expo tokens only with a project id, else the mock with a warning', () => {
  load().native();
  expect(mockExpoPush).toHaveBeenLastCalledWith({ expoProjectId: null, useExpoToken: false });
  load({ push: 'expo', easProjectId: 'proj' }).native();
  expect(mockExpoPush).toHaveBeenLastCalledWith({ expoProjectId: 'proj', useExpoToken: true });
  mockExpoPush.mockClear();
  load({ push: 'mock' }).native();
  expect(warn).not.toHaveBeenCalled();
  load({ push: 'expo' }).native();
  expect(mockExpoPush).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('EAS_PROJECT_ID'));
});

it('a simulator has no camera: the camera gives the test photo, the photo library stays real', async () => {
  mockIsDevice = false;
  const { camera } = load().native();
  await camera.capture({ source: 'camera' } as never);
  expect(mockCapture).not.toHaveBeenCalled();
  await expect(camera.capture({ source: 'library' } as never)).resolves.toEqual({ uri: 'file:///real.jpg' });
  mockIsDevice = true;
  await load().native().camera.capture({ source: 'camera' } as never);
  expect(mockCapture).toHaveBeenCalledTimes(2);
});
