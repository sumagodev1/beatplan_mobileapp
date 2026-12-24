/**
 * PHASE10 (audit P10-S6): the comment thread on the assignee's task, unsent comments in the Sync centre, and "My
 * submissions" with the forms still on this phone.
 */
import { Alert, View, type AlertButton } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18n, { formatDate, formatDateTime } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen, smallTouchTargets, unlabelledButtons } from '../testing/screenMatrix';
import { actions, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { MOCK_SURVEY_FORM } from '../core/api/mockEntities';
import { ApiError } from '../core/api/types';
import type { Bootstrap } from '../core/api/contracts';
import { localSubmission, mergeSubmissions, type QueuedComment } from '../core/mine/reads';
import { TaskComments, WaitingComments } from '../ui/taskComments';
import FormSubmissions from '../app/(app)/form-submissions';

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
let mockUuidN = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${++mockUuidN}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const offline = new ApiError('NETWORK_ERROR', 'Offline', true);
const c = (id: string, state: QueuedComment['state'], over: Partial<QueuedComment> = {}): QueuedComment =>
  ({ id, taskId: 't1', body: `body ${id}`, createdAt: '2026-12-23T05:00:00Z', state, errorCode: null, errorDetails: null, sentAt: null, ...over });
const thread = (bodies: string[], fetchedAt = 1000) => ({ cached: { fetchedAt, data: { history: bodies.map((b, i) => ({ id: `s${i}`, kind: 'COMMENT', comment: b, actorName: 'Sneha', at: `2026-12-2${i}T05:00:00Z` })) } } }) as never;
const bump = () => act(() => useApp.setState((s) => ({ dataVersion: s.dataVersion + 1 })));
const t = (k: string, p?: Record<string, unknown>) => String(i18n.t(k, p));

beforeAll(async () => {
  await warmUpReactNative();
  await i18n.changeLanguage('en');
});
beforeEach(() => {
  jest.restoreAllMocks();
  router.push.mockClear();
  useApp.setState({ bootstrap: { ...demoBootstrap, permissions: ['task.record.execute', 'form.submission.create'] } as unknown as Bootstrap, online: true, session: 'signedIn' });
});

describe('task comments', () => {
  const ui = () => render(<TaskComments taskId="t1" lastComment="From the task" />);

  it('shows the thread and the comments on this phone, and saves a new one', async () => {
    jest.spyOn(actions, 'taskThread').mockResolvedValue(thread(['first', 'second']));
    jest.spyOn(actions, 'queuedComments').mockResolvedValue([c('w', 'WAITING')]);
    const add = jest.spyOn(actions, 'addTaskComment').mockResolvedValue(undefined);
    ui();
    expect(await screen.findByText('second')).toBeTruthy();
    expect(await screen.findByTestId('task-comment-state-w')).toHaveTextContent(t('status.QUEUED'), { exact: false });
    expect(screen.queryByTestId('task-last-comment')).toBeNull();
    fireEvent.changeText(screen.getByTestId('task-comment-input'), 'On my way');
    fireEvent.press(screen.getByTestId('task-comment-send'));
    await waitFor(() => expect(add).toHaveBeenCalledWith('t1', 'On my way'));
    await waitFor(() => expect(screen.getByTestId('task-comment-input').props.value).toBe(''));
  });

  it('a sent comment stays in view until the thread read after it has it, never twice', async () => {
    const read = jest.spyOn(actions, 'taskThread').mockResolvedValue(thread(['first'], 1000));
    const queue = jest.spyOn(actions, 'queuedComments').mockResolvedValue([c('w', 'WAITING')]);
    ui();
    await screen.findByTestId('task-comment-state-w');
    read.mockResolvedValue(thread(['first', 'body w'], 3000));
    queue.mockResolvedValue([c('w', 'SENT', { sentAt: 2000 })]);
    bump();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByText('body w')).toHaveLength(1));
    expect(screen.queryByTestId('task-comment-w')).toBeNull();
  });

  it('offline without a copy: the last comment of the task, and writing still works', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'taskThread').mockResolvedValue({ cached: null, error: offline });
    jest.spyOn(actions, 'queuedComments').mockResolvedValue([]);
    ui();
    expect(await screen.findByTestId('task-comments-offline')).toBeTruthy();
    expect(screen.getByText('From the task')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('task-comment-input'), 'x');
    expect(screen.getByTestId('task-comment-send').props.accessibilityState?.disabled).not.toBe(true);
  });

  it('error with retry, then empty; a refused comment gives its reason, retry and remove', async () => {
    const read = jest.spyOn(actions, 'taskThread').mockResolvedValue({ cached: null, error: new ApiError('INTERNAL_ERROR', '', true) });
    const queue = jest.spyOn(actions, 'queuedComments').mockResolvedValue([]);
    const retry = jest.spyOn(actions, 'retryTaskComment').mockResolvedValue(undefined);
    const discard = jest.spyOn(actions, 'discardTaskComment').mockResolvedValue(undefined);
    ui();
    const again = await screen.findByTestId('task-comments-retry');
    read.mockResolvedValue(thread([]));
    fireEvent.press(again);
    expect(await screen.findByTestId('task-comments-empty')).toBeTruthy();
    queue.mockResolvedValue([c('f', 'FAILED', { errorCode: 'NOT_FOUND' })]);
    bump();
    expect(await screen.findByTestId('task-comment-reason-f')).toHaveTextContent(t('errors.NOT_FOUND'));
    fireEvent.press(screen.getByTestId('task-comment-retry-f'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    fireEvent.press(screen.getByTestId('task-comment-discard-f'));
    expect(retry).toHaveBeenCalledWith('f');
    // round 5 (5): removing asks once more (the text is gone for good if the server does not have it)
    expect(discard).not.toHaveBeenCalled();
    (alert.mock.calls[0]![2] as AlertButton[]).find((b) => b.style === 'destructive')!.onPress!();
    expect(discard).toHaveBeenCalledWith('f');
  });

  it('Sync centre: lists unsent comments and opens the task', async () => {
    jest.spyOn(repos.fieldRecords, 'get').mockResolvedValue({ record: { title: 'Fix shelf' } } as never);
    render(<WaitingComments comments={[c('w', 'WAITING')]} />);
    expect(await screen.findByText('Fix shelf')).toBeTruthy();
    fireEvent.press(screen.getByTestId('sync-comment-open-w'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/tasks/[id]', params: { id: 't1' } });
  });
});

describe('my submissions', () => {
  const sub = (id: string, day: number, over: Record<string, unknown> = {}) =>
    ({ id, formKey: 'site_survey', formVersion: 1, operationId: null, data: { notes: `note ${id}` }, createdAt: `2026-12-${day}T05:00:00Z`, clientTime: null, formLabels: { en: 'Site survey' }, ...over });
  const waiting = { status: 'FAILED' as const, pendingAction: null, localOnly: true, lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: null, count: 1 };
  const page = (items: unknown[], nextCursor: string | null = null) => ({ cached: { data: { items, nextCursor }, fetchedAt: 5 } }) as never;
  let local: unknown[] = [];
  beforeEach(() => {
    local = [];
    jest.spyOn(actions, 'submissionRows').mockImplementation(async (server) => mergeSubmissions(server, local as never) as never);
    jest.spyOn(actions, 'formFor').mockResolvedValue(MOCK_SURVEY_FORM as never);
    jest.spyOn(repos.masters, 'list').mockResolvedValue([]);
  });

  it('review 2 no. 22: a form the phone does not have is asked for once, not on every change of local data', async () => {
    const look = jest.spyOn(actions, 'formFor').mockResolvedValue(null);
    const read = jest.spyOn(actions, 'mySubmissions').mockResolvedValue(page([sub('s1', 21), sub('s2', 20)]));
    render(<FormSubmissions />);
    await screen.findByTestId('submission-s1');
    await waitFor(() => expect(look).toHaveBeenCalled());
    const asked = look.mock.calls.length;
    for (let n = 0; n < 3; n++) await act(async () => useApp.setState((s) => ({ dataVersion: s.dataVersion + 1 })));
    expect(jest.mocked(actions.submissionRows).mock.calls.length).toBeGreaterThan(3);
    expect(look).toHaveBeenCalledTimes(asked);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('server and phone in one list; a tap shows the answers', async () => {
    local = [{ item: sub('p1', 22, { formLabels: null }), sync: waiting }, { item: sub('s1', 21), sync: null }];
    jest.spyOn(actions, 'mySubmissions').mockResolvedValue(page([sub('s1', 21)]));
    render(<FormSubmissions />);
    expect(await screen.findByTestId('submission-sync-p1-FAILED')).toBeTruthy();
    expect(screen.getAllByTestId('submission-s1')).toHaveLength(1);
    fireEvent.press(screen.getByTestId('submission-s1'));
    expect(await screen.findByText('note s1')).toBeTruthy();
  });

  it('simulator part 2: each names its {{customer}} (from this phone, offline too); one without a customer names none', async () => {
    jest.spyOn(repos.customers, 'get').mockImplementation(async (id: string) => (id === 'c-1' ? ({ id, name: 'Shree Kirana' } as never) : null));
    local = [{ item: localSubmission({ formKey: 'site_survey', values: { notes: 'n' }, customerId: 'c-1', createdAt: '2026-12-22T05:00:00Z' }, 'p1'), sync: waiting }];
    jest.spyOn(actions, 'mySubmissions').mockResolvedValue(page([sub('s1', 21, { customerId: 'c-1' }), sub('s2', 20, { customerId: 'c-gone' }), sub('s3', 19)]));
    render(<FormSubmissions />);
    expect(await screen.findByTestId('submission-customer-s1')).toHaveTextContent('Shree Kirana');
    expect(screen.getByTestId('submission-customer-p1')).toHaveTextContent('Shree Kirana');
    expect(screen.getByTestId('submission-s1').props.accessibilityLabel).toContain('Shree Kirana');
    expect(screen.queryByTestId('submission-customer-s2')).toBeNull();
    expect(screen.queryByTestId('submission-customer-s3')).toBeNull();
  });

  it('simulator round 3: the server names the {{customer}} the phone does not have; date and time are separate pieces', async () => {
    jest.spyOn(repos.customers, 'get').mockResolvedValue(null);
    jest.spyOn(actions, 'mySubmissions').mockResolvedValue(page([sub('s1', 21, { customerId: 'c-far', customerName: 'Laxmi Traders' })]));
    render(<FormSubmissions />);
    expect(await screen.findByTestId('submission-customer-s1')).toHaveTextContent('Laxmi Traders');
    const when = screen.getByTestId('submission-when-s1');
    // the date is one piece that shrinks to fit its line (never "21/12/202" + "6"), the time another
    const date = within(when).getByText(formatDate('2026-12-21T05:00:00Z', 'en'));
    expect(date.props.numberOfLines).toBe(1);
    expect(date.props.adjustsFontSizeToFit).toBe(true);
    expect(when.props.accessibilityLabel).toBe(formatDateTime('2026-12-21T05:00:00Z', 'en'));
  });

  it('earlier pages', async () => {
    jest.spyOn(actions, 'mySubmissions').mockResolvedValue(page([sub('s1', 21)], 'n'));
    const more = jest.spyOn(actions, 'moreSubmissions').mockResolvedValue({ items: [sub('s0', 11)] as never, nextCursor: null });
    render(<FormSubmissions />);
    fireEvent.press(await screen.findByTestId('submissions-more'));
    expect(await screen.findByTestId('submission-s0')).toBeTruthy();
    expect(more).toHaveBeenCalledWith('n');
    expect(screen.queryByTestId('submissions-more')).toBeNull();
  });

  it('empty, error with retry, offline with only the phone copies, and no permission', async () => {
    const read = jest.spyOn(actions, 'mySubmissions').mockResolvedValue(page([]));
    let v = render(<FormSubmissions />);
    expect(await screen.findByText(t('fieldScreens.forms.none'))).toBeTruthy();
    v.unmount();
    read.mockResolvedValue({ cached: null, error: new ApiError('INTERNAL_ERROR', '', true) });
    v = render(<FormSubmissions />);
    expect(await screen.findByText(t('errors.INTERNAL_ERROR'))).toBeTruthy();
    v.unmount();
    local = [{ item: sub('p1', 22), sync: waiting }];
    useApp.setState({ online: false });
    read.mockResolvedValue({ cached: null, error: offline });
    v = render(<FormSubmissions />);
    expect(await screen.findByTestId('submissions-phone-only')).toBeTruthy();
    expect(screen.getByTestId('submission-p1')).toBeTruthy();
    v.unmount();
    useApp.setState({ bootstrap: { ...demoBootstrap, permissions: [] } as unknown as Bootstrap });
    read.mockClear();
    render(<FormSubmissions />);
    expect(screen.queryByTestId('submissions-screen')).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it.each(MATRIX)('%s / %s: no raw keys, labelled, large enough targets', async (lng, scheme) => {
    mockScheme = scheme;
    await act(async () => void (await i18n.changeLanguage(lng)));
    local = [{ item: sub('p1', 22, { formLabels: null }), sync: waiting }];
    jest.spyOn(actions, 'mySubmissions').mockResolvedValue(page([sub('s1', 21)], 'n'));
    jest.spyOn(actions, 'taskThread').mockResolvedValue(thread(['a']));
    jest.spyOn(actions, 'queuedComments').mockResolvedValue([c('f', 'FAILED', { errorCode: 'NOT_FOUND' }), c('w', 'WAITING')]);
    jest.spyOn(repos.fieldRecords, 'get').mockResolvedValue(null);
    render(<View><FormSubmissions /><TaskComments taskId="t1" lastComment={null} /><WaitingComments comments={[c('q', 'WAITING')]} /></View>);
    await screen.findByTestId('submission-p1');
    await screen.findByTestId('task-comment-f');
    expect(rawKeysOnScreen()).toEqual([]);
    expect(unlabelledButtons()).toEqual([]);
    expect(smallTouchTargets()).toEqual([]);
    await act(async () => void (await i18n.changeLanguage('en')));
    mockScheme = 'light';
  });
});
