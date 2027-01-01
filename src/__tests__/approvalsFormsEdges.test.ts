/**
 * PHASE6_CONTRACT §8 / §11.6 / §11.8.4 edge cases on the phone: approval helpers (pending gate, title fallback, ALL
 * steps, every §11.6 error reason mapped to STALE / REFUSED / RETRY, reason limits), status / history / approver-reason
 * labels in en / hi / mr (REROUTED nesting, unknown newer codes), the record summary used when a form cannot be rendered,
 * and the renderer's option helpers (master sources, multi-value lookups, dependent lists).
 */
import {
  approvalErrorReason, canTake, decisionFailure, isPending, parseApprovalDetail, parseInboxPage, reasonError, REASON_MAX,
} from '../core/approvals';
import { ApiError } from '../core/api/types';
import { evaluate, isMultiValue, masterKeyOf, masterOptions, optionsOf } from '../core/forms/engine';
import { parentFieldOf, type FormField, type FormSchema } from '../core/forms/types';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import { approvalStatusLabel, approverReasonText, historyActionLabel, untitledRequest } from '../ui/approvals';
import { fieldInfoFromRaw, humanizeKey, recordSummary } from '../ui/forms/recordSummary';

// The record summary formats through the renderer: the same native-module mocks as formRenderer.test.tsx.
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
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));

const err = (code: string, details?: unknown, status = 409) => new ApiError(code as never, 'x', false, details, status);
const item = (over: Record<string, unknown> = {}) => ({
  id: 'r-1',
  title: 'AT-1 – Laptop',
  entityKey: 'asset',
  recordId: 'rec-1',
  action: 'issue',
  fromState: 'REQUESTED',
  toState: 'ISSUED',
  status: 'PENDING',
  requester: { id: 'u-1', name: 'Field User' },
  ruleKey: 'asset_high',
  step: { index: 1, count: 2, mode: 'ALL', dueAt: null, overdue: false },
  mine: { via: 'ROUTE', delegatedFrom: null },
  version: 2,
  createdAt: '2026-12-16T09:00:00Z',
  updatedAt: '2026-12-16T09:00:00Z',
  ...over,
});

afterAll(async () => {
  await i18n.changeLanguage('en');
});

