/**
 * Contract drift guard (BUILD_GUIDE M / test-engineer step 4): the mobile API types in src/core/api/contracts.ts
 * and src/core/sync/types.ts must match the backend contract (beatplan_back/docs/openapi.json, generated from
 * beatplan_back/src/contracts). Each sample below is typed with the MOBILE type and lists every field, so a
 * renamed/added/removed field on either side makes this test fail.
 *
 * When the backend checkout is not next to this repo (CI of this repo alone) the suite is skipped with a message.
 */
import { livePositionSchema, teamPersonSchema, teamSummarySchema } from '../core/team/reads';
import { routeSharingSchema } from '../core/tracking/routeSharing';
import { daySummarySchema, leaveBalancePartSchema, leavePreviewSchema } from '../core/fieldwork/reads';
import type {
  BeatplanApi,
  Bootstrap,
  Branding,
  DataScope,
  DeviceRegistration,
  DiscoverResponse,
  HeartbeatInput,
  HierarchyPosition,
  HierarchySummary,
  HeartbeatResponse,
  LocationDisclosureInput,
  LocationDisclosureResult,
  Me,
  NavItem,
  Navigation,
  OtpChallenge,
  PasswordPolicy,
  ScopesByPermission,
  Tokens,
  WorkflowTransition,
} from '../core/api/contracts';
import { VISIT_ACTION_MAX_DOCUMENTS, VISIT_ACTION_MAX_PHOTOS, type BootstrapVisitRules } from '../core/fieldwork/visitRequirements';
import { ERROR_CODES } from '../core/api/types';
import { PHOTO_CLOSED } from '../core/mine/reads';
import type { ApprovalActionBody, ApprovalActionResult, ApprovalDetail, ApprovalHistoryItem, ApprovalStep, ApprovalSummary } from '../core/approvals';
import { RECORD_DATA_SOURCES } from '../core/approvals';
import { masterRecord } from '../core/db/repositories';
import { FIELD_EMPLOYEE_PERMISSIONS, MANAGER_PERMISSIONS, ORG_ADMIN_PERMISSIONS, demoNavigation } from '../core/api/mockData';
import { AUTHZ_SEED } from '../core/api/authzSeed.generated';
import {
  CAPABILITIES, CAPABILITY_GATE, FIELD_CHANGE_POLICY, ISSUE_PERMISSIONS, MOBILE_ACCESS_PERMISSION, PHASE9_GATE_KEYS, PHASE9_PULL_GATE, phase9GateSet, PHASE9_PUSH_GATE,
  PLAN_CHANGE_PERMISSIONS, PLAN_VIEW_PERMISSIONS,
  SEED_LOCATION_DISCLOSURE_VERSION, SYNC_PULL_PERMISSIONS, SYNC_PUSH_PERMISSIONS, TARGET_VIEW_PERMISSIONS,
} from '../core/authz';
import { MAX_TABS } from '../ui/navItems';
import { HANDOVER_CAUSES, HANDOVER_CONFLICT_KEYS } from '../core/fieldwork/handover';
import type { PullChange, PullDataset, PullResponse, PushErrorDetails, PushMeta, PushRequestItem, PushResult, PushResultStatus } from '../core/sync/types';
import { activeRules, resolvePasswordPolicy } from '../validation/password';
import type { BootstrapCalendar, BootstrapHoliday, BootstrapOrgSettings, BootstrapShift, BootstrapWeeklyOff } from '../core/calendar';
import { CORRECTABLE_FIELDS, type MeEmployeeProfile, type ProfileConfirmInput, type ProfileConfirmResult, type ProfileCorrection } from '../core/employeeProfile';
import { createPayload, emptyCustomer, type CustomerContactWire, type CustomerRecordWire, type DuplicateOverride } from '../core/customers/record';
import { DEFAULT_DUPLICATE_RULES, type DuplicateCandidate } from '../core/customers/duplicates';
import type { DayPlanCreateBody, PlanEditBody } from '../core/ownPlan';
import type { BeatRecordWire } from '../core/beats';
import type { Visit } from '../core/db/models';
import { DATASET_MODULE } from '../core/modules';
import {
  attendanceCorrectionSchema, expenseClaimSchema, leaveRequestSchema, PHASE9_PENDING, taskRecordSchema, teamBlockSchema, PUSH_PROVIDERS, SERVER_FILE_STATUSES, TRACKING_INACTIVE_REASONS, TRACKING_MODES,
  type FileMetaLite, type FilePresignUploadRequest, type FileUploadTicket, type NotificationItem, type NotificationStatusFilter, type PushTokenRequest,
  type TrackingConfig, type TrackingConsentRequest,
} from '../core/fieldwork/contract';
import {
  cancelOp, correctionOp, CORRECTION_KINDS, EXPENSE_LIMITS, expenseActionOp, expenseDraftOp, leaveRequestOp, taskActionOp, taskProgressOp, type CorrectionInput,
  type LeaveInput,
} from '../core/fieldwork/ops';
import { EVIDENCE_KINDS, FIELD_ISSUE_CODES, FIELD_REASONS } from '../core/api/errorText';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import { mockPushToken } from '../core/fieldwork/notifications';
import { MOCK_FIELD_WORKFLOWS, mockFieldWorkflows } from '../core/api/mockFieldwork';
import {
  completionExtrasIssues, VISIT_ACTION_WIRE_KEYS, VISIT_CREATE_WIRE_KEYS, VISIT_RECORD_EXTRA_KEYS, visitActionWire, type VisitFollowUpWire,
} from '../core/fieldwork/visitWire';
import { HANDED_OVER, PHASE9_PULL_DATASETS, PHASE9_SYNC_ENTITIES } from '../core/sync/types';
import {
  CHANGE_REQUEST_STATUSES, changeRequestBody, PLAN_ITEM_SOURCES, PLAN_ITEM_STATES, PLAN_ITEM_TYPES, PLAN_KINDS,
  type PlanActionWire, type PlanChangeRequestCreate, type PlanChangeRequestRowWire, type PlanItemInputWire, type PlanItemMoveWire, type PlanItemOriginWire,
  type PlanItemWire, type PlanLoadWarningWire, type PlanVersionEntryWire, type WorkPlanDetailWire,
} from '../core/plans';
import { TARGET_PERIOD_KINDS, type MobileTargetsWire, type TargetAchievementWire, type TargetTypeInfoWire } from '../core/targets';
import {
  issueCreateBody, ISSUE_BOXES, ISSUE_PAGE_SIZE, type IssueActionWire, type IssueCommentRequest, type IssueCommentWire, type IssueCreateRequest, type IssueDetailWire, type IssueSummaryWire,
  type IssueTransitionRequest,
} from '../core/issues';
import { WEEK_FIGURE_KEYS, type WeekEmployeeWire, type WeekFiguresWire, type WeekSummaryWire } from '../core/weekSummary';

// No @types/node in this app: minimal typings for the two fs calls used here.
declare const __dirname: string;
declare const process: { env: Record<string, string | undefined> };
/** Backend checkout (BEATPLAN_BACK_DIR overrides it, same as scripts/gen-api.js). */
const BACK = process.env.BEATPLAN_BACK_DIR ?? `${__dirname}/../../../beatplan_back`;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as { existsSync(p: string): boolean; readFileSync(p: string, enc: 'utf8'): string };
const OPENAPI = `${BACK}/docs/openapi.json`;
const available = fs.existsSync(OPENAPI);
const d = available ? describe : describe.skip;
if (!available) console.warn(`[contract] SKIPPED: ${OPENAPI} not found (backend checkout missing)`);

type Schema = {
  properties?: Record<string, Schema>; required?: string[]; enum?: string[]; items?: Schema; $ref?: string; additionalProperties?: Schema | boolean;
  maxItems?: number; maximum?: number;
};
const schemas = (): Record<string, Schema> =>
  (JSON.parse(fs.readFileSync(OPENAPI, 'utf8')) as { components: { schemas: Record<string, Schema> } }).components.schemas;
const keysOf = (name: string) => Object.keys(schemas()[name]?.properties ?? {}).sort();
const propsOf = (name: string, path: string) => {
  let cur: Schema | undefined = schemas()[name];
  for (const p of path.split('.').filter(Boolean)) cur = cur?.properties?.[p];
  return cur;
};
const requiredOf = (name: string) => [...(schemas()[name]?.required ?? [])].sort();
const sorted = (o: object) => Object.keys(o).sort();
/** Fields the phone knows and an older server does not name yet: allowed to be missing, and compared as soon as the spec has them. */
const orNotYet = (name: string, ...keys: string[]) => [...new Set([...keysOf(name), ...keys])].sort();

// Every field of each mobile type (Required<> forces optional ones to be listed too).
const passwordPolicy: Required<PasswordPolicy> = { minLength: 8, upper: true, lower: true, digit: true, special: false };
const branding: Required<Branding> = { primaryColor: '#0F5C57', secondaryColor: null, logoUrl: null, appName: null };
const discover: Required<DiscoverResponse> = { tenantName: '', orgCode: '', loginMethods: ['OTP'], passwordPolicy: {}, branding, country: 'IN' };
const bootstrap: Required<Bootstrap> = {
  user: { id: '', name: '', mobile: '', employeeCode: '' },
  tenant: { id: '', name: '', code: '', branding, configVersion: 1, subscriptionActive: true, timezone: 'Asia/Kolkata' },
  modules: [],
  permissions: [],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 0 },
  workflows: { visit: { states: [], transitions: [] }, task: { states: [], transitions: [] }, expense_claim: { states: [], transitions: [] } },
  workflowVersions: { visit: 1 },
  olderWorkflows: { visit: [{ version: 1, definition: { states: [], transitions: [] } }] },
  channels: ['MOBILE'],
  dataScope: 'OWN',
  scopesByPermission: {},
  roles: [],
  authzVersion: 1,
  policy: {},
  mustAcceptLocationDisclosure: false,
  locationDisclosure: { currentVersion: null },
  navigation: { tabs: [], drawer: [] },
  hierarchy: { reporting: null, territory: null },
  hierarchyFetchedAt: 0,
  orgSettings: null,
  calendar: null,
  tracking: null,
  team: { hasTeam: false, directCount: 0, subtreeCount: 0 },
  visitRules: { minDurationMin: 0, shortDurationAction: 'BLOCK', photoRequired: false, signatureRequired: false, evidenceMissingAction: 'BLOCK', purposes: [] },
  forms: [{ key: '', version: 1, purpose: '', updatedAt: '' }],
  capabilities: [],
};
const purposeRule: Required<BootstrapVisitRules['purposes'][number]> = { code: '', photoMin: null, signatureRequired: null, formRequired: false, formKey: null, outcomeRequired: false, minDurationMin: null };
/** PHASE5_CONTRACT §7: the `hierarchy` summary on the bootstrap and /auth/me (every field). */
const hierarchy: Required<HierarchySummary> = { reporting: null, territory: null };
const position: Required<HierarchyPosition> = { nodeId: '', nodeName: '', nodeCode: '', levelLabel: {}, breadcrumb: [] };
const crumb: Required<HierarchyPosition['breadcrumb'][number]> = { id: '', name: '', levelLabel: {} };
/**
 * Fields the server always sends (required in the spec) but the phone keeps optional: bootstraps and /auth/me copies
 * cached in the vault by older builds lack them (PHASE5 §7 hierarchy, PHASE7 §11.1 orgSettings / calendar, §11.2
 * employeeProfile). Only the REQUIRED comparison skips them — and only while the spec requires them; field names and
 * shapes are compared exactly.
 */
