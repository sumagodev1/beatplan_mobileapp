/**
 * PHASE10 (audit P10-S4): customer page — photos for everyone who sees the customer (short-lived links, own waiting
 * photos) and the activity list for people with `customer.record.view`.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { View } from 'react-native';
import i18n, { formatDate, formatDateTime } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen, smallTouchTargets, unlabelledButtons } from '../testing/screenMatrix';
import { actions, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { nativeFs } from '../core/fieldwork/localFiles';
import { ApiError } from '../core/api/types';
import type { Bootstrap } from '../core/api/contracts';
import { CustomerActivity, CustomerPhotos } from '../ui/customerExtras';
import { customerPhotosSchema } from '../core/mine/reads';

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

const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const boot = (permissions: string[]): Bootstrap => ({ ...demoBootstrap, permissions }) as unknown as Bootstrap;
const photo = (id: string, over: Record<string, unknown> = {}) => ({
  fileId: id, purpose: 'CUSTOMER_PHOTO', contentType: 'image/jpeg', createdAt: '2026-12-20T05:00:00Z', downloadUrl: `https://files.test/${id}`, expiresAt: new Date(Date.now() + 300_000).toISOString(), ...over,
});
const item = (over: Record<string, unknown>) => ({ kind: 'NOTE', at: '2026-12-20T05:00:00Z', title: 'Call before 11', statusCode: null, actorName: 'Sneha', refId: 'n1', ...over });
const page = (items: unknown[], nextCursor: string | null = null) => ({ cached: { data: { items, nextCursor }, fetchedAt: 1 } }) as never;
const tr = (k: string, p?: Record<string, unknown>) => String(i18n.t(k, p));
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeAll(async () => {
  await warmUpReactNative();
  await i18n.changeLanguage('en');
});
beforeEach(() => {
  jest.restoreAllMocks();
  router.push.mockClear();
  useApp.setState({ bootstrap: boot(['customer.assigned.view', 'customer.record.view']), online: true, session: 'signedIn' });
  jest.spyOn(actions, 'waitingCustomerPhotos').mockResolvedValue([]);
  jest.spyOn(repos.visits, 'existing').mockResolvedValue(new Set());
  jest.spyOn(repos.masters, 'list').mockResolvedValue([]);
});

describe('customer photos', () => {
  const ui = () => render(<CustomerPhotos customerId="c-1" name="Shree Kirana" />);

  it('§4.2d: a photo the server cannot clean of its position is closed, the others open as usual', async () => {
    const list = customerPhotosSchema.parse({ items: [photo('p1'), { ...photo('p2'), downloadUrl: null, expiresAt: null, reason: 'POSITION_NOT_REMOVABLE' }, { ...photo('p3'), downloadUrl: null, expiresAt: null }, photo('p4')] }).items;
    expect(list.map((p) => p.fileId)).toEqual(['p1', 'p2', 'p4']); // without a link and without that reason: skipped, as before
    jest.spyOn(actions, 'customerPhotos').mockResolvedValue(list);
    ui();
    const closed = await screen.findByTestId('customer-photo-closed-1');
    expect(closed.props.accessibilityLabel).toContain(tr('errors.field.POSITION_NOT_REMOVABLE'));
    expect(closed.props.accessibilityLabel).toContain('Photo 2 of Shree Kirana');
    expect(screen.getByTestId('customer-photos-closed')).toHaveTextContent(tr('errors.field.POSITION_NOT_REMOVABLE'));
    fireEvent.press(screen.getByTestId('customer-photo-2'));
    expect(await screen.findByTestId('customer-photo-large')).toHaveProp('source', { uri: 'https://files.test/p4' });
    expect(unlabelledButtons()).toEqual([]);
  });
  it('shows the server photos and opens one larger', async () => {
    jest.spyOn(actions, 'customerPhotos').mockResolvedValue([photo('p1'), photo('p2')]);
    ui();
    fireEvent.press(await screen.findByTestId('customer-photo-1'));
    expect(await screen.findByTestId('customer-photo-large')).toHaveProp('source', { uri: 'https://files.test/p2' });
    expect(unlabelledButtons()).toEqual([]);
  });

  it('own photos still on the phone are shown as waiting, once', async () => {
    jest.spyOn(actions, 'customerPhotos').mockResolvedValue([photo('p1')]);
    jest.spyOn(actions, 'waitingCustomerPhotos').mockResolvedValue([{ id: 'p1', uri: 'file:///p1.jpg', failed: false }, { id: 'w1', uri: 'file:///w1.jpg', failed: true }]);
    ui();
    expect(await screen.findByTestId('customer-photo-waiting-w1')).toHaveTextContent(tr('files.state.FAILED'), { exact: false });
    await waitFor(() => expect(screen.queryByTestId('customer-photo-waiting-p1')).toBeNull());
  });

  it('a link that ran out brings a new list; a broken picture does not loop', async () => {
    const load = jest.spyOn(actions, 'customerPhotos')
      .mockResolvedValueOnce([photo('p1')])
      .mockResolvedValue([photo('p1', { downloadUrl: 'https://files.test/new' })]);
    ui();
    await screen.findByTestId('customer-photo-image-0');
    const later = Date.now() + 400_000;
    jest.spyOn(Date, 'now').mockImplementation(() => later);
    fireEvent(screen.getByTestId('customer-photo-image-0'), 'error');
    await waitFor(() => expect(screen.getByTestId('customer-photo-image-0')).toHaveProp('source', { uri: 'https://files.test/new' }));
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent(screen.getByTestId('customer-photo-image-0'), 'error');
    expect(await screen.findByTestId('customer-photo-image-0-broken')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('review 2 no. 9: a phone clock that runs ahead does not ask for new links without end', async () => {
    // Every fresh link looks expired on this phone, and the picture cannot load.
    let n = 0;
    const load = jest.spyOn(actions, 'customerPhotos').mockImplementation(async () => [photo('p1', { downloadUrl: `https://files.test/${++n}`, expiresAt: '2020-01-01T00:00:00Z' })]);
    ui();
    for (let i = 0; i < 5; i++) {
      const img = await screen.findByTestId(/^customer-photo-image-0/);
      if (img.props.source) fireEvent(img, 'error');
      await settle();
    }
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('customer-photo-image-0-broken')).toBeTruthy();
  });
  it('review 2 no. 9: whether a link ran out is judged by the server clock', async () => {
    const load = jest.spyOn(actions, 'customerPhotos').mockResolvedValue([photo('p1')]);
    ui();
    await screen.findByTestId('customer-photo-image-0');
    const real = Date.now();
    const hour = 3_600_000;
    act(() => useApp.setState({ clockOffsetMs: hour }));
    jest.spyOn(Date, 'now').mockImplementation(() => real + hour); // the phone is an hour ahead
    fireEvent.press(screen.getByTestId('customer-photo-0'));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    act(() => useApp.setState({ clockOffsetMs: 0 })); // no: an hour has really passed
    fireEvent.press(screen.getByTestId('customer-photo-0'));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    act(() => useApp.setState({ clockOffsetMs: null }));
  });

  it('review 2 no. 15: downloaded pictures are removed from the image cache when the page opens and closes', async () => {
    jest.spyOn(actions, 'customerPhotos').mockResolvedValue([photo('p1')]);
    const gone = jest.spyOn(nativeFs, 'emptyDirectory').mockImplementation(() => undefined);
    const view = ui();
    await screen.findByTestId('customer-photo-0');
    expect(gone.mock.calls).toEqual([['cache', 'image_cache']]);
    view.unmount();
    expect(gone.mock.calls).toEqual([['cache', 'image_cache'], ['cache', 'image_cache']]);
  });

  it('empty, error with retry, and offline', async () => {
    const load = jest.spyOn(actions, 'customerPhotos').mockRejectedValueOnce(new ApiError('INTERNAL_ERROR', 'x', true)).mockResolvedValue([]);
    ui();
    fireEvent.press(await screen.findByTestId('customer-photos-retry'));
    expect(await screen.findByTestId('customer-photos-empty')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    act(() => useApp.setState({ online: false }));
    expect(await screen.findByTestId('customer-photos-offline')).toBeTruthy();
    await settle();
  });
});

describe('customer activity', () => {
  const ui = () => render(<CustomerActivity customerId="c-1" />);

  it('shows labels instead of codes and opens a visit that is on the phone', async () => {
    jest.spyOn(actions, 'customerTimeline').mockResolvedValue(page([
      item({ kind: 'VISIT', title: 'SOME_NEW_CODE', statusCode: 'COMPLETED', refId: 'v1' }),
      item({ kind: 'VERIFICATION', title: 'VERIFIED', refId: 'x1' }),
      item({}),
    ]));
    jest.spyOn(repos.visits, 'existing').mockResolvedValue(new Set(['v1']));
    ui();
    const visit = await screen.findByTestId('customer-activity-0');
    expect(visit).not.toHaveTextContent(/SOME_NEW_CODE|COMPLETED/);
    expect(screen.getByTestId('customer-activity-1')).toHaveTextContent(tr('fieldScreens.customer.check.VERIFIED'), { exact: false });
    expect(screen.getByTestId('customer-activity-2')).toHaveTextContent('Call before 11', { exact: false });
    await settle();
    fireEvent.press(screen.getByTestId('customer-activity-0'));
    expect(router.push).toHaveBeenCalledWith('/(app)/visit/v1');
  });

  it('a visit in a state of an older workflow shows its name, one nobody knows is left out', async () => {
    const was = useApp.getState().bootstrap!;
    const older = { states: [{ code: 'WAS_PLANNED', labels: { en: 'Planned before' }, category: 'OPEN' }], transitions: [] };
    useApp.setState({ bootstrap: { ...was, workflowVersions: { visit: 5 }, olderWorkflows: { visit: [{ version: 4, definition: older }] } } as never });
    jest.spyOn(actions, 'customerTimeline').mockResolvedValue(page([
      item({ kind: 'VISIT', title: '', statusCode: 'WAS_PLANNED', refId: 'v1' }),
      item({ kind: 'VISIT', title: '', statusCode: 'NOBODY_KNOWS', refId: 'v2' }),
    ]));
    ui();
    expect(await screen.findByTestId('customer-activity-0')).toHaveTextContent('Planned before', { exact: false });
    expect(screen.getByTestId('customer-activity-1')).not.toHaveTextContent(/NOBODY_KNOWS/);
    act(() => useApp.setState({ bootstrap: was }));
  });

  it('simulator part 2 (backend f7bdeee): a planned visit shows its day, never a time made up from midnight', async () => {
    jest.spyOn(actions, 'customerTimeline').mockResolvedValue(page([
      item({ kind: 'VISIT', at: '2027-01-17T18:30:00.000Z', dateOnly: true, date: '2027-01-18', title: '', statusCode: 'PLANNED', refId: 'v1' }),
      item({ kind: 'VISIT', at: '2027-01-15T06:15:00.000Z', title: '', statusCode: 'COMPLETED', refId: 'v2' }),
    ]));
    ui();
    const planned = await screen.findByTestId('customer-activity-0');
    expect(planned).toHaveTextContent(formatDate('2027-01-18', 'en'), { exact: false });
    expect(planned).not.toHaveTextContent(/\d{1,2}:\d{2}/);
    expect(screen.getByTestId('customer-activity-1')).toHaveTextContent(formatDateTime('2027-01-15T06:15:00.000Z', 'en'), { exact: false });
  });

  it('loads earlier items after the first page', async () => {
    jest.spyOn(actions, 'customerTimeline').mockResolvedValue(page([item({})], 'n1'));
    const more = jest.spyOn(actions, 'moreCustomerTimeline').mockResolvedValue({ items: [item({ refId: 'n2', title: 'Older note' })], nextCursor: null } as never);
    ui();
    fireEvent.press(await screen.findByTestId('customer-activity-more'));
    expect(await screen.findByText('Older note')).toBeTruthy();
    expect(more).toHaveBeenCalledWith('c-1', 'n1');
    expect(screen.queryByTestId('customer-activity-more')).toBeNull();
  });

  it('without the permission nothing is shown or asked for', async () => {
    useApp.setState({ bootstrap: boot(['customer.assigned.view']) });
    const read = jest.spyOn(actions, 'customerTimeline').mockResolvedValue({ cached: null, error: new ApiError('FORBIDDEN', '', false) } as never);
    ui();
    await settle();
    expect(screen.queryByTestId('customer-activity')).toBeNull();
    expect(read.mock.results.length).toBeLessThanOrEqual(1);
  });

  it('empty, error, out of scope and offline', async () => {
    const read = jest.spyOn(actions, 'customerTimeline');
    const cases: [unknown, string, boolean][] = [
      [page([]), 'customer-activity-empty', true],
      [{ cached: null, error: new ApiError('INTERNAL_ERROR', '', true) }, 'customer-activity-retry', true],
      [{ cached: null, error: new ApiError('NOT_FOUND', '', false) }, 'customer-activity-hidden', true],
      [{ cached: null, error: new ApiError('NETWORK_ERROR', '', true) }, 'customer-activity-offline', false],
    ];
    for (const [res, id, online] of cases) {
      useApp.setState({ online });
      read.mockResolvedValue(res as never);
      const v = ui();
      expect(await screen.findByTestId(id)).toBeTruthy();
      v.unmount();
    }
  });

  it.each(MATRIX)('%s / %s: no raw keys, labelled, large enough targets', async (lng, scheme) => {
    mockScheme = scheme;
    await i18n.changeLanguage(lng);
    jest.spyOn(actions, 'customerPhotos').mockResolvedValue([photo('p1')]);
    jest.spyOn(actions, 'customerTimeline').mockResolvedValue(page([item({ kind: 'VISIT' }), item({ kind: 'SOMETHING_NEW' })], 'n'));
    render(<View><CustomerPhotos customerId="c-1" name="Shree" /><CustomerActivity customerId="c-1" /></View>);
    await screen.findByTestId('customer-activity-1');
    expect(rawKeysOnScreen()).toEqual([]);
    expect(unlabelledButtons()).toEqual([]);
    expect(smallTouchTargets()).toEqual([]);
    await act(async () => void (await i18n.changeLanguage('en')));
    mockScheme = 'light';
  });
});
