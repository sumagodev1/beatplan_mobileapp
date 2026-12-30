/**
 * P11-M102 / P11-M103 with the real store, sync engine and mock server: the organization publishes a new version of the
 * visit workflow while a visit is under way; Home and Beat show the same number as the list.
 */
import { render, screen, waitFor } from '@testing-library/react-native';
import { actions, api, engine, repos, todayStr, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap, WorkflowDef } from '../core/api/contracts';
import { getDb } from '../core/db/database';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n from '../i18n';
import BeatScreen from '../app/(app)/(tabs)/beat';
import Home from '../app/(app)/(tabs)/index';
import VisitScreen from '../app/(app)/visit/[id]';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
jest.mock('react-native-maps', () => ({ __esModule: true, default: () => null, Marker: () => null, Polyline: () => null, UrlTile: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
const demo = demoBootstrap as Bootstrap;
const v4 = demo.workflows.visit;
const NEW: Record<string, string> = { PLANNED: 'TO_VISIT', UNPLANNED: 'EXTRA', IN_PROGRESS: 'WORKING', COMPLETED: 'FINISHED' };
const v5: WorkflowDef = {
  states: v4.states.map((s) => ({ ...s, code: NEW[s.code] ?? s.code, labels: { ...s.labels, en: `New ${s.labels.en}` } })),
  transitions: v4.transitions.map((t) => ({ ...t, from: NEW[t.from] ?? t.from, to: NEW[t.to] ?? t.to })),
};
const published = (patch: Pick<Bootstrap, 'workflowVersions' | 'olderWorkflows'> & { visit?: WorkflowDef }) => {
  demo.workflows = { ...demo.workflows, visit: patch.visit ?? v4 };
  demo.workflowVersions = patch.workflowVersions;
  demo.olderWorkflows = patch.olderWorkflows;
};
async function readBootstrap() {
  useApp.setState({ online: true });
  const bootstrap = await api.bootstrap();
  useApp.setState({ online: false, bootstrap });
}
async function sync() {
  useApp.setState({ online: true });
  await actions.syncNow(true);
  useApp.setState({ online: false });
}
const newVisit = async () => actions.createUnplannedVisit((await repos.customers.list())[0]!.id, null);
const statusOf = async (id: string) => (await repos.visits.get(id))!.status;

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
  await actions.attendanceCheckIn(LOC);
  await actions.syncNow(true);
}, 60_000);
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  published({ workflowVersions: undefined, olderWorkflows: undefined });
  await stopApp();
});

