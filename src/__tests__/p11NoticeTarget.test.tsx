/**
 * Android test of 791043d: with the app still running, a tap on "Read and accept the location notice to go on" opened
 * Attendance, where nothing mentions the consent. Each notice the phone writes itself leads to where the person can do
 * something about it. The REAL router, root, app layout, lock screen and location notice; stubs for the rest. The tap
 * carries what the phone really wrote.
 */
import { useEffect, useState } from 'react';
import { Text, TextInput } from 'react-native';
import { router } from 'expo-router';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { actions, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { linkOf } from '../core/fieldwork/notifications';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { PushData } from '../core/native/types';
import { KEYS, kv } from '../core/storage';
import { handleLocationError, noticeServiceGone, noticeSwitchedOff, saveTrackingWindow } from '../core/tracking/sink';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
const mockAuth = { next: null as null | ((r: string) => void) };
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'fingerprint' })),
  authenticateBiometric: jest.fn(() => new Promise((res) => (mockAuth.next = res))),
}));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(240_000);

const config = (accepted: boolean): TrackingConfig => ({
  mode: 'LIVE', periodicMinutes: 20, liveSeconds: 60, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: accepted, inactiveReason: accepted ? null : 'CONSENT_REQUIRED',
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h2', accepted, acceptedAt: accepted ? '2026-12-01T00:00:00Z' : null },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
});
const stub = (name: string) => function Stub() { return <Text testID={`stub-${name}`}>{name}</Text>; };
let homes = 0;
function Home() {
  useEffect(() => {
    homes += 1;
    return () => void (homes -= 1);
  }, []);
  return <Text testID="stub-home">home</Text>;
}
function Customer() {
  const [typed, setTyped] = useState('');
  return (
    <>
      <Text testID="stub-customer">customer</Text>
      <TextInput testID="typed" value={typed} onChangeText={setTyped} />
    </>
  );
}
const { Stack } = jest.requireActual('expo-router');
const real = (p: string) => jest.requireActual(p);
const routes = () => ({
  _layout: real('../app/_layout'), index: real('../app/index'), unlock: real('../app/unlock'),
  language: stub('language'), 'account-state': stub('account-state'), maintenance: stub('maintenance'), 'update-required': stub('update-required'),
  '(auth)/_layout': real('../app/(auth)/_layout'), '(auth)/org-code': stub('org-code'), '(auth)/login': stub('login'),
  '(app)/_layout': real('../app/(app)/_layout'),
  '(app)/(tabs)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
  '(app)/(tabs)/index': Home,
  '(app)/customer/[id]': Customer, '(app)/attendance/index': stub('attendance'), '(app)/permissions': stub('permissions'), '(app)/notifications': stub('inbox'),
  '(app)/location-disclosure': real('../app/(app)/location-disclosure'),
  '(app)/profile-confirm': stub('profile-confirm'), '(app)/biometric-setup': stub('biometric-setup'),
});

let mocks: MockAdapters;
const wait = (ms = 300) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const page = () => screen.queryByTestId('location-disclosure-screen');
/** The notice exactly as the phone wrote it. */
const written = () => mocks.push.local.at(-1)!.data as PushData;
const tap = (data: PushData) => act(async () => void (await actions.pushOpened(data)));
const consentNotice = async () => {
  await noticeSwitchedOff('CONSENT_REQUIRED');
  return written();
};
const agree = async () => {
  await act(async () => fireEvent.press(screen.getByTestId('disclosure-accept')));
  await wait();
};
async function open(url: string, more: Partial<ReturnType<typeof useApp.getState>> = {}) {
  useApp.setState({
    gate: { kind: 'OK' } as never, gateChecked: true, locked: false, covered: false, authNotice: null, session: 'signedIn', storageUnavailable: false,
    needsProfileConfirm: false, disclosureDeferred: true, biometricOfferPending: false, pushNav: null, pushToast: null, online: false, orgCode: 'DEMO',
    biometric: { available: true, kind: 'fingerprint', enabled: true }, bootstrap: demoBootstrap, trackingConfig: config(false), consentStale: false, ...more,
  });
  const r = await renderRouter(routes() as never, { initialUrl: url });
  jest.useRealTimers();
  await wait();
  return r;
}