const CACHED_OPTIONAL: Record<string, string[]> = {
  BootstrapResponse: ['hierarchy', 'orgSettings', 'calendar'],
  MeResponse: ['hierarchy', 'employeeProfile'],
};
/** Phone-local fields stored with a server payload (never on the wire, review L13): left out of the comparison. */
const LOCAL_ONLY = ['hierarchyFetchedAt'];
const mobileKeys = (o: object) => sorted(o).filter((k) => !LOCAL_ONLY.includes(k));
/**
 * Keys a type declares as required (not `?`). Listing them in a `Record<RequiredKeys<T>, true>` makes tsc refuse a
 * missing or extra key, so the runtime comparison with the spec's `required` below is exact: a field the server always
 * sends may not be optional on the phone, and an optional server field may not be required on the phone.
 */
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
type ReqList<T> = Record<RequiredKeys<T>, true>;
const bootstrapRequired: ReqList<Bootstrap> = {
  user: true, tenant: true, modules: true, permissions: true, policies: true, workflows: true, channels: true, dataScope: true,
  scopesByPermission: true, roles: true, authzVersion: true, policy: true, mustAcceptLocationDisclosure: true, locationDisclosure: true, navigation: true,
};
const meRequired: ReqList<Me> = {
  user: true, tenant: true, channels: true, roles: true, permissions: true, dataScope: true, scopesByPermission: true, authzVersion: true,
};
const hbOutRequired: ReqList<HeartbeatResponse> = {
  status: true, wipe: true, configurationVersion: true, tenantConfigVersion: true, authzVersion: true, serverTime: true,
};
const tenantRequired: ReqList<Bootstrap['tenant']> = { id: true, name: true, code: true, branding: true, configVersion: true, subscriptionActive: true, timezone: true };
const navItemRequired: ReqList<NavItem> = {
  key: true, labels: true, icon: true, route: true, order: true, permissionKeys: true, moduleKey: true, children: true,
};
const navigationRequired: ReqList<Navigation> = { tabs: true, drawer: true };
const disclosureIn: Required<LocationDisclosureInput> = { accepted: true, textVersion: '', deviceAcceptedAt: '', forUserId: '' };
const disclosureInRequired: ReqList<LocationDisclosureInput> = { accepted: true, textVersion: true };
const disclosureOut: Required<LocationDisclosureResult> = { acceptedAt: '', textVersion: '', deviceAcceptedAt: null };
const disclosureOutRequired: ReqList<LocationDisclosureResult> = { acceptedAt: true, textVersion: true, deviceAcceptedAt: true };
const navItem: Required<NavItem> = { key: '', labels: {}, icon: null, route: null, order: 0, permissionKeys: [], moduleKey: null, children: [], pinned: true };
const otp: Required<OtpChallenge> = { resendAfterSeconds: 0, expiresInSeconds: 0 };
const tokens: Required<Tokens> = { accessToken: '', refreshToken: '', expiresIn: 0 };
const me: Required<Me> = {
  user: { id: '', name: '', mobile: '', email: null, employeeCode: '', profileConfirmedAt: null },
  tenant: {
    id: '', name: '', orgCode: '', status: '', timezone: 'Asia/Kolkata',
    formats: { timezone: '', dateFormat: '', timeFormat: '', currency: '', locale: '', language: '', distanceUnit: '', weekStart: 1 },
  },
  channels: [],
  roles: [],
  permissions: [],
  dataScope: 'OWN',
  scopesByPermission: {},
  authzVersion: 1,
  hierarchy: { reporting: null, territory: null },
  hierarchyFetchedAt: 0,
  employeeProfile: null,
};
const hbIn: Required<HeartbeatInput> = { appVersion: '', appBuild: 1, osVersion: '', pushToken: '', batteryLevel: 1, locationPermission: '', unsent: { operations: 0, files: 0, oldestAt: null } };
const hbOut: Required<HeartbeatResponse> = { status: 'ACTIVE', wipe: false, configurationVersion: 1, tenantConfigVersion: 1, authzVersion: 1, serverTime: '' };
const reg: Required<DeviceRegistration> = { deviceId: '', platform: '', model: '', osVersion: '', appVersion: '', appBuild: 1 };
const pushItem: Required<PushRequestItem> = { operationId: '', entity: 'visit', entityId: '', op: 'ACTION', action: null, payload: {}, baseVersion: null, clientTime: '' };
// `seenAt` is the phone's own mark on handed-over work (never on the wire)
const pushErrorDetails: Required<Omit<PushErrorDetails, 'seenAt'>> = {
  permission: '', reason: '', candidates: [], issues: [], field: '', missing: [], anyOf: [], hiddenMatches: 0, dayId: '', date: '', recordedDate: '', recordedAt: '', distanceM: 0, radiusM: 0, permanent: true,
  toUserId: '', toUserName: null, handedOverAt: '', conflictId: '',
};
const pushResult: Required<PushResult> = { operationId: '', status: 'ACCEPTED', serverVersion: 1, serverRecord: {}, error: { code: '', message: '' } };
const pullChange: Required<PullChange> = { entity: '', id: '', version: 1, deleted: false, record: {}, cancellation: { status: '', reason: null, kind: '', date: '', weekPlanId: null } };
const pullResponse: Required<PullResponse> = { changes: [], nextCursor: '', hasMore: false, resetRequired: false };

d('mobile ↔ backend contract (docs/openapi.json)', () => {
  it.each([
    ['DiscoverResponse', discover],
    ['OtpRequestResponse', otp],
    ['TokenResponse', tokens],
    ['DeviceHeartbeatRequest', hbIn],
    ['SyncOperation', pushItem],
    ['SyncPushResult', pushResult],
    ['PullChange', pullChange],
    ['SyncPullResponse', pullResponse],
  ] as const)('%s has the same fields', (name, sample) => {
    expect(sorted(sample)).toEqual(keysOf(name));
  });

  it('MeResponse / DeviceHeartbeatResponse have the same fields (PHASE4 included, nothing tolerated)', () => {
    expect(mobileKeys(me)).toEqual(keysOf('MeResponse'));
    expect(sorted(hbOut)).toEqual(keysOf('DeviceHeartbeatResponse'));
  });

  it.each([
    ['BootstrapResponse', bootstrapRequired],
    ['MeResponse', meRequired],
    ['DeviceHeartbeatResponse', hbOutRequired],
    ['NavigationItem', navItemRequired],
    ['MobileNavigation', navigationRequired],
    ['LocationDisclosureRequest', disclosureInRequired],
    ['LocationDisclosureResponse', disclosureOutRequired],
  ] as const)('%s: required on the phone exactly where the spec requires it', (name, req) => {
    const cached = CACHED_OPTIONAL[name] ?? [];
    // The cached-copy exception is only for fields the server really always sends.
    expect(requiredOf(name)).toEqual(expect.arrayContaining(cached));
    expect(sorted(req)).toEqual(requiredOf(name).filter((k) => !cached.includes(k)));
  });

  it('bootstrap tenant: required fields match (subscriptionActive is required now)', () => {
    expect(sorted(tenantRequired)).toEqual([...(propsOf('BootstrapResponse', 'tenant')?.required ?? [])].sort());
  });

  it('POST /mobile/me/location-disclosure request / response match', () => {
    expect(sorted(disclosureIn)).toEqual(orNotYet('LocationDisclosureRequest', 'forUserId')); // P11-C82
    expect(sorted(disclosureOut)).toEqual(keysOf('LocationDisclosureResponse'));
  });

  it('navigation: MobileNavigation { tabs, drawer } of NavigationItem (every field)', () => {
    expect(sorted({ tabs: [], drawer: [] })).toEqual(keysOf('MobileNavigation'));
    expect(sorted(navItem)).toEqual(keysOf('NavigationItem'));
    expect(propsOf('BootstrapResponse', 'navigation')?.$ref).toBe('#/components/schemas/MobileNavigation');
  });

  it('bootstrap channels / dataScope / roles enums and shapes match', () => {
    const b$ = schemas().BootstrapResponse!.properties!;
    const channels: Record<Bootstrap['channels'][number], true> = { WEB: true, MOBILE: true };
    expect(sorted(channels)).toEqual([...(b$.channels!.items!.enum ?? [])].sort());
    const scopes: Record<Bootstrap['dataScope'], true> = { OWN: true, REPORTING_SUBTREE: true, TERRITORY_SUBTREE: true, ORG: true };
    expect(sorted(scopes)).toEqual([...(b$.dataScope!.enum ?? [])].sort());
    const role: Required<Bootstrap['roles'][number]> = { key: '', name: '' };
    expect(sorted(role)).toEqual(Object.keys(b$.roles!.items!.properties!).sort());
  });

  it('scopesByPermission (CR-006) on bootstrap and /auth/me; /auth/me roles carry dataScope + scopeMaxDepth', () => {
    for (const name of ['BootstrapResponse', 'MeResponse']) {
      expect(propsOf(name, 'scopesByPermission')?.$ref).toBe('#/components/schemas/ScopesByPermission');
    }
    const entry = schemas().ScopesByPermission!.additionalProperties as Schema;
    const sample: Required<ScopesByPermission[string]> = { dataScope: 'OWN', maxDepth: null };
    expect(sorted(sample)).toEqual(Object.keys(entry.properties!).sort());
    expect([...(entry.required ?? [])].sort()).toEqual(sorted(sample));
    const scopes: Record<DataScope, true> = { OWN: true, REPORTING_SUBTREE: true, TERRITORY_SUBTREE: true, ORG: true };
    expect(sorted(scopes)).toEqual([...(entry.properties!.dataScope!.enum ?? [])].sort());
    const meRole: Required<Me['roles'][number]> = { key: '', name: '', dataScope: 'OWN', scopeMaxDepth: null };
    const meRoles = schemas().MeResponse!.properties!.roles!.items!;
    expect(sorted(meRole)).toEqual(Object.keys(meRoles.properties!).sort());
    expect(sorted(meRole)).toEqual([...(meRoles.required ?? [])].sort());
  });

  it('push result error details: PHASE4 { permission, reason } + PHASE7 §11.5 { candidates, issues, field }', () => {
    const err = propsOf('SyncPushResult', 'error');
    expect(Object.keys(err?.properties ?? {}).sort()).toEqual(['code', 'details', 'message']);
    const api = Object.keys(err?.properties?.details?.properties ?? {}).sort();
    expect(api).toEqual(sorted(pushErrorDetails));
  });

  it('DeviceRegisterRequest: every mobile field exists on the server', () => {
    const server = keysOf('DeviceRegisterRequest');
    expect(sorted(reg).filter((k) => !server.includes(k))).toEqual([]);
    // and the mobile client sends everything the server requires
    expect(requiredOf('DeviceRegisterRequest').filter((k) => !(k in reg))).toEqual([]);
  });

  it('BootstrapResponse (PHASE3 + PHASE4 §6–8/§11) fields match exactly', () => {
    expect(mobileKeys(bootstrap)).toEqual(orNotYet('BootstrapResponse', 'workflowVersions', 'olderWorkflows')); // P11-M103
    const b$ = schemas().BootstrapResponse!.properties!;
    expect(sorted(bootstrap.user)).toEqual(Object.keys(b$.user!.properties!).sort());
    expect(sorted(bootstrap.tenant)).toEqual(Object.keys(b$.tenant!.properties!).sort());
    expect(sorted(bootstrap.team!)).toEqual(keysOf('BootstrapTeam'));
    expect(requiredOf('BootstrapTeam')).toEqual(sorted(bootstrap.team!));
    // backend 115cb33: visit Complete requirements
    expect(sorted(bootstrap.visitRules!)).toEqual(keysOf('BootstrapVisitRules'));
    expect(requiredOf('BootstrapVisitRules')).toEqual(sorted(bootstrap.visitRules!));
    expect(sorted(purposeRule)).toEqual(keysOf('VisitPurposeRule'));
    expect(schemas().BootstrapVisitRules!.properties!.shortDurationAction!.enum).toEqual(['BLOCK', 'FLAG']);
    expect(sorted(branding)).toEqual(Object.keys(b$.tenant!.properties!.branding!.properties!).sort());
    expect(b$.modules!.items).toMatchObject({ type: 'string' });
  });

  it('PHASE5 hierarchy summary (bootstrap + /auth/me): exact shape', () => {
    for (const name of ['BootstrapResponse', 'MeResponse']) {
      const h = propsOf(name, 'hierarchy');
      expect(h).toBeTruthy();
      const resolve = (x: Schema | undefined): Schema | undefined => {
        if (!x) return x;
        if (x.$ref) return schemas()[x.$ref.split('/').pop()!];
        const alt = (x as { anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[] });
        const inner = [...(alt.anyOf ?? []), ...(alt.oneOf ?? []), ...(alt.allOf ?? [])].find((y) => y.$ref || y.properties);
        return inner ? resolve(inner) : x;
      };
      const summary = resolve(h)!;
      expect(Object.keys(summary.properties ?? {}).sort()).toEqual(sorted(hierarchy));
      // The phone treats the summary as optional (older servers / cached bootstraps), whatever the spec says.
      for (const tree of ['reporting', 'territory'] as const) {
        const pos = resolve(summary.properties![tree])!;
        expect([name, tree, Object.keys(pos.properties ?? {}).sort()]).toEqual([name, tree, sorted(position)]);
        const item = resolve(pos.properties!.breadcrumb!.items)!;
        expect([name, tree, Object.keys(item.properties ?? {}).sort()]).toEqual([name, tree, sorted(crumb)]);
      }
    }
  });

  it('DiscoverResponse.branding has the same fields as the bootstrap branding', () => {
    expect(sorted(branding)).toEqual(Object.keys(schemas().DiscoverResponse!.properties!.branding!.properties!).sort());
  });

  it('MeResponse.user / tenant fields match', () => {
    const me$ = schemas().MeResponse!.properties!;
    expect(sorted(me.user)).toEqual(Object.keys(me$.user!.properties!).sort());
    expect(sorted(me.tenant)).toEqual(Object.keys(me$.tenant!.properties!).sort());
    // §11.9 tenant.formats: every field, all required.
    const formats$ = me$.tenant!.properties!.formats as { properties: Record<string, unknown>; required: string[] };
    expect(sorted(me.tenant.formats!)).toEqual(Object.keys(formats$.properties).sort());
    expect([...formats$.required].sort()).toEqual(sorted(me.tenant.formats!));
  });

  /**
   * DRIFT (reported): the server sends passwordPolicy as {minLength, upper, lower, digit, special}
   * (PHASE2_CONTRACT §3, PasswordPolicyInfo) but the mobile type / validation use requireUpper/requireLower/
   * requireDigit/requireSpecial, so the tenant policy from a live server is ignored on the phone.
   */
  it('DiscoverResponse.passwordPolicy uses the server field names', () => {
    expect(sorted(passwordPolicy)).toEqual(keysOf('PasswordPolicyInfo'));
  });

  it('a live server policy (special required, upper not) drives the client-side password rules', () => {
    const live = { minLength: 10, upper: false, lower: true, digit: true, special: true };
    const rules = activeRules(resolvePasswordPolicy(live as unknown as Partial<PasswordPolicy>));
    expect(rules).toEqual(['minLength', 'lower', 'digit', 'special']);
  });

  it('every server error code is known to the app (otherwise it is shown as UNKNOWN)', () => {
    const server = schemas().ErrorBody!.properties!.code!.enum ?? [];
    expect(server.filter((c) => !(ERROR_CODES as readonly string[]).includes(c))).toEqual([]);
  });

  it('push result statuses match', () => {
    const all: Record<PushResultStatus, true> = {
      ACCEPTED: true,
      REJECTED: true,
      CONFLICT: true,
      RETRYABLE_FAILURE: true,
      BLOCKED_BY_POLICY: true,
      DUPLICATE_ALREADY_PROCESSED: true,
    };
    expect(sorted(all)).toEqual([...(schemas().SyncPushResult!.properties!.status!.enum ?? [])].sort());
  });
});

