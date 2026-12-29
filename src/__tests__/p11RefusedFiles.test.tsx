/**
 * P11-C49 / coordinator 2026-12-29: refused work exists only on this phone. The Sync screen says why a photo waits
 * (a change the server refused, with the way to it) and the Remove question says plainly what is deleted for good
 * (notes, photos), that the office has not received it, and to tell the manager first. en / hi / mr.
 */
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, engine, IDLE_TRACKER, repos, useApp } from '../core/app';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import type { LocalFileRef } from '../core/fieldwork/files';
import type { OutboxOperation } from '../core/sync/types';
import { latestLoadWarnings } from '../core/plans';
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
const refused = {
  operationId: 'op-c', seq: 2, entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED', notes: 'Owner wants the new price list', photoFileIds: ['f1'] },
  baseVersion: 3, dependsOn: null, status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: AT, createdAt: 1, updatedAt: 1, resolution: null,
  lastErrorCode: 'INVALID_TRANSITION', lastErrorMessage: 'x', lastErrorDetails: null,
} as unknown as OutboxOperation;
const photo = { id: 'f1', purpose: 'VISIT_PHOTO', ownerEntityId: 'v1', parentType: null, parentId: null, localUri: 'evidence/f1.jpg', mime: 'image/jpeg', sizeBytes: 2048, sha256: 'a'.repeat(64), status: 'PENDING_UPLOAD', attempts: 0, nextAttemptAt: 0, lastError: null, createdAt: 1, updatedAt: 1 } as unknown as LocalFileRef;