describe('approval helpers', () => {
  it('only PENDING requests can be acted on, whatever the detail says', () => {
    const can = { approve: true, reject: true, return: true, delegate: false, comment: true, cancel: false };
    for (const status of ['APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED', 'SOMETHING_NEW']) {
      expect(isPending({ status })).toBe(false);
      expect(canTake({ status, mine: { via: 'ROUTE', delegatedFrom: null } }, { can }, 'APPROVE')).toBe(false);
    }
    // detail answers per action; RETURN only when the server allows it
    const only = { ...can, return: false };
    expect(canTake({ status: 'PENDING', mine: null }, { can: only }, 'RETURN')).toBe(false);
    expect(canTake({ status: 'PENDING', mine: null }, { can: only }, 'REJECT')).toBe(true);
    // inbox item alone: my part in the current step decides
    expect(canTake({ status: 'PENDING', mine: null }, null, 'APPROVE')).toBe(false);
  });

  it('ALL steps and unknown fields parse; a step with a broken shape falls back instead of dropping the item', () => {
    const page = parseInboxPage([item(), item({ id: 'r-2', step: 'broken', mine: 5, status: 7 }), { title: 'no id' }, null]);
    expect(page.items.map((i) => i.id)).toEqual(['r-1', 'r-2']);
    expect(page.dropped).toBe(2);
    expect(page.items[0]!.step).toMatchObject({ index: 1, count: 2, mode: 'ALL' });
    expect(page.items[1]).toMatchObject({ step: { index: 0, count: 0, mode: 'ANY' }, mine: null, status: 'PENDING' });
    expect(parseInboxPage({ data: [] })).toEqual({ items: [], nextCursor: null, dropped: 0 });
  });

  it('detail: escalated / delegated / removed approvers and REROUTED reasons survive parsing', () => {
    const d = parseApprovalDetail({
      ...item(),
      steps: [
        {
          index: 0,
          mode: 'ALL',
          status: 'PENDING',
          startedAt: '2026-12-16T09:00:00Z',
          dueAt: '2026-12-16T10:00:00Z',
          escalationLevel: 1,
          approvers: [
            { userId: 'm', name: 'Manager', status: 'PENDING', via: 'ROUTE', delegatedFrom: null, reason: { code: 'LEVELS_UP', params: { levels: 1 } }, decidedAt: null },
            { userId: 'a', name: 'Admin', status: 'PENDING', via: 'ESCALATED', delegatedFrom: null, reason: { code: 'ESCALATED', params: { to: 'FALLBACK' } }, decidedAt: null },
            { userId: 'd', name: 'Deputy', status: 'REMOVED', via: 'DELEGATED', delegatedFrom: { id: 'm', name: 'Manager' }, reason: { code: 'DELEGATED', params: { fromUserId: 'm' } }, decidedAt: null },
            { userId: 'x', name: 'X', status: 'PENDING', via: 'REROUTED', delegatedFrom: null, reason: { code: 'REROUTED', params: { cause: 'NODE_REMOVED', previous: { code: 'LEVELS_UP', params: {} } } }, decidedAt: null },
          ],
        },
      ],
      history: [{ id: 'h', action: 'ESCALATE', stepIndex: 0, actor: null, onBehalfOf: null, comment: null, details: { cause: 'SLA', level: 1 }, createdAt: '' }],
      can: { approve: true },
    });
    expect(d.steps[0]!.escalationLevel).toBe(1);
    expect(d.steps[0]!.approvers.map((a) => `${a.via}:${a.status}`)).toEqual(['ROUTE:PENDING', 'ESCALATED:PENDING', 'DELEGATED:REMOVED', 'REROUTED:PENDING']);
    expect(d.history[0]).toMatchObject({ action: 'ESCALATE', actor: null });
    expect(d.can).toMatchObject({ approve: true, reject: false, return: false });
    expect(d.record).toBeNull();
  });

  it('every §11.6 reason maps to STALE / REFUSED; no answer → RETRY; reasons with the wrong code are not trusted', () => {
    expect(decisionFailure(err('CONFLICT', { reason: 'ALREADY_DECIDED', status: 'APPROVED' }))).toBe('STALE');
    expect(decisionFailure(err('CONFLICT', { reason: 'REQUEST_CHANGED', currentVersion: 3 }))).toBe('STALE');
    expect(decisionFailure(err('CONFLICT', { reason: 'OPERATION_ID_REUSED' }))).toBe('REFUSED');
    expect(decisionFailure(err('CONFLICT', { reason: 'NO_APPROVER', ruleKey: 'r' }))).toBe('REFUSED');
    for (const reason of ['NOT_APPROVER', 'SELF_APPROVAL_FORBIDDEN', 'NOT_REQUESTER']) expect(decisionFailure(err('FORBIDDEN', { reason }, 403))).toBe('REFUSED');
    expect(decisionFailure(err('MODULE_NOT_ENABLED', { key: 'approvals' }, 403))).toBe('REFUSED');
    expect(decisionFailure(err('VALIDATION_FAILED', [{ path: 'comment', code: 'REQUIRED' }], 400))).toBe('REFUSED');
    expect(decisionFailure(err('INTERNAL', undefined, 503))).toBe('RETRY');
    expect(decisionFailure(err('RATE_LIMITED', undefined, 429))).toBe('RETRY');
    expect(decisionFailure(new Error('socket hang up'))).toBe('RETRY');
    // a FORBIDDEN reason under CONFLICT (or the reverse) is not one of §11.6's
    expect(approvalErrorReason(err('CONFLICT', { reason: 'NOT_APPROVER' }))).toBeNull();
    expect(approvalErrorReason(err('FORBIDDEN', { reason: 'ALREADY_DECIDED' }, 403))).toBeNull();
    expect(approvalErrorReason(err('CONFLICT', [{ reason: 'ALREADY_DECIDED' }]))).toBeNull();
  });

  it('reason: trimmed, required for reject / return only, limit inclusive', () => {
    expect(reasonError('REJECT', '   ')).toBe('REQUIRED');
    expect(reasonError('RETURN', '\n')).toBe('REQUIRED');
    expect(reasonError('APPROVE', '')).toBeNull();
    expect(reasonError('REJECT', 'x'.repeat(REASON_MAX))).toBeNull();
    expect(reasonError('REJECT', ` ${'x'.repeat(REASON_MAX)} `)).toBeNull();
    expect(reasonError('APPROVE', 'x'.repeat(REASON_MAX + 1))).toBe('TOO_LONG');
  });

  it('a request without a title: its kind, person and days as far as known, never a key or an id', () => {
    const none = { entityKey: 'asset', entityLabels: {}, requester: { id: 'u-1', name: '' }, titleParts: null, subject: null, period: null, facts: null };
    const named = (x: object) => untitledRequest(i18n.t, 'en', { ...none, ...x } as never);
    expect(named({})).toBe(en.common.unknownCode);
    expect(named({ entityLabels: { en: 'Asset' }, requester: { id: 'u-1', name: 'Rahul' } })).toBe('Asset · Rahul');
    expect(named({ requester: { id: 'u-1', name: 'Rahul' }, subject: { id: 'u-2', name: 'Priya' } })).toBe('Priya');
    expect(named({ entityKey: 'plan', period: { start: '2026-12-28', end: '2027-01-03', label: '' } })).toBe(`${i18n.t('approvals.coreEntity.plan')} · 28/12/2026 – 03/01/2027`);
  });
});

