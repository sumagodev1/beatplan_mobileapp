/**
 * PHASE10 N.2 — navigation stubs for screens landing later in Phase 10 (gated exactly like the final screen),
 * hi / mr formatting (Latin digits, readable AM / PM) and role names from terminology.
 */
import { render, screen } from '@testing-library/react-native';
import i18n, { roleLabel, setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { useApp } from '../core/app';
import { demoBootstrap, FIELD_EMPLOYEE_PERMISSIONS } from '../core/api/mockData';
import { StubScreen } from '../ui/stubScreen';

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


beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  useApp.setState({ session: 'signedIn', online: true, bootstrap: { ...demoBootstrap, modules: [...(demoBootstrap.modules ?? []), 'tasks', 'expenses', 'dynamic_entities', 'gps_tracking'] } });
});
afterAll(() => i18n.changeLanguage('en'));

describe.each(MATRIX)('%s / %s', (lang, scheme) => {
  beforeEach(async () => {
    mockScheme = scheme;
    await i18n.changeLanguage(lang);
  });
  it.each(['tasks', 'expenses', 'leave', 'activity', 'settings'])('%s stub: header + empty state, no raw keys', (key) => {
    render(<StubScreen navKey={key} />);
    expect(screen.getByTestId(`stub-${key}`)).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('gating', () => {
  it('module off → module state, not the screen', () => {
    useApp.setState({ bootstrap: { ...demoBootstrap, modules: ['visits', 'attendance', 'customers'] } });
    render(<StubScreen navKey="expenses" />);
    expect(screen.queryByTestId('stub-expenses')).toBeNull();
  });
  it('no permission → permission-denied state', () => {
    useApp.setState({ bootstrap: { ...demoBootstrap, modules: [...(demoBootstrap.modules ?? []), 'dynamic_entities'], permissions: FIELD_EMPLOYEE_PERMISSIONS } });
    render(<StubScreen navKey="records" />);
    expect(screen.queryByTestId('stub-records')).toBeNull();
  });
  it('manager screens need a team', () => {
    useApp.setState({ bootstrap: { ...demoBootstrap, permissions: [...FIELD_EMPLOYEE_PERMISSIONS, 'gps.live.view'] } });
    render(<StubScreen navKey="team" />);
    expect(screen.queryByTestId('stub-team')).toBeNull();
  });
});

describe('role names from terminology (§11.1 role_<key>)', () => {
  afterEach(() => setTenantTerminology({}));
  it('uses the term in the language, else the server name', () => {
    setTenantTerminology({ role_field_employee: { en: 'Field Employee', hi: 'फील्ड कर्मचारी', mr: 'क्षेत्र कर्मचारी' } });
    expect(roleLabel({ key: 'FIELD_EMPLOYEE', name: 'Field Employee' }, 'mr')).toBe('क्षेत्र कर्मचारी');
    expect(roleLabel({ key: 'custom_1', name: 'Area Lead', templateKey: 'field_employee' }, 'hi')).toBe('फील्ड कर्मचारी');
    expect(roleLabel({ key: 'custom_2', name: 'Area Lead' }, 'hi')).toBe('Area Lead');
  });
});