describe('the Remove question of a change that cannot be corrected (visit closed by the manager)', () => {
  it.each(LANGS)('%s: notes and photos deleted for good, the office has not received them, tell the manager first', async (lang) => {
    await setLang(lang);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([refused]);
    jest.spyOn(actions, 'unsendableLoss').mockResolvedValue({ files: 1, notes: true });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    await act(async () => fireEvent.press(await screen.findByTestId('discard-op')));
    expect(alert).toHaveBeenCalled();
    const body = String(alert.mock.calls.at(-1)![1]);
    expect(body).toContain(i18n.t('sync.discardLossBoth', { count: 1 }));
    expect(body).not.toMatch(/\{\{|sync\.|_obl/);
    expect(i18n.t('sync.discardLossBoth', { count: 1 })).not.toBe('sync.discardLossBoth');
  });
  it('only a photo, only notes, nothing: the matching sentence or none', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([refused]);
    for (const [l, key] of [[{ files: 2, notes: false }, 'sync.discardLossFiles'], [{ files: 0, notes: true }, 'sync.discardLossNotes'], [{ files: 0, notes: false }, null]] as const) {
      jest.spyOn(actions, 'unsendableLoss').mockResolvedValue(l);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      const view = render(<SyncCentre />);
      await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
      await act(async () => fireEvent.press(await screen.findByTestId('discard-op')));
      const body = String(alert.mock.calls.at(-1)![1]);
      if (key) expect(body).toContain(i18n.t(key, { count: l.files }));
      else expect(body).not.toContain(i18n.t('sync.discardLossNotes').split('.')[1]!.trim());
      view.unmount();
    }
  });
});

describe('a photo held by a refused change: said why, with the way to it', () => {
  it.each(LANGS)('%s: the count, the reason on the file, a button to the visit', async (lang) => {
    await setLang(lang);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([refused]);
    useApp.setState({ fileCounts: { pending: 1, failed: 0, missing: 0, held: 0 }, counts: { ...useApp.getState().counts, failed: 1 } });
    jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([photo]);
    jest.spyOn(actions, 'filesBehindRefusal').mockResolvedValue(new Map([['f1', { entity: 'visit', entityId: 'v1', kind: 'REFUSED' as const, name: 'Shree Traders' }]]));
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-files-behind-refused')).toHaveTextContent(i18n.t('files.behindRefused', { count: 1 }));
    expect(await screen.findByTestId('sync-file-f1-refused')).toHaveTextContent(i18n.t('files.waitsRefused'));
    expect(screen.getByTestId('sync-files-refused-visit-v1')).toHaveTextContent(i18n.t('files.openHeldVisitOf', { name: 'Shree Traders' }));
    fireEvent.press(await screen.findByTestId('sync-files-refused-visit-v1'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/visit/[id]', params: { id: 'v1' } });
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('a waiting photo with nothing refused: no such sentence', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    useApp.setState({ fileCounts: { pending: 1, failed: 0, missing: 0, held: 0 } });
    jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([photo]);
    jest.spyOn(actions, 'filesBehindRefusal').mockResolvedValue(new Map());
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-files-pending')).toBeTruthy();
    expect(screen.queryByTestId('sync-files-behind-refused')).toBeNull();
    expect(screen.queryByTestId('sync-file-f1-refused')).toBeNull();
  });
});

// Review of 86b1d3c (reviewer's Q5–Q7)
const withPayload = (payload: object, over: object = {}) => ({ ...refused, payload, ...over }) as unknown as OutboxOperation;
it.each([
  ['follow-up note', withPayload({ status: 'COMPLETED', followUp: { kind: 'VISIT', date: '2027-01-04', note: 'Bring the new price list' } })],
  ['description', withPayload({ title: 'Leak', description: 'Water in the store room' }, { entity: 'issue', op: 'CREATE', action: null })],
  ['reason', withPayload({ reason: 'Hospital' }, { entity: 'leave_request', op: 'CREATE', action: null })],
])('Q5 %s counts as typed text', async (_n, op) => {
  jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
  jest.spyOn(engine, 'dependentsOf').mockResolvedValue([]);
  expect((await actions.unsendableLoss(op.operationId)).notes).toBe(true);
});
it('Q6 the loss cannot be read: the question says so (or is not asked)', async () => {
  jest.spyOn(engine, 'listOperations').mockResolvedValue([refused]);
  jest.spyOn(actions, 'unsendableLoss').mockRejectedValue(new Error('locked'));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  render(<SyncCentre />);
  await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
  await act(async () => fireEvent.press(await screen.findByTestId('discard-op')));
  const body = alert.mock.calls.length ? String(alert.mock.calls.at(-1)![1]) : 'not asked';
  expect(body).toContain(i18n.t('sync.discardLossUnknown'));
});
it('Q7 the plan was edited after it was sent back: the old numbers go', () => {
  const e = (version: number, action: string, warnings: unknown[] = []) => ({ version, action, warnings });
  const cap = { code: 'CAPACITY_EXCEEDED', date: '2027-01-04', planned: 14, max: 12, customers: [] };
  expect(latestLoadWarnings([e(5, 'ITEMS_REMOVED'), e(4, 'REJECT'), e(3, 'SUBMIT', [cap])])).toEqual([]);
});

it('a photo behind a change in conflict: its own words, not "refused"', async () => {
  jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
  useApp.setState({ fileCounts: { pending: 1, failed: 0, missing: 0, held: 0 } });
  jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([photo]);
  jest.spyOn(actions, 'filesBehindRefusal').mockResolvedValue(new Map([['f1', { entity: 'visit', entityId: 'v1', kind: 'CONFLICT' as const, name: null }]]));
  render(<SyncCentre />);
  expect(await screen.findByTestId('sync-files-behind-waiting')).toHaveTextContent(i18n.t('files.behindWaiting', { count: 1 }));
  expect(screen.getByTestId('sync-file-f1-waits-change')).toBeTruthy();
  expect(screen.queryByTestId('sync-file-f1-refused')).toBeNull();
  expect(screen.queryByTestId('sync-files-behind-refused')).toBeNull();
});

// Review of dc7fe09 (reviewer's R6)
it('R6 form answers stay as a draft: they are not called deleted', async () => {
  const op = withPayload({ status: 'COMPLETED', form: { formKey: 'f', values: { remark: 'Competitor offers less' } } });
  jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
  jest.spyOn(engine, 'dependentsOf').mockResolvedValue([]);
  expect((await actions.unsendableLoss(op.operationId)).notes).toBe(false);
});
