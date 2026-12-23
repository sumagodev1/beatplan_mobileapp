/**
 * PHASE9 UI review M18: render tests of every Phase 9 mobile screen / card in en / hi / mr and in light / dark mode —
 * tracking consent summary, notifications list, Sync files card (M17 retry + evidence missing), clock-skew notice (L8),
 * unplanned visit purpose sheet, profile team row. Each case checks the texts come from the locale (no raw keys),
 * the screen's states, and that dark mode paints the dark surfaces.
 */
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18n, { formatDate, formatDateTime, formatDay, formatTime, setOrgFormat, setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, engine, repos, useApp } from '../core/app';
import { demoBootstrap, demoCalendar, demoCustomers, demoMasters, demoOrgSettings } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { NotificationItem, TrackingConfig } from '../core/fieldwork/contract';
import type { LocalFileRef } from '../core/fieldwork/files';
import type { MasterValue } from '../core/db/models';
import { customerFromServer } from '../core/customers/record';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { buildTheme } from '../ui/theme';
import LocationDisclosure from '../app/(app)/location-disclosure';
import Notifications from '../app/(app)/notifications';
import SyncCentre from '../app/(app)/(tabs)/sync';
import Attendance from '../app/(app)/attendance';
import CustomerDetail from '../app/(app)/customer/[id]';
import Profile from '../app/(app)/(tabs)/profile';

let mockScheme: 'light' | 'dark' = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => mockScheme }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: jest.fn(() => ({})),
    useFocusEffect: jest.fn(),
  };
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
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({
  locationPermission: jest.fn(async () => 'granted'),
  getLocation: jest.fn(async () => null),
  getFix: jest.fn(async () => ({ lat: 19.99, lng: 73.78, accuracyM: 150, capturedAt: '2026-12-16T05:00:00.000Z' })),
}));


const { useLocalSearchParams, router } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock; router: { push: jest.Mock } };
const TODAY = orgDayOf(orgTimeZone(demoBootstrap));
const customers = demoCustomers().map((c) => ({ ...customerFromServer(c), syncStatus: 'SYNCED' as const }));
const masterRows = (list: string): MasterValue[] => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }));
const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({ ...demoBootstrap, orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays] }, calendar: demoCalendar(TODAY), ...over });

const tracking: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 10, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'WORK_DAYS', trackingStart: '09:00', trackingEnd: '19:00',
  workWindowOnly: true, mockLocationAction: null, active: true, inactiveReason: null, uploadEveryMinutes: 15, batchMaxSamples: 100, serverTime: null,
  consent: { required: true, disclosureVersion: 'v2', policyHash: 'h', accepted: false, acceptedAt: null },
};
const note = (id: string, readAt: string | null): NotificationItem => ({
  id, eventCode: 'task.assigned', eventLabels: null, templateKey: 't', title: `Title ${id}`, body: `Body ${id}`, titleLabels: {}, bodyLabels: {}, link: null, urgent: false, mandatory: false,
  readAt, createdAt: '2026-12-21T09:00:00.000Z',
});
const fileRef = (id: string, status: LocalFileRef['status'], parentType = 'visit', parentId = 'v-1'): LocalFileRef => ({
  id, purpose: 'VISIT_PHOTO', parentType, parentId, ownerEntityId: null, localUri: `file:///${id}`, mime: 'image/jpeg', sizeBytes: 1, sha256: 'a',
  fileName: null, capturedAt: null, lat: null, lng: null, status, attempts: 1, lastError: null, nextAttemptAt: 0, serverStatus: null, createdAt: 1, updatedAt: 1,
});

/** No raw i18n key ("files.missingHelp") and no empty interpolation ("{{") on screen. */
function expectNoRawKeys() {
  const texts = screen.UNSAFE_root.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string);
  expect(texts.filter((s) => /^[a-z]+(\.[A-Za-z_]+)+$/.test(s) || s.includes('{{'))).toEqual([]);
}
const bg = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style)?.backgroundColor;

beforeAll(() => warmUpReactNative(), 30_000);

const CASES = (['en', 'hi', 'mr'] as const).flatMap((lng) => (['light', 'dark'] as const).map((scheme) => [lng, scheme] as const));

