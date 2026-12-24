/**
 * Review M16: manager lists are never cut off silently — every page is read, the team tree is asked for every level
 * (depth), a list the server had more of than the phone could read says so, and the person picker is searchable.
 */
import { fireEvent, render, screen } from '@testing-library/react-native';
import { createLiveTeamApi, LIST_PAGE_SIZE, MAX_PAGES, TEAM_DEPTH } from '../core/team/api';
import type { HttpClient } from '../core/api/http';
import { actions } from '../core/app';
import { PersonPicker } from '../ui/team';
import { ListCutNotice } from '../ui/fieldwork';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, useLocalSearchParams: jest.fn(() => ({})) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../core/db/database', () => ({ getDb: jest.fn(), wipeDatabase: jest.fn(), destroyDatabase: jest.fn() }));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

const uid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const person = (i: number, name = `Person ${i}`) => ({ userId: uid(i), name, employeeCode: `E${i}`, levelName: null, managerUserId: null, depth: 1 + (i % 5), directReports: 0, attendance: null, tracking: null, visits: null, tasks: null, exceptions: null, flags: [] });
const exc = (i: number) => ({ id: `x-${i}` });

function fakeHttp(handler: (path: string, query: Record<string, unknown>) => unknown) {
  const calls: { path: string; query: Record<string, unknown> }[] = [];
  const http = {
    request: async (path: string, opts: { query?: Record<string, unknown>; envelope?: boolean } = {}) => {
      calls.push({ path, query: opts.query ?? {} });
      return handler(path, opts.query ?? {});
    },
  } as unknown as HttpClient;
  return { http, calls };
}

beforeAll(() => warmUpReactNative(), 30_000);

describe('review M16: lists are read completely', () => {
  it('team live: every level (depth) and every page', async () => {
    const all = Array.from({ length: 450 }, (_, i) => person(i));
    const { http, calls } = fakeHttp((_p, q) => {
      const page = Number(q.page);
      return { generatedAt: 'x', root: { id: uid(999), name: 'Me' }, people: all.slice((page - 1) * 200, page * 200), total: all.length, page, pageSize: 200 };
    });
    const tree = await createLiveTeamApi(http).teamLive();
    expect(tree.people).toHaveLength(450);
    expect(calls.map((c) => c.query.page)).toEqual([1, 2, 3]);
    expect(calls.every((c) => c.query.depth === TEAM_DEPTH)).toBe(true);
    expect((tree as { truncated?: boolean }).truncated).toBe(false);
  });

  it('exceptions: pages until hasMore is false; a list longer than the bound is marked truncated', async () => {
    const { http, calls } = fakeHttp((_p, q) => {
      const page = Number(q.page);
      return { data: Array.from({ length: LIST_PAGE_SIZE }, (_, i) => exc((page - 1) * LIST_PAGE_SIZE + i)), pagination: { page, hasMore: page < 3, total: 300 } };
    });
    const list = await createLiveTeamApi(http).teamExceptions({ status: null } as never);
    expect(list.length).toBe(300);
    expect(calls).toHaveLength(3);
    expect((list as { truncated?: boolean }).truncated).toBeUndefined();

    const endless = fakeHttp((_p, q) => ({ data: Array.from({ length: LIST_PAGE_SIZE }, (_, i) => exc(Number(q.page) * 1000 + i)), pagination: { hasMore: true } }));
    const cut = await createLiveTeamApi(endless.http).teamExceptions({ status: null } as never);
    expect(endless.calls).toHaveLength(MAX_PAGES);
    expect((cut as { truncated?: boolean }).truncated).toBe(true);
  });

  it('a cut list says so on screen', () => {
    render(<ListCutNotice testID="cut" list={Object.assign([1, 2], { truncated: true })} />);
    expect(screen.getByTestId('cut')).toBeTruthy();
  });
});

describe('review M16: the person picker searches the whole tree', () => {
  it('filters by name or employee code; a person three levels down is reachable', async () => {
    const deep = { ...person(7, 'Asha Deep'), depth: 3, employeeCode: 'FS-77' };
    jest.spyOn(actions, 'teamLive').mockResolvedValue({ cached: { data: { generatedAt: 'x', root: { id: uid(999), name: 'Me' }, people: [person(1, 'Ravi'), person(2, 'Meena'), deep], total: 3, page: 1, pageSize: 3 }, fetchedAt: Date.now() } } as never);
    const pick = jest.fn();
    render(<PersonPicker visible title="Pick" onPick={pick} onClose={() => undefined} testID="pp" />);
    expect(await screen.findByTestId(`pp-${uid(1)}`)).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('pp-search'), 'fs-77');
    expect(screen.queryByTestId(`pp-${uid(1)}`)).toBeNull();
    fireEvent.press(screen.getByTestId(`pp-${uid(7)}`));
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ name: 'Asha Deep' }));
  });
});
