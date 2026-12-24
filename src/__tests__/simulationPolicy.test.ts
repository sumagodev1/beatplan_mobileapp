/** P10-MS22: who may send simulated evidence to a live API — a development build against this computer, nobody else. */
import { isThisComputer, simulationAllowed, type SimulationContext } from '../core/native/simulationPolicy';

const IOS_SIM = { platform: 'ios', isDevice: false };
const EMULATOR = { platform: 'android', isDevice: false };
const ctx = (over: Partial<SimulationContext> = {}): SimulationContext => ({ apiMode: 'live', apiBaseUrl: 'http://localhost:3000/api/v1', devBuild: true, ...IOS_SIM, ...over });

// The parser of the installed app (Expo replaces React Native's URL) and the one of this test run must agree.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ExpoURL = (require('expo/src/winter/url') as { URL: typeof URL }).URL;
const NodeURL = globalThis.URL;
describe.each([['Expo', ExpoURL], ['test run', NodeURL]])('URL parser: %s', (_n, Parser) => {
  beforeAll(() => void (globalThis.URL = Parser));
  afterAll(() => void (globalThis.URL = NodeURL));

  it.each([
    'http://localhost:3000/api/v1', 'http://localhost', 'https://localhost/api/v1', 'http://LOCALHOST:3000', 'http://127.0.0.1:3000/api/v1', 'http://[::1]:3000/api/v1', 'http://[::1]',
  ])('this computer: %s', (url) => expect(isThisComputer(url, IOS_SIM)).toBe(true));

  it.each([
    // look-alikes
    'http://localhost.example.com/api/v1', 'http://127.0.0.1.example.com', 'http://mylocalhost:3000', 'http://localhost-api.example.com', 'http://example.com/localhost', 'http://example.com:3000/?h=localhost',
    'http://example.com/#127.0.0.1', 'http://[::1:2]:3000', 'http://127.0.0.10',
    // a user part, or a backslash another parser reads differently
    'http://localhost@example.com/api/v1', 'http://localhost:3000@example.com', 'http://127.0.0.1@example.com', 'http://user@localhost:3000', 'http://user:pw@127.0.0.1', 'http://x@localhost@example.com', 'http://localhost\\@example.com',
    // other machines
    'https://staging-api.example.com/api/v1', 'http://192.168.1.20:3000', 'http://10.0.0.5:3000', 'http://172.16.0.2', 'http://my-mac.local:3000', 'http://0.0.0.0:3000',
    // not an http address
    '', 'localhost', 'localhost:3000', '//localhost', 'ftp://localhost', 'http://',
  ])('another host or unreadable: "%s"', (url) => expect(isThisComputer(url, EMULATOR)).toBe(false));

  it('10.0.2.2 is this computer only on an Android emulator', () => {
    const url = 'http://10.0.2.2:3000/api/v1';
    expect(isThisComputer(url, EMULATOR)).toBe(true);
    expect(isThisComputer(url, { platform: 'android', isDevice: true })).toBe(false);
    expect(isThisComputer(url, IOS_SIM)).toBe(false);
    expect(isThisComputer('http://10.0.2.2.example.com', EMULATOR)).toBe(false);
  });
});

it('a live API needs both: a development build and this computer; the mock API needs neither', () => {
  expect(simulationAllowed(ctx())).toBe(true);
  expect(simulationAllowed(ctx({ devBuild: false }))).toBe(false);
  expect(simulationAllowed(ctx({ devBuild: false, apiBaseUrl: 'http://10.0.2.2:3000', ...EMULATOR }))).toBe(false);
  expect(simulationAllowed(ctx({ apiBaseUrl: 'https://staging-api.example.com/api/v1' }))).toBe(false);
  expect(simulationAllowed(ctx({ apiMode: 'mock', devBuild: false, apiBaseUrl: 'https://staging-api.example.com' }))).toBe(true);
});