describe.each(CASES)('PHASE9 screens in %s / %s', (lng, scheme) => {
  const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { lng, ...opts });
  const surface = buildTheme(scheme, null).surface;

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    mockScheme = scheme;
    setTenantTerminology({});
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    useLocalSearchParams.mockReturnValue({});
    useApp.setState({
      session: 'signedIn', online: true, bootstrap: boot(), me: null, counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 },
      trackingConfig: null, notificationsUnread: 0, fileCounts: { pending: 0, failed: 0, missing: 0, held: 0 }, clockOffsetMs: 0,
    });
    jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => masterRows(list));
  });
  afterAll(() => {
    mockScheme = 'light';
  });

  it('consent: tracking summary (mode, interval, hours, days, window, version), agree / not now', async () => {
    jest.spyOn(actions, 'lastAcceptedConsent').mockResolvedValue(null);
    useApp.setState({ trackingConfig: tracking, bootstrap: boot({ mustAcceptLocationDisclosure: true }) });
    render(<LocationDisclosure />);
    expect(await screen.findByTestId('tracking-summary')).toBeTruthy();
    // P10-S7: the Jest platform is iOS — the iPhone line says it records by movement (~50 m), not by the interval.
    for (const k of ['mode', 'intervalIos', 'hours', 'days', 'window']) expect(screen.getByTestId(`tracking-${k}`)).toBeTruthy();
    expect(screen.queryByTestId('tracking-interval')).toBeNull();
    expect(screen.getByTestId('tracking-intervalIos')).toHaveTextContent(tr('tracking.line.intervalIos', { metres: 50, minutes: tracking.periodicMinutes }));
    expect(screen.getByText(tr('tracking.version', { version: 'v2' }))).toBeTruthy();
    expect(screen.getByText(tr('disclosure.accept'))).toBeTruthy();
    expect(bg('tracking-summary')).toBe(surface);
    expectNoRawKeys();
  });

  it('notifications: list with unread marks, mark all read; offline shows the cached list with mark-all disabled', async () => {
    jest.spyOn(actions, 'loadNotifications').mockResolvedValue({ items: [note('n1', null), note('n2', '2026-12-21T10:00:00.000Z')], nextCursor: 'c2' });
    const markAll = jest.spyOn(actions, 'markNotificationsRead').mockResolvedValue([note('n1', 'x'), note('n2', 'y')]);
    useApp.setState({ notificationsUnread: 1 });
    const { unmount } = render(<Notifications />);
    expect(await screen.findByTestId('notification-n1')).toBeTruthy();
    expect(screen.getByTestId('notification-n1-new')).toBeTruthy();
    expect(screen.queryByTestId('notification-n2-new')).toBeNull();
    expect(screen.getByText(tr('notifications.markAll'))).toBeTruthy();
    expect(screen.getByTestId('notifications-more')).toBeTruthy();
    expectNoRawKeys();
    await act(async () => fireEvent.press(screen.getByTestId('notifications-read-all')));
    expect(markAll).toHaveBeenCalledWith(null);
    unmount();
    jest.spyOn(actions, 'cachedNotifications').mockResolvedValue([note('n3', null)]);
    useApp.setState({ online: false, notificationsUnread: 1 });
    render(<Notifications />);
    expect(await screen.findByTestId('notification-n3')).toBeTruthy();
    expect(screen.getByTestId('notifications-read-all').props.accessibilityState?.disabled).toBe(true);
  });

  it('backend 115cb33: new events (task.escalated, plan.published) render with their labels; PHASE10 §5: task.escalated opens the team task of its creator', async () => {
    const esc = { ...note('n7', null), eventCode: 'task.escalated', eventLabels: { en: 'Task escalated', hi: 'कार्य आगे भेजा गया', mr: 'काम वरिष्ठांकडे पाठवले' }, title: 'Task escalated', body: 'Amit escalated Stock audit: urgent', link: { route: 'tasks', params: { id: 't-1' } },
      // §11.14: the text in every organization language
      titleLabels: { en: 'Task escalated', hi: 'कार्य आगे भेजा गया', mr: 'काम वरिष्ठांकडे पाठवले' }, bodyLabels: { en: 'Amit escalated Stock audit: urgent', hi: 'अमित ने स्टॉक ऑडिट आगे भेजा: तुरंत', mr: 'अमित यांनी स्टॉक ऑडिट वरिष्ठांकडे पाठवले: तातडीचे' } };
    const plan = { ...note('n8', null), eventCode: 'plan.published', eventLabels: { en: 'New plan', hi: 'नया प्लान', mr: 'नवीन प्लॅन' }, link: { route: 'plans', params: { id: 'p-1' } } };
    jest.spyOn(actions, 'loadNotifications').mockResolvedValue({ items: [esc, plan] as NotificationItem[], nextCursor: null });
    jest.spyOn(actions, 'markNotificationsRead').mockResolvedValue([{ ...esc, readAt: 'x' }, { ...plan, readAt: 'x' }] as NotificationItem[]);
    render(<Notifications />);
    expect(await screen.findByTestId('notification-n7')).toHaveTextContent(new RegExp(esc.eventLabels[lng]));
    expect(screen.getByTestId('notification-n7')).toHaveTextContent(new RegExp(esc.bodyLabels[lng]));
    expect(await screen.findByTestId('notification-n8')).toHaveTextContent(new RegExp(plan.eventLabels[lng]));
    await act(async () => fireEvent.press(screen.getByTestId('notification-n7')));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/team/task/[id]', params: { id: 't-1' } });
    await act(async () => fireEvent.press(screen.getByTestId('notification-n8')));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/plans', params: { plan: 'p-1' } });
  });

  it('backend 80324c8: a manager taps plan.submitted → the approvals inbox', async () => {
    const sub = { ...note('n9', null), eventCode: 'plan.submitted', eventLabels: { en: 'Plan submitted', hi: 'प्लान जमा', mr: 'प्लॅन सादर' }, link: { route: 'plans', params: { id: 'p-1' } } };
    jest.spyOn(actions, 'loadNotifications').mockResolvedValue({ items: [sub] as NotificationItem[], nextCursor: null });
    jest.spyOn(actions, 'markNotificationsRead').mockResolvedValue([{ ...sub, readAt: 'x' }] as NotificationItem[]);
    render(<Notifications />);
    const row = await screen.findByTestId('notification-n9');
    await act(async () => fireEvent.press(row));
    expect(router.push).toHaveBeenCalledWith('/(app)/approvals');
  });

  it('notifications: empty state', async () => {
    jest.spyOn(actions, 'loadNotifications').mockResolvedValue({ items: [], nextCursor: null });
    render(<Notifications />);
    expect(await screen.findByText(tr('notifications.empty'))).toBeTruthy();
  });

  it('Sync files card (M17): retry goes through every failed file and reports failures; evidence missing explains the next step', async () => {
    useApp.setState({ fileCounts: { pending: 1, failed: 2, missing: 1, held: 0 } });
    jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([fileRef('f1', 'FAILED'), fileRef('f2', 'FAILED'), fileRef('m1', 'LOCAL_MISSING', 'visit', 'v-9'), fileRef('p1', 'PENDING_UPLOAD')]);
    const retry = jest.spyOn(actions, 'retryFile').mockImplementation(async (id: string) => {
      if (id === 'f1') throw new Error('disk');
    });
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-files')).toBeTruthy();
    expect(screen.getByText(tr('files.missingHelp'))).toBeTruthy();
    expect(await screen.findByTestId('sync-files-open-visit-v-9')).toBeTruthy();
    expect(bg('sync-files')).toBe(surface);
    await act(async () => fireEvent.press(screen.getByTestId('sync-files-retry')));
    expect(retry.mock.calls.map((c) => c[0])).toEqual(['f1', 'f2']);
    const result = screen.getByTestId('sync-files-retry-result').props.children as string;
    expect(result).toContain(tr('files.retryResult', { retried: 1, total: 2 }));
    expect(result).toContain(tr('files.retryFailed', { count: 1, reason: tr('errors.UNKNOWN') }));
    fireEvent.press(screen.getByTestId('sync-files-open-visit-v-9'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/visit/[id]', params: { id: 'v-9' } });
    expectNoRawKeys();
  });

  it('PHASE10 §2: sync centre lists each file with kind, size and state; a failed one has its own Retry', async () => {
    useApp.setState({ fileCounts: { pending: 1, failed: 1, missing: 0, held: 0 } });
    jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([{ ...fileRef('f1', 'FAILED'), purpose: 'CUSTOMER_PHOTO', sizeBytes: 2_500_000, lastError: 'FILE_TOO_LARGE' }, { ...fileRef('p1', 'PENDING_UPLOAD'), sizeBytes: 300_000 }, fileRef('u1', 'UPLOADED')]);
    const retry = jest.spyOn(actions, 'retryFile').mockResolvedValue(undefined);
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-file-f1')).toHaveTextContent(new RegExp(tr('files.purpose.CUSTOMER_PHOTO')));
    expect(screen.getByTestId('sync-file-f1-state')).toHaveTextContent(tr('files.state.FAILED'));
    expect(screen.getByTestId('sync-file-p1-state')).toHaveTextContent(tr('files.state.PENDING_UPLOAD'));
    expect(screen.getByTestId('sync-file-f1-error')).toBeTruthy();
    expect(screen.queryByTestId('sync-file-u1')).toBeNull();
    expect(screen.queryByTestId('sync-file-p1-retry')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('sync-file-f1-retry')));
    expect(retry).toHaveBeenCalledWith('f1');
    expectNoRawKeys();
  });

  it('§11.12 Sync issues: DAY_CLOSED / DATE_MISMATCH say to file a correction, DUPLICATE says the server has it; remove, no retry', async () => {
    const base = { seq: 1, entity: 'attendance', op: 'CREATE', action: null, baseVersion: null, dependsOn: null, status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-20T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null } as const;
    const ops = [
      { ...base, operationId: 'o1', entityId: 'a1', payload: { date: '2026-12-19' }, lastErrorCode: 'INVALID_TRANSITION', lastErrorDetails: { reason: 'DAY_CLOSED', dayId: 'd', date: '2026-12-19' } },
      // Simulator round 4 H1: the generic DUPLICATE text is for other records (a check-in refused DUPLICATE has its own,
      // sim4CheckInPlaceholder.test.tsx); a visit here.
      { ...base, operationId: 'o2', seq: 2, entity: 'visit', entityId: 'a2', payload: { date: '2026-12-20' }, lastErrorCode: 'DUPLICATE', lastErrorDetails: null },
    ] as unknown as Awaited<ReturnType<typeof engine.listOperations>>;
    jest.spyOn(engine, 'listOperations').mockResolvedValue(ops);
    const discard = jest.spyOn(actions, 'discardUnsendableOp').mockResolvedValue(null);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.[1]?.onPress?.());
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    // L2: the day in the organization's date format.
    const day = formatDate('2026-12-19', lng);
    expect(await screen.findByText(tr('errors.field.DAY_CLOSED_date', { date: day }))).toBeTruthy();
    expect(screen.getByText(tr('sync.correctionHelp_date', { date: day }))).toBeTruthy();
    expect(screen.getByText(tr('sync.alreadyOnServer'))).toBeTruthy();
    expect(screen.queryByTestId('retry-op')).toBeNull();
    expect(screen.getAllByTestId('discard-op')).toHaveLength(2);
    await act(async () => fireEvent.press(screen.getAllByTestId('discard-op')[0]!));
    expect(alert).toHaveBeenCalled();
    expect(discard).toHaveBeenCalledWith('o1');
    expectNoRawKeys();
  });

  it('simulator M1 (Phase 10): a custom-record conflict shows the entity name, field labels and both values — no raw keys', async () => {
    const op = {
      operationId: 'oe', seq: 1, entity: 'entity_record', entityId: 'r-1', op: 'UPDATE', action: null, payload: { data: { qty: 5, brand: 'b2' } }, baseVersion: 2, dependsOn: null,
      status: 'CONFLICT', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-22T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null,
      lastErrorCode: 'CONFLICT', lastErrorDetails: null, serverRecord: { id: 'r-1', entityKey: 'shelf_check', version: 3, data: { qty: 7, brand: 'b1' } },
    } as unknown as Awaited<ReturnType<typeof engine.listOperations>>[number];
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    jest.spyOn(repos.fieldRecords, 'get').mockResolvedValue({ record: { id: 'r-1', entityKey: 'shelf_check', data: {} } } as never);
    jest.spyOn(actions, 'storedEntities').mockResolvedValue([{
      key: 'shelf_check', labels: { en: 'Shelf check', hi: 'शेल्फ जांच', mr: 'शेल्फ तपासणी' }, pluralLabels: {}, icon: null, version: 1, can: { view: true, create: true, update: true }, workflow: null,
      definition: { listColumns: [], mobileOffline: true, schema: { fields: [
        { key: 'qty', type: 'number', labels: { en: 'Facings', hi: 'फेसिंग', mr: 'फेसिंग' } },
        { key: 'brand', type: 'choice', labels: { en: 'Brand', hi: 'ब्रांड', mr: 'ब्रँड' }, options: [{ value: 'b1', labels: { en: 'Acme', hi: 'एक्मे', mr: 'एक्मे' } }, { value: 'b2', labels: { en: 'Zen', hi: 'ज़ेन', mr: 'झेन' } }] },
      ] } },
    }] as never);
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-conflicts')));
    const qty = await screen.findByTestId('conflict-field-qty');
    expect(within(qty).getByText(tr('sync.myValue', { value: '5' }))).toBeTruthy();
    expect(within(qty).getByText(tr('sync.serverValue', { value: '7' }))).toBeTruthy();
    const brand = screen.getByTestId('conflict-field-brand');
    expect(within(brand).getByText(tr('sync.myValue', { value: lng === 'en' ? 'Zen' : lng === 'hi' ? 'ज़ेन' : 'झेन' }))).toBeTruthy();
    expect(screen.getAllByText(lng === 'en' ? 'Shelf check' : lng === 'hi' ? 'शेल्फ जांच' : 'शेल्फ तपासणी').length).toBeGreaterThan(0);
    expect(screen.queryByText('qty')).toBeNull();
    expectNoRawKeys();
  });

  it('simulator C2: a visit held FIELD_WORK_NOT_STARTED says "Start field work first", not "no permission"', async () => {
    const op = {
      operationId: 'ofw', seq: 1, entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1, dependsOn: null,
      status: 'BLOCKED_BY_POLICY', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-22T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null,
      lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'FIELD_WORK_NOT_STARTED', permanent: false },
    } as unknown as Awaited<ReturnType<typeof engine.listOperations>>[number];
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    expect(await screen.findByText(tr('errors.field.FIELD_WORK_NOT_STARTED'), { exact: false })).toBeTruthy();
    expect(screen.queryByText(tr('errors.FORBIDDEN'))).toBeNull();
  });

  it('simulator low: a refused "Start field work" is titled as such (not Check-out); Remove says what the change was', async () => {
    const op = {
      operationId: 'osf', seq: 1, entity: 'attendance', entityId: 'a-1', op: 'ACTION', action: 'start_field_work', payload: { lat: 1, lng: 2 }, baseVersion: 1, dependsOn: null,
      status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-22T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null,
      lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: null,
    } as unknown as Awaited<ReturnType<typeof engine.listOperations>>[number];
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    const title = tr('sync.opTitle.record', { entity: tr('sync.action.start_field_work'), date: formatDay(new Date(1), lng) });
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.queryByText(new RegExp(tr('sync.opTitle.attendanceOut', { date: '' }).trim()))).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('discard-op')));
    const body = String(alert.mock.calls[0]![1]);
    expect(body.endsWith(`${tr('sync.theChange')}\n${title}`)).toBe(true);
    expectNoRawKeys();
  });

  it('simulator run M1 / L3 (round 5 H3): a refused visit completion — titled with the outlet, "lasted X min", opened on the visit, never only Remove, no Retry', async () => {
    const c = customers[0]!;
    const op = {
      operationId: 'ov', seq: 1, entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED', outcome: 'ORDER' }, baseVersion: 1, dependsOn: null,
      status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-22T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null,
      lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minutes: 1, required: 2 } }] },
    } as unknown as Awaited<ReturnType<typeof engine.listOperations>>[number];
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ id: 'v-1', customerId: c.id } as never);
    jest.spyOn(repos.customers, 'byIds').mockResolvedValue([c]);
    const { unmount } = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    expect(await screen.findByText(new RegExp(`^${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · `))).toBeTruthy();
    expect(screen.getByText(`• ${tr('errors.field.MIN_DURATION_n', { minutes: 1, required: 2 })}`)).toBeTruthy();
    expect(screen.queryByTestId('retry-op')).toBeNull();
    // Simulator round 5 H3: everything entered is kept — the visit opens to complete it again; no Remove.
    expect(screen.queryByTestId('discard-op')).toBeNull();
    expect(screen.getByTestId('op-completion-fix-kept')).toBeTruthy();
    expectNoRawKeys();
    await act(async () => fireEvent.press(screen.getByTestId('op-completion-open')));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/visit/[id]', params: { id: 'v-1' } });
    unmount();
  });

  it('simulator re-test: each refused card on its own — attendance refusal readable, waiting completion blocked, MIN_DURATION; none offers Retry', async () => {
    const base = { entity: 'visit', entityId: 'v-1', op: 'ACTION', baseVersion: 1, attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-22T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: null, status: 'FAILED' };
    const ops = [
      { ...base, operationId: 'op-ci', seq: 1, action: 'check_in', payload: { status: 'IN_PROGRESS' }, dependsOn: null, lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED' } },
      { ...base, operationId: 'op-done', seq: 2, action: 'complete', payload: { status: 'COMPLETED' }, dependsOn: 'op-ci', lastErrorCode: 'DEPENDENCY_REFUSED', lastErrorDetails: { dependsOn: 'op-ci' } },
      { ...base, operationId: 'op-short', seq: 3, entityId: 'v-2', action: 'complete', payload: { status: 'COMPLETED' }, dependsOn: null, lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minMinutes: 2, actualMinutes: 1 } }] } },
    ] as unknown as Awaited<ReturnType<typeof engine.listOperations>>;
    jest.spyOn(engine, 'listOperations').mockResolvedValue(ops);
    jest.spyOn(repos.visits, 'get').mockResolvedValue(null);
    const discard = jest.spyOn(actions, 'discardUnsendableOp').mockResolvedValue(null);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.[1]?.onPress?.());
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    const cards = await screen.findAllByTestId('op-FAILED');
    expect(cards).toHaveLength(3);
    const att = cards.find((c) => within(c).queryByText(tr('errors.field.ATTENDANCE_REQUIRED')))!;
    const dep = cards.find((c) => within(c).queryByTestId('op-dependency-refused'))!;
    const short = cards.find((c) => within(c).queryByText(`• ${tr('errors.field.MIN_DURATION_n', { minutes: 1, required: 2 })}`))!;
    expect(att && dep && short).toBeTruthy();
    for (const c of [att, dep, short]) expect(within(c).queryByTestId('retry-op')).toBeNull();
    for (const c of [att, dep]) expect(within(c).getByTestId('discard-op')).toBeTruthy();
    // Simulator round 5 H3: the too-short completion is opened on the visit, not removed.
    expect(within(short).queryByTestId('discard-op')).toBeNull();
    expect(within(short).getByTestId('op-completion-open')).toBeTruthy();
    expect(within(att).queryByText(tr('errors.FORBIDDEN'))).toBeNull();
    await act(async () => fireEvent.press(within(att).getByTestId('discard-op')));
    expect(alert.mock.calls[0]![1]).toContain(tr('sync.discardWithDependents', { count: 1 }));
    expect(discard).toHaveBeenCalledWith('op-ci');
    expectNoRawKeys();
  });

  it('breaks + auto-closed day in Sync: the closed check-out says so with Clear (no keep mine), a refused break in words', async () => {
    const base = { entity: 'attendance', entityId: 'att-1', baseVersion: 2, attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-22T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, dependsOn: null };
    const ops = [
      { ...base, operationId: 'op-out', seq: 1, op: 'UPDATE', action: null, payload: { checkOut: true }, status: 'CONFLICT', lastErrorCode: 'CONFLICT', lastErrorMessage: null, lastErrorDetails: null,
        serverRecord: { id: 'att-1', checkOutAt: '2026-12-22T16:30:00.000Z', autoCheckedOut: true, version: 3 } },
      { ...base, operationId: 'op-brk', seq: 2, op: 'ACTION', action: 'break_start', payload: {}, status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED', lastErrorMessage: 'Breaks are not tracked by your organization',
        lastErrorDetails: { issues: [{ path: 'action', code: 'NOT_ALLOWED' }] }, serverRecord: null },
    ] as unknown as Awaited<ReturnType<typeof engine.listOperations>>;
    jest.spyOn(engine, 'listOperations').mockResolvedValue(ops);
    const clear = jest.spyOn(actions, 'clearClosedDayOp').mockResolvedValue(null);
    const { unmount } = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-conflicts')));
    const card = await screen.findByTestId('op-CONFLICT');
    expect(within(card).getByTestId('op-day-closed-text')).toHaveTextContent(tr('sync.dayClosedAuto', { time: formatTime('2026-12-22T16:30:00.000Z', i18n.language) }));
    expect(within(card).queryByTestId('keep-mine')).toBeNull();
    expect(within(card).queryByTestId('keep-server')).toBeNull();
    await act(async () => fireEvent.press(within(card).getByTestId('op-day-closed-clear')));
    expect(clear).toHaveBeenCalledWith('op-out');
    expectNoRawKeys();
    unmount();
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    const refused = await screen.findByTestId('op-FAILED');
    expect(within(refused).getByTestId('op-break-refused')).toHaveTextContent(tr('errors.field.BREAKS_OFF'));
    expect(within(refused).getByText(tr('sync.action.break_start'))).toBeTruthy();
    expect(within(refused).queryByTestId('retry-op')).toBeNull();
    expectNoRawKeys();
  });

  it('merged head: a queued break and a waiting task comment show together in the Sync queue; nothing reads "all synced"', async () => {
    const op = { operationId: 'op-bq', seq: 1, entity: 'attendance', entityId: 'att-1', op: 'ACTION', action: 'break_start', payload: {}, baseVersion: 2, status: 'QUEUED', attempts: 0, nextAttemptAt: 0,
      clientTime: '2026-12-22T08:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, dependsOn: null, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null } as unknown as Awaited<ReturnType<typeof engine.listOperations>>[number];
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    jest.spyOn(actions, 'queuedComments').mockResolvedValue([{ id: 'cm1', taskId: 't1', body: 'On my way', createdAt: '2026-12-22T08:01:00Z', state: 'WAITING', errorCode: null, errorDetails: null, sentAt: null }] as never);
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-comments')).toBeTruthy();
    expect(await screen.findByTestId('sync-comment-cm1')).toBeTruthy();
    const card = await screen.findByTestId('op-QUEUED');
    expect(within(card).getByText(tr('sync.action.break_start'))).toBeTruthy();
    expect(screen.queryByTestId('op-day-closed')).toBeNull();
    expectNoRawKeys();
  });

  it('simulator run L4: notification times follow the organization 24 h setting', async () => {
    useApp.setState({ bootstrap: boot({ orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays], timeFormat: 'HH:mm' } }) });
    setOrgFormat({ dateFormat: demoOrgSettings.dateFormat, timeFormat: 'HH:mm' });
    jest.spyOn(actions, 'loadNotifications').mockResolvedValue({ items: [note('n1', null)], nextCursor: null });
    render(<Notifications />);
    expect(await screen.findByTestId('notification-n1')).toHaveTextContent(new RegExp(formatDateTime('2026-12-21T09:00:00.000Z', lng).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(screen.getByTestId('notification-n1')).not.toHaveTextContent(/\b[AP]M\b/i);
    setOrgFormat({ dateFormat: demoOrgSettings.dateFormat, timeFormat: demoOrgSettings.timeFormat });
  });

  it('§11.12 files on hold while their module is off: neutral text, not an error', async () => {
    useApp.setState({ fileCounts: { pending: 2, failed: 0, missing: 0, held: 2 } });
    jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([]);
    render(<SyncCentre />);
    expect(await screen.findByText(tr('files.heldModule', { count: 2 }))).toBeTruthy();
    expect(screen.queryByTestId('sync-files-retry')).toBeNull();
    expectNoRawKeys();
  });

  it('§11.12 attendance flags as readable labels (CLOCK_SKEW, NO_DEVICE_TIME, AUTO_CHECKOUT_CAPPED; unknown as a general word)', async () => {
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'a1', date: TODAY, checkInAt: '2026-12-22T04:00:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({ flags: ['CLOCK_SKEW', 'NO_DEVICE_TIME', 'AUTO_CHECKOUT_CAPPED', 'NEW_SERVER_FLAG'] });
    render(<Attendance />);
    expect(await screen.findByTestId('attendance-flags')).toBeTruthy();
    for (const f of ['CLOCK_SKEW', 'NO_DEVICE_TIME', 'AUTO_CHECKOUT_CAPPED']) expect(screen.getByText(tr(`flags.${f}`))).toBeTruthy();
    // P10-I18N1: a code this build does not know reads as a word; the raw code is never on screen.
    expect(screen.getByText(tr('flags.OTHER'))).toBeTruthy();
    expect(screen.queryByText('NEW_SERVER_FLAG')).toBeNull();
    expect(bg('flag-CLOCK_SKEW')).toBe(buildTheme(scheme, null).warningBg);
  });

  it('clock-skew notice (L8): warning with how to fix it; hidden when the clock is right', async () => {
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    useApp.setState({ clockOffsetMs: 12 * 60_000 });
    const { unmount } = render(<Attendance />);
    expect(await screen.findByTestId('attendance-clock-skew')).toBeTruthy();
    expect(screen.getByText(tr('attendance.clockFix'))).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByTestId('attendance-clock-skew').props.style)?.borderColor).toBe(buildTheme(scheme, null).warning);
    expectNoRawKeys();
    unmount();
    useApp.setState({ clockOffsetMs: 0 });
    render(<Attendance />);
    await act(async () => undefined);
    expect(screen.queryByTestId('attendance-clock-skew')).toBeNull();
  });

  it('unplanned visit purpose sheet: purposes from the master in this language', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'c-5' });
    jest.spyOn(repos.customers, 'get').mockImplementation(async (id: string) => customers.find((c) => c.id === id) ?? null);
    jest.spyOn(repos.beats, 'forCustomer').mockResolvedValue([]);
    jest.spyOn(repos.visits, 'forCustomer').mockResolvedValue([]);
    jest.spyOn(actions, 'customerCustomFields').mockResolvedValue(null);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    render(<CustomerDetail />);
    expect(await screen.findByTestId('customer-profile')).toBeTruthy();
    await act(async () => fireEvent.press(await screen.findByTestId('customer-unplanned-visit')));
    expect(await screen.findByTestId('unplanned-purpose-start')).toBeTruthy();
    const order = demoMasters.find((m) => m.listKey === 'visit_purpose' && m.code === 'ORDER')!;
    expect(screen.getByText((order.labels as Record<string, string>)[lng]!)).toBeTruthy();
    expectNoRawKeys();
  });

  it('simulator part 2: an unplanned visit tapped before the purposes are read waits, then asks', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'c-5' });
    jest.spyOn(repos.customers, 'get').mockImplementation(async (id: string) => customers.find((c) => c.id === id) ?? null);
    jest.spyOn(repos.beats, 'forCustomer').mockResolvedValue([]);
    jest.spyOn(repos.visits, 'forCustomer').mockResolvedValue([]);
    jest.spyOn(actions, 'customerCustomFields').mockResolvedValue(null);
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    jest.mocked(repos.masters.list).mockImplementation(async (list: string) => {
      if (list === 'visit_purpose') await gate;
      return masterRows(list);
    });
    const create = jest.spyOn(actions, 'createUnplannedVisit').mockResolvedValue('v-new');
    render(<CustomerDetail />);
    expect(await screen.findByTestId('customer-profile')).toBeTruthy();
    await act(async () => fireEvent.press(await screen.findByTestId('customer-unplanned-visit')));
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByTestId('unplanned-purpose-start')).toBeNull();
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId('customer-unplanned-visit')).toBeEnabled());
    await act(async () => fireEvent.press(screen.getByTestId('customer-unplanned-visit')));
    expect(await screen.findByTestId('unplanned-purpose-start')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it('profile team row: counts for a manager; hidden without a team', async () => {
    useApp.setState({ bootstrap: { ...boot(), team: { hasTeam: true, directCount: 3, subtreeCount: 7 } } });
    const { unmount } = render(<Profile />);
    expect(await screen.findByTestId('profile-team')).toBeTruthy();
    expect(screen.getByText(tr('team.counts', { direct: 3, total: 7 }))).toBeTruthy();
    expect(bg('profile-team')).toBe(surface);
    // L6: a group icon, not the single-person one.
    expect(screen.getByTestId('profile-team').findAll((n) => n.props.name === 'team').length).toBeGreaterThan(0);
    expectNoRawKeys();
    unmount();
    useApp.setState({ bootstrap: { ...boot(), team: { hasTeam: false, directCount: 0, subtreeCount: 0 } } });
    render(<Profile />);
    expect(await screen.findByTestId('calendar-card')).toBeTruthy();
    expect(screen.queryByTestId('profile-team')).toBeNull();
  });
});

describe('review 2 #20: Sync says how many drafts of closed visits / plans were removed', () => {
  it('shows the count until OK', async () => {
    useApp.setState({ droppedDrafts: 2 });
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-drafts-dropped')).toBeTruthy();
    expect(screen.getByText(i18n.t('sync.draftsDropped', { count: 2 }))).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('sync-drafts-dropped-ok')));
    expect(screen.queryByTestId('sync-drafts-dropped')).toBeNull();
    expect(useApp.getState().droppedDrafts).toBe(0);
  });
});
