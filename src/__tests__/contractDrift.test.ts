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
  Me,
  OtpChallenge,
  PasswordPolicy,
  Tokens,
} from '../core/api/contracts';
import { ERROR_CODES } from '../core/api/types';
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
 * PHASE4_CONTRACT §6–8 fields (shared contract, backend implementing in parallel). Optional on the phone, so they are
 * accepted whether or not this backend checkout already has them; nothing else may drift. Once the backend spec has
 * them, the union equals the server's list and the test is exact again.
 */
const PHASE4_BOOTSTRAP = ['channels', 'dataScope', 'roles', 'authzVersion', 'policy', 'mustAcceptLocationDisclosure', 'navigation'];
const PHASE4_ME = ['permissions', 'dataScope', 'authzVersion'];
const PHASE4_HEARTBEAT = ['authzVersion'];
const withOptional = (server: string[], optional: string[]) => [...new Set([...server, ...optional])].sort();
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

  it('MeResponse / DeviceHeartbeatResponse have the same fields (PHASE4 additions tolerated until the spec has them)', () => {
    expect(sorted(me)).toEqual(withOptional(keysOf('MeResponse'), PHASE4_ME));
    expect(sorted(hbOut)).toEqual(withOptional(keysOf('DeviceHeartbeatResponse'), PHASE4_HEARTBEAT));
  });

  it('POST /mobile/me/location-disclosure body matches when the spec has it', () => {
    const name = Object.keys(schemas()).find((k) => /LocationDisclosure.*(Request|Body|Input)/.test(k));
    if (!name) return; // backend not there yet (PHASE4_CONTRACT §7)
    const body: Required<LocationDisclosureInput> = { accepted: true, textVersion: '' };
    expect(sorted(body)).toEqual(keysOf(name));
  });

  it('DeviceRegisterRequest: every mobile field exists on the server', () => {
    const server = keysOf('DeviceRegisterRequest');
    expect(sorted(reg).filter((k) => !server.includes(k))).toEqual([]);
    // and the mobile client sends everything the server requires
    expect(requiredOf('DeviceRegisterRequest').filter((k) => !(k in reg))).toEqual([]);
  });

  it('BootstrapResponse (PHASE3: modules, tenant.branding, tenant.configVersion) fields match', () => {
    expect(sorted(bootstrap)).toEqual(withOptional(keysOf('BootstrapResponse'), PHASE4_BOOTSTRAP));
    const b$ = schemas().BootstrapResponse!.properties!;
    expect(sorted(bootstrap.user)).toEqual(Object.keys(b$.user!.properties!).sort());
    // Decision (a) (shared contract, backend implementing): tenant.subscriptionActive. Optional on the phone (older
    // server = active), so it is accepted whether or not this backend checkout already has it; nothing else may drift.
    const serverTenant = Object.keys(b$.tenant!.properties!);
    expect(sorted(bootstrap.tenant)).toEqual([...new Set([...serverTenant, 'subscriptionActive'])].sort());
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