/**
 * Generated code is current (review H6 / H7): src/core/api/generated.ts records the sha256 of the OpenAPI document it
 * was generated from, src/core/api/authzSeed.generated.ts the sha256 of beatplan_back/docs/authz-seed.json. A backend
 * contract change without `npm run gen:api` fails here (and in CI).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createHash } = require('crypto') as { createHash(a: 'sha256'): { update(b: string): { digest(e: 'hex'): string } } };
const sha256 = (file: string) => createHash('sha256').update(fs.readFileSync(file, 'utf8')).digest('hex');
const firstLine = (file: string) => fs.readFileSync(file, 'utf8').split('\n')[0]!;
d('generated API code is current (npm run gen:api)', () => {
  it('src/core/api/generated.ts was generated from the current docs/openapi.json', () => {
    expect(firstLine(`${__dirname}/../core/api/generated.ts`)).toBe(`// openapi-sha256: ${sha256(OPENAPI)}`);
  });
});

/**
 * PHASE4_CONTRACT §11: the platform authorization seed (permission gates, sync gates, mobile navigation, surfaces,
 * system roles, disclosure version) published by the backend as JSON. The app and the mock read ONLY the generated
 * src/core/api/authzSeed.generated.ts; this compares it with the JSON (no parsing of backend TypeScript).
 */
const AUTHZ_JSON = `${BACK}/docs/authz-seed.json`;
const seedAvailable = fs.existsSync(AUTHZ_JSON);
if (!seedAvailable) console.warn(`[contract] SKIPPED: ${AUTHZ_JSON} not found (backend checkout missing)`);
(seedAvailable ? describe : describe.skip)('mobile ↔ backend authorization seed (docs/authz-seed.json)', () => {
  type Json = Record<string, unknown> & {
    gates: Record<string, string[]>;
    syncPushGates: Record<string, string>;
    syncPullGates: Record<string, string>;
    navigation: { key: string; surface: string; gateKey: string | null; permissionKeys: string[] }[];
    systemRoles: { key: string; permissionKeys: string[] }[];
    locationDisclosure: { currentVersion: string | null };
  };
  const json = (): Json => JSON.parse(fs.readFileSync(AUTHZ_JSON, 'utf8')) as Json;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const gen = require('../../scripts/gen-api.js') as { mobileAuthzSeed(j: unknown): unknown };
  const sameSet = (a: readonly string[], b: readonly string[]) => expect([...a].sort()).toEqual([...b].sort());

  it('the committed generated file is exactly what gen:api makes from the current JSON', () => {
    expect(firstLine(`${__dirname}/../core/api/authzSeed.generated.ts`)).toBe(`// authz-seed-sha256: ${sha256(AUTHZ_JSON)}`);
    expect(JSON.parse(JSON.stringify(AUTHZ_SEED))).toEqual(gen.mobileAuthzSeed(json()));
  });

  it('every capability uses a gate the server defines, with the server any-of set', () => {
    const gates = json().gates;
    for (const [cap, gate] of Object.entries(CAPABILITY_GATE)) {
      expect([cap, gate, !!gates[gate]]).toEqual([cap, gate, true]);
      sameSet(CAPABILITIES[cap as keyof typeof CAPABILITY_GATE], gates[gate]!);
    }
  });

  it("sync push any-of sets (entity + op) are the server's", () => {
    const { gates, syncPushGates } = json();
    for (const entity of ['customer', 'visit', 'attendance'] as const) {
      for (const op of ['CREATE', 'UPDATE', 'DELETE', 'ACTION'] as const) {
        const gate = syncPushGates[`${entity}/${op}`];
        expect([entity, op, !!gate && !!gates[gate]]).toEqual([entity, op, true]);
        sameSet(SYNC_PUSH_PERMISSIONS[entity][op], gates[gate!]!);
      }
    }
  });

  it("sync pull any-of sets are the server's, and the list screens use the same sets", () => {
    const { gates, syncPullGates } = json();
    expect(Object.keys(SYNC_PULL_PERMISSIONS).sort()).toEqual(Object.keys(syncPullGates).sort());
    for (const [ds, gate] of Object.entries(syncPullGates)) sameSet(SYNC_PULL_PERMISSIONS[ds] ?? [], gates[gate]!);
    sameSet(CAPABILITIES['customers.view'], SYNC_PULL_PERMISSIONS.customers!);
    sameSet(CAPABILITIES['visits.view'], SYNC_PULL_PERMISSIONS.visits!);
    sameSet(CAPABILITIES['attendance.view'], SYNC_PULL_PERMISSIONS.attendance!);
  });

  it('mock demo roles hold exactly the backend system role permissions (Field Employee = MOBILE keys only)', () => {
    const role = (k: string) => json().systemRoles.find((r) => r.key === k)!.permissionKeys;
    sameSet(FIELD_EMPLOYEE_PERMISSIONS, role('FIELD_EMPLOYEE'));
    sameSet(MANAGER_PERMISSIONS, role('MANAGER'));
    sameSet(ORG_ADMIN_PERMISSIONS, role('ORG_ADMIN'));
  });

  it('mobile navigation (mock + offline fallback): same items and resolved any-of sets as the server rows', () => {
    const { gates, navigation } = json();
    const server = navigation.filter((n) => n.surface.startsWith('MOBILE_'));
    const mine = [...demoNavigation.tabs, ...demoNavigation.drawer];
    expect(mine.map((i) => i.key).sort()).toEqual(server.map((r) => r.key).sort());
    for (const item of mine) {
      const row = server.find((r) => r.key === item.key)!;
      sameSet(item.permissionKeys, row.gateKey ? gates[row.gateKey]! : row.permissionKeys);
    }
    // §11.8.2: the mobile drawer has no dynamic records-<key> items until the Phase 10 records screen.
    expect(mine.filter((i) => i.key.startsWith('records-'))).toEqual([]);
    expect(MAX_TABS).toBe((json().surfaces as { key: string; maxItems: number | null }[]).find((x) => x.key === 'MOBILE_TAB')!.maxItems);
  });

  it('mobile access key and disclosure version come from the seed', () => {
    expect(MOBILE_ACCESS_PERMISSION).toBe((json().surfaces as { key: string; accessPermissionKey: string }[]).find((x) => x.key === 'MOBILE_TAB')!.accessPermissionKey);
    expect(SEED_LOCATION_DISCLOSURE_VERSION).toBe(json().locationDisclosure.currentVersion);
  });
});

/**
 * PHASE6_CONTRACT §0: the vendored form engine (src/generated/form-engine) is a verbatim copy of
 * beatplan_back/packages/form-engine — the manifest records each file's sha256; a backend change without
 * `npm run gen:api` fails here. The copied files must match the manifest too (nobody edits the vendored code).
 */
const ENGINE_PKG = `${BACK}/packages/form-engine`;
const ENGINE_MANIFEST = `${__dirname}/../generated/form-engine.manifest.json`;
describe('vendored form engine (npm run gen:api)', () => {
  const manifest = (): Record<string, string> => JSON.parse(fs.readFileSync(ENGINE_MANIFEST, 'utf8')) as Record<string, string>;
  it('the vendored files are unedited copies (sha256 = manifest)', () => {
    const m = manifest();
    expect(Object.keys(m)).toContain('index.ts');
    for (const [rel, hash] of Object.entries(m)) expect([rel, sha256(`${__dirname}/../generated/form-engine/${rel}`)]).toEqual([rel, hash]);
  });
  (fs.existsSync(ENGINE_PKG) ? it : it.skip)('matches the backend package (re-run gen:api after an engine change)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const gen = require('../../scripts/gen-api.js') as { formEngineManifest(pkg: string): Record<string, string> };
    expect(manifest()).toEqual(gen.formEngineManifest(ENGINE_PKG));
  });
});

/**
 * PHASE6_CONTRACT §11.6 (approvals) and §11.2 (masters pull): every field of the phone's approval types against the
 * shipped openapi.json — inbox item (+ step / mine / requester), request detail (+ record / form / workflow / steps /
 * approvers / ApproverReason / history / can), action request and result; the paths and query enums the phone calls;
 * and the MasterValueRecord fields the masters pull reads (parentCode, color, metadata, parentValueId).
 */
const PERSON = { id: '', name: '' };
const inboxItem: Required<ApprovalSummary> = {
  id: '', title: '', entityKey: '', recordId: '', action: '', fromState: null, toState: null, status: 'PENDING', requester: PERSON, ruleKey: '',
  entityLabels: {}, actionLabels: {}, fromStateLabels: {}, toStateLabels: {}, ruleLabels: {},
  step: { index: 0, count: 1, mode: 'ANY', dueAt: null, overdue: false }, mine: { via: 'ROUTE', delegatedFrom: PERSON }, version: 1, createdAt: '', updatedAt: '',
  period: { start: '', end: '', label: '' }, amount: { value: 0, currency: '' }, subject: { id: '', name: '' },
  facts: { leaveTypeCode: null, from: null, to: null, date: null, days: null, kindCode: null, reasonCode: null, categoryCode: null, purposeCode: null, dueAt: null, number: null },
  titleParts: { personName: null, customerName: null, number: null, periodKind: null, text: null },
};
const approver: Required<ApprovalStep['approvers'][number]> = { userId: '', name: '', status: '', via: '', delegatedFrom: PERSON, reason: { code: '', params: {} }, decidedAt: null };
const stepView: Required<ApprovalStep> = { index: 0, mode: 'ANY', status: '', startedAt: null, dueAt: null, escalationLevel: 0, approvers: [approver] };
const historyEntry: Required<ApprovalHistoryItem> = { id: '', action: '', stepIndex: null, actor: PERSON, onBehalfOf: null, comment: null, details: {}, createdAt: '' };
type DetailRecord = NonNullable<ApprovalDetail['record']>;
type DetailForm = NonNullable<ApprovalDetail['form']>;
const detailRecord: Required<DetailRecord> = { id: '', entityKey: '', title: '', dataSource: 'LIVE', positionsHidden: true, data: {}, stateKey: null, version: 1, formKey: '', formVersion: 1 };
const detailForm: Required<DetailForm> = { key: '', version: 1, schema: {} };
const requestDetail: Required<ApprovalDetail> = {
  ...inboxItem, ruleVersion: 1, comment: null, decidedAt: null, record: detailRecord, form: detailForm, workflow: { key: null, version: null },
  steps: [stepView], history: [historyEntry], can: { approve: true, reject: true, return: true, delegate: true, comment: true, cancel: true },
  planStops: [{ itemId: '', date: null, sequence: null, customerId: null, customerName: null, customerCode: null, city: null, areaName: null, purposeCode: null, timeFrom: null, timeTo: null }],
  planStopsTruncated: false,
};
const actionResult: Required<ApprovalActionResult> = { requestId: '', action: '', status: '', stepIndex: 0, replayed: false, version: 1 };
const actionRequest: Required<ApprovalActionBody> = { action: 'APPROVE', operationId: '', version: 1, comment: '', delegateToUserId: '' };
const actionRequestRequired: ReqList<ApprovalActionBody> = { action: true, operationId: true, version: true };
/** Fields of the masters pull record the phone reads (src/core/db/repositories.ts masterRecord). */
const MASTER_PULL_FIELDS = ['active', 'code', 'color', 'id', 'labels', 'listKey', 'metadata', 'parentCode', 'parentValueId', 'sort'];

