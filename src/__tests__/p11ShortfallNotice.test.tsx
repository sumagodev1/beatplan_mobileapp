/**
 * P11-M137: the notice `target.shortfall` (server be0da37) on the phone. The server writes the text in every language;
 * the texts below are what its own functions gave. The link says whose target of which period: my own opens that month
 * or week, somebody else's is said to be theirs (the phone has no such figures), an older notice opens my targets.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { RefreshControl } from 'react-native';
import NotificationsScreen from '../app/(app)/notifications';
import TargetsScreen from '../app/(app)/targets';
import { actions, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { ApiError } from '../core/api/types';
import { parseNotificationItems } from '../core/fieldwork/contract';
import { linkOf } from '../core/fieldwork/notifications';
import { handlePush, type OpenDeps } from '../core/push/openHandler';
import { parseMyTargets, targetSubject, type TargetPeriodKind } from '../core/targets';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';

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
  getFix: jest.fn(async () => null),
}));


const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const ME = demoBootstrap.user.id;
const EVENT = ['TARGET_SHORTFALL', 'target.shortfall'] as const;
const link = (params: Record<string, unknown>) => ({ route: 'targets', params }) as never;
const wire = (kind: TargetPeriodKind, type: Record<string, unknown> = { code: 'VISIT', labels: { en: 'Visit' }, unit: 'COUNT' }, actual = 30, target = 100) =>
  parseMyTargets({
    periodKind: kind, periodId: `per-${kind}`, periodStart: '2020-01-01', periodEnd: '2099-12-31', periodLabel: '', asOf: null,
    items: [{ typeCode: type.code, type, target, planned: null, actual, gap: null, achievementPct: 30 }],
  })!;
const kept = (kind: TargetPeriodKind) => ({ data: wire(kind), fetchedAt: 1 });
const open = async (params: Record<string, unknown>) => {
  useLocalSearchParams.mockReturnValue(params);
  render(<TargetsScreen />);
  await act(async () => undefined);
};
const boot = (over: Partial<Bootstrap>) => act(() => useApp.setState({ bootstrap: { ...demoBootstrap, ...over } as Bootstrap }));
let asked: jest.SpyInstance;

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  await act(async () => void (await i18n.changeLanguage('en')));
  useApp.setState({ session: 'signedIn', online: true, bootstrap: demoBootstrap, notificationsUnread: 0 });
  asked = jest.spyOn(actions, 'myTargets').mockImplementation(async (kind) => ({ cached: kept(kind) }));
});

describe('the tap', () => {
  const params = { periodId: 'per-WEEK', subjectKind: 'USER', subjectId: ME };
  it('the link keeps the period and the subject; an older notice without them opens the targets as before', () => {
    expect(linkOf(link(params), ...EVENT)).toEqual({ pathname: '/(app)/targets', params });
    expect(linkOf(link({}), ...EVENT)).toEqual({ pathname: '/(app)/targets' });
    expect(linkOf(link({ periodId: 5, subjectId: null, other: 'x' }), ...EVENT)).toEqual({ pathname: '/(app)/targets' });
  });
  it('a push without the internet: the same from its own data (params as text, as FCM sends them)', async () => {
    const navigate = jest.fn();
    const deps = {
      session: () => ({ signedIn: true, uid: null, blocked: false, online: false }),
      savePending: async () => undefined, markReadLater: async () => undefined, navigate,
    } as unknown as OpenDeps;
    await handlePush({ v: '1', kind: 'notification', notificationId: 'n', eventCode: EVENT[0], route: 'targets', params: JSON.stringify(params) }, deps);
    expect(navigate).toHaveBeenCalledWith({ pathname: '/(app)/targets', params });
  });
  it('whose target', () => {
    expect(targetSubject({ subjectKind: 'USER', subjectId: ME }, ME)).toBe('MINE');
    expect(targetSubject({ subjectId: undefined }, ME)).toBe('MINE');
    expect(targetSubject({ subjectKind: 'USER', subjectId: 'other' }, ME)).toBe('PERSON');
    expect(targetSubject({ subjectKind: 'USER', subjectId: 'other' }, undefined)).toBe('PERSON');
    expect(targetSubject({ subjectKind: 'NODE', subjectId: ME }, ME)).toBe('AREA');
    // half a subject, or a kind of a newer server: never my own, unless the id says so
    expect([{ subjectKind: 'USER' }, { subjectKind: 'TEAM' }, { subjectKind: 'TEAM', subjectId: 'x' }].map((p) => targetSubject(p, ME))).toEqual(['UNKNOWN', 'UNKNOWN', 'UNKNOWN']);
    expect(targetSubject({ subjectKind: 'TEAM', subjectId: ME }, ME)).toBe('MINE');
  });
});

describe('my own target', () => {
  const mine = (periodId: string) => open({ periodId, subjectKind: 'USER', subjectId: ME });
  const chosen = () => (screen.getByTestId('targets-kind-WEEK').props.accessibilityState?.selected || screen.getByTestId('targets-kind-WEEK').props.accessibilityState?.checked ? 'WEEK' : 'MONTH');
  it('this month: nothing else is asked', async () => {
    await mine('per-MONTH');
    expect(screen.getByTestId('target-row-VISIT')).toBeTruthy();
    expect(chosen()).toBe('MONTH');
    expect(asked.mock.calls.map((c) => c[0])).toEqual(['MONTH']);
    expect(screen.queryByTestId('targets-earlier')).toBeNull();
  });
  it('this week: the week is chosen, and stays the person\'s choice afterwards', async () => {
    await mine('per-WEEK');
    expect(chosen()).toBe('WEEK');
    expect(screen.queryByTestId('targets-earlier')).toBeNull();
    await act(async () => void fireEvent.press(screen.getByTestId('targets-kind-MONTH')));
    expect(chosen()).toBe('MONTH');
  });
  it('a period that is over: the current month, and that is said until the person chooses', async () => {
    await mine('per-old');
    expect(chosen()).toBe('MONTH');
    expect(screen.getByTestId('targets-earlier')).toHaveTextContent(i18n.t('targetNotice.earlier'));
    await act(async () => void fireEvent.press(screen.getByTestId('targets-kind-WEEK')));
    expect(screen.queryByTestId('targets-earlier')).toBeNull();
  });
  it.each(['MONTH', 'WEEK'])('one of the two answers failed (%s): the period could not be checked, and that is said', async (bad) => {
    asked.mockImplementation(async (kind) => (kind === bad ? { cached: kept(kind), error: new ApiError('NETWORK_ERROR', 'x', true) } : { cached: kept(kind) }));
    await mine('per-old');
    expect(screen.queryByTestId('targets-earlier')).toBeNull();
    expect(screen.getByTestId('targets-unchecked')).toHaveTextContent(i18n.t('targetNotice.unchecked'));
    expect(screen.getByTestId('target-row-VISIT')).toBeTruthy();
    await act(async () => void fireEvent.press(screen.getByTestId('targets-kind-WEEK')));
    expect(screen.queryByTestId('targets-unchecked')).toBeNull();
  });
  it.each(['en', 'hi', 'mr'])('offline and neither kept period is the one of the notice (%s): said; online again it is looked up', async (lng) => {
    await act(async () => void (await i18n.changeLanguage(lng)));
    useApp.setState({ online: false });
    asked.mockImplementation(async (kind) => ({ cached: { data: { ...wire(kind), periodId: 'before' }, fetchedAt: 1 }, error: new ApiError('NETWORK_ERROR', 'Offline', true) }));
    await mine('per-WEEK');
    expect(chosen()).toBe('MONTH');
    expect(screen.getByTestId('targets-unchecked')).toHaveTextContent(i18n.t('targetNotice.unchecked'));
    asked.mockImplementation(async (kind) => ({ cached: kept(kind) }));
    await act(async () => useApp.setState({ online: true }));
    expect(chosen()).toBe('WEEK');
    expect(screen.queryByTestId('targets-unchecked')).toBeNull();
  });
  it('online again and the period is over: that is said instead', async () => {
    useApp.setState({ online: false });
    asked.mockImplementation(async (kind) => ({ cached: kept(kind), error: new ApiError('NETWORK_ERROR', 'Offline', true) }));
    await mine('per-old');
    expect(screen.getByTestId('targets-unchecked')).toBeTruthy();
    asked.mockImplementation(async (kind) => ({ cached: kept(kind) }));
    await act(async () => useApp.setState({ online: true }));
    expect(screen.getByTestId('targets-earlier')).toBeTruthy();
    expect(screen.queryByTestId('targets-unchecked')).toBeNull();
  });
  it.each(['MONTH', 'WEEK'])('both answers failed and nothing is kept: "Retry" finds the period of the notice (%s)', async (want) => {
    asked.mockImplementation(async () => ({ cached: null, error: new ApiError('UNKNOWN', 'x', true) }));
    await mine(`per-${want}`);
    expect(screen.queryByTestId('targets-unchecked')).toBeNull();
    asked.mockImplementation(async (kind) => ({ cached: kept(kind) }));
    await act(async () => void fireEvent.press(screen.getByText(i18n.t('common.retry'))));
    expect(chosen()).toBe(want);
    expect(screen.queryByTestId('targets-unchecked')).toBeNull();
    expect(screen.queryByTestId('targets-earlier')).toBeNull();
  });
  it('pulling down looks again too: without an answer it stays unchecked, with one it is found', async () => {
    const pull = () => act(async () => void screen.UNSAFE_getByType(RefreshControl).props.onRefresh());
    asked.mockImplementation(async (kind) => ({ cached: { data: { ...wire(kind), periodId: 'before' }, fetchedAt: 1 }, error: new ApiError('UNKNOWN', 'x', true) }));
    await mine('per-WEEK');
    await pull();
    expect([chosen(), !!screen.queryByTestId('targets-unchecked')]).toEqual(['MONTH', true]);
    asked.mockImplementation(async (kind) => ({ cached: kept(kind) }));
    await pull();
    expect([chosen(), !!screen.queryByTestId('targets-unchecked')]).toEqual(['WEEK', false]);
  });
  it('offline: the kept week is found; with nothing kept the screen says so', async () => {
    useApp.setState({ online: false });
    await mine('per-WEEK');
    expect(chosen()).toBe('WEEK');
    screen.unmount();
    asked.mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'Offline', true) });
    await mine('per-WEEK');
    expect(screen.getByText(i18n.t('targets.offlineEmpty'))).toBeTruthy();
    expect(screen.queryByTestId('targets-unchecked')).toBeNull();
    expect(screen.queryByTestId('targets-earlier')).toBeNull();
  });
});

describe('somebody else\'s target', () => {
  const manager = (over: Partial<Bootstrap> = {}) =>
    boot({ permissions: ['target.record.view', 'visit.record.view', 'dashboard.team.view'], channels: ['MOBILE'], team: { hasTeam: true, directCount: 2, subtreeCount: 2 }, ...over } as never);
  const web = () => new RegExp(i18n.t('targetNotice.web'));
  it.each(['en', 'hi', 'mr'])('a person (%s): said, no figures of mine and none asked; my own on request', async (lng) => {
    await act(async () => void (await i18n.changeLanguage(lng)));
    await open({ periodId: 'per-MONTH', subjectKind: 'USER', subjectId: 'u-other' });
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(new RegExp(i18n.t('targetNotice.person')));
    expect(asked).not.toHaveBeenCalled();
    expect(screen.queryByTestId('target-row-VISIT')).toBeNull();
    await act(async () => void fireEvent.press(screen.getByTestId('targets-other-mine')));
    expect(screen.getByTestId('target-row-VISIT')).toBeTruthy();
  });
  it.each([['en', 'about Region targets'], ['hi', 'किसी रीजन के लक्ष्यों'], ['mr', 'लक्ष्यांबद्दल आहे']])('an area is called what the organization calls its team (%s)', async (lng, said) => {
    await act(async () => void (await i18n.changeLanguage(lng)));
    act(() => setTenantTerminology({ team: { en: 'Region', hi: 'रीजन', mr: 'रीजन' } }));
    await open({ subjectKind: 'NODE', subjectId: 'node-1' });
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(new RegExp(said));
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(new RegExp({ en: 'Region', hi: 'रीजन', mr: 'रीजन' }[lng]!));
    expect(screen.getByTestId('targets-other-text')).not.toHaveTextContent(/\{\{|_obl/);
    act(() => setTenantTerminology({}));
  });
  it.each(['en', 'hi', 'mr'])('a person without an id (%s): it is not known whose, no figures of mine, no person to open', async (lng) => {
    await act(async () => void (await i18n.changeLanguage(lng)));
    await open({ periodId: 'per-MONTH', subjectKind: 'USER' });
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(new RegExp(i18n.t('targetNotice.unknown')));
    expect(asked).not.toHaveBeenCalled();
    expect(screen.queryByTestId('targets-other-person')).toBeNull();
  });
  it('an area: said, no person to open', async () => {
    await open({ periodId: 'per-MONTH', subjectKind: 'NODE', subjectId: 'node-1' });
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(new RegExp(i18n.t('targetNotice.area')));
    expect(screen.queryByTestId('targets-other-person')).toBeNull();
  });
  it('the person\'s page and the team figures only for whoever may open them; the web only for whoever signs in there', async () => {
    await manager({ permissions: ['visit.record.create'], channels: ['WEB', 'MOBILE'] } as never);
    await open({ subjectKind: 'USER', subjectId: 'u-other' });
    expect(screen.queryByTestId('targets-other-person')).toBeNull();
    expect(screen.getByTestId('targets-other-text')).not.toHaveTextContent(web());
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(new RegExp(i18n.t('targetNotice.onlyNotice')));
    screen.unmount();
    await manager({ channels: ['WEB', 'MOBILE'] } as never);
    await open({ subjectKind: 'USER', subjectId: 'u-other' });
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(web());
    screen.unmount();
    await manager();
    await open({ subjectKind: 'USER', subjectId: 'u-other' });
    expect(screen.getByTestId('targets-other-text')).not.toHaveTextContent(web());
    expect(screen.getByTestId('targets-other-text')).toHaveTextContent(new RegExp(i18n.t('targetNotice.onlyNotice')));
    fireEvent.press(screen.getByTestId('targets-other-person'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/team/member/[userId]', params: { userId: 'u-other' } });
    screen.unmount();
    await open({ subjectKind: 'NODE', subjectId: 'node-1' });
    fireEvent.press(screen.getByTestId('targets-other-team'));
    expect(router.push).toHaveBeenLastCalledWith('/(app)/team-figures');
  });
  it('module off or no permission: their own screens, nothing asked', async () => {
    await boot({ permissions: [] });
    await open({ subjectKind: 'USER', subjectId: 'u-other' });
    expect(screen.queryByTestId('targets-other')).toBeNull();
    screen.unmount();
    await boot({ modules: demoBootstrap.modules.filter((m) => m !== 'targets') });
    await open({ subjectKind: 'USER', subjectId: ME });
    expect(screen.queryByTestId('targets-screen')).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('in the list', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'n', eventCode: EVENT[0], eventLabels: { en: 'Target shortfall', hi: 'लक्ष्य में कमी', mr: 'लक्ष्यातील तूट' }, templateKey: EVENT[1], title: 'Target shortfall', body: 'Asha Distance: 38.5 of 120 so far',
    titleLabels: { en: 'Target shortfall', hi: 'लक्ष्य में कमी', mr: 'लक्ष्यातील तूट' },
    bodyLabels: { en: 'Asha Distance: 38.5 of 120 so far', hi: 'Asha Distance: अब तक 120 में से 38.5', mr: 'Asha Distance: आतापर्यंत 120 पैकी 38.5' },
    link: { route: 'targets', params: { periodId: 'per-MONTH', subjectKind: 'USER', subjectId: 'u-other' } }, readAt: '2026-12-31T00:00:00Z', createdAt: '2026-12-31T02:30:00Z', ...over,
  });
  const show = async (...rows: unknown[]) => {
    jest.spyOn(actions, 'loadNotifications').mockResolvedValue({ items: parseNotificationItems(rows), nextCursor: null });
    render(<NotificationsScreen />);
    await act(async () => undefined);
  };
  it.each(['en', 'hi', 'mr'] as const)('the server\'s text of the phone\'s language (%s); the tap goes to the right targets', async (lng) => {
    await act(async () => void (await i18n.changeLanguage(lng)));
    const r = row({});
    await show(r);
    expect(screen.getByTestId('notification-n')).toHaveTextContent(new RegExp(`${r.titleLabels[lng]}.*${r.bodyLabels[lng]}`));
    await act(async () => void fireEvent.press(screen.getByTestId('notification-n')));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/targets', params: r.link.params });
  });
  it('an own text without the name is shown as sent; one of nothing but the name leaves no blank title and no code', async () => {
    const empty = { titleLabels: { en: '' }, bodyLabels: { en: '' }, title: ' ', body: '' };
    await show(
      row({ id: 'a', bodyLabels: { en: 'is behind on Distance' } }),
      row({ id: 'b', ...empty }),
      row({ id: 'c', ...empty, eventLabels: { en: EVENT[0] } }),
      row({ id: 'd', ...empty, eventLabels: null }),
    );
    expect(screen.getByTestId('notification-a')).toHaveTextContent(/is behind on Distance/);
    expect(screen.getByTestId('notification-b')).toHaveTextContent(/^Target shortfall/);
    for (const id of ['c', 'd']) {
      expect(screen.getByTestId(`notification-${id}`)).toHaveTextContent(new RegExp(`^${i18n.t('notifications.untitled')}`));
      expect(screen.getByTestId(`notification-${id}`)).not.toHaveTextContent(/TARGET_SHORTFALL/);
    }
  });
});