describe('a new version is published while a visit is under way', () => {
  it('the visit goes on in its own states, offline too; a new visit begins in the newest', async () => {
    published({ workflowVersions: { visit: 4 }, olderWorkflows: undefined });
    await readBootstrap();
    const old = await newVisit();
    await sync();
    expect(await repos.visits.extras(old)).toMatchObject({ workflowVersion: 4, statusCategory: 'OPEN' });

    published({ visit: v5, workflowVersions: { visit: 5 }, olderWorkflows: { visit: [{ version: 4, definition: v4 }] } });
    await readBootstrap();
    useApp.setState({ online: false });
    await actions.checkInVisit(old, LOC);
    expect(await statusOf(old)).toBe('IN_PROGRESS');
    expect((await repos.visits.get(old))!.checkInLat).toBe(LOC.lat); // a state of work, in the visit's version
    const fresh = await newVisit();
    expect(await statusOf(fresh)).toBe('EXTRA');

    useLocalSearchParams.mockReturnValue({ id: old });
    render(<VisitScreen />);
    const name = v4.states.find((s) => s.code === 'IN_PROGRESS')!.labels.en!;
    await waitFor(() => expect(screen.getByTestId('visit-status')).toHaveTextContent(name));
    screen.unmount();

    await sync();
    expect((await engine.listOperations()).filter((o) => o.status !== 'SYNCED')).toEqual([]);
    expect(await repos.visits.extras(old)).toMatchObject({ workflowVersion: 4, statusCategory: 'IN_PROGRESS', status: 'IN_PROGRESS' });
    expect(await repos.visits.extras(fresh)).toMatchObject({ workflowVersion: 5, statusCategory: 'OPEN', status: 'EXTRA' });
  });

  it('a version the phone does not have: the bootstrap is read again once per contact, not when offline, until it is there', async () => {
    published({ visit: v5, workflowVersions: { visit: 5 }, olderWorkflows: undefined });
    await readBootstrap();
    const read = jest.spyOn(api, 'bootstrap');
    await sync();
    expect(read).toHaveBeenCalledTimes(1);
    await sync();
    expect(read).toHaveBeenCalledTimes(2);
    published({ visit: v5, workflowVersions: { visit: 5 }, olderWorkflows: { visit: [{ version: 4, definition: v4 }] } });
    await sync();
    expect(read).toHaveBeenCalledTimes(3);
    await sync();
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('Home and Beat', () => {
  type Row = { id: string; status: string; joint?: boolean; record: Record<string, unknown> };
  async function day(rows: Row[]) {
    const customers = await repos.customers.list();
    const me = useApp.getState().bootstrap!.user.id;
    await (await getDb()).runAsync('DELETE FROM visits', []);
    await (await getDb()).runAsync("DELETE FROM outbox WHERE entity = 'visit'", []);
    for (const [i, r] of rows.entries()) {
      await repos.visits.upsert({
        id: r.id, customerId: customers[i % customers.length]!.id, plannedDate: todayStr(), sequence: i + 1, status: r.status, outcome: null, notes: null, missedReason: null,
        checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, userId: r.joint ? 'somebody-else' : me,
      } as never);
      await repos.visits.setExtras(r.id, { status: r.status, flags: [], planItemId: `i-${r.id}`, ...r.record, ...(r.joint ? { participants: [{ userId: me, name: 'Me', role: 'JOINT' }] } : {}) });
    }
  }
  const ROWS: Row[] = [
    { id: 'old-done', status: 'COMPLETED', record: { workflowVersion: 4, statusCategory: 'DONE' } },
    { id: 'gone-done', status: 'LONG_GONE', record: { workflowVersion: 2, statusCategory: 'DONE' } },
    { id: 'open', status: 'TO_VISIT', record: { workflowVersion: 5, statusCategory: 'OPEN' } },
    { id: 'rejected', status: 'FINISHED', record: { workflowVersion: 5, statusCategory: 'DONE', planItemId: null, flags: ['UNPLANNED_REJECTED'] } },
    { id: 'extra', status: 'FINISHED', record: { workflowVersion: 5, statusCategory: 'DONE', planItemId: null } },
    { id: 'joined', status: 'FINISHED', joint: true, record: { workflowVersion: 5, statusCategory: 'DONE' } },
  ];
  beforeEach(async () => {
    published({ visit: v5, workflowVersions: { visit: 5 }, olderWorkflows: { visit: [{ version: 4, definition: v4 }] } });
    await readBootstrap();
    useApp.setState({ online: false });
    await day(ROWS);
  });

  it('show the same number, by the rule of the server: 2 of 3 planned and 1 unplanned', async () => {
    const text = '2 of 3 planned · +1 unplanned';
    render(<BeatScreen />);
    expect(await screen.findByText(new RegExp(text.replace('+', '\\+')))).toBeTruthy();
    screen.unmount();
    render(<Home />);
    await waitFor(() => expect(screen.getByTestId('stat-done')).toHaveTextContent(/3/));
    expect(screen.queryAllByText(new RegExp(text.replace('+', '\\+'))).length + screen.queryAllByLabelText(new RegExp(text.replace('+', '\\+'))).length).toBeGreaterThan(0);
    screen.unmount();
  });

  it('the list says what the figure leaves out: rejected and joined, seen and heard', async () => {
    render(<BeatScreen />);
    const card = await screen.findByTestId('visit-card-3');
    expect(screen.getByTestId('visit-rejected-3')).toHaveTextContent('Unplanned — rejected');
    expect(card.props.accessibilityLabel).toContain('Unplanned — rejected');
    expect(screen.getByTestId('visit-mark-3-closed')).toBeTruthy();
    expect(screen.getByTestId('visit-joint-5')).toHaveTextContent(i18n.t('visit.joint.badge'));
    expect(screen.getByTestId('visit-card-5').props.accessibilityLabel).toContain(i18n.t('visit.joint.badge'));
    expect(screen.getByTestId('visit-card-1').props.accessibilityLabel).toContain('Long gone'); // no name on the phone: words, never the code
    screen.unmount();
  });
});