d('approvals (§11.6) and masters pull (§11.2) ↔ docs/openapi.json', () => {
  type Spec = { paths: Record<string, Record<string, { parameters?: { name: string; schema?: { enum?: string[] } }[] }>> };
  const spec = (): Spec => JSON.parse(fs.readFileSync(OPENAPI, 'utf8')) as Spec;
  const ref = (s: Schema | undefined): Schema | undefined => (s?.$ref ? schemas()[s.$ref.split('/').pop()!] : s);
  const nested = (name: string, path: string) => Object.keys(ref(propsOf(name, path))?.properties ?? {}).sort();

  it('ApprovalInboxItem: same fields (and step / mine / requester)', () => {
    expect(sorted(inboxItem)).toEqual(keysOf('ApprovalInboxItem'));
    expect(requiredOf('ApprovalInboxItem')).toEqual(sorted(inboxItem));
    expect(sorted(inboxItem.step)).toEqual(nested('ApprovalInboxItem', 'step'));
    expect(sorted(inboxItem.mine!)).toEqual(nested('ApprovalInboxItem', 'mine'));
    expect(sorted(PERSON)).toEqual(nested('ApprovalInboxItem', 'requester'));
    // PHASE9 §11.9
    expect(sorted(inboxItem.period!)).toEqual(nested('ApprovalInboxItem', 'period'));
    expect(sorted(inboxItem.amount!)).toEqual(nested('ApprovalInboxItem', 'amount'));
    expect(sorted(inboxItem.subject!)).toEqual(nested('ApprovalInboxItem', 'subject'));
    expect(sorted(inboxItem.facts!)).toEqual(keysOf('ApprovalFacts'));
    expect(requiredOf('ApprovalFacts')).toEqual(sorted(inboxItem.facts!));
    expect(sorted(inboxItem.titleParts!)).toEqual(keysOf('ApprovalTitleParts'));
  });

  it('ApprovalRequestDetail: same fields (record / form / workflow / can)', () => {
    expect(sorted(requestDetail)).toEqual(keysOf('ApprovalRequestDetail'));
    expect(sorted(detailRecord)).toEqual(nested('ApprovalRequestDetail', 'record'));
    expect(sorted(detailForm)).toEqual(nested('ApprovalRequestDetail', 'form'));
    expect(sorted(requestDetail.workflow)).toEqual(nested('ApprovalRequestDetail', 'workflow'));
    expect(sorted(requestDetail.can)).toEqual(nested('ApprovalRequestDetail', 'can'));
    expect(sorted(requestDetail.planStops![0]!)).toEqual(Object.keys(schemas().ApprovalPlanStops?.items?.properties ?? {}).sort());
    // §11.8.4: record.dataSource values are the phone's (LIVE / SNAPSHOT / HIDDEN).
    const ds = ref(propsOf('ApprovalRequestDetail', 'record'))?.properties?.dataSource as Schema | undefined;
    expect([...(ds?.enum ?? [])].sort()).toEqual([...RECORD_DATA_SOURCES].sort());
  });

  it('ApprovalStepView (+ approvers, ApproverReason) and ApprovalHistoryEntry: same fields', () => {
    expect(sorted(stepView)).toEqual(keysOf('ApprovalStepView'));
    expect(sorted(approver)).toEqual(Object.keys(propsOf('ApprovalStepView', 'approvers')?.items?.properties ?? {}).sort());
    expect(sorted(approver.reason)).toEqual(keysOf('ApproverReason'));
    expect(sorted(historyEntry)).toEqual(keysOf('ApprovalHistoryEntry'));
  });

  it('action request: phone fields exist on the server, server-required ones are required on the phone; result has the same fields', () => {
    const server = keysOf('ApprovalActionRequest');
    expect(sorted(actionRequest).filter((k) => !server.includes(k))).toEqual([]);
    expect(sorted(actionRequestRequired)).toEqual(requiredOf('ApprovalActionRequest'));
    // The phone only sends APPROVE / REJECT / RETURN, all known to the server.
    expect(propsOf('ApprovalActionRequest', 'action')?.enum).toEqual(expect.arrayContaining(['APPROVE', 'REJECT', 'RETURN']));
    expect(sorted(actionResult)).toEqual(keysOf('ApprovalActionResult'));
  });

  it('paths and query enums the phone calls exist (box mine / delegated, status PENDING)', () => {
    const p = spec().paths;
    expect(p['/api/v1/approvals/requests/{id}']?.get).toBeTruthy();
    expect(p['/api/v1/approvals/requests/{id}/actions']?.post).toBeTruthy();
    const params = p['/api/v1/approvals/inbox']!.get!.parameters ?? [];
    const enumOf = (n: string) => params.find((x) => x.name === n)?.schema?.enum ?? [];
    expect(enumOf('box')).toEqual(expect.arrayContaining(['mine', 'delegated']));
    expect(enumOf('status')).toContain('PENDING');
    expect(params.map((x) => x.name)).toEqual(expect.arrayContaining(['cursor', 'limit']));
  });

  it('masters pull: MasterValueRecord fields are the ones the phone reads (parentCode / parentValueId / color / metadata)', () => {
    expect(keysOf('MasterValueRecord')).toEqual(MASTER_PULL_FIELDS);
    const rec = masterRecord({ id: 'v1', listKey: 'city', code: 'PUNE', sort: 10, active: false, labels: { en: 'Pune' }, color: '#112233', metadata: { a: 1 }, parentValueId: 'p1', parentCode: 'MH' }, 'x');
    expect(rec).toEqual({ id: 'v1', listKey: 'city', code: 'PUNE', sort: 10, active: false, labels: { en: 'Pune' }, color: '#112233', metadata: { a: 1 }, parentId: 'p1', parentCode: 'MH' });
  });
});

/**
 * PHASE7_CONTRACT §11.0–§11.6 (modules 1–6): every field of the phone's wire types (Required<> forces optional ones
 * to be listed) against docs/openapi.json, both directions — a rename / addition / removal on either side fails.
 */
const L0 = { en: '' };
const orgSettingsWire: Required<BootstrapOrgSettings> = {
  timezone: '', languages: ['en'], defaultLanguage: 'en', currency: '', dateFormat: '', timeFormat: '', distanceUnit: 'KM', weekStart: 1, workingDays: [1], privacyText: L0,
};
const shiftWire: Required<BootstrapShift> = {
  id: '', calendarId: '', code: '', name: '', labels: L0, startTime: '', endTime: '', graceMinutes: 0, breakMinutes: 0, isDefault: true, active: true, version: 1,
};
const weeklyOffWire: Required<BootstrapWeeklyOff> = { weekday: 7, weeks: [], halfDay: false };
const holidayWire: Required<BootstrapHoliday> = { id: '', date: '', name: '', labels: L0, typeCode: '', optional: false };
const calendarWire: Required<BootstrapCalendar> = { id: '', code: '', name: '', labels: L0, shifts: [], weeklyOffs: [], holidays: [] };
const correctionWire: Required<ProfileCorrection> = { fields: [], note: null, requestedAt: '', status: 'OPEN', resolvedAt: null, resolvedBy: null, resolution: null, clientId: null };
const employeeProfileWire: Required<MeEmployeeProfile> = {
  departmentCode: null, designationCode: null, gradeCode: null, employmentTypeCode: null, joiningDate: null,
  team: { id: '', name: '' }, territory: { nodeId: '', code: '', name: '' }, manager: { id: '', name: '' }, correctionRequest: null,
  offices: [], shift: { id: '', code: '', name: '', labels: {}, start: '', end: '' }, status: 'ACTIVE',
};
const confirmIn: Required<ProfileConfirmInput> = { name: '', email: '', correction: { fields: ['team'], note: null }, deviceConfirmedAt: '', clientId: '', forUserId: '' };
const confirmOut: Required<ProfileConfirmResult> = { profileConfirmedAt: '', correctionRequest: null, deviceConfirmedAt: null };
const contactWire: Required<CustomerContactWire> = { id: '', name: '', designation: null, phone: null, email: null, isPrimary: true };
const customerWire: Required<CustomerRecordWire> = {
  id: '', code: null, name: '', phone: null, category: null, address: null, lat: null, lng: null, customData: {}, version: 1,
  type: null, customerClass: null, priority: null, visitFrequency: null, visitEveryDays: null, parentCustomerId: null, territoryNodeId: null,
  territoryName: null, assignedUserId: null, status: '', verificationStatus: null, verificationLabels: null, verificationCategory: null, taxId: null,
  email: null, addressLine2: null, city: null, district: null, state: null, pinCode: null, pincode: null, locationAccuracyM: null,
  locationCapturedAt: null, contacts: [],
};
const candidateWire: Required<DuplicateCandidate> = { id: '', name: '', code: null, distanceM: null, score: 1, matchedOn: [], outOfScope: false };
const overrideWire: Required<DuplicateOverride> = { reason: '', remark: null, candidateIds: [] };
const beatWire: Required<BeatRecordWire> = {
  id: '', code: '', name: '', labels: L0, territoryNodeId: null, territoryName: null, preferredDays: [], frequency: null, frequencyCode: null,
  priority: null, priorityCode: null, active: true, customers: [{ customerId: '', sequence: 1 }], customerIds: [],
  assignment: { effectiveFrom: '', effectiveTo: null, via: 'EMPLOYEE' }, assignments: [{ effectiveFrom: '', effectiveTo: null, via: 'TEAM' }],
  effectiveFrom: '', effectiveTo: null, version: 1,
};
type PolicyField = { path: string; default: unknown };

