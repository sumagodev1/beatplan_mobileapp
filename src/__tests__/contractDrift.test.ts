/**
 * Contract drift guard (BUILD_GUIDE M / test-engineer step 4): the mobile API types in src/core/api/contracts.ts
 * and src/core/sync/types.ts must match the backend contract (beatplan_back/docs/openapi.json, generated from
 * beatplan_back/src/contracts). Each sample below is typed with the MOBILE type and lists every field, so a
 * renamed/added/removed field on either side makes this test fail.
 *
 * When the backend checkout is not next to this repo (CI of this repo alone) the suite is skipped with a message.
 */
import type {
  Bootstrap,
  Branding,
  DeviceRegistration,
  DiscoverResponse,
  HeartbeatInput,
  HeartbeatResponse,
  LocationDisclosureInput,
  LocationDisclosureResult,
  Me,
  NavItem,
  Navigation,
  OtpChallenge,
  PasswordPolicy,
  Tokens,
} from '../core/api/contracts';
import { ERROR_CODES } from '../core/api/types';
import { FIELD_EMPLOYEE_PERMISSIONS, MANAGER_PERMISSIONS, ORG_ADMIN_PERMISSIONS, demoNavigation } from '../core/api/mockData';
import { CAPABILITIES, SYNC_PULL_PERMISSIONS, SYNC_PUSH_PERMISSIONS } from '../core/authz';
import type { PullChange, PullResponse, PushRequestItem, PushResult, PushResultStatus } from '../core/sync/types';
import { activeRules, resolvePasswordPolicy } from '../validation/password';

// No @types/node in this app: minimal typings for the two fs calls used here.
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as { existsSync(p: string): boolean; readFileSync(p: string, enc: 'utf8'): string };
const OPENAPI = `${__dirname}/../../../beatplan_back/docs/openapi.json`;
const available = fs.existsSync(OPENAPI);
const d = available ? describe : describe.skip;
if (!available) console.warn(`[contract] SKIPPED: ${OPENAPI} not found (backend checkout missing)`);

type Schema = { properties?: Record<string, Schema>; required?: string[]; enum?: string[]; items?: Schema; $ref?: string };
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