describe.each([
  ['en', en],
  ['hi', hi],
  ['mr', mr],
] as const)('approval labels (%s)', (lng, dict) => {
  beforeAll(async () => {
    await i18n.changeLanguage(lng);
  });
  const t = () => i18n.t.bind(i18n);
  it('every documented status and history action has a translation; unknown ones never show their code (P11-M147)', () => {
    const statuses = dict.approvals.status as Record<string, string>;
    for (const s of ['PENDING', 'APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED']) {
      expect(statuses[s]).toBeTruthy();
      expect(approvalStatusLabel(t(), s)).toBe(statuses[s]);
    }
    const actions = dict.approvals.historyAction as Record<string, string>;
    for (const a of ['SUBMIT', 'APPROVE', 'REJECT', 'RETURN', 'DELEGATE', 'COMMENT', 'REMIND', 'ESCALATE', 'REROUTE', 'CANCEL']) {
      expect(actions[a]).toBeTruthy();
      expect(historyActionLabel(t(), a)).toBe(actions[a]);
    }
    expect(approvalStatusLabel(t(), 'BRAND_NEW')).toBe((dict.common as Record<string, string>).unknownCode);
    expect(historyActionLabel(t(), 'BRAND_NEW')).toBe((dict.common as Record<string, string>).unknownCode);
  });
  it('approver reasons: every code translated, REROUTED nests the previous reason (bounded), unknown → generic', () => {
    const reasons = dict.approvals.approverReason as Record<string, string>;
    for (const c of ['LEVELS_UP', 'ROLE_AT_ANCESTOR', 'USERS', 'FALLBACK_ORG_ADMIN', 'DELEGATED', 'ESCALATED', 'REROUTED', 'OTHER']) expect(reasons[c]).toBeTruthy();
    const levels = approverReasonText(t(), { code: 'LEVELS_UP', params: { levels: 2, nodeName: 'Pune' } });
    expect(levels).toContain('Pune');
    const rerouted = approverReasonText(t(), { code: 'REROUTED', params: { cause: 'TRANSFERRED', previous: { code: 'LEVELS_UP', params: { levels: 2, nodeName: 'Pune' } } } });
    expect(rerouted).toContain('Pune');
    expect(rerouted).not.toContain('TRANSFERRED');
    let deep: { code: string; params: Record<string, unknown> } = { code: 'USERS', params: {} };
    for (let i = 0; i < 10; i++) deep = { code: 'REROUTED', params: { cause: 'DEACTIVATED', previous: deep } };
    expect(() => approverReasonText(t(), deep)).not.toThrow();
    expect(approverReasonText(t(), { code: 'SOMETHING_NEW', params: {} })).toBe(reasons.OTHER);
    expect(approverReasonText(t(), null)).toBe('');
  });
});

describe('record summary (form not renderable)', () => {
  const t = (k: string) => k;
  it('humanizeKey handles camel, snake, kebab and dotted keys', () => {
    expect(humanizeKey('visitDate')).toBe('Visit date');
    expect(humanizeKey('visit_date')).toBe('Visit date');
    expect(humanizeKey('visit-date.v2')).toBe('Visit date v2');
    expect(humanizeKey('___')).toBe('___');
  });
  it('lenient field info: broken entries skipped, option labels localized with English fallback', () => {
    const info = fieldInfoFromRaw(
      { fields: [null, { key: '' }, { key: 'kind', type: 'dropdown', labels: { en: 'Kind', hi: 'प्रकार' }, options: [{ value: 'IT', labels: { en: 'IT gear' } }, { value: 'X' }, 5] }, { key: 'n' }] },
      'hi',
    );
    expect([...info.keys()]).toEqual(['kind', 'n']);
    expect(info.get('kind')).toEqual({ label: 'प्रकार', type: 'dropdown', options: { IT: 'IT gear', X: 'X' } });
    expect(info.get('n')).toEqual({ label: 'N', type: '', options: {} });
    expect(fieldInfoFromRaw('not a schema', 'en').size).toBe(0);
  });
  it('rows in form order then the rest alphabetically; empties, booleans, option labels, nested objects', () => {
    const rows = recordSummary(
      { zeta: 'z', kind: 'IT', ok: true, notes: '', tags: [], geo: { lat: 1, lng: 2 }, list: ['IT', 'X'], alpha: null },
      { fields: [{ key: 'list', type: 'multiselect', options: [{ value: 'IT', labels: { en: 'IT gear' } }] }, { key: 'kind', type: 'dropdown', options: [{ value: 'IT', labels: { en: 'IT gear' } }] }, { key: 'ok', type: 'checkbox' }] },
      'en',
      t as never,
    );
    expect(rows.map((r) => r.key)).toEqual(['list', 'kind', 'ok', 'alpha', 'geo', 'notes', 'tags', 'zeta']);
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.kind).toMatchObject({ value: 'IT gear', empty: false });
    expect(by.list).toMatchObject({ value: 'IT gear, X' });
    expect(by.ok).toMatchObject({ value: 'common.yes' });
    for (const k of ['alpha', 'notes', 'tags']) expect(by[k]).toMatchObject({ value: 'forms.noValue', empty: true });
    expect(by.geo).toMatchObject({ value: 'approvals.moreOnWeb', empty: true });
    expect(by.zeta).toMatchObject({ label: 'Zeta', value: 'z' });
  });
});