d('PHASE7 §11 (modules 1–6) ↔ docs/openapi.json', () => {
  const resolve = (x: Schema | undefined): Schema | undefined => {
    if (!x) return x;
    if (x.$ref) return schemas()[x.$ref.split('/').pop()!];
    const alt = x as { anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[] };
    const inner = [...(alt.anyOf ?? []), ...(alt.oneOf ?? []), ...(alt.allOf ?? [])].find((y) => y.$ref || y.properties);
    return inner ? resolve(inner) : x;
  };
  const fieldsOf = (x: Schema | undefined) => Object.keys(resolve(x)?.properties ?? {}).sort();
  const at = (name: string, path: string) => {
    let cur: Schema | undefined = schemas()[name];
    for (const p of path.split('.').filter(Boolean)) cur = p === '[]' ? resolve(cur)?.items : resolve(cur)?.properties?.[p];
    return cur;
  };

  it('§11.1 bootstrap orgSettings / calendar (+ shift, weekly off, holiday): same fields, ISO weekdays', () => {
    expect(fieldsOf(propsOf('BootstrapResponse', 'orgSettings'))).toEqual(sorted(orgSettingsWire));
    expect(requiredOf('BootstrapOrgSettings')).toEqual(sorted(orgSettingsWire));
    expect(propsOf('BootstrapOrgSettings', 'weekStart')).toMatchObject({ type: 'integer', minimum: 1, maximum: 7 });
    expect(fieldsOf(propsOf('BootstrapResponse', 'calendar'))).toEqual(sorted(calendarWire));
    expect(fieldsOf(at('BootstrapCalendar', 'shifts.[]'))).toEqual(sorted(shiftWire));
    expect(fieldsOf(at('BootstrapCalendar', 'weeklyOffs.[]'))).toEqual(sorted(weeklyOffWire));
    expect(fieldsOf(at('BootstrapCalendar', 'holidays.[]'))).toEqual(sorted(holidayWire));
  });

  it('§11.2 /auth/me employeeProfile, ProfileCorrection, PATCH /mobile/profile/confirm request / response', () => {
    expect(fieldsOf(propsOf('MeResponse', 'employeeProfile'))).toEqual(sorted(employeeProfileWire));
    expect(requiredOf('MeEmployeeProfile')).toEqual(sorted(employeeProfileWire));
    for (const k of ['team', 'territory', 'manager'] as const) {
      expect([k, fieldsOf(propsOf('MeEmployeeProfile', k))]).toEqual([k, sorted(employeeProfileWire[k]!)]);
    }
    expect(keysOf('ProfileCorrection')).toEqual(sorted(correctionWire));
    expect(orNotYet('ProfileConfirmRequest', 'forUserId')).toEqual(sorted(confirmIn));
    expect(fieldsOf(propsOf('ProfileConfirmRequest', 'correction'))).toEqual(sorted(confirmIn.correction));
    expect(propsOf('ProfileConfirmRequest', 'correction')?.required).toEqual(['fields']);
    // Correctable field names fit the server's limits (1–64 characters, at most 20).
    expect(CORRECTABLE_FIELDS.length).toBeLessThanOrEqual(20);
    expect(CORRECTABLE_FIELDS.every((f) => f.length >= 1 && f.length <= 64)).toBe(true);
    expect(keysOf('ProfileConfirmResponse')).toEqual(sorted(confirmOut));
  });

  it('§11.5 customers pull record and contacts: same fields', () => {
    expect(keysOf('CustomerRecord')).toEqual(sorted(customerWire));
    expect(fieldsOf(at('CustomerRecord', 'contacts.[]'))).toEqual(sorted(contactWire));
    expect(keysOf('CustomerContact')).toEqual(sorted(contactWire));
  });

  it('§11.5 push payload: every field the phone sends is a writeable server field; duplicate override / candidates match', () => {
    const payload = createPayload(emptyCustomer('x'), { reason: 'OTHER' });
    const writeable = keysOf('CustomerCreateRequest');
    expect(Object.keys(payload).filter((k) => !writeable.includes(k))).toEqual([]);
    expect(Object.keys(payload).filter((k) => ['code', 'status', 'verificationStatus', 'assignedUserId', 'territoryNodeId', 'version'].includes(k))).toEqual([]);
    expect(keysOf('DuplicateOverride')).toEqual(sorted(overrideWire));
    expect(requiredOf('DuplicateOverride')).toEqual(['reason']);
    expect(keysOf('DuplicateCandidate')).toEqual(sorted(candidateWire));
    // §11.8.1: the redacted shape — every field always present, identifying ones nullable, outOfScope required.
    for (const k of ['id', 'name', 'code', 'distanceM', 'score']) expect([k, (propsOf('DuplicateCandidate', k) as { nullable?: boolean } | undefined)?.nullable]).toEqual([k, true]);
    expect(requiredOf('DuplicateCandidate')).toEqual(sorted(candidateWire));
    expect(keysOf('DuplicateCheckResult')).toEqual(['candidates', 'hiddenMatches', 'rules']);
    const kinds: Record<DuplicateCandidate['matchedOn'][number], true> = { phone: true, taxId: true, code: true, name: true };
    expect([...(propsOf('DuplicateCandidate', 'matchedOn')?.items?.enum ?? [])].sort()).toEqual(sorted(kinds));
  });

  it('§11.8.7 VisitRecord: the phone keeps every field (check-out GPS included)', () => {
    // `userId` is added by the pull next to the record (sync-pull.service: `{ ...record, userId }`), not part of VisitRecord.
    const visit: Required<Omit<Visit, 'userId'>> = {
      id: '', customerId: '', plannedDate: '', sequence: 1, status: '', outcome: null, notes: null, missedReason: null, checkInAt: null,
      checkInLat: null, checkInLng: null, completedAt: null, version: 1, checkOutAt: null, checkOutLat: null, checkOutLng: null,
    };
    // PHASE9 §11.6: the newer fields are kept as sent in the visit's `data` column (VisitRecordExtras).
    expect(orNotYet('VisitRecord', 'workflowVersion')).toEqual([...sorted(visit), ...VISIT_RECORD_EXTRA_KEYS].sort());
  });

  it('PHASE11 §4.2d: a photo without a link says why, in the word the phone knows; an attendance day says that places were left out', () => {
    const p = (k: string) => at('CustomerPhotoList', `items.[].${k}`) as { nullable?: boolean; enum?: string[] } | undefined;
    expect([p('downloadUrl')?.nullable, p('expiresAt')?.nullable, p('reason')?.enum]).toEqual([true, true, [PHOTO_CLOSED]]);
    expect(keysOf('AttendanceRecord')).toContain('positionsHidden');
    // P11-B179: also a task, a claim and the answers of a form say it (optional: only when something was left out)
    for (const s of ['TaskDetail', 'ExpenseClaim', 'FormSubmission']) expect([s, keysOf(s).includes('positionsHidden'), requiredOf(s).includes('positionsHidden')]).toEqual([s, true, false]);
  });

  it('§11.5 duplicate policy: the fields and defaults the phone reads are the seeded policy fields', () => {
    const seed = JSON.parse(fs.readFileSync(AUTHZ_JSON, 'utf8')) as { policyFields: PolicyField[] };
    const byPath = Object.fromEntries(seed.policyFields.map((f) => [f.path, f.default]));
    expect(byPath['customer.duplicateRadiusM']).toBe(DEFAULT_DUPLICATE_RULES.radiusM);
    expect(byPath['customer.duplicateNameThreshold']).toBe(DEFAULT_DUPLICATE_RULES.nameThreshold);
    expect(byPath['customer.fuzzyNameMatch']).toBe(DEFAULT_DUPLICATE_RULES.fuzzyName);
  });

  it('§11.6 beats pull record: same fields (assignment, customers); weekday codes; dataset + module', () => {
    expect(keysOf('BeatRecord')).toEqual(sorted(beatWire));
    expect(requiredOf('BeatRecord')).toEqual(sorted(beatWire));
    expect(fieldsOf(propsOf('BeatRecord', 'assignment'))).toEqual(sorted(beatWire.assignment));
    // §11.8.6: every window the caller covers the beat in.
    expect(fieldsOf(at('BeatRecord', 'assignments.[]'))).toEqual(sorted(beatWire.assignments[0]!));
    expect(at('BeatRecord', 'assignments.[].via')?.enum).toEqual(['EMPLOYEE', 'TEAM']);
    expect(fieldsOf(at('BeatRecord', 'customers.[]'))).toEqual(sorted(beatWire.customers[0]!));
    expect(propsOf('BeatRecord', 'preferredDays')?.items?.enum).toEqual(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
    const spec = JSON.parse(fs.readFileSync(OPENAPI, 'utf8')) as { paths: Record<string, { get?: { parameters?: { name: string; schema?: { enum?: string[] } }[] } }> };
    const datasets = spec.paths['/api/v1/mobile/sync/pull']!.get!.parameters!.find((x) => x.name === 'dataset')!.schema!.enum!;
    const phone: Record<PullDataset, true> = { customers: true, visits: true, attendance: true, masters: true, terminology: true, beats: true, plans: true, tasks: true, expenses: true, leave: true, entity_records: true };
    // PHASE9 ratchet: datasets the phone already knows that the spec does not list yet (contract §10.3) — see the
    // PHASE9 block below. Everything else must be exactly the server's.
    expect([...datasets].sort()).toEqual(sorted(phone).filter((k) => !PHASE9_PENDING.datasets.includes(k)));
    expect(DATASET_MODULE.beats).toBe('beat_planning');
    expect(AUTHZ_SEED.syncPullGates).toMatchObject({ beats: 'mobile.beats' });
  });
});

/**
 * PHASE8 §11.0–§11.7 (backend modules 1–7): every wire type of the phone's planning code is compared field by field with
 * the shipped spec — the `plans` pull record (WorkPlanDetail + PlanItem + PlanItemOrigin + moves), change requests
 * (PlanChangeRequestCreate / PlanItemInput / PlanItemPatch / PlanChangeRequestRow), my targets (MobileTargets /
 * TargetAchievement / TargetTypeInfo), issues (IssueSummary / IssueDetail / create / comment / transition) and the
 * mobile paths, gates, policy name and master remark key. No tolerance: the phone was aligned to the shipped backend.
 */
d('PHASE8 §11 ↔ docs/openapi.json + authz-seed.json', () => {
  const resolve = (x: Schema | undefined): Schema | undefined => {
    if (!x) return x;
    if (x.$ref) return schemas()[x.$ref.split('/').pop()!];
    const alt = x as { anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[] };
    const inner = [...(alt.anyOf ?? []), ...(alt.oneOf ?? []), ...(alt.allOf ?? [])].find((y) => y.$ref || y.properties);
    return inner ? resolve(inner) : x;
  };
  const fieldsOf = (x: Schema | undefined) => Object.keys(resolve(x)?.properties ?? {}).sort();
  const at = (name: string, path: string) => {
    let cur: Schema | undefined = schemas()[name];
    for (const p of path.split('.').filter(Boolean)) cur = p === '[]' ? resolve(cur)?.items : resolve(cur)?.properties?.[p];
    return cur;
  };
  const enumOf = (name: string, field: string) => [...(resolve(propsOf(name, field))?.enum ?? [])].sort();

  const move: Required<PlanItemMoveWire> = { action: '', fromDate: null, toDate: null, fromUserId: null, toUserId: null, reasonCode: null, remark: null, at: '' };
  const origin: Required<PlanItemOriginWire> = { itemId: '', date: null, userId: null, userName: null, planId: '', reasonCode: null, carryForwardCount: 0, moves: [move] };
  const item: Required<PlanItemWire> = {
    id: '', planId: '', itemType: 'VISIT', userId: null, userName: null, customerId: null, customerCode: null, customerName: null, customerLat: null, customerLng: null,
    beatId: null, beatCode: null, date: null, endDate: null, sequence: null, timeFrom: null, timeTo: null, purposeCode: null, priorityCode: null, expectedOutcome: null,
    taskRef: null, targetRef: null, metricCode: null, value: null, title: null, source: 'GENERATED', originItemId: null, originIssueId: null, sourceItemId: null, state: 'PLANNED',
    visitId: null, visitStatus: null, origin, version: 1,
  };
  const action: Required<PlanActionWire> = { action: '', to: '', labels: {}, reasonRequired: false };
  const version: Required<PlanVersionEntryWire> = { version: 1, action: '', status: '', reason: null, actorUserId: null, actorName: null, at: '', itemCount: 0, warnings: [] };
  const changeRow: Required<PlanChangeRequestRowWire> = {
    id: '', planId: '', planKind: 'DAY', planTitle: '', ownerUserId: null, ownerName: null, status: 'PENDING', reason: '', diff: { add: [], remove: [], update: [] },
    requestedBy: '', requestedByName: null, approvalRequestId: null, decidedBy: null, decidedAt: null, decisionComment: null, planVersion: 1, appliedVersion: null,
    version: 1, createdAt: '',
  };
  const plan: Required<WorkPlanDetailWire> = {
    id: '', kind: 'WEEK', periodId: '', periodStart: '', periodEnd: '', nodeId: null, nodeName: null, ownerUserId: null, ownerName: null, parentPlanId: null, title: '',
    status: '', statusLabels: {}, statusCategory: '', workflowVersion: 1, locked: true, lockedReason: null, itemCount: 0, visitCount: 0, submittedAt: null, approvedAt: null,
    publishedAt: null, approvalRequestId: null, pendingApproval: false, ownPlan: false, origin: null, canDecide: false, version: 1, createdAt: '', updatedAt: '', notes: null, customData: {}, items: [item],
    actions: [action], editable: false, changeRequests: [changeRow], versions: [version],
    policy: { maxVisitsPerDay: 0, allowDuplicateVisits: false, carryForwardEscalateAfter: 0, reapproveOnEdit: false },
  };
  const input: Required<PlanItemInputWire> = {
    itemType: 'VISIT', customerId: null, beatId: null, date: null, endDate: null, sequence: null, timeFrom: null, timeTo: null, purposeCode: null, priorityCode: null,
    expectedOutcome: null, taskRef: null, targetRef: null, metricCode: null, value: null, title: null,
  };
  const { itemType: _it, ...patch } = input;
  void _it;
  const changeIn: Required<PlanChangeRequestCreate> = { version: 1, reason: '', add: [input], remove: [''], update: [{ id: '', patch }] };
  const typeInfo: Required<TargetTypeInfoWire> = { code: '', labels: {}, unit: '', aggregation: '', kpiKey: null };
  const achievement: Required<TargetAchievementWire> = { typeCode: '', type: typeInfo, target: null, planned: null, actual: null, gap: null, achievementPct: null };
  const targetsWire: Required<MobileTargetsWire> = { periodKind: '', periodId: null, periodStart: '', periodEnd: '', periodLabel: '', items: [achievement], asOf: '' };
  const person = { id: '', name: '' };
  const issue: Required<IssueSummaryWire> = {
    id: '', typeCode: null, title: '', description: null, status: '', statusLabels: null, statusCategory: null, raisedBy: person, owner: person, customerId: null,
    visitId: null, exceptionId: null, escalationLevel: 0, slaDueAt: null, overdue: false, resolvedAt: null, commentCount: 0, version: 1, createdAt: '', updatedAt: '',
  };
  const issueAction: Required<IssueActionWire> = { action: '', to: '', labels: null, reasonRequired: false };
  const issueComment: Required<IssueCommentWire> = { id: '', kind: '', author: person, body: '', metadata: {}, createdAt: '', clientId: null };
  const issueDetail: Required<IssueDetailWire> = { ...issue, actions: [issueAction], comments: [issueComment], canComment: true };
  const figures: Required<WeekFiguresWire> = {
    employees: 0, planned: 0, plannedToDate: 0, completed: 0, missed: 0, pending: 0, carriedForward: 0, rescheduled: 0, reassigned: 0, unplanned: 0, sales: null, collection: null,
    coveragePct: null, productivePct: null, adherencePct: null, target: null, achievementPct: null, gap: null,
  };
  const weekEmployee: Required<WeekEmployeeWire> = { ...figures, userId: '', userName: '', nodeId: null, nodeName: null };
  const weekSummary: Required<WeekSummaryWire> = {
    periodId: '', periodStart: '', periodEnd: '', periodLabel: '', frozen: false, closure: null, totals: figures, nodes: [], employees: [weekEmployee], total: 1, page: 1, pageSize: 1,
  };
  const issueIn: Required<IssueCreateRequest> = { title: '', description: null, typeCode: '', toUserId: '', customerId: null, visitId: null, operationId: '' };
  const commentIn: Required<IssueCommentRequest> = { body: '', operationId: '' };
  const transitionIn: Required<IssueTransitionRequest> = { action: '', version: 1, comment: '' };

  it('§11.7 plans pull record = WorkPlanDetail (items, origin, moves, actions, versions, change requests)', () => {
    expect(keysOf('WorkPlanDetail')).toEqual(sorted(plan));
    // PHASE10 §11.9.1 / §11.9.7: `ownPlan`, `origin` and `canDecide` are optional on the wire.
    expect(fieldsOf(at('PullChange', 'cancellation'))).toEqual(sorted(pullChange.cancellation));
    expect(requiredOf('WorkPlanDetail')).toEqual(sorted(plan).filter((k) => !['ownPlan', 'origin', 'canDecide'].includes(k)));
    expect(keysOf('PlanItem')).toEqual(sorted(item));
    expect(keysOf('PlanItemOrigin')).toEqual(sorted(origin));
    // `systemReason` (P11-C65): not read yet, a move without a reason shows none
    expect(fieldsOf(at('PlanItemOrigin', 'moves.[]')).filter((k) => k !== 'systemReason')).toEqual(sorted(move));
    expect(fieldsOf(at('WorkPlanDetail', 'items.[]'))).toEqual(sorted(item));
    expect(fieldsOf(propsOf('PlanItem', 'origin'))).toEqual(sorted(origin));
    expect(keysOf('PlanAction')).toEqual(sorted(action));
    expect(keysOf('PlanVersionEntry')).toEqual(sorted(version));
    // Phase 11 P11-C50 (server 0cea94c): the warnings of a submission
    const warning: Required<PlanLoadWarningWire> = { code: 'CAPACITY_EXCEEDED', date: '', planned: null, max: null, customers: [] };
    expect(keysOf('PlanLoadWarning')).toEqual(sorted(warning));
    expect(fieldsOf(propsOf('PlanLoadWarning', 'customers')?.items)).toEqual(['id', 'name']);
    expect(keysOf('PlanChangeRequestRow')).toEqual(sorted(changeRow));
    expect(fieldsOf(propsOf('PlanChangeRequestRow', 'diff'))).toEqual(sorted(changeRow.diff));
    expect(keysOf('PlanPolicyView')).toEqual(sorted(plan.policy));
  });

  it('P11-C49 (server 1ab8f41): handed-over work — the sync reason and the list the phone reads', () => {
    expect(schemas().SyncErrorReason?.enum ?? []).toContain(HANDED_OVER);
    const row = keysOf('VisitHandoverConflict');
    for (const k of HANDOVER_CONFLICT_KEYS) expect([k, row.includes(k)]).toEqual([k, true]);
    expect(fieldsOf(propsOf('VisitHandoverConflict', 'submittedBy'))).toEqual(['id', 'name']);
    expect(fieldsOf(propsOf('VisitHandoverConflict', 'heldBy'))).toEqual(['id', 'name']);
    expect([...(propsOf('VisitHandoverConflict', 'cause')?.enum ?? [])].sort()).toEqual([...HANDOVER_CAUSES].sort());
    // part B (71d5333): files the work names that an earlier record keeps (not read by the phone, listed so a rename shows)
    expect(fieldsOf(propsOf('VisitHandoverConflict', 'otherFiles')?.items)).toEqual(['conflictId', 'fileId']);
    // at most this many files per visit action; the phone never offers more (the whole action would be refused)
    expect(propsOf('VisitActionPayload', 'photoFileIds')?.maxItems).toBe(VISIT_ACTION_MAX_PHOTOS);
    expect(propsOf('VisitActionPayload', 'documentFileIds')?.maxItems).toBe(VISIT_ACTION_MAX_DOCUMENTS);
  });

  it('PHASE10 §11.9.1 own daily plan: the create and edit bodies match the server', () => {
    const create: Required<DayPlanCreateBody> = { date: '', items: [], notes: '', submit: true };
    const edit: Required<PlanEditBody> = { version: 1, reason: '', add: [], update: [], remove: [], sequences: [] };
    // `title` is optional on the server; the phone does not offer one.
    expect(keysOf('MobileDayPlanCreateRequest').filter((k) => k !== 'title')).toEqual(sorted(create));
    expect(keysOf('PlanEditRequest')).toEqual(sorted(edit));
    expect(requiredOf('PlanEditRequest')).toEqual(expect.arrayContaining(['version', 'reason']));
  });

  it('§11.6 / §11.9 my week summary: WeekSummary, totals and employee rows; the figures the phone shows exist', () => {
    expect(keysOf('WeekSummary')).toEqual(sorted(weekSummary));
    expect(requiredOf('WeekSummary')).toEqual(sorted(weekSummary));
    expect(fieldsOf(propsOf('WeekSummary', 'totals'))).toEqual(sorted(figures));
    expect(fieldsOf(at('WeekSummary', 'employees.[]'))).toEqual(sorted(weekEmployee));
    for (const k of WEEK_FIGURE_KEYS) expect(sorted(figures)).toContain(k);
  });

  it('§11.1 / §11.4 enums: kinds, item types, sources, states, change-request statuses', () => {
    expect(enumOf('WorkPlanDetail', 'kind')).toEqual([...PLAN_KINDS].sort());
    expect(enumOf('PlanItem', 'itemType')).toEqual([...PLAN_ITEM_TYPES].sort());
    expect(enumOf('PlanItem', 'source')).toEqual([...PLAN_ITEM_SOURCES].sort());
    expect(enumOf('PlanItem', 'state')).toEqual([...PLAN_ITEM_STATES].sort());
    expect(enumOf('PlanChangeRequestRow', 'status')).toEqual([...CHANGE_REQUEST_STATUSES].sort());
  });

  it('§11.1 change request: body PlanChangeRequestCreate (+ PlanItemInput / PlanItemPatch) and the phone diff fits it', () => {
    expect(keysOf('PlanChangeRequestCreate')).toEqual(sorted(changeIn));
    expect(requiredOf('PlanChangeRequestCreate')).toEqual(['reason', 'version']);
    expect(keysOf('PlanItemInput')).toEqual(sorted(input));
    expect(keysOf('PlanItemPatch')).toEqual(sorted(patch));
    expect(fieldsOf(at('PlanChangeRequestCreate', 'update.[]'))).toEqual(['id', 'patch']);
    const body = changeRequestBody({ version: 2 }, 'r', [{ action: 'REMOVE', itemId: 'a' }, { action: 'RESCHEDULE', itemId: 'b', date: '2026-12-18' }, { action: 'ADD', customerId: 'c', date: '2026-12-19' }]);
    expect(Object.keys(body).filter((k) => !keysOf('PlanChangeRequestCreate').includes(k))).toEqual([]);
    expect(Object.keys(body.add![0]!).filter((k) => !keysOf('PlanItemInput').includes(k))).toEqual([]);
    expect(Object.keys(body.update![0]!.patch).filter((k) => !keysOf('PlanItemPatch').includes(k))).toEqual([]);
  });

  it('§11.3 my targets: MobileTargets / TargetAchievement / TargetTypeInfo', () => {
    expect(keysOf('MobileTargets')).toEqual(sorted(targetsWire));
    // optional fields that say why a figure is missing: `reason` and `hiddenPeople` are read (P11-C55), the others not yet ("—")
    const why = ['closedValueAvailable', 'hiddenPeople', 'plannedReason', 'reason'];
    expect(keysOf('TargetAchievement').filter((k) => !why.includes(k))).toEqual(sorted(achievement));
    for (const k of why) expect(requiredOf('TargetAchievement')).not.toContain(k);
    expect(keysOf('TargetTypeInfo')).toEqual(sorted(typeInfo));
  });

  it('§11.5 issues: IssueSummary / IssueDetail / create / comment / transition', () => {
    expect(keysOf('IssueSummary')).toEqual(sorted(issue));
    expect(keysOf('IssueDetail')).toEqual(sorted(issueDetail));
    expect(fieldsOf(at('IssueDetail', 'actions.[]'))).toEqual(sorted(issueAction));
    expect(fieldsOf(at('IssueDetail', 'comments.[]'))).toEqual(sorted(issueComment));
    expect(fieldsOf(propsOf('IssueSummary', 'raisedBy'))).toEqual(sorted(person));
    expect(keysOf('IssueCreateRequest')).toEqual(sorted(issueIn));
    expect(requiredOf('IssueCreateRequest')).toEqual(['title']);
    expect(keysOf('IssueCommentRequest')).toEqual(sorted(commentIn));
    expect(keysOf('IssueTransitionRequest')).toEqual(sorted(transitionIn));
    const body = issueCreateBody({ operationId: 'o', title: 't', description: 'd', typeCode: 'STOCK_ISSUE', customerId: 'c', visitId: 'v' });
    expect(Object.keys(body).filter((k) => !keysOf('IssueCreateRequest').includes(k))).toEqual([]);
  });

  it('§11.0 mobile paths and methods the phone calls exist', () => {
    const spec = JSON.parse(fs.readFileSync(OPENAPI, 'utf8')) as { paths: Record<string, Record<string, { parameters?: { name: string; schema?: { enum?: string[] } }[] }>> };
    const routes: [string, string][] = [
      ['/api/v1/mobile/targets/me', 'get'], ['/api/v1/mobile/plans/{id}/change-requests', 'post'], ['/api/v1/mobile/issues', 'get'], ['/api/v1/mobile/issues', 'post'],
      ['/api/v1/mobile/issues/{id}', 'get'], ['/api/v1/mobile/issues/{id}/comments', 'post'], ['/api/v1/mobile/issues/{id}/transitions', 'post'],
    ];
    for (const [path, method] of routes) expect([path, method, !!spec.paths[path]?.[method]]).toEqual([path, method, true]);
    expect(spec.paths['/api/v1/mobile/targets/me']!.get!.parameters!.find((p) => p.name === 'periodKind')!.schema!.enum).toEqual([...TARGET_PERIOD_KINDS]);
    // §11.9: the phone lists issues by box (all / raised / assigned), page by page.
    const issueParams = spec.paths['/api/v1/mobile/issues']!.get!.parameters!;
    expect(issueParams.find((p) => p.name === 'box')!.schema!.enum).toEqual([...ISSUE_BOXES]);
    expect((issueParams.find((p) => p.name === 'pageSize')!.schema as { maximum?: number }).maximum).toBeGreaterThanOrEqual(ISSUE_PAGE_SIZE);
    expect(issueParams.some((p) => p.name === 'page')).toBe(true);
    expect(!!spec.paths['/api/v1/mobile/plans/week-summary']?.get?.parameters?.some((p) => p.name === 'date')).toBe(true);
    // The pre-backend guesses are gone from the spec and from the phone.
    for (const old of ['/api/v1/plans/{id}/change-requests', '/api/v1/issues']) expect(spec.paths[old]).toBeUndefined();
  });

  it('§11.0 gates, pull gate, navigation, policy name and the missed-reason remark key come from the seeds', () => {
    const seed = JSON.parse(fs.readFileSync(AUTHZ_JSON, 'utf8')) as { gates: Record<string, string[]>; syncPullGates: Record<string, string>; policyFields: PolicyField[] };
    expect(PLAN_VIEW_PERMISSIONS).toEqual(seed.gates['mobile.plans']);
    expect(TARGET_VIEW_PERMISSIONS).toEqual(seed.gates['mobile.targets']);
    expect(ISSUE_PERMISSIONS).toEqual(seed.gates['mobile.issues']);
    expect(PLAN_CHANGE_PERMISSIONS).toEqual(seed.gates['mobile.plan.change']);
    expect(seed.syncPullGates.plans).toBe('mobile.plans');
    expect(SYNC_PULL_PERMISSIONS.plans).toEqual(seed.gates['mobile.plans']);
    expect(seed.policyFields.find((f) => f.path === FIELD_CHANGE_POLICY)?.default).toBe(true);
    expect(DATASET_MODULE.plans).toBe('beat_planning');
    const drawer = AUTHZ_SEED.navigation.filter((n) => ['plans', 'targets', 'issues'].includes(n.key)).map((n) => [n.key, n.gateKey, n.moduleKey]);
    expect(drawer).toEqual([['plans', 'mobile.plans', 'beat_planning'], ['targets', 'mobile.targets', 'targets'], ['issues', 'mobile.issues', 'beat_planning']]);
    // The mock's field user holds no planning keys: it reaches plans / targets / issues by the gates (no stand-in grants).
    expect(FIELD_EMPLOYEE_PERMISSIONS.filter((k) => /^(plan|target|issue)\./.test(k))).toEqual([]);
    const masters = fs.readFileSync(`${BACK}/prisma/seed-masters.ts`, 'utf8');
    expect(masters).toMatch(/v\('OTHER', \d+, L\('Other'[^)]*\), \{ metadata: \{ remarkRequired: true \} \}\)/);
    expect(masters).not.toMatch(/requiresRemark/);
  });
});