// Every field of each mobile type (Required<> forces optional ones to be listed too).
const passwordPolicy: Required<PasswordPolicy> = { minLength: 8, upper: true, lower: true, digit: true, special: false };
const branding: Required<Branding> = { primaryColor: '#0F5C57', secondaryColor: null, logoUrl: null, appName: null };
const discover: Required<DiscoverResponse> = { tenantName: '', orgCode: '', loginMethods: ['OTP'], passwordPolicy: {}, branding, country: 'IN' };
const bootstrap: Required<Bootstrap> = {
  user: { id: '', name: '', mobile: '', employeeCode: '' },
  tenant: { id: '', name: '', code: '', branding, configVersion: 1, subscriptionActive: true },
  modules: [],
  permissions: [],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 0 },
  workflows: { visit: { states: [], transitions: [] } },
  channels: ['MOBILE'],
  dataScope: 'OWN',
  roles: [],
  authzVersion: 1,
  policy: {},
  mustAcceptLocationDisclosure: false,
  navigation: { tabs: [], drawer: [] },
};
/**
 * Keys a type declares as required (not `?`). Listing them in a `Record<RequiredKeys<T>, true>` makes tsc refuse a
 * missing or extra key, so the runtime comparison with the spec's `required` below is exact: a field the server always
 * sends may not be optional on the phone, and an optional server field may not be required on the phone.
 */
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
type ReqList<T> = Record<RequiredKeys<T>, true>;
const bootstrapRequired: ReqList<Bootstrap> = {
  user: true, tenant: true, modules: true, permissions: true, policies: true, workflows: true, channels: true, dataScope: true,
  roles: true, authzVersion: true, policy: true, mustAcceptLocationDisclosure: true, navigation: true,
};
const meRequired: ReqList<Me> = { user: true, tenant: true, channels: true, roles: true, permissions: true, dataScope: true, authzVersion: true };
const hbOutRequired: ReqList<HeartbeatResponse> = {
  status: true, wipe: true, configurationVersion: true, tenantConfigVersion: true, authzVersion: true, serverTime: true,
};
const tenantRequired: ReqList<Bootstrap['tenant']> = { id: true, name: true, code: true, branding: true, configVersion: true, subscriptionActive: true };
const navItemRequired: ReqList<NavItem> = {
  key: true, labels: true, icon: true, route: true, order: true, permissionKeys: true, moduleKey: true, children: true,
};
const navigationRequired: ReqList<Navigation> = { tabs: true, drawer: true };
const disclosureIn: Required<LocationDisclosureInput> = { accepted: true, textVersion: '' };
const disclosureInRequired: ReqList<LocationDisclosureInput> = { accepted: true, textVersion: true };
const disclosureOut: Required<LocationDisclosureResult> = { acceptedAt: '', textVersion: '' };
const disclosureOutRequired: ReqList<LocationDisclosureResult> = { acceptedAt: true, textVersion: true };
const navItem: Required<NavItem> = { key: '', labels: {}, icon: null, route: null, order: 0, permissionKeys: [], moduleKey: null, children: [] };
const otp: Required<OtpChallenge> = { resendAfterSeconds: 0, expiresInSeconds: 0 };
const tokens: Required<Tokens> = { accessToken: '', refreshToken: '', expiresIn: 0 };
const me: Required<Me> = {
  user: { id: '', name: '', mobile: '', email: null, employeeCode: '', profileConfirmedAt: null },
  tenant: { id: '', name: '', orgCode: '', status: '' },
  channels: [],
  roles: [],
  permissions: [],
  dataScope: 'OWN',
  authzVersion: 1,
};
const hbIn: Required<HeartbeatInput> = { appVersion: '', appBuild: 1, osVersion: '', pushToken: '', batteryLevel: 1, locationPermission: '' };
const hbOut: Required<HeartbeatResponse> = { status: 'ACTIVE', wipe: false, configurationVersion: 1, tenantConfigVersion: 1, authzVersion: 1, serverTime: '' };
const reg: Required<DeviceRegistration> = { deviceId: '', platform: '', model: '', osVersion: '', appVersion: '', appBuild: 1 };
const pushItem: Required<PushRequestItem> = { operationId: '', entity: 'visit', entityId: '', op: 'ACTION', action: null, payload: {}, baseVersion: null, clientTime: '' };
const pushResult: Required<PushResult> = { operationId: '', status: 'ACCEPTED', serverVersion: 1, serverRecord: {}, error: { code: '', message: '' } };
const pullChange: Required<PullChange> = { entity: '', id: '', version: 1, deleted: false, record: {} };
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
    expect(sorted(me)).toEqual(keysOf('MeResponse'));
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
    expect(sorted(req)).toEqual(requiredOf(name));
  });

  it('bootstrap tenant: required fields match (subscriptionActive is required now)', () => {
    expect(sorted(tenantRequired)).toEqual([...(propsOf('BootstrapResponse', 'tenant')?.required ?? [])].sort());
  });

  it('POST /mobile/me/location-disclosure request / response match', () => {
    expect(sorted(disclosureIn)).toEqual(keysOf('LocationDisclosureRequest'));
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

  it('push result error carries details { permission, reason } (PHASE4 BLOCKED_BY_POLICY refusals)', () => {
    const err = propsOf('SyncPushResult', 'error');
    expect(Object.keys(err?.properties ?? {}).sort()).toEqual(['code', 'details', 'message']);
    expect(Object.keys(err?.properties?.details?.properties ?? {}).sort()).toEqual(['permission', 'reason']);
  });

  it('DeviceRegisterRequest: every mobile field exists on the server', () => {
    const server = keysOf('DeviceRegisterRequest');
    expect(sorted(reg).filter((k) => !server.includes(k))).toEqual([]);
    // and the mobile client sends everything the server requires
    expect(requiredOf('DeviceRegisterRequest').filter((k) => !(k in reg))).toEqual([]);
  });

  it('BootstrapResponse (PHASE3 + PHASE4 §6–8/§11) fields match exactly', () => {
    expect(sorted(bootstrap)).toEqual(keysOf('BootstrapResponse'));
    const b$ = schemas().BootstrapResponse!.properties!;
    expect(sorted(bootstrap.user)).toEqual(Object.keys(b$.user!.properties!).sort());
    expect(sorted(bootstrap.tenant)).toEqual(Object.keys(b$.tenant!.properties!).sort());
    expect(sorted(branding)).toEqual(Object.keys(b$.tenant!.properties!.branding!.properties!).sort());
    expect(b$.modules!.items).toMatchObject({ type: 'string' });
  });

  it('DiscoverResponse.branding has the same fields as the bootstrap branding', () => {
    expect(sorted(branding)).toEqual(Object.keys(schemas().DiscoverResponse!.properties!.branding!.properties!).sort());
  });

  it('MeResponse.user / tenant fields match', () => {
    const me$ = schemas().MeResponse!.properties!;
    expect(sorted(me.user)).toEqual(Object.keys(me$.user!.properties!).sort());
    expect(sorted(me.tenant)).toEqual(Object.keys(me$.tenant!.properties!).sort());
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
 * PHASE4_CONTRACT §11 any-of sets and demo roles. Since the Phase 4 review the server's any-of sets are platform data
 * (`permission_gates`, prisma/seed-rbac.ts PERMISSION_GATES); beatplan_back/src/rbac/permission-keys.ts only names
 * the gate of each sync push op (SYNC_PUSH_GATES) and pull dataset (SYNC_PULL_GATES), and mobile navigation rows
 * reference a gate (`gate:`) or list `perms:`. Read as text (another repository): GATE.x → gate key → any-of set.
 * Any-of sets are compared as sets (order carries no meaning), except that the server reports the FIRST key in
 * details.permission, which the phone treats as "any key of the set" (releasableForbiddenOps).
 */
const BACK = `${__dirname}/../../../beatplan_back`;
const keysFile = `${BACK}/src/rbac/permission-keys.ts`;
const rbacSeed = `${BACK}/prisma/seed-rbac.ts`;
const rbacAvailable = fs.existsSync(keysFile) && fs.existsSync(rbacSeed);
(rbacAvailable ? describe : describe.skip)('mobile ↔ backend authorization data (PHASE4_CONTRACT §11)', () => {
  const src = () => fs.readFileSync(keysFile, 'utf8');
  const seed = () => fs.readFileSync(rbacSeed, 'utf8');
  const after = (text: string, marker: string) => {
    const parts = text.split(marker);
    if (parts.length < 2) throw new Error(`[contract] "${marker}" not found in the backend source: update this test`);
    return parts[1]!;
  };
  /** GATE.<name> → gate key (permission-keys.ts). */
  const gateNames = (): Record<string, string> => {
    const b = after(src(), 'export const GATE = {').split('} as const')[0]!;
    return Object.fromEntries([...b.matchAll(/(\w+): '([a-z.]+)'/g)].map((m) => [m[1]!, m[2]!]));
  };
  /** gate key → any-of permission keys (seed-rbac.ts PERMISSION_GATES). */
  const gateSets = (): Record<string, string[]> => {
    const b = after(seed(), 'export const PERMISSION_GATES').split('\n];')[0]!;
    return Object.fromEntries(
      [...b.matchAll(/key: '([a-z.]+)',\s*anyOf: \[([^\]]*)\]/g)].map((m) => [
        m[1]!,
        [...m[2]!.matchAll(/'([a-z.]+)'/g)].map((k) => k[1]!),
      ]),
    );
  };
  const setOf = (gateRef: string) => {
    const key = gateNames()[gateRef];
    const set = key ? gateSets()[key] : undefined;
    if (!set) throw new Error(`[contract] gate GATE.${gateRef} has no seeded any-of set`);
    return [...set].sort();
  };
  const block = (name: string) => after(src(), `export const ${name}`).split('\n};')[0]!;
  const stringArray = (name: string) =>
    [...after(seed(), `const ${name} = [`).split('];')[0]!.matchAll(/'([a-z.]+)'/g)].map((m) => m[1]!);

  it('every gate the server names is seeded with a non-empty any-of set', () => {
    const sets = gateSets();
    const names = gateNames();
    expect(Object.keys(names).length).toBeGreaterThanOrEqual(8);
    for (const [ref, key] of Object.entries(names)) expect([ref, (sets[key] ?? []).length > 0]).toEqual([ref, true]);
  });

  it("sync push any-of sets (entity + op) are the server's", () => {
    const b = block('SYNC_PUSH_GATES');
    for (const entity of ['customer', 'visit', 'attendance'] as const) {
      const ent = after(b, `${entity}: {`).split('}')[0]!;
      for (const op of ['CREATE', 'UPDATE', 'DELETE', 'ACTION'] as const) {
        const ref = new RegExp(`${op}: GATE\\.(\\w+)`).exec(ent)?.[1];
        expect([entity, op, !!ref]).toEqual([entity, op, true]);
        expect([entity, op, [...SYNC_PUSH_PERMISSIONS[entity][op]].sort()]).toEqual([entity, op, setOf(ref!)]);
      }
    }
  });

  it("sync pull any-of sets are the server's (and the screen gates use the same sets)", () => {
    const b = block('SYNC_PULL_GATES');
    for (const ds of ['customers', 'visits', 'attendance']) {
      const ref = new RegExp(`${ds}: GATE\\.(\\w+)`).exec(b)?.[1];
      expect([ds, !!ref]).toEqual([ds, true]);
      expect([ds, [...(SYNC_PULL_PERMISSIONS[ds] ?? [])].sort()]).toEqual([ds, setOf(ref!)]);
    }
    expect([...CAPABILITIES['customers.view']].sort()).toEqual([...SYNC_PULL_PERMISSIONS.customers!].sort());
    expect([...CAPABILITIES['visits.view']].sort()).toEqual([...SYNC_PULL_PERMISSIONS.visits!].sort());
    expect([...CAPABILITIES['attendance.view']].sort()).toEqual([...SYNC_PULL_PERMISSIONS.attendance!].sort());
  });

  it('screen capabilities use the server gate sets (§11: add outlet, mark attendance, execute visit)', () => {
    const sets = gateSets();
    expect([...CAPABILITIES['customers.create']].sort()).toEqual([...sets['mobile.customer.create']!].sort());
    expect([...CAPABILITIES['attendance.mark']].sort()).toEqual([...sets['mobile.attendance.mark']!].sort());
    expect([...CAPABILITIES['visit.execute']].sort()).toEqual([...sets['mobile.visit.edit']!].sort());
  });

  it('demo roles hold exactly the backend template permissions (Field Employee = MOBILE keys only)', () => {
    const field = stringArray('FIELD');
    const team = stringArray('TEAM');
    expect([...FIELD_EMPLOYEE_PERMISSIONS].sort()).toEqual([...field].sort());
    expect([...MANAGER_PERMISSIONS].sort()).toEqual([...new Set([...team, ...field, 'report.standard.view'])].sort());
    expect([...ORG_ADMIN_PERMISSIONS].sort()).toEqual([...stringArray('ORG_ADMIN')].sort());
  });

  it('mobile navigation seed: same items, routes and any-of permission keys as the server rows', () => {
    const sets = gateSets();
    const rows = seed()
      .split('\n  N(')
      .filter((r) => r.startsWith("'MOBILE_TAB'") || r.startsWith("'MOBILE_DRAWER'"))
      .map((r) => r.split('\n  N(')[0]!.split('}),')[0]!);
    const server = rows.map((r) => {
      const key = /^'MOBILE_\w+', '([\w.-]+)'/.exec(r)![1]!;
      const gate = /gate: '([a-z.]+)'/.exec(r)?.[1];
      const perms = /perms: \[([^\]]*)\]/.exec(r)?.[1];
      const keys = gate ? (sets[gate] ?? ['<unknown gate>']) : perms ? [...perms.matchAll(/'([a-z.]+)'/g)].map((m) => m[1]!) : [];
      return { key, perms: [...keys].sort() };
    });
    const mine = [...demoNavigation.tabs, ...demoNavigation.drawer];
    for (const item of mine) {
      const row = server.find((r) => r.key === item.key);
      expect([item.key, !!row]).toEqual([item.key, true]);
      expect([item.key, [...item.permissionKeys].sort()]).toEqual([item.key, row!.perms]);
    }
  });
});
