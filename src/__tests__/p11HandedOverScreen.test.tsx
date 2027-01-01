/**
 * P11-C49 on the Sync screen: work on a visit handed to someone else — one sentence (to whom, when; the work went to
 * the office and is kept), "Seen", no Remove and no Retry; the server's list of such work as a simple list. en / hi / mr.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import i18n, { formatDay } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, engine, IDLE_TRACKER, repos, useApp } from '../core/app';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import type { OutboxOperation } from '../core/sync/types';
import SyncCentre from '../app/(app)/(tabs)/sync';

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
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));

const LANGS = ['en', 'hi', 'mr'] as const;
const setLang = (lang: string) => act(async () => void (await i18n.changeLanguage(lang)));
beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  (router.push as jest.Mock).mockClear();
  useApp.setState({ session: 'signedIn', online: true, bootstrap: demoBootstrap as Bootstrap, tracker: IDLE_TRACKER });
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }) as MasterValue));
  jest.spyOn(actions, 'fieldRecordsWithSync').mockResolvedValue([]);
});
afterEach(() => setLang('en'));
afterAll(() => i18n.changeLanguage('en'));

const AT = '2026-12-29T05:00:00.000Z';
const op = (over: Partial<OutboxOperation> = {}): OutboxOperation => ({
  operationId: 'op-h', seq: 2, entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED', notes: 'Owner wants the new price list' },
  baseVersion: 3, dependsOn: null, status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: AT, createdAt: 1, updatedAt: 1, resolution: null,
  lastErrorCode: 'CONFLICT', lastErrorMessage: 'x',
  lastErrorDetails: { reason: 'HANDED_OVER', permanent: true, toUserId: 'u9', toUserName: 'Asha Rao', handedOverAt: AT, conflictId: 'k1' },
  ...over,
}) as unknown as OutboxOperation;
const openFailed = async () => {
  render(<SyncCentre />);
  await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
};

describe('handed-over work on the Sync screen', () => {
  it.each(LANGS)('%s: the sentence with the name and the day; Seen; no Remove, no Retry', async (lang) => {
    await setLang(lang);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op()]);
    const seen = jest.spyOn(actions, 'markHandedOverSeen').mockResolvedValue();
    await openFailed();
    const text = await screen.findByTestId('op-handed-over');
    expect(text).toHaveTextContent(/Asha Rao/);
    expect(text).toHaveTextContent(i18n.t('sync.handedOver', { name: 'Asha Rao', date: formatDay(new Date(AT), lang) }));
    expect(screen.queryByTestId('discard-op')).toBeNull();
    expect(screen.queryByTestId('retry-op')).toBeNull();
    expect(screen.queryByTestId('keep-mine')).toBeNull();
    expect(rawKeysOnScreen()).toEqual([]);
    await act(async () => fireEvent.press(screen.getByTestId('op-handed-over-ok')));
    expect(seen).toHaveBeenCalledWith('op-h');
  });
  it('without a name or a day: still one plain sentence', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op({ lastErrorDetails: { reason: 'HANDED_OVER', permanent: true } } as never)]);
    await openFailed();
    expect(await screen.findByTestId('op-handed-over')).toHaveTextContent(i18n.t('sync.handedOverPlain'));
  });
  it('seen: said so, no button; it waits only for its files', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op({ lastErrorDetails: { reason: 'HANDED_OVER', permanent: true, toUserName: 'Asha Rao', handedOverAt: AT, seenAt: AT } } as never)]);
    await openFailed();
    expect(await screen.findByTestId('op-handed-over-seen')).toHaveTextContent(i18n.t('sync.handedOverSeen'));
    expect(screen.queryByTestId('op-handed-over-ok')).toBeNull();
  });
});

describe("the server's list of work after a hand-over", () => {
  const row = (over: object = {}) => ({ id: 'k1', visitId: 'v1', customerName: 'Shree Traders', plannedDate: '2026-12-29', submittedBy: { id: demoBootstrap.user.id, name: 'Me' }, heldBy: { id: 'u9', name: 'Asha Rao' }, handedOverAt: AT, cause: 'AFTER_HANDOVER' as const, receivedAt: AT, ...over });
  it.each(LANGS)('%s: my work and work on my visit, with the cause', async (lang) => {
    await setLang(lang);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    jest.spyOn(actions, 'handoverConflicts').mockResolvedValue({ cached: { data: [row(), row({ id: 'k2', submittedBy: { id: 'u5', name: 'Ravi K' }, heldBy: { id: demoBootstrap.user.id, name: 'Me' }, cause: 'STARTED' })], fetchedAt: Date.now() } });
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-handover-conflicts')).toBeTruthy();
    expect(screen.getByTestId('sync-handover-conflict-k1')).toHaveTextContent(i18n.t('sync.handoverList.mine', { name: 'Asha Rao' }), { exact: false });
    expect(screen.getByTestId('sync-handover-conflict-k1-cause')).toHaveTextContent(i18n.t('sync.handoverList.cause.AFTER_HANDOVER'));
    expect(screen.getByTestId('sync-handover-conflict-k2')).toHaveTextContent(i18n.t('sync.handoverList.theirs', { name: 'Ravi K' }), { exact: false });
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('nothing on the list, or visits off: no card', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    const list = jest.spyOn(actions, 'handoverConflicts').mockResolvedValue({ cached: { data: [], fetchedAt: Date.now() } });
    const view = render(<SyncCentre />);
    await screen.findByTestId('sync-tab-failed');
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(screen.queryByTestId('sync-handover-conflicts')).toBeNull();
    view.unmount();
    list.mockClear();
    useApp.setState({ bootstrap: { ...(demoBootstrap as Bootstrap), modules: (demoBootstrap as Bootstrap).modules.filter((m) => m !== 'visits') } as Bootstrap });
    render(<SyncCentre />);
    await screen.findByTestId('sync-tab-failed');
    expect(list).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sync-handover-conflicts')).toBeNull();
  });
});

describe('P11-M142: the server takes this phone for another person\'s', () => {
  afterEach(() => useApp.setState({ otherPersonAtServer: false }));
  it.each(LANGS)('%s: said above the lists, with what to tap; gone once something was taken', async (lang) => {
    await setLang(lang);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    useApp.setState({ otherPersonAtServer: true });
    render(<SyncCentre />);
    const notice = await screen.findByTestId('sync-other-person');
    expect(notice).toHaveTextContent(i18n.t('sync.otherPerson'), { exact: false });
    expect(notice).toHaveTextContent(i18n.t('sync.syncNow'), { exact: false });
    expect(notice.props.accessibilityLabel).toContain(i18n.t('sync.otherPerson'));
    expect(rawKeysOnScreen()).toEqual([]);
    await act(async () => useApp.setState({ otherPersonAtServer: false }));
    expect(screen.queryByTestId('sync-other-person')).toBeNull();
  });
});