describe('renderer option helpers', () => {
  const f = (x: Partial<FormField> & { key: string; type: FormField['type'] }) => x as FormField;
  it('master key from options or lookup; multi-value types', () => {
    expect(masterKeyOf(f({ key: 'a', type: 'dropdown', options: 'master:customer_category' }))).toBe('customer_category');
    expect(masterKeyOf(f({ key: 'a', type: 'lookup', lookup: { master: 'leave_type' } }))).toBe('leave_type');
    expect(masterKeyOf(f({ key: 'a', type: 'lookup', lookup: { entity: 'asset' } }))).toBeNull();
    expect(masterKeyOf(f({ key: 'a', type: 'dropdown', options: [{ value: 'x' }] }))).toBeNull();
    expect(isMultiValue(f({ key: 'a', type: 'multiselect' }))).toBe(true);
    expect(isMultiValue(f({ key: 'a', type: 'lookup', lookup: { master: 'm', multiple: true } }))).toBe(true);
    expect(isMultiValue(f({ key: 'a', type: 'lookup', lookup: { master: 'm' } }))).toBe(false);
    expect(isMultiValue(f({ key: 'a', type: 'dropdown' }))).toBe(false);
  });
  it('dependent list: empty until the parent is answered, filtered by parent code; unlinked lists are not filtered', () => {
    const child = f({ key: 'city', type: 'dropdown', options: 'master:city', ui: { parentField: 'state' } });
    expect(parentFieldOf(child)).toBe('state');
    expect(parentFieldOf(f({ key: 'x', type: 'text', ui: { parentField: '' } }))).toBeNull();
    const masters = {
      city: masterOptions([
        { code: 'PUNE', labels: { en: 'Pune' }, parentCode: 'MH' },
        { code: 'NGP', labels: { en: 'Nagpur' }, parentCode: 'MH' },
        { code: 'BLR', labels: { en: 'Bengaluru' }, parentCode: 'KA' },
      ]),
      flat: masterOptions([{ code: 'A', labels: { en: 'A' } }, { code: 'B', labels: { en: 'B' } }]),
    };
    expect(optionsOf(child, {}, { masters })).toEqual([]);
    expect(optionsOf(child, { state: 'MH' }, { masters })!.map((o) => o.value)).toEqual(['PUNE', 'NGP']);
    expect(optionsOf(child, { state: 'GJ' }, { masters })).toEqual([]);
    const flat = f({ key: 'v', type: 'dropdown', options: 'master:flat', ui: { parentField: 'state' } });
    expect(optionsOf(flat, { state: 'MH' }, { masters })!.map((o) => o.value)).toEqual(['A', 'B']);
    // a list not pulled yet → [] (renderer shows none); text fields → null (no options)
    expect(optionsOf(f({ key: 'q', type: 'dropdown', options: 'master:not_pulled' }), {}, { masters })).toEqual([]);
    expect(optionsOf(f({ key: 'q', type: 'text' }), {}, { masters })).toBeNull();
  });
  it('a master list not pulled yet is not checked offline; a pulled one is (OPTION)', () => {
    const schema: FormSchema = { schemaVersion: 1, fields: [{ key: 'cat', type: 'dropdown', options: 'master:customer_category' }] };
    expect(evaluate(schema, { cat: 'Z' }, {}).errors).toEqual([]);
    const pulled = { customer_category: masterOptions([{ code: 'A', labels: { en: 'A' } }]) };
    expect(evaluate(schema, { cat: 'Z' }, { masters: pulled }).errors.map((e) => e.code)).toEqual(['OPTION']);
    expect(evaluate(schema, { cat: 'A' }, { masters: pulled }).errors).toEqual([]);
  });
});
