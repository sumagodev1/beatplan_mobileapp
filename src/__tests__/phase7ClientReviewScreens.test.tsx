/**
 * Phase 7 client code review (mobile) — screens: H3 organization day (My beats, holiday banner, unplanned visit date),
 * H2 unplanned visit waits for the phone-created customer, M1 "use existing" confirms discarding later edits, M3
 * left-scope issues (remove from phone / retry when back), M4 "waiting for the server" badge, L1/L2 contacts, L3
 * terminology, L5 beat labels, mobile tester: the visit action sheet's dismiss says "Close" (en / hi / mr).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, engine, repos, useApp } from '../core/app';
import { demoBeats, demoBootstrap, demoCalendar, demoCustomers, demoMasters, demoOrgSettings } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { customerFromServer } from '../core/customers/record';
import { parseBeat, type Beat } from '../core/beats';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { CUSTOMER_LEFT_SCOPE } from '../core/sync/types';
import type { MasterValue } from '../core/db/models';
import type { OutboxOperation } from '../core/sync/types';
import CustomerDetail from '../app/(app)/customer/[id]';
import CustomerForm from '../app/(app)/customer-new';
import SyncCentre from '../app/(app)/(tabs)/sync';
import BeatScreen from '../app/(app)/(tabs)/beat';
import VisitScreen from '../app/(app)/visit/[id]';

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

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const TODAY = orgDayOf(orgTimeZone(demoBootstrap));
const customers = demoCustomers().map((c) => ({ ...customerFromServer(c), syncStatus: 'SYNCED' as const }));
const beats = demoBeats().map((b) => parseBeat(b)!) as Beat[];
const masterRows = (list: string): MasterValue[] => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }));
const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({ ...demoBootstrap, orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays] }, calendar: demoCalendar(TODAY), ...over });

async function setLang(lng: string) {
  await act(async () => {
    await i18n.changeLanguage(lng);
  });
}

beforeAll(() => warmUpReactNative(), 30_000);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  setTenantTerminology({});
  await setLang('en');
  useLocalSearchParams.mockReturnValue({ id: 'c-5' });
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(), me: null, counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 } });
  jest.spyOn(repos.customers, 'list').mockResolvedValue(customers);
  jest.spyOn(repos.customers, 'get').mockImplementation(async (id: string) => customers.find((c) => c.id === id) ?? null);
  jest.spyOn(repos.customers, 'byIds').mockImplementation(async (ids: readonly string[]) => customers.filter((c) => ids.includes(c.id)));
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => masterRows(list));
  jest.spyOn(repos.beats, 'list').mockResolvedValue(beats);
  jest.spyOn(repos.beats, 'forCustomer').mockImplementation(async (id: string) => beats.filter((b) => b.customers.some((c) => c.customerId === id)));
  jest.spyOn(repos.visits, 'forCustomer').mockResolvedValue([
    { id: 'v-up', customerId: 'c-5', plannedDate: '2999-01-01', sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, syncStatus: 'SYNCED' },
    { id: 'v-old', customerId: 'c-5', plannedDate: '2026-01-05', sequence: 1, status: 'COMPLETED', outcome: 'ORDER', notes: null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 2, syncStatus: 'SYNCED' },
  ]);
  jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([]);
  jest.spyOn(actions, 'customerCustomFields').mockResolvedValue(null);
  jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
});


const FAKE_TIMERS_KEEP = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'hrtime', 'performance'] as const;
async function atClock<T>(iso: string, fn: () => Promise<T>): Promise<T> {
  jest.useFakeTimers({ now: new Date(iso), doNotFake: [...FAKE_TIMERS_KEEP] });
  try {
    return await fn();
  } finally {
    jest.useRealTimers();
  }
}
const withZone = (timezone: string, over: Partial<Bootstrap> = {}) => boot({ tenant: { ...demoBootstrap.tenant, timezone }, ...over });
const windowBeat = (from: string, to: string | null, labels?: Record<string, string>) =>
  parseBeat({ id: 'b-z', code: 'B-Z', name: 'Zone beat', labels, active: true, preferredDays: [], customerIds: ['c-1'], customers: [], assignments: [{ effectiveFrom: from, effectiveTo: to }] })!;

describe('H3: the organization day on the phone', () => {
  it('My beats at 20:00 UTC for an IST organization shows the window that starts tomorrow (UTC)', async () => {
    useApp.setState({ bootstrap: withZone('Asia/Kolkata') });
    jest.spyOn(repos.beats, 'list').mockResolvedValue([windowBeat('2026-12-17', null)]);
    await atClock('2026-12-16T20:00:00Z', async () => {
      render(<BeatScreen />);
      fireEvent.press(await screen.findByTestId('beat-view-beats'));
      expect(await screen.findByTestId('beat-card-b-z')).toBeTruthy();
    });
  });

  it('a beat is one spoken sentence only without "Show the stops" (no customers yet)', async () => {
    const beat = (id: string, ids: string[]) =>
      parseBeat({ id, code: `C-${id}`, name: `Beat ${id}`, active: true, preferredDays: [], customerIds: ids, customers: ids.map((customerId, i) => ({ customerId, sequence: i + 1 })), assignments: [{ effectiveFrom: '2026-12-01', effectiveTo: null }] })!;
    useApp.setState({ bootstrap: withZone('Asia/Kolkata') });
    jest.spyOn(repos.beats, 'list').mockResolvedValue([beat('empty', []), beat('full', ['c-1'])]);
    await atClock('2026-12-16T08:00:00Z', async () => {
      render(<BeatScreen />);
      fireEvent.press(await screen.findByTestId('beat-view-beats'));
      const empty = await screen.findByTestId('beat-spoken-empty');
      expect(empty).toHaveProp('accessible', true);
      expect(empty.props.accessibilityLabel).toMatch(/^Beat empty, C-empty, .*0/);
      expect(screen.getByTestId('beat-toggle-full')).toBeTruthy();
      expect(screen.queryByTestId('beat-spoken-full')).toBeNull();
    });
  });

  it('a New York organization at 03:00 UTC is still on the previous day (window ending that day shown)', async () => {
    useApp.setState({ bootstrap: withZone('America/New_York') });
    jest.spyOn(repos.beats, 'list').mockResolvedValue([windowBeat('2026-12-01', '2026-12-16')]);
    await atClock('2026-12-17T03:00:00Z', async () => {
      render(<BeatScreen />);
      fireEvent.press(await screen.findByTestId('beat-view-beats'));
      expect(await screen.findByTestId('beat-card-b-z')).toBeTruthy();
    });
  });

  it('the holiday banner follows the organization day; the visits list asks for that day', async () => {
    const cal = { ...demoCalendar('2026-12-17'), holidays: [{ id: 'h-z', date: '2026-12-17', name: 'Org Day', labels: { en: 'Org Day' }, typeCode: 'NATIONAL', optional: false }] };
    useApp.setState({ bootstrap: withZone('Asia/Kolkata', { calendar: cal }) });
    const list = jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([]);
    await atClock('2026-12-16T20:00:00Z', async () => {
      render(<BeatScreen />);
      expect(await screen.findByText('Today is a holiday: Org Day')).toBeTruthy();
    });
    expect(list).toHaveBeenCalledWith('2026-12-17', { mine: demoBootstrap.user.id });
  });

  it('an unplanned visit is planned for the organization day and waits for its customer\'s unsynced CREATE (H2)', async () => {
    const createOp: OutboxOperation = {
      operationId: 'op-cust', seq: 1, entity: 'customer', entityId: 'c-5', op: 'CREATE', payload: { name: 'x' }, baseVersion: null,
      status: 'FAILED', attempts: 1, lastErrorCode: 'DUPLICATE_SUSPECTED', nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
    };
    useApp.setState({ bootstrap: withZone('Asia/Kolkata') });
    jest.spyOn(engine, 'listOperations').mockResolvedValue([createOp]);
    const upsert = jest.spyOn(repos.visits, 'upsert').mockResolvedValue(undefined);
    const enqueue = jest.spyOn(engine, 'enqueue').mockImplementation(async (op) => ({ ...createOp, ...op, operationId: 'op-visit', status: 'QUEUED' }) as OutboxOperation);
    jest.spyOn(engine, 'syncNow').mockResolvedValue({ pushed: 0, accepted: 0, conflicts: 0, failed: 0, retrying: 0, pulled: 0, blocked: 0 });
    await atClock('2026-12-16T20:00:00Z', () => actions.createUnplannedVisit('c-5'));
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c-5', plannedDate: '2026-12-17' }));
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ entity: 'visit', op: 'CREATE', dependsOn: 'op-cust', payload: expect.objectContaining({ plannedDate: '2026-12-17' }) }));
  });

  it('customer detail splits upcoming / recent by the organization day', async () => {
    useApp.setState({ bootstrap: withZone('Asia/Kolkata') });
    jest.spyOn(repos.visits, 'forCustomer').mockResolvedValue([
      { id: 'v-t', customerId: 'c-5', plannedDate: '2026-12-17', sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, syncStatus: 'SYNCED' },
    ]);
    await atClock('2026-12-16T20:00:00Z', async () => {
      render(<CustomerDetail />);
      expect(await screen.findByTestId('customer-profile')).toBeTruthy();
    });
    expect(screen.getByText(/Upcoming/i)).toBeTruthy();
  });
});

describe('L5: beat names by language', () => {
  it('My beats shows the beat label of the language', async () => {
    await setLang('mr');
    jest.spyOn(repos.beats, 'list').mockResolvedValue([windowBeat('2020-01-01', null, { en: 'Zone beat', mr: 'झोन बीट' })]);
    render(<BeatScreen />);
    fireEvent.press(await screen.findByTestId('beat-view-beats'));
    expect(await screen.findByText('झोन बीट')).toBeTruthy();
  });
});

describe('M3: Sync — a customer that left the scope', () => {
  const op: OutboxOperation = {
    operationId: 'op-ls', seq: 3, entity: 'customer', entityId: 'c-77', op: 'UPDATE', payload: { address: 'Shop 5' }, baseVersion: 2,
    status: 'FAILED', attempts: 1, lastErrorCode: CUSTOMER_LEFT_SCOPE.code, lastErrorDetails: { reason: CUSTOMER_LEFT_SCOPE.reason, name: 'Laxmi Traders' },
    nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
  };
  it('no Retry while it is away; "Remove from phone" asks first (showing the change) and then removes it', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    const discard = jest.spyOn(actions, 'discardLeftScopeOp').mockResolvedValue(null);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(await screen.findByTestId('op-customer-left-scope')).toBeTruthy();
    expect(screen.queryByTestId('retry-op')).toBeNull();
    expect(screen.queryByTestId('retry-left-scope')).toBeNull();
    fireEvent.press(screen.getByTestId('discard-op'));
    expect(discard).not.toHaveBeenCalled();
    const [title, body, buttons] = alert.mock.calls[0]!;
    expect(title).toBe('Remove this change?');
    expect(body).toMatch(/Address: Shop 5/); // L2: readable field names
    act(() => (buttons as { style?: string; onPress?: () => void }[]).find((b) => b.style === 'destructive')!.onPress!());
    expect(discard).toHaveBeenCalledWith('op-ls');
  });

  it('once the customer is back on the phone, Retry sends it again', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([{ ...op, entityId: 'c-1' }]);
    const retry = jest.spyOn(actions, 'retryLeftScopeOp').mockResolvedValue(null);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    fireEvent.press(await screen.findByTestId('retry-left-scope'));
    expect(retry).toHaveBeenCalledWith('op-ls');
    expect(screen.queryByTestId('retry-op')).toBeNull();
  });
});

describe('simulator round 3: Sync — one issue per customer that left the list; the field names of a conflict; changes closed', () => {
  const lost = (id: string, seq: number, payload: Record<string, unknown>): OutboxOperation => ({
    operationId: id, seq, entity: 'customer', entityId: 'c-1', op: 'UPDATE', payload, baseVersion: 2,
    status: 'FAILED', attempts: 1, lastErrorCode: CUSTOMER_LEFT_SCOPE.code, lastErrorDetails: { reason: CUSTOMER_LEFT_SCOPE.reason, name: 'Laxmi Traders' },
    nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
  });
  it('three edits of a lost customer: one card, the issue count is 1, Retry sends all three in order', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([lost('e2', 5, { phone: '9' }), lost('e1', 4, { address: 'Shop 5' }), lost('e3', 6, { city: 'Nashik' })]);
    const retry = jest.spyOn(actions, 'retryLeftScopeOp').mockResolvedValue(null);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(await screen.findAllByTestId('op-customer-left-scope')).toHaveLength(1);
    expect(screen.getByTestId('sync-stat-failed')).toHaveTextContent(/1/);
    expect(screen.getByTestId('op-customer-left-scope-more')).toHaveTextContent(/^3 changes of this customer wait together/i);
    fireEvent.press(screen.getByTestId('retry-left-scope'));
    await waitFor(() => expect(retry.mock.calls.map((c) => c[0])).toEqual(['e1', 'e2', 'e3']));
  });

  it('an address conflict names the field', async () => {
    const c: OutboxOperation = {
      operationId: 'op-c', seq: 1, entity: 'customer', entityId: 'c-1', op: 'UPDATE', payload: { address: 'Shop 5' }, baseVersion: 2, status: 'CONFLICT', attempts: 1,
      serverRecord: { id: 'c-1', address: 'Shop 7', version: 3 }, nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
    };
    jest.spyOn(engine, 'listOperations').mockResolvedValue([c]);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-conflicts'));
    const line = await screen.findByTestId('conflict-field-address');
    expect(line).toHaveTextContent(/Address/);
    expect(line).toHaveTextContent(/Shop 7/);
    expect(line).toHaveTextContent(/Shop 5/);
  });

  it('changes closed after Keep server copy are said once, with an OK', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    act(() => useApp.setState({ closedObsolete: 1 }));
    render(<SyncCentre />);
    expect(await screen.findByTestId('sync-obsolete-notice')).toHaveTextContent(/1 waiting change was closed/);
    fireEvent.press(screen.getByTestId('sync-obsolete-ok'));
    expect(useApp.getState().closedObsolete).toBe(0);
    await waitFor(() => expect(screen.queryByTestId('sync-obsolete')).toBeNull());
  });
});

describe('M1: "use existing" with later edits on the phone', () => {
  const dup: OutboxOperation = {
    operationId: 'op-dup', seq: 1, entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: { name: 'Ganesh Kirana 2' }, baseVersion: null,
    status: 'FAILED', attempts: 1, lastErrorCode: 'DUPLICATE_SUSPECTED', lastErrorMessage: 'dup',
    lastErrorDetails: { candidates: [{ id: 'c-1', name: 'Shree Ganesh Kirana', code: 'OUT-0001', distanceM: 20, score: 1, matchedOn: ['phone'], outOfScope: false }] },
    nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
  };
  const later: OutboxOperation = { ...dup, operationId: 'op-upd', seq: 2, op: 'UPDATE', payload: { address: 'Shop 4' }, status: 'QUEUED', lastErrorCode: null, lastErrorDetails: null, dependsOn: 'op-dup' };
  it('says the later change will be discarded and asks again before choosing', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([dup, later]);
    const resolve = jest.spyOn(actions, 'resolveCustomerDuplicate').mockResolvedValue(null);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    fireEvent.press(await screen.findByTestId('resolve-duplicate'));
    fireEvent.press(await screen.findByTestId('duplicate-use-c-1'));
    expect(resolve).not.toHaveBeenCalled();
    expect(screen.getByText(/1 later change to this Customer .* discards it/)).toBeTruthy();
    fireEvent.press(screen.getByTestId('duplicate-use-back'));
    expect(screen.queryByTestId('duplicate-use-warning')).toBeNull();
    fireEvent.press(screen.getByTestId('duplicate-use-c-1'));
    await act(async () => fireEvent.press(screen.getByTestId('duplicate-use-confirm')));
    expect(resolve).toHaveBeenCalledWith('op-dup', { kind: 'USE_EXISTING', existingId: 'c-1' });
  });
});

describe('M4: a customer saved on the phone before the server named its verification state', () => {
  it('shows "waiting for the server", never a made-up state', async () => {
    jest.spyOn(repos.customers, 'get').mockImplementation(async (id: string) => ({ ...customers.find((c) => c.id === id)!, verificationStatus: null, verificationCategory: 'OPEN', verificationLabels: null }));
    render(<CustomerDetail />);
    expect(await screen.findByText('Waiting for the server to verify')).toBeTruthy();
  });
});

describe('L1 / L2 / L3: the customer form', () => {
  it('L2: editing keeps the stored main contact; "make main contact" moves it', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'c-2' });
    const c2 = customers.find((c) => c.id === 'c-2')!;
    jest.spyOn(repos.customers, 'get').mockResolvedValue({
      ...c2,
      contacts: [
        { id: 'k-a', name: 'Asha', phone: null, designation: null, email: null, isPrimary: false },
        { id: 'k-b', name: 'Bhim', phone: null, designation: null, email: null, isPrimary: true },
      ],
    });
    jest.spyOn(actions, 'findCustomerDuplicates').mockResolvedValue([]);
    const update = jest.spyOn(actions, 'updateCustomer').mockResolvedValue(true);
    render(<CustomerForm />);
    expect(await screen.findByDisplayValue('Bhim')).toBeTruthy();
    expect(screen.getByTestId('contact-make-primary-0')).toBeTruthy();
    expect(screen.queryByTestId('contact-make-primary-1')).toBeNull();
    fireEvent.changeText(screen.getByTestId('customer-city'), 'Nashik Road');
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    expect(update.mock.calls[0]![1].contacts.map((c) => [c.name, c.isPrimary])).toEqual([['Asha', false], ['Bhim', true]]);
    fireEvent.press(screen.getByTestId('contact-make-primary-0'));
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    expect(update.mock.calls[1]![1].contacts.map((c) => [c.name, c.isPrimary])).toEqual([['Asha', true], ['Bhim', false]]);
  });

  it('L2: a removed contact never moves another contact\'s error', async () => {
    useLocalSearchParams.mockReturnValue({});
    const nameError = i18n.t('validation.nameLength');
    render(<CustomerForm />);
    fireEvent.press(await screen.findByTestId('contact-add'));
    fireEvent.press(screen.getByTestId('contact-add'));
    fireEvent.changeText(screen.getByTestId('contact-name-0'), 'Asha');
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    expect(screen.getAllByText(nameError)).toHaveLength(1);
    // The empty second contact has the error; removing the first keeps it with that contact (now the only one).
    fireEvent.press(screen.getByTestId('contact-remove-0'));
    expect(screen.getByTestId('contact-name-0').props.value).toBe('');
    expect(screen.getAllByText(nameError)).toHaveLength(1);
  });

  it('L1: the contact cap and the weak-fix threshold come from the policy', async () => {
    useApp.setState({ bootstrap: boot({ policy: { ...demoBootstrap.policy, customer: { ...(demoBootstrap.policy.customer ?? {}), maxContacts: 1, weakAccuracyM: 500 } } as Bootstrap['policy'] }) });
    useLocalSearchParams.mockReturnValue({});
    render(<CustomerForm />);
    fireEvent.press(await screen.findByTestId('contact-add'));
    expect(screen.queryByTestId('contact-add')).toBeNull();
    // getFix (mocked) answers 150 m: weak only above 500 m now.
    await act(async () => fireEvent.press(screen.getByTestId('customer-location')));
    expect(await screen.findByTestId('customer-location-accuracy')).toBeTruthy();
    expect(screen.queryByTestId('customer-location-weak')).toBeNull();
  });

  it('L3: frequency and postal code labels follow the tenant terminology', async () => {
    setTenantTerminology({ visit: { en: 'Call' }, pin_code: { en: 'PIN code' } });
    render(<CustomerForm />);
    expect(await screen.findByText('Call frequency (Optional)')).toBeTruthy();
    expect(screen.getByText('PIN code (Optional)')).toBeTruthy();
  });
});

describe('mobile tester: the visit action sheet dismiss button', () => {
  const visit = { id: 'v-1', customerId: 'c-5', plannedDate: TODAY, sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, syncStatus: 'SYNCED' as const };
  it.each([['en', 'Close'], ['hi', 'बंद करें'], ['mr', 'बंद करा']])('%s: "Cancel visit" sheet is dismissed with "%s", not "Cancel"', async (lng, close) => {
    await setLang(lng);
    useLocalSearchParams.mockReturnValue({ id: 'v-1' });
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visit);
    render(<VisitScreen />);
    fireEvent.press(await screen.findByTestId('visit-action-cancel'));
    const dismiss = await screen.findByTestId('visit-action-form-cancel');
    expect(screen.getByText(close)).toBeTruthy();
    expect(dismiss).toBeTruthy();
  });
});