/**
 * PHASE7 §11.7.4: the visit workflow fields the phone reads from the bootstrap (transition labels, reasonRequired,
 * evidence gps / comment, permissions) and the WorkflowState fields, against the shipped openapi.json.
 */
d('visit workflow v2 (§11.7.4) ↔ docs/openapi.json', () => {
  it('WorkflowTransition carries every field the phone reads', () => {
    const transition: Required<WorkflowTransition> = { from: '', to: '', action: '', labels: {}, reasonRequired: true, evidence: {}, permissions: [] };
    for (const k of Object.keys(transition)) expect(keysOf('WorkflowTransition')).toContain(k);
    const evidence: Required<WorkflowTransition['evidence'] & object> = { gps: true, comment: true, photo: true, signature: true, form: '' };
    expect(sorted(evidence)).toEqual(keysOf('WorkflowEvidence'));
  });
  it('WorkflowState: code / category / labels', () => {
    for (const k of ['code', 'category', 'labels']) expect(keysOf('WorkflowState')).toContain(k);
  });
});

/**
 * PHASE9 ratchet (PHASE9_CONTRACT §11 not appended yet): the phone already speaks the Phase 9 names the contract defines
 * (datasets, push entities, mobile / me / files paths, error codes) and builds against the mock. Each pending name must
 * NOT be in the spec yet — the moment the backend ships it this test fails, the name is removed from PHASE9_PENDING and
 * the phone's shapes are aligned with the generated ones (zero tolerance from then on).
 */
