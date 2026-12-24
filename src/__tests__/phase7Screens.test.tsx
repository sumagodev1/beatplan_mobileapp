/**
 * PHASE7_CONTRACT §8 mobile screens: customer list → detail (new fields, contacts, verification badge, beats, upcoming /
 * recent visits), add customer (GPS accuracy + retry, offline pre-check → duplicate sheet → create with reason / use
 * existing), Sync centre DUPLICATE_SUSPECTED resolution, Beat tab "My beats" + holiday banner, first-login profile
 * confirmation with a correction request, Profile work calendar. en / hi / mr with tenant terminology.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, engine, repos, useApp } from '../core/app';
import { demoBeats, demoBootstrap, demoCalendar, demoCustomers, demoEmployeeProfileFor, demoMasters, demoOrgSettings } from '../core/api/mockData';
import type { Bootstrap, Me } from '../core/api/contracts';
import { customerFromServer } from '../core/customers/record';
import { parseBeat, type Beat } from '../core/beats';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import type { MasterValue } from '../core/db/models';
import type { OutboxOperation } from '../core/sync/types';
import CustomersScreen from '../app/(app)/(tabs)/customers';
import CustomerDetail from '../app/(app)/customer/[id]';
import CustomerForm from '../app/(app)/customer-new';
import SyncCentre from '../app/(app)/(tabs)/sync';
import BeatScreen from '../app/(app)/(tabs)/beat';
import ProfileConfirm from '../app/(app)/profile-confirm';
import Profile from '../app/(app)/(tabs)/profile';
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

const { useLocalSearchParams, router } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock; router: { push: jest.Mock; replace: jest.Mock } };
const { getFix } = jest.requireMock('../core/location') as { getFix: jest.Mock };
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

describe('customers list and detail', () => {
  it('list shows the pending verification badge, filters by it and opens the detail', async () => {
    render(<CustomersScreen />);
    expect(await screen.findByText('Mahalaxmi Super Mart')).toBeTruthy();
    expect(screen.getAllByTestId('verification-pending')).toHaveLength(2);
    fireEvent.press(screen.getByTestId('customer-filter'));
    fireEvent.press(screen.getByTestId('customer-verification-filter-pending'));
    await waitFor(() => expect(screen.queryByText('Shree Ganesh Kirana')).toBeNull());
    fireEvent.press(screen.getByTestId('customer-card-c-5'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/customer/[id]', params: { id: 'c-5' } });
  });

  it('detail: fields, contacts, beats, upcoming and recent visits (offline data)', async () => {
    render(<CustomerDetail />);
    expect(await screen.findByTestId('customer-profile')).toBeTruthy();
    expect(screen.getByTestId('verification-pending')).toBeTruthy();
    expect(screen.getByText('Class B')).toBeTruthy();
    expect(screen.getByText('Mahesh Pawar')).toBeTruthy();
    expect(screen.getByText('Panchavati – Satpur')).toBeTruthy();
    expect(screen.getByTestId('customer-visit-v-up')).toBeTruthy();
    expect(screen.getByTestId('customer-visit-v-old')).toBeTruthy();
    expect(screen.getByText(/Accuracy ±16 m/)).toBeTruthy();
    expect(screen.getByTestId('customer-edit')).toBeTruthy();
  });

  it('detail of a customer not on the phone shows a clear state', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'nope' });
    render(<CustomerDetail />);
    expect(await screen.findByText(/is not on this phone/)).toBeTruthy();
  });

  it('detail in Marathi with tenant terminology', async () => {
    setTenantTerminology({ visits: { en: 'Calls', hi: 'कॉल', mr: 'कॉल' } });
    await setLang('mr');
    render(<CustomerDetail />);
    expect(await screen.findByText('पडताळणी बाकी')).toBeTruthy();
    expect(screen.getByText('पुढील कॉल')).toBeTruthy();
  });
});

describe('add customer', () => {
  beforeEach(() => useLocalSearchParams.mockReturnValue({}));

  it('captures GPS with accuracy (weak fix warned, retry offered)', async () => {
    render(<CustomerForm />);
    fireEvent.press(await screen.findByTestId('customer-location'));
    expect(await screen.findByTestId('customer-location-accuracy')).toBeTruthy();
    expect(screen.getByText('Accuracy ±150 m')).toBeTruthy();
    expect(screen.getByTestId('customer-location-weak')).toBeTruthy();
    expect(screen.getByText('Capture again')).toBeTruthy();
    getFix.mockResolvedValueOnce(null);
    fireEvent.press(screen.getByTestId('customer-location'));
    expect(await screen.findByTestId('customer-location-error')).toBeTruthy();
  });

  it('offline pre-check finds a duplicate → create with a reason (sent as duplicateOverride)', async () => {
    useApp.setState({ online: false });
    const find = jest.spyOn(actions, 'findCustomerDuplicates').mockResolvedValue([{ id: 'c-1', name: 'Shree Ganesh Kirana', code: 'OUT-0001', distanceM: 40, score: 1, matchedOn: ['phone'], outOfScope: false }]);
    const create = jest.spyOn(actions, 'createCustomer').mockResolvedValue('new-1');
    render(<CustomerForm />);
    fireEvent.changeText(await screen.findByTestId('customer-name'), 'Ganesh Kirana 2');
    fireEvent.changeText(screen.getByTestId('customer-phone'), '9822010000');
    fireEvent.press(screen.getByTestId('category-A'));
    fireEvent.press(screen.getByTestId('contact-add'));
    fireEvent.changeText(screen.getByTestId('contact-name-0'), 'Ganesh Shinde');
    expect(screen.getByTestId('customer-location-offline')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ name: 'Ganesh Kirana 2', phone: '9822010000' }));
    expect(await screen.findByTestId('duplicate-candidate-c-1')).toBeTruthy();
    expect(screen.getByText('Same phone')).toBeTruthy();
    fireEvent.press(screen.getByTestId('duplicate-create-anyway'));
    fireEvent.press(await screen.findByTestId('duplicate-reason-DIFFERENT_BRANCH'));
    await act(async () => fireEvent.press(screen.getByTestId('duplicate-create-confirm')));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Ganesh Kirana 2', category: 'A', contacts: [expect.objectContaining({ name: 'Ganesh Shinde', isPrimary: true })] }),
      { duplicateOverride: { reason: 'DIFFERENT_BRANCH', candidateIds: ['c-1'] } },
    );
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/(app)/customer/[id]', params: { id: 'new-1' } });
  });

  it('"use this one" opens the existing customer and saves nothing', async () => {
    jest.spyOn(actions, 'findCustomerDuplicates').mockResolvedValue([{ id: 'c-1', name: 'Shree Ganesh Kirana', code: null, distanceM: null, score: 1, matchedOn: ['taxId'], outOfScope: false }]);
    const create = jest.spyOn(actions, 'createCustomer');
    render(<CustomerForm />);
    fireEvent.changeText(await screen.findByTestId('customer-name'), 'Ganesh');
    fireEvent.press(screen.getByTestId('category-A'));
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    fireEvent.press(await screen.findByTestId('duplicate-use-c-1'));
    expect(create).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/(app)/customer/[id]', params: { id: 'c-1' } });
  });

  it('validates required fields, contacts and the custom visit frequency', async () => {
    const create = jest.spyOn(actions, 'createCustomer');
    render(<CustomerForm />);
    fireEvent.press(await screen.findByTestId('frequency-CUSTOM'));
    fireEvent.press(screen.getByTestId('contact-add'));
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    expect(screen.getByText('Enter a number of days from 1 to 365.')).toBeTruthy();
    expect(screen.getAllByText('This field is required.').length).toBeGreaterThan(0);
    expect(create).not.toHaveBeenCalled();
  });

  it('Android report 1 K10: Save without a category, scrolled far down, scrolls the category message into view', async () => {
    const { ScrollView } = jest.requireActual('react-native') as typeof import('react-native');
    const to = jest.spyOn(ScrollView.prototype as unknown as { scrollTo: (o: unknown) => void }, 'scrollTo').mockImplementation(() => undefined);
    try {
      const create = jest.spyOn(actions, 'createCustomer');
      render(<CustomerForm />);
      fireEvent.changeText(await screen.findByTestId('customer-name'), 'Ganesh Kirana');
      const layout = (id: string, y: number) => fireEvent(screen.getByTestId(id), 'layout', { nativeEvent: { layout: { x: 0, y, width: 300, height: 200 } } });
      layout('customer-part-basic', 40);
      layout('customer-part-category', 420);
      layout('customer-part-address', 900);
      await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
      await act(async () => new Promise((r) => setTimeout(r, 150)));
      expect(to).toHaveBeenCalledWith({ y: 420 - 12, animated: true });
      expect(create).not.toHaveBeenCalled();
      // the name missing too: the first part with an error (the name) comes first
      to.mockClear();
      fireEvent.changeText(screen.getByTestId('customer-name'), '');
      await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
      await act(async () => new Promise((r) => setTimeout(r, 150)));
      expect(to).toHaveBeenCalledWith({ y: 40 - 12, animated: true });
    } finally {
      to.mockRestore();
    }
  });

  it('edit fills the form and sends an update', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'c-2' });
    jest.spyOn(actions, 'findCustomerDuplicates').mockResolvedValue([]);
    const update = jest.spyOn(actions, 'updateCustomer').mockResolvedValue(true);
    render(<CustomerForm />);
    expect(await screen.findByDisplayValue('Om Sai General Stores')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('customer-city'), 'Nashik Road');
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    expect(update).toHaveBeenCalledWith('c-2', expect.objectContaining({ city: 'Nashik Road', name: 'Om Sai General Stores' }), { duplicateOverride: null });
  });

  it('PHASE10 #20: shop photos (camera) go with the new customer as CUSTOMER_PHOTO', async () => {
    const photo = { id: 'ph-1', purpose: 'CUSTOMER_PHOTO' as const, localUri: 'file:///ph-1.jpg', mime: 'image/jpeg', sizeBytes: 1000, sha256: 'x', parentType: 'customer' };
    const capture = jest.spyOn(actions, 'captureMedia').mockResolvedValue(photo);
    jest.spyOn(actions, 'findCustomerDuplicates').mockResolvedValue([]);
    const create = jest.spyOn(actions, 'createCustomer').mockResolvedValue('new-2');
    render(<CustomerForm />);
    fireEvent.changeText(await screen.findByTestId('customer-name'), 'Om Sai Stores');
    fireEvent.changeText(screen.getByTestId('customer-phone'), '9822010001');
    fireEvent.press(screen.getByTestId('category-A'));
    fireEvent.press(screen.getByTestId('contact-add'));
    fireEvent.changeText(screen.getByTestId('contact-name-0'), 'Om');
    await act(async () => fireEvent.press(screen.getByTestId('customer-photos-add-camera')));
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'CUSTOMER_PHOTO', source: 'camera', parentType: 'customer' }));
    expect(await screen.findByTestId('customer-photos-file-0')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('customer-save')));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Om Sai Stores' }), { duplicateOverride: null, photos: [photo] });
  });
});

describe('Sync centre: server duplicate', () => {
  const op: OutboxOperation = {
    operationId: 'op-dup', seq: 1, entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: { name: 'Ganesh Kirana 2' }, baseVersion: null,
    status: 'FAILED', attempts: 1, lastErrorCode: 'DUPLICATE_SUSPECTED', lastErrorMessage: 'dup',
    lastErrorDetails: { candidates: [{ id: 'c-1', name: 'Shree Ganesh Kirana', code: 'OUT-0001', distanceM: 20, score: 1, matchedOn: ['phone'], outOfScope: false }] },
    nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
  };
  it('shows the item under Issues with "Review and choose" (no plain retry) and resolves it', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    const resolve = jest.spyOn(actions, 'resolveCustomerDuplicate').mockResolvedValue(null);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(await screen.findByTestId('op-duplicate')).toBeTruthy();
    expect(screen.queryByTestId('retry-op')).toBeNull();
    fireEvent.press(screen.getByTestId('resolve-duplicate'));
    await act(async () => fireEvent.press(await screen.findByTestId('duplicate-use-c-1')));
    expect(resolve).toHaveBeenCalledWith('op-dup', { kind: 'USE_EXISTING', existingId: 'c-1' });
  });

  it('sim run 2 M2: two failed files and no operation → no "Everything is synced"; Issues counts them', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    jest.spyOn(actions, 'queuedComments').mockResolvedValue([] as never);
    jest.spyOn(actions, 'evidenceFiles').mockResolvedValue([]);
    useApp.setState({ fileCounts: { pending: 0, failed: 2, missing: 0, held: 0 } });
    try {
      render(<SyncCentre />);
      expect(await screen.findByTestId('sync-files-failed')).toBeTruthy();
      expect(screen.queryByTestId('all-synced')).toBeNull();
      expect(screen.getByTestId('sync-stat-failed')).toHaveTextContent(/2/);
    } finally {
      useApp.setState({ fileCounts: { pending: 0, failed: 0, missing: 0, held: 0 } });
    }
  });

  it('UI review M15: a redacted candidate (outOfScope) says so — never "null" — and create-with-reason sends only visible ids', async () => {
    const redacted: OutboxOperation = {
      ...op,
      lastErrorDetails: {
        candidates: [
          { id: 'c-1', name: 'Shree Ganesh Kirana', code: 'OUT-0001', distanceM: 20, score: 1, matchedOn: ['phone'], outOfScope: false },
          { id: null, name: null, code: null, distanceM: null, score: null, matchedOn: ['taxId'], outOfScope: true },
        ],
        hiddenMatches: 1,
      },
    };
    jest.spyOn(engine, 'listOperations').mockResolvedValue([redacted]);
    const resolve = jest.spyOn(actions, 'resolveCustomerDuplicate').mockResolvedValue(null);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(await screen.findByTestId('op-duplicate-hidden')).toBeTruthy();
    expect(screen.queryByText(/null/)).toBeNull();
    fireEvent.press(screen.getByTestId('resolve-duplicate'));
    expect(await screen.findByTestId('duplicate-candidate-hidden')).toBeTruthy();
    expect(screen.getAllByText(/A similar Customer exists that you can't see/).length).toBeGreaterThan(0);
    expect(screen.queryByTestId(/duplicate-use-hidden/)).toBeNull();
    fireEvent.press(screen.getByTestId('duplicate-create-anyway'));
    fireEvent.press(await screen.findByTestId('duplicate-reason-DIFFERENT_BRANCH'));
    await act(async () => fireEvent.press(screen.getByTestId('duplicate-create-confirm')));
    expect(resolve).toHaveBeenCalledWith('op-dup', { kind: 'CREATE_WITH_REASON', reason: 'DIFFERENT_BRANCH', candidateIds: ['c-1'] });
  });

  it('only redacted candidates, in Marathi: the hidden message, no "Use this one"', async () => {
    await setLang('mr');
    jest.spyOn(engine, 'listOperations').mockResolvedValue([{ ...op, lastErrorDetails: { candidates: [{ id: null, name: null, code: null, distanceM: null, score: null, matchedOn: ['phone'], outOfScope: true }] } }]);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(await screen.findByTestId('op-duplicate-hidden')).toBeTruthy();
    expect(screen.getByText(/तुम्ही पाहू शकत नाही/)).toBeTruthy();
    expect(screen.queryByText(/null/)).toBeNull();
  });
});

describe('Beat tab: my beats', () => {
  it('switches to assigned beats with the customer sequence (beat without preferred day is always today)', async () => {
    // Only the clock is pinned (a Wednesday: b-1 MON/THU and b-2 TUE/FRI are not today, b-3 has no preferred day).
    jest.useFakeTimers({
      now: new Date('2026-12-16T10:00:00'),
      doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'hrtime', 'performance'],
    });
    try {
      render(<BeatScreen />);
      fireEvent.press(await screen.findByTestId('beat-view-beats'));
      expect(await screen.findByTestId('beat-card-b-3')).toBeTruthy();
      expect(screen.getByTestId('beat-stop-c-1')).toBeTruthy(); // a single beat opens expanded
      fireEvent.press(screen.getByTestId('beat-span-week'));
      expect(await screen.findByTestId('beat-card-b-1')).toBeTruthy();
      expect(screen.getByTestId('beat-card-b-2')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });
  it('UI review M18: several beats are collapsed summaries; "Show stops" expands one (stops are list rows)', async () => {
    render(<BeatScreen />);
    fireEvent.press(await screen.findByTestId('beat-view-beats'));
    fireEvent.press(await screen.findByTestId('beat-span-week'));
    expect(await screen.findByTestId('beat-card-b-1')).toBeTruthy();
    const b1 = beats.find((b) => b.id === 'b-1')!;
    const first = b1.customers[0]!.customerId;
    expect(screen.queryByTestId(`beat-stop-${first}`)).toBeNull();
    fireEvent.press(screen.getByTestId('beat-toggle-b-1'));
    expect(await screen.findByTestId(`beat-stop-${first}`)).toBeTruthy();
    expect(screen.getByText('Hide stops')).toBeTruthy();
    fireEvent.press(screen.getByTestId('beat-toggle-b-1'));
    await waitFor(() => expect(screen.queryByTestId(`beat-stop-${first}`)).toBeNull());
  });
  it('UI review H4: the beat priority pill shows the `priority` master label, not the raw code', async () => {
    render(<BeatScreen />);
    fireEvent.press(await screen.findByTestId('beat-view-beats'));
    fireEvent.press(await screen.findByTestId('beat-span-week'));
    await screen.findByTestId('beat-card-b-1');
    const codes = new Set(beats.map((b) => b.priority).filter(Boolean));
    expect(codes.size).toBeGreaterThan(0);
    for (const code of codes) expect(screen.queryByText(String(code))).toBeNull();
    expect(screen.getAllByText(/^(High|Medium|Low)$/).length).toBeGreaterThan(0);
  });
  it('a holiday of the calendar shows a banner on the visits view', async () => {
    const cal = { ...demoCalendar(TODAY), holidays: [{ id: 'h-test', date: TODAY, name: 'Test Day', labels: { en: 'Test Day', hi: 'टेस्ट दिवस', mr: 'चाचणी दिवस' }, typeCode: 'NATIONAL', optional: false }] };
    useApp.setState({ bootstrap: boot({ calendar: cal }) });
    render(<BeatScreen />);
    expect(await screen.findByText('Today is a holiday: Test Day')).toBeTruthy();
  });
  it('without the beat planning module only the visits view is offered', async () => {
    useApp.setState({ bootstrap: boot({ modules: ['visits', 'customers'] }) });
    render(<BeatScreen />);
    await screen.findByTestId('beat-screen');
    expect(screen.queryByTestId('beat-view-beats')).toBeNull();
  });
});

describe('profile confirmation (first login)', () => {
  const me: Me = {
    user: { id: 'u-1', name: 'Rahul Patil', mobile: '9876543210', email: null, employeeCode: 'EMP-0001', profileConfirmedAt: null },
    tenant: { id: 't', name: 'Demo', orgCode: 'DEMO', status: 'ACTIVE', timezone: 'Asia/Kolkata' },
    channels: ['MOBILE'], roles: [], permissions: [], dataScope: 'OWN', scopesByPermission: {}, authzVersion: 1,
    employeeProfile: demoEmployeeProfileFor('u-1'),
  };
  beforeEach(() => useApp.setState({ me }));

  it('shows the profile from the organization and sends a correction request', async () => {
    const confirm = jest.spyOn(actions, 'confirmProfile').mockResolvedValue('CONFIRMED');
    jest.spyOn(actions, 'nextRoute').mockReturnValue('/(app)/(tabs)');
    render(<ProfileConfirm />);
    expect(await screen.findByText('Sales Officer')).toBeTruthy();
    expect(screen.getByText('Nashik Team 1')).toBeTruthy();
    fireEvent.press(screen.getByTestId('confirm-correction-toggle'));
    await act(async () => fireEvent.press(screen.getByTestId('confirm-profile')));
    expect(screen.getByText('Choose at least one item that is wrong.')).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('correction-field-gradeCode'));
    fireEvent.changeText(screen.getByTestId('correction-note'), 'My grade is G4 since April');
    await act(async () => fireEvent.press(screen.getByTestId('confirm-profile')));
    expect(confirm).toHaveBeenCalledWith({ name: 'Rahul Patil', correction: { fields: ['gradeCode'], note: 'My grade is G4 since April' } });
  });

  it('plain confirmation (Hindi) without a profile from the server', async () => {
    useApp.setState({ me: { ...me, employeeProfile: undefined } });
    const confirm = jest.spyOn(actions, 'confirmProfile').mockResolvedValue('QUEUED');
    jest.spyOn(actions, 'nextRoute').mockReturnValue('/(app)/(tabs)');
    await setLang('hi');
    render(<ProfileConfirm />);
    expect(await screen.findByTestId('confirm-profile-basic')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('confirm-profile')));
    expect(confirm).toHaveBeenCalledWith({ name: 'Rahul Patil' });
  });
});

describe('Profile: work calendar from the bootstrap (offline)', () => {
  it('shows shift, weekly offs and next holidays; hidden without a calendar', async () => {
    const { unmount } = render(<Profile />);
    expect(await screen.findByTestId('calendar-card')).toBeTruthy();
    // UI review M12: the demo organization uses a 12-hour clock ('hh:mm A').
    expect(screen.getByText(/09:30 am–06:30 pm/i)).toBeTruthy();
    expect(screen.getByTestId('calendar-weekly-offs')).toBeTruthy();
    unmount();
    useApp.setState({ bootstrap: boot({ calendar: undefined, orgSettings: undefined }) });
    render(<Profile />);
    expect(screen.queryByTestId('calendar-card')).toBeNull();
  });
  it('UI review M12: a 24-hour organization shows 09:30–18:30', async () => {
    useApp.setState({ bootstrap: boot({ orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays], timeFormat: 'HH:mm' } }) });
    render(<Profile />);
    expect(await screen.findByTestId('calendar-card')).toBeTruthy();
    expect(screen.getByText(/09:30–18:30/)).toBeTruthy();
  });
});

describe('PHASE7 §11.7: visit workflow v2 on the phone', () => {
  const visit = { id: 'v-1', customerId: 'c-5', plannedDate: TODAY, sequence: 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, syncStatus: 'SYNCED' as const };

  it('customer detail: "Start unplanned visit" with visit.unplanned.create → creates it and opens it', async () => {
    const create = jest.spyOn(actions, 'createUnplannedVisit').mockResolvedValue('v-new');
    render(<CustomerDetail />);
    expect(await screen.findByTestId('customer-profile')).toBeTruthy();
    await act(async () => fireEvent.press(await screen.findByTestId('customer-unplanned-visit')));
    // PHASE9 §6.3: with a visit_purpose list, an optional purpose is asked first (none chosen here).
    const start = screen.queryByTestId('unplanned-purpose-start');
    if (start) await act(async () => fireEvent.press(start));
    expect(create).toHaveBeenCalledWith('c-5', null);
    expect(router.push).toHaveBeenCalledWith('/(app)/visit/v-new');
  });

  it('UI review H4: the add form offers the `priority` master (chooser present)', async () => {
    render(<CustomerForm />);
    expect(await screen.findByTestId('priority-HIGH')).toBeTruthy();
  });

  it('customer detail: hidden without visit.unplanned.create', async () => {
    useApp.setState({ bootstrap: boot({ permissions: demoBootstrap.permissions.filter((p) => p !== 'visit.unplanned.create') }) });
    render(<CustomerDetail />);
    expect(await screen.findByTestId('customer-profile')).toBeTruthy();
    expect(screen.queryByTestId('customer-unplanned-visit')).toBeNull();
  });

  it('customer status is read from customer_status metadata (CLOSED shows inactive, no unplanned visit)', async () => {
    jest.spyOn(repos.customers, 'get').mockImplementation(async (id: string) => ({ ...customers.find((c) => c.id === id)!, status: 'CLOSED' }));
    render(<CustomerDetail />);
    expect(await screen.findByTestId('customer-inactive')).toBeTruthy();
    expect(screen.queryByTestId('customer-unplanned-visit')).toBeNull();
  });

  it('visit: cancel and request reschedule are named by the workflow; the reason is required and sent', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'v-1' });
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visit);
    const run = jest.spyOn(actions, 'runVisitAction').mockResolvedValue(undefined);
    render(<VisitScreen />);
    expect(await screen.findByText('Request reschedule')).toBeTruthy();
    fireEvent.press(screen.getByTestId('visit-action-cancel'));
    // UI review M17: a confirmation sheet, with the reason in it.
    expect(await screen.findByTestId('visit-action-form')).toBeTruthy();
    expect(screen.getByTestId('visit-action-confirm-body')).toBeTruthy();
    await act(async () => fireEvent.press(await screen.findByTestId('visit-action-submit')));
    expect(screen.getByText('Enter a reason.')).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('visit-comment'), 'Shop closed');
    await act(async () => fireEvent.press(screen.getByTestId('visit-action-submit')));
    expect(run).toHaveBeenCalledWith('v-1', 'cancel', 'Shop closed', null); // last: the position (§11.8.7; none in tests)
  });

  it('UI review M17: a transition without a required comment still asks for confirmation (never one tap)', async () => {
    const wf = demoBootstrap.workflows.visit;
    const relaxed = { ...wf, transitions: wf.transitions.map((tr) => (tr.action === 'cancel' ? { ...tr, reasonRequired: false, evidence: { ...(tr.evidence ?? {}), comment: false } } : tr)) };
    useApp.setState({ bootstrap: boot({ workflows: { ...demoBootstrap.workflows, visit: relaxed } as Bootstrap['workflows'] }) });
    useLocalSearchParams.mockReturnValue({ id: 'v-1' });
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visit);
    const run = jest.spyOn(actions, 'runVisitAction').mockResolvedValue(undefined);
    render(<VisitScreen />);
    fireEvent.press(await screen.findByTestId('visit-action-cancel'));
    expect(run).not.toHaveBeenCalled();
    expect(await screen.findByText('Reason (optional)')).toBeTruthy();
    fireEvent.press(screen.getByTestId('visit-action-form-cancel'));
    expect(run).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('visit-action-cancel'));
    await act(async () => fireEvent.press(await screen.findByTestId('visit-action-submit')));
    expect(run).toHaveBeenCalledWith('v-1', 'cancel', null, null);
  });

  it('visit in Hindi: action labels from the transition', async () => {
    await setLang('hi');
    useLocalSearchParams.mockReturnValue({ id: 'v-1' });
    jest.spyOn(repos.visits, 'get').mockResolvedValue(visit);
    render(<VisitScreen />);
    expect(await screen.findByText('रद्द करें')).toBeTruthy();
    expect(screen.getByText('पुनर्निर्धारण का अनुरोध करें')).toBeTruthy();
  });

  it('Sync: EVIDENCE_REQUIRED says what is missing and sends it again with the comment', async () => {
    const op: OutboxOperation = {
      operationId: 'op-ev', seq: 1, entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'cancel', payload: { status: 'CANCELLED' }, baseVersion: 1,
      status: 'FAILED', attempts: 1, lastErrorCode: 'EVIDENCE_REQUIRED', lastErrorMessage: 'x', lastErrorDetails: { missing: ['comment'] },
      nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
    };
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    const supply = jest.spyOn(actions, 'supplyVisitEvidence').mockResolvedValue(null);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(await screen.findByText('• Comment needed')).toBeTruthy();
    expect(screen.queryByTestId('retry-op')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('op-evidence-send')));
    expect(screen.getByText('Enter a comment.')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('op-evidence-comment'), 'Closed today');
    await act(async () => fireEvent.press(screen.getByTestId('op-evidence-send')));
    expect(supply).toHaveBeenCalledWith('op-ev', { comment: 'Closed today', location: null });
  });

  it('Sync: a missing GPS position is listed readably', async () => {
    const op: OutboxOperation = {
      operationId: 'op-gps', seq: 1, entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: 1,
      status: 'FAILED', attempts: 1, lastErrorCode: 'EVIDENCE_REQUIRED', lastErrorMessage: 'x', lastErrorDetails: { missing: ['gps'] },
      nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
    };
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-failed'));
    expect(await screen.findByText('• GPS location needed')).toBeTruthy();
    expect(screen.getByText('Add my location and send again')).toBeTruthy();
  });
});
