/**
 * P11-M71 screens: the hand-over card's lines for drafts of visits that left the phone (which visit, who has it now
 * when known, started but not sent; Open read only, Discard asked first) and the read-only screen. en / hi / mr, dark.
 * Review of 0b6ee8c: "missed" drafts, no name = no longer on your list, outcome / follow-up / photos before Discard,
 * answers to fields the form no longer has.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, engine, IDLE_TRACKER, repos, useApp } from '../core/app';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import { MOCK_VISIT_ORDER_FORM } from '../core/api/mockEntities';
import type { Bootstrap } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import type { LeftDraft } from '../core/fieldwork/leftDrafts';
import SyncCentre from '../app/(app)/(tabs)/sync';
import LeftDraftRoute from '../app/(app)/left-draft';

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

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const LANGS = ['en', 'hi', 'mr'] as const;
const setLang = (lang: string) => act(async () => void (await i18n.changeLanguage(lang)));
beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  (router.push as jest.Mock).mockClear();
  mockScheme = 'light';
  useApp.setState({ session: 'signedIn', online: true, bootstrap: demoBootstrap as Bootstrap, tracker: IDLE_TRACKER });
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }) as MasterValue));
  jest.spyOn(actions, 'fieldRecordsWithSync').mockResolvedValue([]);
  jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
  jest.spyOn(actions, 'handoverConflicts').mockResolvedValue({ cached: { data: [], fetchedAt: Date.now() } });
});
afterEach(() => setLang('en'));
afterAll(() => i18n.changeLanguage('en'));

const draft = (over: Partial<LeftDraft> = {}): LeftDraft => ({
  visitId: 'v1', customerName: 'Shree Traders', plannedDate: '2026-12-29', leftAt: 1, toUserName: 'Asha Rao',
  draftKey: 'visit:form:v1:visit_order', kind: 'form', formKey: 'visit_order', savedAt: Date.parse('2026-12-29T06:00:00Z'), ...over,
});
const lineId = (d: LeftDraft) => `sync-left-draft-${d.draftKey.replace(/[^A-Za-z0-9_-]/g, '_')}`;

describe('the hand-over card: drafts of visits that left the phone', () => {
  it.each(LANGS)('%s: which visit, who has it now, started but not sent; Open; Discard asks first', async (lang) => {
    await setLang(lang);
    const d = draft();
    jest.spyOn(actions, 'leftVisitDrafts').mockResolvedValue([d]);
    const discard = jest.spyOn(actions, 'discardLeftVisitDraft').mockResolvedValue(true);
    const alert = jest.spyOn(Alert, 'alert');
    render(<SyncCentre />);
    const line = await screen.findByTestId(lineId(d));
    expect(line).toHaveTextContent(/Shree Traders/);
    expect(line).toHaveTextContent(new RegExp(i18n.t('sync.handoverList.mine', { name: 'Asha Rao' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(screen.getByTestId(`${lineId(d)}-text`)).toHaveTextContent(i18n.t('sync.leftDraft.form'));
    expect(rawKeysOnScreen()).toEqual([]);
    await act(async () => fireEvent.press(screen.getByTestId(`${lineId(d)}-open`)));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/left-draft', params: { key: d.draftKey } });
    await act(async () => fireEvent.press(screen.getByTestId(`${lineId(d)}-discard`)));
    expect(alert).toHaveBeenCalledWith(i18n.t('sync.leftDraft.discardTitle'), i18n.t('sync.leftDraft.discardBody'), expect.any(Array));
    expect(discard).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2] as { style?: string; onPress?: () => void }[];
    await act(async () => buttons.find((b) => b.style === 'destructive')!.onPress!());
    expect(discard).toHaveBeenCalledWith(d.draftKey);
  });
  it('without a name: "no longer on your list", never "went to someone else"; a completion draft says so', async () => {
    const d = draft({ toUserName: null, kind: 'complete', formKey: null, draftKey: 'visit:complete:v1' });
    jest.spyOn(actions, 'leftVisitDrafts').mockResolvedValue([d]);
    render(<SyncCentre />);
    expect(await screen.findByTestId(`${lineId(d)}-owner`)).toHaveTextContent(i18n.t('sync.leftDraft.noLonger'));
    expect(screen.getByTestId(lineId(d))).not.toHaveTextContent(i18n.t('sync.handoverList.mineNoName'), { exact: false });
    expect(screen.getByTestId(`${lineId(d)}-text`)).toHaveTextContent(i18n.t('sync.leftDraft.complete'));
  });
  it.each(LANGS)('%s: a "missed" draft has its own sentence', async (lang) => {
    await setLang(lang);
    const d = draft({ kind: 'missed', formKey: null, draftKey: 'visit:missed:v1' });
    jest.spyOn(actions, 'leftVisitDrafts').mockResolvedValue([d]);
    render(<SyncCentre />);
    expect(await screen.findByTestId(`${lineId(d)}-text`)).toHaveTextContent(i18n.t('sync.leftDraft.missed'));
    expect(i18n.t('sync.leftDraft.missed')).not.toBe(i18n.t('sync.leftDraft.complete'));
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('nothing left: no card; offline the lines stay (all on the phone)', async () => {
    jest.spyOn(actions, 'leftVisitDrafts').mockResolvedValue([]);
    const first = render(<SyncCentre />);
    await act(async () => undefined);
    expect(screen.queryByTestId('sync-handover-conflicts')).toBeNull();
    first.unmount();
    useApp.setState({ online: false });
    jest.spyOn(actions, 'leftVisitDrafts').mockResolvedValue([draft()]);
    render(<SyncCentre />);
    expect(await screen.findByTestId(lineId(draft()))).toBeTruthy();
  });
});

describe('the read-only screen', () => {
  it.each(LANGS.flatMap((l) => [[l, 'light'], [l, 'dark']] as const))('%s %s: the form as the form shows it, nothing editable; Discard asks first', async (lang, scheme) => {
    await setLang(lang);
    mockScheme = scheme;
    useLocalSearchParams.mockReturnValue({ key: 'visit:form:v1:visit_order' });
    jest.spyOn(actions, 'leftVisitDraft').mockResolvedValue({ ...draft(), values: {}, files: [] });
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form: MOCK_VISIT_ORDER_FORM as never, newer: false });
    const alert = jest.spyOn(Alert, 'alert');
    render(<LeftDraftRoute />);
    expect(await screen.findByTestId('left-draft-form')).toBeTruthy();
    expect(screen.getByTestId('left-draft-read-only')).toHaveTextContent(i18n.t('sync.leftDraft.readOnly'));
    expect(screen.getByTestId('left-draft-head')).toHaveTextContent(/Asha Rao/);
    expect(screen.UNSAFE_queryAllByProps({ editable: true })).toHaveLength(0);
    expect(rawKeysOnScreen()).toEqual([]);
    await act(async () => fireEvent.press(screen.getByTestId('left-draft-discard')));
    expect(alert).toHaveBeenCalledWith(i18n.t('sync.leftDraft.discardTitle'), i18n.t('sync.leftDraft.discardBody'), expect.any(Array));
  });
  it('the form not on the phone (offline): says so and counts the answers; a completion draft shows its notes and files', async () => {
    useApp.setState({ online: false });
    useLocalSearchParams.mockReturnValue({ key: 'visit:form:v1:visit_order' });
    jest.spyOn(actions, 'leftVisitDraft').mockResolvedValue({ ...draft(), values: { a: 'x', b: 2 }, files: [] });
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'NOT_CACHED' });
    const first = render(<LeftDraftRoute />);
    expect(await screen.findByTestId('left-draft-no-form')).toHaveTextContent(i18n.t('sync.leftDraft.noForm'));
    expect(screen.getByTestId('left-draft-answers')).toHaveTextContent(i18n.t('sync.leftDraft.answers', { count: 2 }));
    first.unmount();
    useLocalSearchParams.mockReturnValue({ key: 'visit:complete:v1' });
    jest.spyOn(actions, 'leftVisitDraft').mockResolvedValue({ ...draft({ kind: 'complete', formKey: null, draftKey: 'visit:complete:v1' }), values: { notes: 'Owner wants the new price list' }, files: [{ id: 'f1' } as never] });
    render(<LeftDraftRoute />);
    expect(await screen.findByTestId('left-draft-notes')).toHaveTextContent(/Owner wants the new price list/);
    expect(screen.getByTestId('left-draft-files')).toHaveTextContent(i18n.t('sync.leftDraft.files', { count: 1 }), { exact: false });
  });
  it.each(LANGS)('%s: before discarding, a completion shows its outcome, notes, follow-up and photos', async (lang) => {
    await setLang(lang);
    useLocalSearchParams.mockReturnValue({ key: 'visit:complete:v1' });
    const photo = { id: 'p1', purpose: 'VISIT_PHOTO', localUri: 'file:///evidence/p1.jpg', mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) };
    const followUp = { kind: 'VISIT', date: '2027-01-04', note: 'bring samples', purposeCode: null, taskCategoryCode: null };
    jest.spyOn(actions, 'leftVisitDraft').mockResolvedValue({ ...draft({ kind: 'complete', formKey: null, draftKey: 'visit:complete:v1' }), values: { choice: 'ORDER', notes: 'Owner wants the new price list', followUp }, files: [photo as never] });
    render(<LeftDraftRoute />);
    const outcome = demoMasters.find((m) => m.listKey === 'visit_outcome' && m.code === 'ORDER')!.labels[lang]!;
    expect(await screen.findByTestId('left-draft-choice')).toHaveTextContent(new RegExp(`${i18n.t('visit.outcome')}.*${outcome}`));
    expect(screen.getByTestId('left-draft-notes')).toHaveTextContent(/Owner wants the new price list/);
    expect(screen.getByTestId('left-draft-follow-up')).toHaveTextContent(/bring samples/);
    expect(screen.getByTestId('left-draft-follow-up')).toHaveTextContent(new RegExp(i18n.t('followUp.title')));
    expect(screen.getByTestId('left-draft-file-0')).toBeTruthy();
    expect(screen.getByTestId('left-draft-files')).toHaveTextContent(i18n.t('sync.leftDraft.files', { count: 1 }), { exact: false });
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('a "missed" draft shows its reason and remark', async () => {
    useLocalSearchParams.mockReturnValue({ key: 'visit:missed:v1' });
    jest.spyOn(actions, 'leftVisitDraft').mockResolvedValue({ ...draft({ kind: 'missed', formKey: null, draftKey: 'visit:missed:v1' }), values: { choice: 'SHOP_CLOSED', notes: 'shutter down' }, files: [] });
    render(<LeftDraftRoute />);
    expect(await screen.findByTestId('left-draft-choice')).toHaveTextContent(new RegExp(`${i18n.t('visit.missedReason')}.*Shop closed`));
    expect(screen.getByTestId('left-draft-notes')).toHaveTextContent(/shutter down/);
    expect(screen.getByTestId('left-draft-head')).toHaveTextContent(i18n.t('sync.leftDraft.missed'), { exact: false });
  });
  it('answers to fields the form no longer has are mentioned, never dropped silently', async () => {
    useLocalSearchParams.mockReturnValue({ key: 'visit:form:v1:visit_order' });
    jest.spyOn(actions, 'leftVisitDraft').mockResolvedValue({ ...draft(), values: { orderValue: 1200, oldField: 'x', otherOld: 3, empty: '' }, files: [] });
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form: MOCK_VISIT_ORDER_FORM as never, newer: false });
    render(<LeftDraftRoute />);
    expect(await screen.findByTestId('left-draft-gone-fields')).toHaveTextContent(i18n.t('sync.leftDraft.gone', { count: 2 }));
  });
  it('gone (discarded, or its visit came back): says so, with the way back', async () => {
    useLocalSearchParams.mockReturnValue({ key: 'visit:form:v1:visit_order' });
    jest.spyOn(actions, 'leftVisitDraft').mockResolvedValue(null);
    render(<LeftDraftRoute />);
    expect(await screen.findByTestId('left-draft-gone')).toHaveTextContent(i18n.t('sync.leftDraft.notHere'));
    expect(screen.getByTestId('left-draft-back')).toBeTruthy();
  });
  it('the visits module off: not shown', async () => {
    useApp.setState({ bootstrap: { ...(demoBootstrap as Bootstrap), modules: (demoBootstrap as Bootstrap).modules.filter((m) => m !== 'visits') } as Bootstrap });
    useLocalSearchParams.mockReturnValue({ key: 'visit:form:v1:visit_order' });
    const read = jest.spyOn(actions, 'leftVisitDraft');
    render(<LeftDraftRoute />);
    expect(await screen.findByTestId('left-draft-off')).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });
});