beforeAll(async () => {
  await warmUpReactNative();
  await kv.setItem(KEYS.language, 'en');
}, 60_000);
afterAll(async () => {
  await stopApp();
  setNativeAdapters(null);
});
beforeEach(async () => {
  mocks = createMockAdapters();
  setNativeAdapters(mocks);
  await kv.removeItem(KEYS.pushPendingOpen);
  mockAuth.next = null;
  jest.spyOn(actions, 'start').mockResolvedValue(undefined);
  jest.spyOn(actions, 'checkGate').mockImplementation(async () => useApp.getState().gate!);
  jest.spyOn(actions, 'syncTracking').mockResolvedValue(undefined as never);
  jest.spyOn(actions, 'acceptLocationDisclosure').mockImplementation(async () => {
    useApp.setState({ trackingConfig: config(true) });
    return 'ACCEPTED';
  });
});
afterEach(() => jest.restoreAllMocks());

describe('"read and accept the location notice"', () => {
  it('from another page: the location notice; after agreeing back to that page, and not opened again', async () => {
    const r = await open('/customer/c1');
    await tap(await consentNotice());
    await wait();
    expect(page()).toBeTruthy();
    expect(screen.queryByTestId('stub-attendance')).toBeNull();
    await agree();
    expect(page()).toBeNull();
    expect(screen.getByTestId('stub-customer')).toBeTruthy();
    r.unmount();
  });

  it.each([['put off earlier', true, 'stub-customer'], ['asked by the unlock itself', false, 'stub-home']])('app lock on, the consent %s: first the unlock, then the notice, once', async (_n, deferred, afterwards) => {
    const r = await open('/customer/c1', { disclosureDeferred: deferred });
    await act(async () => useApp.setState({ locked: true }));
    await wait();
    await tap(await consentNotice());
    await wait();
    expect(page()).toBeNull(); // nothing before the unlock
    expect(screen.getByText(/locked/i)).toBeTruthy();
    await act(async () => mockAuth.next?.('success'));
    await wait(600);
    expect(screen.getByTestId('disclosure-accept')).toBeTruthy();
    await agree();
    await wait();
    expect(page()).toBeNull();
    expect(screen.getByTestId(afterwards)).toBeTruthy();
    expect(useApp.getState().pushNav).toBeNull();
    r.unmount();
  });

  it('the app was closed: the start leads there by itself, and the tap does not open it a second time', async () => {
    const data = await consentNotice();
    jest.spyOn(actions, 'start').mockImplementation(async () => void (await actions.pushOpened(data)));
    const r = await open('/', { disclosureDeferred: false });
    await wait(600);
    expect(screen.getByTestId('disclosure-accept')).toBeTruthy();
    await agree();
    await wait();
    expect(page()).toBeNull();
    expect(screen.getByTestId('stub-home')).toBeTruthy();
    r.unmount();
  });

  /** From Home to a page with half-filled text, as a person comes there. */
  const typing = async (accepted: boolean) => {
    const r = await open('/', { trackingConfig: config(accepted) });
    await act(async () => router.push('/customer/c1'));
    await wait();
    fireEvent.changeText(screen.getByTestId('typed'), 'half filled');
    return r;
  };
  const typed = () => screen.queryByTestId('typed')?.props.value;

  it('agreed in the meantime: nothing opens, the page with the typed text stays in front, and Home is there once', async () => {
    const r = await typing(true);
    for (let i = 0; i < 2; i++) {
      await tap(await consentNotice());
      await wait();
      expect([page(), typed(), homes]).toEqual([null, 'half filled', 1]);
    }
    expect(useApp.getState().pushNav).toBeNull();
    await act(async () => router.back());
    await wait();
    expect([!!screen.queryByTestId('stub-home'), homes]).toEqual([true, 1]);
    r.unmount();
  });

  it('the consent is missing: the typed text is still there after agreeing', async () => {
    const r = await typing(false);
    await tap(await consentNotice());
    await wait();
    expect(page()).toBeTruthy();
    await agree();
    expect([page(), typed(), homes]).toEqual([null, 'half filled', 1]);
    r.unmount();
  });

  it('tapped while signed out, then somebody else signs in: only their own consent counts', async () => {
    const data = await consentNotice();
    const r = await open('/', { session: 'signedOut', bootstrap: null, trackingConfig: null });
    await tap(data);
    await wait();
    await act(async () => useApp.setState({ session: 'signedIn', bootstrap: { ...demoBootstrap, user: { ...demoBootstrap.user, id: 'other' } }, trackingConfig: null }));
    await act(async () => router.replace('/(app)/(tabs)'));
    await wait(600);
    expect([page(), !!screen.queryByTestId('stub-home'), homes]).toEqual([null, true, 1]);
    r.unmount();
  });

  it('open for reading, then signed out: no question', async () => {
    const r = await open('/location-disclosure?from=review', { trackingConfig: config(true) });
    await act(async () => useApp.setState({ session: 'signedOut', bootstrap: null, trackingConfig: null }));
    await wait();
    expect(page()).toBeNull();
    r.unmount();
  });

  it('the page is open for reading while the policy changes: it asks now', async () => {
    const r = await open('/location-disclosure?from=review', { trackingConfig: config(true) });
    expect(screen.getByTestId('disclosure-close')).toBeTruthy();
    await act(async () => useApp.setState({ trackingConfig: config(false) }));
    await tap(await consentNotice());
    await wait();
    expect(screen.queryByTestId('disclosure-close')).toBeNull();
    await agree();
    expect(actions.acceptLocationDisclosure).toHaveBeenCalledTimes(1);
    r.unmount();
  });

  it('the app is in front: the line at the top leads there too', async () => {
    const r = await open('/customer/c1');
    const data = await consentNotice();
    await act(async () => void (await actions.pushReceived(data)));
    await act(async () => fireEvent.press(screen.getByTestId('push-toast')));
    await waitFor(() => expect(page()).toBeTruthy());
    expect(screen.queryByTestId('stub-inbox')).toBeNull();
    r.unmount();
  });
});

