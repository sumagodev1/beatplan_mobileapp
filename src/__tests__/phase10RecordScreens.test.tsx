/**
 * PHASE10 N.10 — custom records and standalone forms on the phone (records hub, entity list, record detail / edit,
 * forms list / fill) in en / hi / mr × light / dark, their loading / offline / pending-approval / permission-denied
 * states, the newer field types (photo, signature, qr, geo, datetime, repeat) and draft autosave / restore.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { useFormSession } from '../ui/forms/formSession';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, repos, useApp } from '../core/app';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import type { FieldRecordRow } from '../core/fieldwork/records';
import type { NewFileRef } from '../core/fieldwork/files';
import { parsePublishedEntities, publishedFormSchema } from '../core/records/reads';
import { FIELD_TYPES } from '../generated/form-engine';
import { RN_SUPPORTED_TYPES, unsupportedFields } from '../ui/forms/FormRenderer';
import { migrate } from '../core/forms/engine';
import RecordsHub from '../app/(app)/records/index';
import EntityList from '../app/(app)/records/[entity]/index';
import RecordDetail from '../app/(app)/records/[entity]/[id]';
import RecordEdit from '../app/(app)/records/[entity]/edit';
import FormsList from '../app/(app)/forms/index';
import FormFill from '../app/(app)/forms/[key]';
import { ASSET_MOBILE_SCHEMA, MOCK_ASSET_ENTITY, MOCK_SURVEY_FORM, VALID_ASSET } from '../testing/assetEntity';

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
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));



const { useLocalSearchParams, router } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock; router: { push: jest.Mock; replace: jest.Mock; back: jest.Mock } };
const ENTITY = parsePublishedEntities([MOCK_ASSET_ENTITY])![0]!;
const FORM = publishedFormSchema.parse(MOCK_SURVEY_FORM);
const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({ ...demoBootstrap, ...over }) as Bootstrap;
const REC = { id: 'r1', entityKey: 'asset', title: 'SN-1 – Drill', data: { ...VALID_ASSET, total: 3000 }, stateKey: 'DRAFT', pendingApprovalRequestId: null, lockedFields: [], ownerUserId: 'u-1', createdBy: 'u-1', version: 1, createdAt: '2026-12-21T10:00:00Z', updatedAt: '2026-12-21T10:00:00Z' };
const row = (record: Record<string, unknown>): FieldRecordRow => ({ entity: 'entity_record', id: String(record.id), dataset: 'entity_records', version: Number(record.version ?? 1), record, updatedAt: 1 }) as FieldRecordRow;
const masterRows = (list: string): MasterValue[] => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }) as MasterValue);
const cached = <T,>(data: T) => ({ cached: { data, fetchedAt: Date.now() - 60_000 } });
const FILE: NewFileRef = { id: '00000000-0000-4000-8000-0000000000aa', purpose: 'FORM_FILE', localUri: 'file:///p.jpg', mime: 'image/jpeg', sizeBytes: 10, sha256: 'x', fileName: 'p.jpg' } as NewFileRef;

function stub(record: Record<string, unknown> | null = REC) {
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => masterRows(list));
  jest.spyOn(actions, 'entities').mockResolvedValue(cached([ENTITY]) as never);
  jest.spyOn(actions, 'fieldRecordsWithSync').mockImplementation(async (e: string) => (e === 'entity_record' && record ? [{ row: row(record), sync: null }] : []));
  jest.spyOn(actions, 'fieldRecordWithSync').mockImplementation(async () => ({ row: record ? row(record) : null, sync: null }));
  jest.spyOn(actions, 'recordWorkflow').mockResolvedValue({ state: { code: 'DRAFT', labels: { en: 'Draft' }, category: 'OPEN' }, pendingApprovalRequestId: null, available: [{ action: 'submit', to: 'SUBMITTED', labels: { en: 'Submit' }, reasonRequired: false, needsApproval: true }] } as never);
  jest.spyOn(actions, 'formFor').mockResolvedValue(FORM);
  jest.spyOn(actions, 'loadDraft').mockResolvedValue(null);
  jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
  jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined);
}

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  useLocalSearchParams.mockReturnValue({});
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot() });
  stub();
});
afterAll(() => i18n.changeLanguage('en'));

const SCREENS: [string, () => React.ReactElement, string, Record<string, string> | null][] = [
  ['records hub', () => <RecordsHub />, 'records-entity-asset', null],
  ['entity list', () => <EntityList />, 'entity-record-r1', { entity: 'asset' }],
  ['record detail', () => <RecordDetail />, 'record-state', { entity: 'asset', id: 'r1' }],
  ['record new', () => <RecordEdit />, 'record-form-name', { entity: 'asset' }],
  ['forms', () => <FormsList />, 'forms-item-site_survey', null],
  ['form fill', () => <FormFill />, 'form-fill-shelf', { key: 'site_survey' }],
];

describe.each(MATRIX)('%s / %s', (lang, scheme) => {
  beforeEach(async () => {
    mockScheme = scheme;
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
  });
  it.each(SCREENS)('%s renders its content, no raw keys', async (_n, el, testID, params) => {
    if (params) useLocalSearchParams.mockReturnValue(params);
    render(el());
    expect(await screen.findByTestId(testID)).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('records + forms: states and behaviour', () => {
  beforeEach(async () => {
    mockScheme = 'light';
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('renderer: all 22 engine types render on the phone (the Asset schema has none unsupported)', () => {
    expect([...RN_SUPPORTED_TYPES].sort()).toEqual([...FIELD_TYPES].sort());
    expect(unsupportedFields(migrate(ASSET_MOBILE_SCHEMA))).toEqual([]);
  });

  it('module off / no entity permission → gated', async () => {
    useApp.setState({ bootstrap: boot({ modules: ['visits', 'attendance'] }) });
    render(<RecordsHub />);
    expect(screen.queryByTestId('records-screen')).toBeNull();
    useApp.setState({ bootstrap: boot({ permissions: ['visit.record.view'] }) });
    render(<FormsList />);
    expect(screen.queryByTestId('forms-screen')).toBeNull();
  });

  it('hub offline without a kept copy → offline state; works-offline badge otherwise', async () => {
    render(<RecordsHub />);
    expect(await screen.findByTestId('records-entity-asset-offline')).toBeTruthy();
    useApp.setState({ online: false });
    jest.spyOn(actions, 'entities').mockResolvedValue({ cached: null, error: new Error('Offline') } as never);
    render(<RecordsHub />);
    expect(await screen.findByText(i18n.t('records.loadFailed'))).toBeTruthy();
  });

  it('entity list: offline hides search; New opens the editor', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset' });
    useApp.setState({ online: false });
    render(<EntityList />);
    expect(await screen.findByTestId('entity-records-offline')).toBeTruthy();
    fireEvent.press(screen.getByTestId('entity-records-new'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/records/[entity]/edit', params: { entity: 'asset' } });
  });

  it('detail online: server transitions with the approval hint; submit queues the transition', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset', id: 'r1' });
    const tr = jest.spyOn(actions, 'transitionEntityRecord').mockResolvedValue(undefined);
    render(<RecordDetail />);
    expect(await screen.findByTestId('record-action-submit-approval')).toBeTruthy();
    expect(screen.getByTestId('record-edit')).toBeTruthy();
    fireEvent.press(screen.getByTestId('record-action-submit'));
    await waitFor(() => expect(tr).toHaveBeenCalledWith('r1', 'submit', null));
  });

  it('detail offline: transitions from the published workflow; pending approval locks edit and actions', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset', id: 'r1' });
    useApp.setState({ online: false });
    const v = render(<RecordDetail />);
    expect(await screen.findByTestId('record-action-submit')).toBeTruthy();
    v.unmount();
    stub({ ...REC, pendingApprovalRequestId: 'apr-1' });
    render(<RecordDetail />);
    expect(await screen.findByTestId('record-pending-note')).toBeTruthy();
    expect(screen.queryByTestId('record-edit')).toBeNull();
    expect(screen.queryByTestId('record-transitions')).toBeNull();
  });

  it('new record: required errors block saving; then qr scan / photo / signature / repeat values are queued with their files', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset' });
    const create = jest.spyOn(actions, 'createEntityRecord').mockResolvedValue('new-1');
    let k = 0;
    jest.spyOn(actions, 'captureMedia').mockImplementation(async () => ({ ...FILE, id: `${FILE.id.slice(0, -2)}${String(++k).padStart(2, '0')}` }));
    render(<RecordEdit />);
    fireEvent.press(await screen.findByTestId('record-save'));
    expect(await screen.findByTestId('record-edit-error')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();

    fireEvent.changeText(screen.getByTestId('record-form-name'), 'Drill');
    fireEvent.changeText(screen.getByTestId('record-form-quantity'), '2');
    fireEvent.changeText(screen.getByTestId('record-form-purchaseValue'), '1500');
    fireEvent.press(screen.getByTestId('record-form-serial-scan'));
    fireEvent.press(await screen.findByTestId('record-form-serial-scanner-simulate'));
    fireEvent.press(screen.getByTestId('record-form-photo-add-library'));
    expect(await screen.findByTestId('record-form-photo-file-0')).toBeTruthy();
    fireEvent.press(screen.getByTestId('record-form-signature-sign'));
    fireEvent.press(await screen.findByTestId('record-form-signature-pad-done'));
    expect(await screen.findByTestId('record-form-signature-preview')).toBeTruthy();
    fireEvent.press(screen.getByTestId('record-form-parts-add'));
    fireEvent.changeText(await screen.findByTestId('record-form-parts-0-sku'), 'BIT-6');

    fireEvent.press(screen.getByTestId('record-save'));
    await waitFor(() => expect(create).toHaveBeenCalled());
    const [key, data, files] = create.mock.calls[0]!;
    expect(key).toBe('asset');
    expect(data).toMatchObject({ name: 'Drill', quantity: 2, purchaseValue: 1500, serial: 'BP-TEST-0001', parts: [{ sku: 'BIT-6' }] });
    expect((data as { photo: string[] }).photo).toHaveLength(1);
    expect(typeof (data as { signature: string }).signature).toBe('string');
    expect((files ?? []).map((f) => f.id).sort()).toEqual([(data as { photo: string[] }).photo[0], (data as { signature: string }).signature].sort());
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/(app)/records/[entity]/[id]', params: { entity: 'asset', id: 'new-1' } });
  });

  it('draft: restored after a kill with a notice; discard removes it', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset' });
    jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values: { name: 'Half done' }, files: [], savedAt: 1, base: null });
    const discard = jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined);
    render(<RecordEdit />);
    expect(await screen.findByTestId('record-draft-restored')).toBeTruthy();
    expect(screen.getByTestId('record-form-name').props.value).toBe('Half done');
    fireEvent.press(screen.getByTestId('record-draft-discard'));
    await waitFor(() => expect(discard).toHaveBeenCalledWith('record:asset:new'));
  });

  it('review M4: a draft restored over a newer server copy warns and saves against the copy it started from', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset', id: 'r1' });
    stub({ ...REC, version: 3, data: { ...REC.data, name: 'Changed on server' } });
    const base = { version: 1, values: { ...REC.data } };
    jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values: { ...REC.data, quantity: 9 }, files: [], savedAt: 1, base });
    const update = jest.spyOn(actions, 'updateEntityRecord').mockResolvedValue(true);
    render(<RecordEdit />);
    expect(await screen.findByTestId('record-draft-stale')).toBeTruthy();
    fireEvent.press(screen.getByTestId('record-save'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]![3]).toEqual(base); // diffed against version 1 → the server answers CONFLICT, shown to the person
  });

  it('review M4: no stale warning when the draft started from the current copy; a fresh edit records its base', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset', id: 'r1' });
    jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values: { ...REC.data }, files: [], savedAt: 1, base: { version: 1, values: { ...REC.data } } });
    const v = render(<RecordEdit />);
    expect(await screen.findByTestId('record-draft-restored')).toBeTruthy();
    expect(screen.queryByTestId('record-draft-stale')).toBeNull();
    v.unmount();
    jest.spyOn(actions, 'loadDraft').mockResolvedValue(null);
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    const w = render(<RecordEdit />);
    fireEvent.changeText(await screen.findByTestId('record-form-name'), 'New name');
    w.unmount(); // unmount flushes
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls.at(-1)![3]).toEqual({ version: 1, values: REC.data });
  });

  it('review M17: a failed autosave keeps the form dirty and is saved on the next flush', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset' });
    const save = jest.spyOn(actions, 'saveDraft').mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
    const { result } = renderHook(() => useFormSession({ draftKey: 'k', initial: {}, purpose: 'FORM_FILE', parentType: 'entity_record', enabled: true }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.set('name', 'A'));
    await act(async () => result.current.flush());
    await act(async () => result.current.flush());
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => result.current.flush());
    expect(save).toHaveBeenCalledTimes(2); // clean now: nothing more to save
  });

  it('Android report 1 (seen once): a choice made just before the app is left is saved at once (a swipe-away kills it)', async () => {
    const { AppState } = jest.requireActual('react-native') as typeof import('react-native');
    const handlers: ((s: string) => void)[] = [];
    // replaced by hand: the test setup's AppState.addEventListener is itself a jest.fn, which a spy's restore would empty
    const original = AppState.addEventListener;
    AppState.addEventListener = ((_: string, h: (s: string) => void) => {
      handlers.push(h);
      return { remove: () => handlers.splice(handlers.indexOf(h), 1) };
    }) as never;
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => useFormSession({ draftKey: 'k-away', initial: {}, purpose: 'FORM_FILE', parentType: 'entity_record', enabled: true }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.set('condition', 'GOOD'));
    expect(save).not.toHaveBeenCalled(); // the 2 s tick has not come yet
    await act(async () => handlers.forEach((h) => h('background')));
    expect(save).toHaveBeenCalledWith('k-away', { condition: 'GOOD' }, [], null);
    unmount();
    expect(handlers).toHaveLength(0); // the listener goes with the form
    AppState.addEventListener = original;
  });

  it('simulator round 3: a refused record names its fields at once, on the detail and in the editor (marked without Save)', async () => {
    const refused = {
      status: 'FAILED', pendingAction: null, localOnly: false, lastErrorCode: 'VALIDATION_FAILED', count: 1, waitingAction: null, refusedAction: null,
      lastErrorDetails: { issues: [{ path: 'data.name', code: 'REQUIRED' }, { path: 'data.serial', code: 'PATTERN' }] },
    };
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: row({ ...REC, data: { ...REC.data, name: '' } }), sync: refused } as never);
    useLocalSearchParams.mockReturnValue({ entity: 'asset', id: 'r1' });
    const v = render(<RecordDetail />);
    expect(await screen.findByTestId('record-sync-fields')).toHaveTextContent('Check these fields: Name, Serial');
    v.unmount();
    render(<RecordEdit />);
    expect(await screen.findByTestId('record-edit-refused')).toHaveTextContent('Check these fields: Name, Serial');
    // the empty required name is marked before any Save
    expect(screen.getByText(i18n.t('forms.error.required', { defaultValue: 'This field is required' }), { exact: false })).toBeTruthy();
  });

  it('edit: offline for a works-offline entity; an online-only entity needs network', async () => {
    useLocalSearchParams.mockReturnValue({ entity: 'asset', id: 'r1' });
    useApp.setState({ online: false });
    const v = render(<RecordEdit />);
    expect(await screen.findByTestId('record-edit-offline')).toBeTruthy();
    v.unmount();
    jest.spyOn(actions, 'entities').mockResolvedValue(cached([{ ...ENTITY, definition: { ...ENTITY.definition, mobileOffline: false } }]) as never);
    render(<RecordEdit />);
    expect(await screen.findByText(i18n.t('records.needsNetwork'))).toBeTruthy();
  });

  it('form fill: geo capture, submit through the outbox with the form version', async () => {
    useLocalSearchParams.mockReturnValue({ key: 'site_survey' });
    const submit = jest.spyOn(actions, 'submitForm').mockResolvedValue('s-1');
    jest.spyOn(actions, 'captureMedia').mockResolvedValue(FILE);
    render(<FormFill />);
    fireEvent.press(await screen.findByTestId('form-fill-submit'));
    expect(await screen.findByTestId('form-fill-error')).toBeTruthy();
    fireEvent.press(screen.getByTestId('form-fill-shelf-add-library'));
    expect(await screen.findByTestId('form-fill-shelf-file-0')).toBeTruthy();
    fireEvent.press(screen.getByTestId('form-fill-where-capture'));
    expect(await screen.findByTestId('form-fill-where-value')).toBeTruthy();
    // datetime: date then time on the org clock
    fireEvent.press(screen.getByTestId('form-fill-visitedAt-date'));
    fireEvent.press(await screen.findByTestId('form-fill-visitedAt-date-picker-today'));
    fireEvent.press(await screen.findByTestId('form-fill-visitedAt-time-picker-hour-9'));
    fireEvent.press(screen.getByTestId('form-fill-visitedAt-time-picker-minute-30'));
    fireEvent.press(screen.getByTestId('form-fill-visitedAt-time-picker-set'));
    fireEvent.press(screen.getByTestId('form-fill-submit'));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    const [key, version, values, ctx, files] = submit.mock.calls[0]!;
    expect([key, version, ctx]).toEqual(['site_survey', 1, {}]);
    // Asia/Kolkata (demo org): 09:30 local is 04:00Z.
    expect(new Date(String(values.visitedAt)).toISOString().slice(11, 16)).toBe('04:00');
    expect(values.shelf).toEqual([FILE.id]);
    expect(values.where).toMatchObject({ lat: expect.any(Number), lng: expect.any(Number) });
    expect(files).toEqual([FILE]);
    expect(await screen.findByTestId('form-fill-sent')).toBeTruthy();
  });
});