d('PHASE9 pending names ↔ docs/openapi.json (ratchet)', () => {
  const spec = () => JSON.parse(fs.readFileSync(OPENAPI, 'utf8')) as {
    paths: Record<string, { get?: { parameters?: { name: string; schema?: { enum?: string[] } }[] } }>;
    components: { schemas: Record<string, Schema> };
  };
  it('pending pull datasets are not in the spec yet', () => {
    const datasets = spec().paths['/api/v1/mobile/sync/pull']!.get!.parameters!.find((x) => x.name === 'dataset')!.schema!.enum!;
    expect(PHASE9_PENDING.datasets.filter((d) => datasets.includes(d))).toEqual([]);
  });
  it('pending push entities are not in the spec yet', () => {
    const entities = schemas().SyncOperation?.properties?.entity?.enum ?? [];
    expect(PHASE9_PENDING.entities.filter((e) => entities.includes(e))).toEqual([]);
  });
  it('pending paths are not in the spec yet', () => {
    const paths = Object.keys(spec().paths);
    expect(PHASE9_PENDING.paths.filter((p) => paths.includes(p))).toEqual([]);
  });
  it('pending error codes are not in the spec yet (the app already knows them)', () => {
    const server = schemas().ErrorBody!.properties!.code!.enum ?? [];
    expect(PHASE9_PENDING.errorCodes.filter((c) => server.includes(c))).toEqual([]);
    expect(PHASE9_PENDING.errorCodes.filter((c) => !(ERROR_CODES as readonly string[]).includes(c))).toEqual([]);
  });
});

/**
 * PHASE9 §11.1–§11.5 (backend modules 1–5: files, notifications, attendance + corrections, leave, tracking): the shapes
 * the phone sends and reads are exactly the server's (field names, required sets, technical enums, gates).
 */
d('PHASE9 §11.1–§11.5 ↔ docs/openapi.json + authz-seed.json', () => {
  const spec = () => JSON.parse(fs.readFileSync(OPENAPI, 'utf8')) as {
    paths: Record<string, Record<string, { parameters?: { name: string; schema?: { enum?: string[] } }[]; responses?: Record<string, { content?: Record<string, { schema?: Schema }> }> }>>;
  };
  const enumOf = (name: string, path: string) => [...(propsOf(name, path)?.enum ?? [])].sort();

  it('§11.5 TrackingConfig / TrackingConsentState / TrackingConsentRequest: same fields, all required, same enums', () => {
    // Code review H1 #6: `rawRetentionDays` (server 1b2980a; the phone reads it as optional for older servers).
    const cfg: Required<Omit<TrackingConfig, 'askedAt'>> = { // askedAt: the phone's own
      mode: '', periodicMinutes: null, liveSeconds: null, accuracyThresholdM: null, trackingDays: null, trackingStart: null, trackingEnd: null,
      workWindowOnly: true, mockLocationAction: null, active: false, inactiveReason: null, uploadEveryMinutes: null, batchMaxSamples: 0, serverTime: null, rawRetentionDays: null,
      decidedBy: { date: '', trackingDay: true, until: null }, // P11-B182, optional on the phone
      consent: { required: true, disclosureVersion: null, policyHash: '', accepted: false, acceptedAt: null, deviceAcceptedAt: null },
    };
    expect(sorted(cfg)).toEqual(orNotYet('TrackingConfig', 'decidedBy'));
    expect(requiredOf('TrackingConfig')).toEqual(sorted(cfg).filter((k) => keysOf('TrackingConfig').includes(k)));
    if (keysOf('TrackingConfig').includes('decidedBy')) expect(Object.keys(propsOf('TrackingConfig', 'decidedBy')?.properties ?? {}).sort()).toEqual(sorted(cfg.decidedBy!));
    expect(sorted(cfg.consent)).toEqual(keysOf('TrackingConsentState'));
    expect(requiredOf('TrackingConsentState')).toEqual(sorted(cfg.consent));
    const req: Required<TrackingConsentRequest> = { disclosureVersion: '', policyHash: '', deviceAcceptedAt: '', forUserId: '' };
    expect(sorted(req)).toEqual(orNotYet('TrackingConsentRequest', 'forUserId'));
    // 13.B7a-2: the phone's moment is optional on the server (older phones send none).
    expect(requiredOf('TrackingConsentRequest')).toEqual(['disclosureVersion', 'policyHash']);
    expect(enumOf('TrackingConfig', 'mode')).toEqual([...TRACKING_MODES].sort());
    expect(enumOf('TrackingConfig', 'inactiveReason')).toEqual([...TRACKING_INACTIVE_REASONS].sort());
    // Bootstrap `tracking` is the same object (nullable).
    expect(JSON.stringify(propsOf('BootstrapResponse', 'tracking'))).toContain('#/components/schemas/TrackingConfig');
  });

  it('§11.2 notifications: item fields, read body, count, keyset envelope; push token body + providers', () => {
    const item: Required<NotificationItem> = {
      id: '', eventCode: '', eventLabels: null, templateKey: '', title: '', body: '', titleLabels: {}, bodyLabels: {}, link: null, urgent: false, mandatory: false, readAt: null, createdAt: '',
    };
    expect(sorted(item)).toEqual(keysOf('NotificationItem'));
    expect(requiredOf('NotificationItem')).toEqual(sorted(item));
    expect(keysOf('NotificationLink')).toEqual(['params', 'route']);
    const read: Required<Parameters<BeatplanApi['markNotificationsRead']>[0]> = { ids: [], all: true };
    expect(sorted(read)).toEqual(keysOf('NotificationReadRequest'));
    expect(keysOf('NotificationCount')).toEqual(['unread']);
    const list = spec().paths['/api/v1/me/notifications']!.get!;
    expect(list.parameters!.map((p) => p.name).sort()).toEqual(['cursor', 'limit', 'status']);
    expect(list.parameters!.find((p) => p.name === 'status')!.schema!.enum!.sort()).toEqual(['all', 'unread'] satisfies NotificationStatusFilter[]);
    expect(Object.keys(list.responses!['200']!.content!['application/json']!.schema!.properties!)).toContain('pagination');
    const token: Required<PushTokenRequest> = { provider: 'MOCK', token: '' };
    expect(sorted(token)).toEqual(keysOf('PushTokenRequest'));
    expect(enumOf('PushTokenRequest', 'provider')).toEqual([...PUSH_PROVIDERS].sort());
    expect(keysOf('PushTokenResult')).toEqual(['id']);
    expect(spec().paths['/api/v1/me/push-tokens/{id}']?.delete).toBeDefined();
    // The mock token fits the server's length rule.
    expect(mockPushToken('00000000-0000-4000-8000-000000000000').token.length).toBeGreaterThanOrEqual(8);
  });

  it('§11.1 files: presign body, ticket, complete body; statuses; FileMeta has what the phone reads', () => {
    const presign: Required<FilePresignUploadRequest> = {
      fileId: '', purpose: 'TASK_EVIDENCE', mime: '', sizeBytes: 1, sha256: '', fileName: '', parent: { type: '', id: '' }, capturedAt: '', lat: 0, lng: 0, forUserId: '',
    };
    expect(sorted(presign)).toEqual(orNotYet('FilePresignUploadRequest', 'forUserId')); // P11-C82
    expect(requiredOf('FilePresignUploadRequest')).toEqual(['mime', 'purpose', 'sha256', 'sizeBytes']);
    expect(keysOf('FileParentRef')).toEqual(['id', 'type']);
    const ticket: Required<FileUploadTicket> = { fileId: '', method: 'PUT', url: '', headers: {}, expiresAt: '', maxBytes: 0, status: '' };
    expect(sorted(ticket)).toEqual(keysOf('FileUploadTicket'));
    expect(requiredOf('FileUploadTicket')).toEqual(sorted(ticket));
    expect(enumOf('FileUploadTicket', 'status')).toEqual([...SERVER_FILE_STATUSES].sort());
    expect(enumOf('FileMeta', 'status')).toEqual([...SERVER_FILE_STATUSES].sort());
    const meta: Required<FileMetaLite> = { id: '', purpose: '', status: '', flags: [], parent: null };
    expect(sorted(meta).filter((k) => !keysOf('FileMeta').includes(k))).toEqual([]);
    expect(keysOf('FileCompleteRequest')).toEqual(['sha256']);
    expect(spec().paths['/api/v1/files/{id}/complete']?.post).toBeDefined();
    expect(spec().paths['/api/v1/files/{id}']?.get).toBeDefined();
  });

  it('§11.3 / §11.4 offline payloads: correction + leave CREATE bodies are the server create bodies', () => {
    const correction: Required<CorrectionInput> & { id: string } = {
      id: '', date: '', kind: 'MISSED_CHECK_IN', requestedCheckInAt: null, requestedCheckOutAt: null, workTypeCode: null, reasonCode: '', remark: null, evidenceFileIds: [],
    };
    expect(sorted(correction)).toEqual(keysOf('AttendanceCorrectionCreate'));
    expect(requiredOf('AttendanceCorrectionCreate')).toEqual(['date', 'kind', 'reasonCode']);
    expect(enumOf('AttendanceCorrectionCreate', 'kind')).toEqual([...CORRECTION_KINDS].sort());
    const leave: Required<LeaveInput> & { id: string } = { id: '', typeCode: '', fromDate: '', toDate: '', fromHalf: null, toHalf: null, reason: '', documentFileId: null };
    expect(sorted(leave)).toEqual(keysOf('LeaveRequestCreate'));
    expect(requiredOf('LeaveRequestCreate')).toEqual(['fromDate', 'reason', 'toDate', 'typeCode']);
    expect(enumOf('LeaveRequestCreate', 'fromHalf')).toEqual(['FIRST', 'SECOND']);
    // Built ops send only server fields.
    const lop = leaveRequestOp('l', { typeCode: 'CL', fromDate: '2026-12-22', toDate: '2026-12-22', reason: 'x', fromHalf: 'FIRST', documentFileId: 'f' }).op.payload as object;
    expect(sorted(lop).filter((k) => !keysOf('LeaveRequestCreate').includes(k))).toEqual([]);
    const cop = correctionOp('c', { date: '2026-12-20', kind: 'WRONG_TIME', requestedCheckInAt: '2026-12-20T09:00:00Z', reasonCode: 'R', remark: 'r', evidenceFileIds: ['f'] }, '2026-12-21').op.payload as object;
    expect(sorted(cop).filter((k) => !keysOf('AttendanceCorrectionCreate').includes(k))).toEqual([]);
    // The rows stored from pulls / push results carry every field the phone reads.
    expect(sorted(leaveRequestSchema.shape).filter((k) => !keysOf('LeaveRequestRow').includes(k))).toEqual([]);
    expect(sorted(attendanceCorrectionSchema.shape).filter((k) => !keysOf('AttendanceCorrectionRow').includes(k))).toEqual([]);
  });

  it('§11.3 / §11.4 / §11.6 sync: every Phase 9 entity + dataset shipped; deviceTime in SyncPushRequest; nothing pending', () => {
    const entities = schemas().SyncOperation?.properties?.entity?.enum ?? [];
    expect(PHASE9_SYNC_ENTITIES.filter((e) => !entities.includes(e))).toEqual([]);
    const datasets = spec().paths['/api/v1/mobile/sync/pull']!.get!.parameters!.find((x) => x.name === 'dataset')!.schema!.enum!;
    expect(PHASE9_PULL_DATASETS.filter((ds) => !datasets.includes(ds))).toEqual([]);
    // The meta the phone sends next to the operations (PushMeta) is exactly the optional rest of SyncPushRequest.
    const meta: Required<PushMeta> = { deviceTime: '', unsent: { operations: 0, files: 0, oldestAt: null }, forUserId: '' };
    expect(orNotYet('SyncPushRequest', 'forUserId')).toEqual(['operations', ...sorted(meta)].sort());
    expect(requiredOf('SyncPushRequest')).toEqual(['operations']);
    expect(PHASE9_PENDING).toEqual({ datasets: [], entities: [], paths: [], errorCodes: [], bootstrapFields: [], pushRequestFields: [] });
  });

  it('§11.3–§11.5 gates (review M11): every Phase 9 gate is seeded and read from the seed only; push / pull gates map the same way', () => {
    const gates = AUTHZ_SEED.gates as Readonly<Record<string, readonly string[]>>;
    expect(PHASE9_GATE_KEYS.filter((g) => !gates[g]?.length)).toEqual([]);
    for (const g of PHASE9_GATE_KEYS) expect(phase9GateSet(g)).toBe(gates[g]);
    const push = AUTHZ_SEED.syncPushGates as Readonly<Record<string, string>>;
    for (const [key, gate] of Object.entries(push)) {
      const entity = key.split('/')[0]!;
      if (PHASE9_PUSH_GATE[entity]) expect([key, gate]).toEqual([key, PHASE9_PUSH_GATE[entity]]);
    }
    const pull = AUTHZ_SEED.syncPullGates as Readonly<Record<string, string>>;
    for (const [ds, gate] of Object.entries(pull)) if (PHASE9_PULL_GATE[ds]) expect([ds, gate]).toEqual([ds, PHASE9_PULL_GATE[ds]]);
    expect(pull.leave).toBe('mobile.leave');
  });
});

/**
 * PHASE9 §11.6–§11.10 (backend modules 6–10: visit execution, tasks, expenses, approvals completion, team): what the
 * phone sends and reads is exactly the server's. §11.11: the sync push payloads are OpenAPI components too.
 */