describe('the other notices lead to where something can be done', () => {
  const target = async () => {
    const d = written() as { route: string; eventCode: string; params: Record<string, string> };
    const r = await open('/customer/c1', { trackingConfig: config(true) });
    await tap(written());
    await wait();
    const at = ['attendance', 'permissions', 'inbox', 'home'].filter((n) => screen.queryByTestId(`stub-${n}`));
    r.unmount();
    expect(linkOf({ route: d.route, params: d.params }, d.eventCode, null)).not.toBeNull();
    return at;
  };
  it('the organization switched recording off (nothing to do on the phone): Attendance, where the day goes on', async () => {
    await noticeSwitchedOff('MODE_DISABLED');
    expect(await target()).toEqual(['attendance']);
  });
  it('location not allowed any more: the permissions', async () => {
    (mocks.permissions as unknown as { set(c: string, s: unknown): void }).set('location', { state: 'denied', canAskAgain: false });
    expect(await handleLocationError()).toBe(true);
    expect(await target()).toEqual(['permissions']);
  });
  it('recording stopped with the phone or an update: Attendance (opening the app starts it again)', async () => {
    await saveTrackingWindow({ active: true, until: null, userId: demoBootstrap.user.id });
    (mocks.background as unknown as { serviceRunning: () => Promise<boolean> }).serviceRunning = async () => false;
    expect(await noticeServiceGone()).toBe(true);
    expect(await target()).toEqual(['attendance']);
  });
});