d('PHASE9 §11.6–§11.11 ↔ docs/openapi.json + authz-seed.json', () => {
  const enumOfSchema = (name: string, path: string) => [...(propsOf(name, path)?.enum ?? [])].sort();
  /** Keys of an array-of-objects property's items. */
  const nestedKeys = (name: string, path: string) => Object.keys(propsOf(name, path)?.items?.properties ?? {}).sort();

  it('§11.6 VisitCreatePayload / VisitActionPayload: the phone wire keys are exactly the server payload keys', () => {
    expect([...VISIT_CREATE_WIRE_KEYS].sort()).toEqual(keysOf('VisitCreatePayload'));
    expect([...VISIT_ACTION_WIRE_KEYS].sort()).toEqual(keysOf('VisitActionPayload'));
    const followUp: Required<VisitFollowUpWire> = { kind: 'VISIT', date: '', note: null, purposeCode: null, taskCategoryCode: null };
    expect(sorted(followUp)).toEqual(keysOf('VisitFollowUp'));
    expect(requiredOf('VisitFollowUp')).toEqual(['date', 'kind']);
    expect(enumOfSchema('VisitFollowUp', 'kind')).toEqual(['TASK', 'VISIT']);
    // Phone-only fields of the local row never go on the wire; position evidence and completion extras do.
    const wire = visitActionWire({
      status: 'DONE', checkInAt: 'x', completedAt: 'y', lat: 1, lng: 2, accuracyM: 8, isMock: false, outcomes: [{ code: 'ORDER' }],
      form: { formKey: 'f', formVersion: 1, values: {} }, photoFileIds: ['p'], signatureFileId: 's', documentFileIds: ['d'],
      followUp, customData: { a: 1 },
    });
    expect(Object.keys(wire).filter((k) => !VISIT_ACTION_WIRE_KEYS.includes(k as never))).toEqual([]);
    expect(Object.keys(wire)).not.toContain('checkInAt');
    // §11.6 limits: outcomes ≤ 20, photos ≤ 10, documents ≤ 5.
    expect(completionExtrasIssues({ outcomes: Array(21).fill({ code: 'X' }), photoFileIds: Array(11).fill('p'), documentFileIds: Array(6).fill('d') }).map((x) => x.path))
      .toEqual(['outcomes', 'photoFileIds', 'documentFileIds']);
  });

  it('§11.6 VisitRecord flags / participants / role: the phone knows the server enums', () => {
    expect(nestedKeys('VisitRecord', 'participants')).toEqual(['name', 'role', 'userId']);
    expect([...(propsOf('VisitRecord', 'participants')?.items?.properties?.role?.enum ?? [])].sort()).toEqual(['JOINT', 'PRIMARY']);
    expect(enumOfSchema('VisitRecord', 'role')).toEqual(['JOINT', 'OWNER']);
    expect(nestedKeys('VisitRecord', 'outcomes')).toEqual(['code', 'note', 'value']);
  });

  it('§11.7 task push: ACTION payload keys = TaskActionPayload, UPDATE = TaskUpdatePayload; TaskRecord fields the phone reads exist', () => {
    const action = taskActionOp('t', 'submit', 1, { comment: 'c', evidenceFileIds: ['f'], lat: 1, lng: 2, accuracyM: 5 }).op;
    expect(Object.keys(action.payload as object).sort()).toEqual(keysOf('TaskActionPayload'));
    expect(Object.keys(taskProgressOp('t', 1, 'n').op.payload as object).sort()).toEqual(keysOf('TaskUpdatePayload'));
    const phone = Object.keys(taskRecordSchema.shape).sort();
    expect(phone.filter((k) => !keysOf('TaskRecord').includes(k))).toEqual([]);
    // §11.11: the record names its state (labels + category) like ExpenseClaim.
    expect(phone).toEqual(expect.arrayContaining(['statusCategory', 'statusLabels']));
    // §11.11 SyncCommentPayload: cancel / submit / withdraw carry { comment? } only.
    expect(Object.keys(expenseActionOp('e', 'submit', 1, 'c').op.payload as object).filter((k) => !keysOf('SyncCommentPayload').includes(k))).toEqual([]);
    expect(Object.keys(cancelOp('leave_request', 'l', 1, 'c').op.payload as object).filter((k) => !keysOf('SyncCommentPayload').includes(k))).toEqual([]);
    expect(Object.keys(taskRecordSchema.shape.evidenceRule.unwrap().unwrap().shape).sort()).toEqual(keysOf('TaskEvidenceRule'));
    // §11.13: the latest escalation on the phone record
    expect(Object.keys(taskRecordSchema.shape.escalation.unwrap().unwrap().shape).sort()).toEqual(keysOf('TaskEscalation'));
  });

  it('§11.8 expense push: CREATE / UPDATE payload = ExpenseClaimDraft without id, items = ExpenseItemInput; ACTION { comment? }', () => {
    const draft = expenseDraftOp('e', {
      title: 'T', periodFrom: '2026-12-01', periodTo: '2026-12-02', customData: { a: 1 },
      items: [{ id: 'i', typeCode: 'TA', date: '2026-12-01', amount: 10, description: 'd', distanceKm: 3, customerId: 'c', visitId: 'v', receiptFileIds: ['r'], customData: { b: 1 } }],
    }, null).op;
    const payload = draft.payload as { items: object[] };
    expect(Object.keys(payload).sort()).toEqual(keysOf('ExpenseClaimDraft').filter((k) => k !== 'id'));
    expect(Object.keys(payload.items[0]!).sort()).toEqual(keysOf('ExpenseItemInput'));
    expect(requiredOf('ExpenseItemInput')).toEqual(['amount', 'date', 'typeCode']);
    expect(propsOf('ExpenseClaimDraft', 'items')?.maxItems).toBe(EXPENSE_LIMITS.items);
    expect(propsOf('ExpenseItemInput', 'receiptFileIds')?.maxItems).toBe(EXPENSE_LIMITS.receiptsPerItem);
    expect(propsOf('ExpenseItemInput', 'amount')?.maximum).toBe(EXPENSE_LIMITS.maxAmount);
    expect(propsOf('ExpenseItemInput', 'distanceKm')?.maximum).toBe(EXPENSE_LIMITS.maxDistanceKm);
    expect(expenseActionOp('e', 'withdraw', 1, 'why').op.payload).toEqual({ comment: 'why' });
    const phone = Object.keys(expenseClaimSchema.shape).sort();
    expect(phone.filter((k) => !keysOf('ExpenseClaim').includes(k))).toEqual([]);
  });

  it('§11.10 bootstrap team: same fields as BootstrapTeam', () => {
    expect(Object.keys(teamBlockSchema.shape).sort()).toEqual(keysOf('BootstrapTeam'));
    expect(propsOf('BootstrapResponse', 'team')).toBeDefined();
  });

  it('§11.11 bootstrap workflows: visit + task + expense_claim (module-dependent); mock transitions use only seeded task / claim actions', () => {
    expect(sorted(bootstrap.workflows)).toEqual(Object.keys(propsOf('BootstrapResponse', 'workflows')?.properties ?? {}).sort());
    expect([...(propsOf('BootstrapResponse', 'workflows')?.required ?? [])]).toEqual(['visit']);
    expect(mockFieldWorkflows(['tasks'])).toEqual({ task: MOCK_FIELD_WORKFLOWS.task });
    expect([...new Set(MOCK_FIELD_WORKFLOWS.task.transitions.map((t) => t.action))].sort()).toEqual(['accept', 'cancel', 'close', 'return', 'start', 'submit']);
    expect(Object.keys(taskRecordSchema.shape)).toEqual(expect.arrayContaining(['statusLabels', 'statusCategory']));
  });

  it('§11.6–§11.8 refusals: every new reason / issue / evidence kind has its text in en / hi / mr', () => {
    const reasons = ['UNPLANNED_NOT_ALLOWED', 'ATTENDANCE_REQUIRED', 'OUT_OF_RADIUS', 'NOT_JOINABLE', 'NOT_ASSIGNEE', 'NOT_DRAFT'];
    expect(reasons.filter((r) => !(FIELD_REASONS as readonly string[]).includes(r))).toEqual([]);
    expect([...FIELD_ISSUE_CODES].sort()).toEqual(['EMPTY', 'MIN_DURATION', 'OPTION']);
    expect([...EVIDENCE_KINDS].sort()).toEqual(['comment', 'form', 'gps', 'outcome', 'photo', 'signature']);
    for (const locale of [en, hi, mr] as { errors: Record<string, unknown> & { field: Record<string, string> } }[]) {
      expect([...reasons, ...FIELD_ISSUE_CODES, 'OUT_OF_RADIUS_m', 'MIN_DURATION_n'].filter((k) => !locale.errors.field[k])).toEqual([]);
      expect(EVIDENCE_KINDS.filter((k) => !locale.errors[`EVIDENCE_REQUIRED_${k}`])).toEqual([]);
    }
    // Server error codes the phone relies on still exist.
    const codes = (propsOf('ErrorBody', 'code')?.enum ?? []) as string[];
    if (codes.length) expect(['EVIDENCE_REQUIRED', 'CONFLICT', 'INVALID_TRANSITION', 'FORBIDDEN', 'VALIDATION_FAILED'].filter((c) => !codes.includes(c))).toEqual([]);
  });

  it('§11.7 / §11.8 gates: tasks / expenses gates seeded (non-empty); pull + push gates mapped', () => {
    const gates = AUTHZ_SEED.gates as Readonly<Record<string, readonly string[]>>;
    expect((['mobile.tasks', 'mobile.task.execute', 'mobile.expenses', 'mobile.expense.submit'] as const).filter((g) => !gates[g]?.length)).toEqual([]);
    const pull = AUTHZ_SEED.syncPullGates as Readonly<Record<string, string>>;
    expect([pull.tasks, pull.expenses]).toEqual([PHASE9_PULL_GATE.tasks, PHASE9_PULL_GATE.expenses]);
    const push = AUTHZ_SEED.syncPushGates as Readonly<Record<string, string>>;
    const pushed = Object.entries(push).filter(([k]) => k.startsWith('task') || k.startsWith('expense_claim'));
    expect(pushed.length).toBeGreaterThan(0);
    for (const [key, gate] of pushed) expect([key, gate]).toEqual([key, PHASE9_PUSH_GATE[key.split('/')[0]!]]);
  });
});

d('backend 3e8f562: visits done split (decision on sim run 2 "8 of 13")', () => {
  const nestedKeys = (name: string, path: string) => Object.keys(propsAt(name, path)?.properties ?? {}).sort();
  const propsAt = (name: string, path: string) => {
    let cur: Schema | undefined = schemas()[name];
    for (const p of path.split('.').filter(Boolean)) {
      cur = cur?.properties?.[p];
      if (cur?.$ref) cur = schemas()[cur.$ref.split('/').pop()!];
    }
    return cur;
  };
  it('team summary, team people, live positions and day summary: the phone reads every visits field', () => {
    const split = { plannedDone: 1, unplannedDone: 1 };
    const sum = teamSummarySchema.parse({ generatedAt: 'x', total: 1, visits: { planned: 1, done: 2, ...split, missed: 0, inProgress: 0 } });
    expect(sorted(sum.visits!)).toEqual(nestedKeys('TeamLiveSummary', 'visits'));
    const person = teamPersonSchema.parse({ userId: 'p', name: 'P', depth: 1, directReports: 0, visits: { planned: 1, done: 2, ...split, missed: 0, inProgress: 0 }, flags: [] });
    expect(sorted(person.visits!)).toEqual(nestedKeys('TeamLivePerson', 'visits'));
    const pos = livePositionSchema.parse({ userId: 'p', userName: 'P', status: 'LIVE', attendanceState: 'CHECKED_IN', visits: { done: 2, planned: 1, ...split } });
    expect(sorted(pos.visits)).toEqual(nestedKeys('LivePosition', 'visits'));
    const day = daySummarySchema.parse({ date: 'd', visits: { planned: 1, completed: 2, missed: 0, pending: 0, unplanned: 1, productive: 1, ...split }, openExceptions: 0 });
    expect(sorted(day.visits)).toEqual(nestedKeys('DaySummary', 'visits'));
  });
});

d('PHASE11 13.L1 leave in the next leave year ↔ docs/openapi.json', () => {
  it('LeavePreview and LeaveBalancePart: the phone reads every field; expected / parts optional', () => {
    expect(Object.keys(leavePreviewSchema.shape).sort()).toEqual(keysOf('LeavePreview'));
    expect(requiredOf('LeavePreview')).not.toContain('expected');
    expect(requiredOf('LeavePreview')).not.toContain('parts');
    expect(Object.keys(leaveBalancePartSchema.shape).sort()).toEqual(keysOf('LeaveBalancePart'));
    expect(requiredOf('LeaveBalancePart')).toEqual(Object.keys(leaveBalancePartSchema.shape).sort());
  });
});

// MAP_SETTINGS_CONTRACT §2. The backend part is merged separately: compared as soon as the document has the route.
(available && schemas().RouteSharingState ? describe : describe.skip)('route sharing ↔ docs/openapi.json', () => {
  it('RouteSharingState and RouteSharingRequest', () => {
    expect(Object.keys(routeSharingSchema.shape).sort()).toEqual(keysOf('RouteSharingState'));
    expect(requiredOf('RouteSharingState')).toEqual(Object.keys(routeSharingSchema.shape).sort());
    expect(orNotYet('RouteSharingRequest', 'forUserId')).toEqual(['accepted', 'answeredAt', 'forUserId', 'textVersion']);
    expect(requiredOf('RouteSharingRequest')).toEqual(['accepted', 'textVersion']);
  });
});
