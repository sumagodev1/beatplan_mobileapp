import type { BeatplanApi, HeartbeatResponse, Me, OtpChallenge, Tokens } from './contracts';
import { ApiError } from './types';
import { demoBranding, demoEmployeeProfileFor, demoHierarchyFor, demoTenantPolicy, demoUsers, DEMO_COUNTRY, DEMO_ORG, DEMO_OTP, DEMO_PASSWORD, mockScopesByPermission, type DemoUser } from './mockData';
import { failedRules, resolvePasswordPolicy } from '../../validation/password';
import { MOBILE_ACCESS_PERMISSION, SEED_LOCATION_DISCLOSURE_VERSION } from '../authz';
import type { MeEmployeeProfile, ProfileCorrection } from '../employeeProfile';

/**
 * Mock of the Phase 2 auth / device endpoints (PHASE2_CONTRACT §3–4), used by mockApi.
 * Behaves like the contract: no user enumeration, lockout after N failures, OTP resend timer,
 * device binding limit, password policy, profile confirmation.
 *
 * Dev scenarios (mock only, set from Developer tools) force the states the real server produces
 * so every state screen can be exercised without a backend.
 */
export const MOCK_SCENARIOS = [
  'ACCOUNT_INACTIVE',
  'ACCOUNT_LOCKED',
  'TENANT_SUSPENDED',
  'TENANT_EXPIRED',
  'DEVICE_LIMIT_REACHED',
  'CHANNEL_NOT_ALLOWED',
  'RATE_LIMITED',
  'DEVICE_REVOKED_WIPE',
  'DEVICE_REVOKED_KEEP',
] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

export const MOCK_SCENARIO_KEY = 'mock-auth-scenario-v1';
export const MOCK_AUTH_STATE_KEY = 'mock-auth-state-v1';
export const MOCK_CONFIG_VERSION_KEY = 'mock-config-version-v1';
/** Organization config version (bumped when the mock "Super Admin" changes modules / branding). */
export const MOCK_TENANT_CONFIG_KEY = 'mock-tenant-config-version-v1';
/** JSON array of module keys the mock organization has switched OFF (dev tools). */
export const MOCK_DISABLED_MODULES_KEY = 'mock-disabled-modules-v1';
/** '1' = the mock organization's subscription is not active (decision (a): modules [], push SUBSCRIPTION_EXPIRED). */
export const MOCK_SUBSCRIPTION_INACTIVE_KEY = 'mock-subscription-inactive-v1';

/** Mock authorization version (PHASE4_CONTRACT §3: bumped on every role / permission change). Starts at 1. */
export const MOCK_AUTHZ_VERSION_KEY = 'mock-authz-version-v1';
/** JSON array of permission keys the mock "Org Admin" removed from every role (dev tools). */
export const MOCK_REVOKED_PERMISSIONS_KEY = 'mock-revoked-permissions-v1';

/**
 * JSON array of customer ids the mock moved OUT of the caller's scope (dev tools; PHASE7 §11.8.7: reassigned away /
 * transferred / moved territory). The delta pull sends their tombstones, pushes on them are SCOPE_VIOLATION (visit
 * CREATE still allowed while the customer is on one of the caller's beats), duplicate candidates are redacted.
 */
export const MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY = 'mock-out-of-scope-customers-v1';
export async function mockOutOfScopeCustomers(kv: KeyValue): Promise<string[]> {
  return readStringArray(await kv.getItem(MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY));
}

/**
 * JSON array of customer ids the mock "Org Admin" deactivated (dev tools; PHASE7 §11.9.5): beat records leave them out
 * (the beats listing them come again in the delta pull), their future planned visits arrive cancelled.
 */
export const MOCK_DEACTIVATED_CUSTOMERS_KEY = 'mock-deactivated-customers-v1';
export async function mockDeactivatedCustomers(kv: KeyValue): Promise<string[]> {
  return readStringArray(await kv.getItem(MOCK_DEACTIVATED_CUSTOMERS_KEY));
}

export async function mockAuthzVersion(kv: KeyValue): Promise<number> {
  return Number((await kv.getItem(MOCK_AUTHZ_VERSION_KEY)) ?? 1) || 1;
}
export async function mockRevokedPermissions(kv: KeyValue): Promise<string[]> {
  return readStringArray(await kv.getItem(MOCK_REVOKED_PERMISSIONS_KEY));
}
function readStringArray(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Platform setting location_disclosure.current_version of the mock (dev tools / tests may publish another one; the
 * default is the platform seed's). '' = unset (any version accepted).
 */
export const MOCK_DISCLOSURE_VERSION_KEY = 'mock-disclosure-version-v1';
export async function mockDisclosureVersion(kv: KeyValue): Promise<string | null> {
  const v = await kv.getItem(MOCK_DISCLOSURE_VERSION_KEY);
  if (v === null) return SEED_LOCATION_DISCLOSURE_VERSION;
  return v || null;
}

/** Mock "Org Admin" withdraws every location-disclosure acceptance (dev tools): bootstrap asks again. */
export async function mockResetLocationDisclosures(kv: KeyValue): Promise<void> {
  const raw = await kv.getItem(MOCK_AUTH_STATE_KEY);
  if (!raw) return;
  const s = JSON.parse(raw) as Record<string, unknown>;
  await kv.setItem(MOCK_AUTH_STATE_KEY, JSON.stringify({ ...s, disclosures: {} }));
}

export async function mockSubscriptionActive(kv: KeyValue): Promise<boolean> {
  return (await kv.getItem(MOCK_SUBSCRIPTION_INACTIVE_KEY)) !== '1';
}

/** Mock tenant config version (starts at 1). */
export async function mockTenantConfigVersion(kv: KeyValue): Promise<number> {
  return Number((await kv.getItem(MOCK_TENANT_CONFIG_KEY)) ?? 1) || 1;
}
export async function mockDisabledModules(kv: KeyValue): Promise<string[]> {
  return readStringArray(await kv.getItem(MOCK_DISABLED_MODULES_KEY));
}

type KeyValue = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void> };

type AuthState = {
  failures: Record<string, { count: number; lockedUntil: number }>;
  otpSentAt: Record<string, number>;
  /** Pending OTP purpose per mobile (login / reset); mock OTP is always DEMO_OTP. */
  otpExpiresAt: Record<string, number>;
  passwords: Record<string, string>;
  devices: Record<string, string[]>;
  profiles: Record<string, { name?: string; email?: string; profileConfirmedAt?: string; correction?: ProfileCorrection }>;
  /** PHASE4_CONTRACT §7: users.location_disclosure_accepted_at (+ the text version they saw). */
  disclosures: Record<string, { acceptedAt: string; textVersion: string; deviceAcceptedAt?: string | null }>;
  currentUserId: string | null;
};

const emptyState = (): AuthState => ({ failures: {}, otpSentAt: {}, otpExpiresAt: {}, passwords: {}, devices: {}, profiles: {}, disclosures: {}, currentUserId: null });

type AuthDeps = { kv: KeyValue; now: () => number; online: () => void; wait: () => Promise<unknown> };

type AuthApi = Pick<
  BeatplanApi,
  'discover' | 'requestOtp' | 'resendOtp' | 'verifyOtp' | 'passwordLogin' | 'forgotPassword' | 'resetPassword' | 'refresh' | 'logout' | 'me' | 'registerDevice' | 'heartbeat' | 'confirmProfile' | 'acceptLocationDisclosure'
> & {
  /** Every authenticated endpoint calls this first (device revoked / account / tenant state). */
  guardSession(): Promise<void>;
  /** guardSession + the mobile access permission every `/mobile/*` route needs (403 FORBIDDEN { permission }). */
  guardMobileRoute(): Promise<void>;
  currentUser(): Promise<DemoUser & { name: string }>;
  /** Has the signed-in user accepted the location disclosure? */
  locationDisclosureAccepted(): Promise<boolean>;
};

export function createMockAuth(deps: AuthDeps): AuthApi {
  const policy = demoTenantPolicy;

  /** Always re-read so "Reset mock sign-in data" (which clears storage) takes effect immediately. */
  async function load(): Promise<AuthState> {
    const raw = await deps.kv.getItem(MOCK_AUTH_STATE_KEY);
    return raw ? { ...emptyState(), ...(JSON.parse(raw) as Partial<AuthState>) } : emptyState();
  }
  const save = (s: AuthState) => deps.kv.setItem(MOCK_AUTH_STATE_KEY, JSON.stringify(s));
  async function scenario(): Promise<MockScenario | null> {
    const raw = await deps.kv.getItem(MOCK_SCENARIO_KEY);
    return (MOCK_SCENARIOS as readonly string[]).includes(raw ?? '') ? (raw as MockScenario) : null;
  }
  /** One-shot scenarios clear themselves once they fire (e.g. the admin re-activates the device later). */
  const consumeScenario = () => deps.kv.setItem(MOCK_SCENARIO_KEY, '');

  const checkOrg = (orgCode: string) => {
    if (orgCode.toUpperCase() !== DEMO_ORG) throw new ApiError('NOT_FOUND', 'Organization not found', false);
  };
  const findUser = (identifier: string) => {
    const id = identifier.trim().toLowerCase();
    return demoUsers.find((u) => u.mobile === id || u.email?.toLowerCase() === id || u.employeeCode.toLowerCase() === id) ?? null;
  };
  const issueTokens = (userId: string): Tokens => ({
    accessToken: `mock-access-${userId}-${deps.now()}`,
    refreshToken: `mock-refresh-${userId}-${deps.now()}`,
    expiresIn: 900,
  });

  /** State checks shared by OTP and password login (order follows the server pipeline). */
  async function loginChecks(user: DemoUser) {
    const sc = await scenario();
    if (sc === 'TENANT_SUSPENDED' || sc === 'TENANT_EXPIRED') {
      throw new ApiError('TENANT_SUSPENDED', 'Organization is not active', false, { status: sc === 'TENANT_SUSPENDED' ? 'SUSPENDED' : 'EXPIRED' }, 403);
    }
    if (sc === 'ACCOUNT_INACTIVE') throw new ApiError('ACCOUNT_INACTIVE', 'Account is not active', false, { status: 'INACTIVE' }, 403);
    if (sc === 'CHANNEL_NOT_ALLOWED' || !user.channels.includes('MOBILE')) {
      throw new ApiError('CHANNEL_NOT_ALLOWED', 'Mobile login is not allowed for this account', false, { allowedChannels: sc ? ['WEB'] : user.channels }, 403);
    }
  }

  async function checkLock(s: AuthState, key: string) {
    if ((await scenario()) === 'ACCOUNT_LOCKED') {
      throw new ApiError('ACCOUNT_LOCKED', 'Too many failed attempts', false, { retryAfterSeconds: policy.lockoutSeconds }, 423);
    }
    const f = s.failures[key];
    if (f && f.lockedUntil > deps.now()) {
      throw new ApiError('ACCOUNT_LOCKED', 'Too many failed attempts', false, { retryAfterSeconds: Math.ceil((f.lockedUntil - deps.now()) / 1000) }, 423);
    }
  }
  async function recordFailure(s: AuthState, key: string): Promise<never> {
    const f = s.failures[key] ?? { count: 0, lockedUntil: 0 };
    f.count += 1;
    if (f.count >= policy.lockoutAttempts) {
      f.count = 0;
      f.lockedUntil = deps.now() + policy.lockoutSeconds * 1000;
    }
    s.failures[key] = f;
    await save(s);
    if (f.lockedUntil > deps.now()) {
      throw new ApiError('ACCOUNT_LOCKED', 'Too many failed attempts', false, { retryAfterSeconds: policy.lockoutSeconds }, 423);
    }
    throw new ApiError('INVALID_CREDENTIALS', 'Invalid credentials', false, undefined, 401);
  }
  async function succeed(s: AuthState, user: DemoUser): Promise<Tokens> {
    delete s.failures[user.id];
    s.currentUserId = user.id;
    await save(s);
    return issueTokens(user.id);
  }

  /**
   * OTP send with server-side resend timer. Same answer whether or not the number belongs to an (active) user —
   * login (contract C7) and forgot password alike; an unknown / inactive / locked number fails at verify instead.
   */
  async function sendOtp(orgCode: string, mobile: string, isResend: boolean): Promise<OtpChallenge> {
    deps.online();
    await deps.wait();
    checkOrg(orgCode);
    const s = await load();
    if ((await scenario()) === 'RATE_LIMITED') {
      await consumeScenario();
      throw new ApiError('RATE_LIMITED', 'Too many requests', true, { retryAfterSeconds: policy.otpResendAfterSeconds }, 429);
    }
    const last = s.otpSentAt[mobile] ?? 0;
    const wait = Math.ceil((last + policy.otpResendAfterSeconds * 1000 - deps.now()) / 1000);
    if (isResend && wait > 0) throw new ApiError('RATE_LIMITED', 'Please wait before requesting another OTP', true, { retryAfterSeconds: wait }, 429);
    s.otpSentAt[mobile] = deps.now();
    s.otpExpiresAt[mobile] = deps.now() + policy.otpExpiresInSeconds * 1000;
    await save(s);
    return { resendAfterSeconds: policy.otpResendAfterSeconds, expiresInSeconds: policy.otpExpiresInSeconds };
  }

  async function currentUser() {
    const s = await load();
    const u = demoUsers.find((x) => x.id === s.currentUserId) ?? demoUsers[0]!;
    const p = s.profiles[u.id] ?? {};
    // Permissions the mock "Org Admin" removed from every role (dev tools) are not granted any more.
    const revoked = await mockRevokedPermissions(deps.kv);
    return { ...u, name: p.name ?? u.name, email: p.email ?? u.email, permissions: u.permissions.filter((k) => !revoked.includes(k)) };
  }

  async function guardSession() {
    const sc = await scenario();
    if (sc === 'DEVICE_REVOKED_WIPE' || sc === 'DEVICE_REVOKED_KEEP') {
      await consumeScenario();
      throw new ApiError('DEVICE_REVOKED', 'This device has been revoked', false, { wipe: sc === 'DEVICE_REVOKED_WIPE' }, 403);
    }
    if (sc === 'TENANT_SUSPENDED' || sc === 'TENANT_EXPIRED') {
      throw new ApiError('TENANT_SUSPENDED', 'Organization is not active', false, { status: sc === 'TENANT_SUSPENDED' ? 'SUSPENDED' : 'EXPIRED' }, 403);
    }
    if (sc === 'ACCOUNT_INACTIVE') throw new ApiError('ACCOUNT_INACTIVE', 'Account is not active', false, { status: 'INACTIVE' }, 403);
    // PHASE4: the role lost the mobile channel while signed in (the server revokes the session; refresh → 403).
    if (sc === 'CHANNEL_NOT_ALLOWED') throw new ApiError('CHANNEL_NOT_ALLOWED', 'Mobile login is not allowed for this account', false, { allowedChannels: ['WEB'] }, 403);
  }

  /**
   * Every `/mobile/*` route also needs the mobile access permission (PHASE4_CONTRACT review changes): a role can keep
   * the MOBILE channel without it → 403 FORBIDDEN { permission }.
   */
  async function guardMobileRoute() {
    await guardSession();
    if (!(await currentUser()).permissions.includes(MOBILE_ACCESS_PERMISSION)) {
      throw new ApiError('FORBIDDEN', 'You do not have access to this function', false, { permission: MOBILE_ACCESS_PERMISSION }, 403);
    }
  }

  return {
    guardSession,
    guardMobileRoute,
    currentUser,
    async locationDisclosureAccepted() {
      // As the server: accepted, and (when a current version is set) for that version.
      const s = await load();
      const accepted = s.disclosures[(await currentUser()).id];
      const current = await mockDisclosureVersion(deps.kv);
      return !!accepted && (!current || accepted.textVersion === current);
    },

    async discover(orgCode) {
      deps.online();
      await deps.wait();
      checkOrg(orgCode);
      return { tenantName: 'Sumago Demo FMCG', orgCode: DEMO_ORG, loginMethods: [...policy.loginMethods], passwordPolicy: policy.passwordPolicy, branding: { ...demoBranding }, country: DEMO_COUNTRY };
    },
    requestOtp: (orgCode, mobile) => sendOtp(orgCode, mobile, false),
    resendOtp: (orgCode, mobile) => sendOtp(orgCode, mobile, true),
    async verifyOtp(orgCode, mobile, otp) {
      deps.online();
      await deps.wait();
      checkOrg(orgCode);
      const s = await load();
      const user = findUser(mobile);
      await checkLock(s, user?.id ?? `m:${mobile}`);
      const expires = s.otpExpiresAt[mobile] ?? 0;
      if (!user || otp !== DEMO_OTP || expires < deps.now()) return recordFailure(s, user?.id ?? `m:${mobile}`);
      await loginChecks(user);
      delete s.otpExpiresAt[mobile];
      return succeed(s, user);
    },
    async passwordLogin(orgCode, identifier, password) {
      deps.online();
      await deps.wait();
      checkOrg(orgCode);
      const s = await load();
      const user = findUser(identifier);
      const key = user?.id ?? `i:${identifier.toLowerCase()}`;
      await checkLock(s, key);
      const expected = user ? (s.passwords[user.id] ?? DEMO_PASSWORD) : null;
      if (!user || password !== expected) return recordFailure(s, key);
      await loginChecks(user);
      return succeed(s, user);
    },
    forgotPassword: (orgCode, mobile) => sendOtp(orgCode, mobile, false),
    async resetPassword({ orgCode, mobile, otp, newPassword }) {
      deps.online();
      await deps.wait();
      checkOrg(orgCode);
      const s = await load();
      const user = findUser(mobile);
      if (!user || otp !== DEMO_OTP || (s.otpExpiresAt[mobile] ?? 0) < deps.now()) {
        throw new ApiError('INVALID_CREDENTIALS', 'Invalid or expired code', false, undefined, 401);
      }
      const failed = failedRules(newPassword, resolvePasswordPolicy(policy.passwordPolicy));
      if (failed.length) throw new ApiError('PASSWORD_POLICY_FAILED', 'Password does not meet the policy', false, { rules: failed }, 422);
      s.passwords[user.id] = newPassword;
      delete s.otpExpiresAt[mobile];
      delete s.failures[user.id];
      if (s.currentUserId === user.id) s.currentUserId = null; // all sessions revoked
      await save(s);
      return { reset: true as const };
    },
    async refresh() {
      deps.online();
      await guardSession();
      const s = await load();
      if (!s.currentUserId) throw new ApiError('UNAUTHENTICATED', 'Session revoked', false, undefined, 401);
      // PHASE4_CONTRACT §7: refresh on a channel the user no longer has → 403 CHANNEL_NOT_ALLOWED.
      const u = demoUsers.find((x) => x.id === s.currentUserId);
      if (u && !u.channels.includes('MOBILE')) {
        throw new ApiError('CHANNEL_NOT_ALLOWED', 'Mobile login is not allowed for this account', false, { allowedChannels: u.channels }, 403);
      }
      return issueTokens(s.currentUserId);
    },
    async logout() {
      deps.online();
      const s = await load();
      s.currentUserId = null;
      await save(s);
      return { loggedOut: true as const };
    },
    async me(): Promise<Me> {
      deps.online();
      await deps.wait();
      await guardSession();
      const s = await load();
      const u = await currentUser();
      return {
        user: { id: u.id, name: u.name, mobile: u.mobile, email: u.email, employeeCode: u.employeeCode, profileConfirmedAt: s.profiles[u.id]?.profileConfirmedAt ?? null },
        tenant: {
          id: 't-demo', name: 'Sumago Demo FMCG', orgCode: DEMO_ORG, status: 'ACTIVE', timezone: 'Asia/Kolkata',
          // §11.9: display formats (same values as the bootstrap org settings).
          formats: { timezone: 'Asia/Kolkata', dateFormat: 'DD/MM/YYYY', timeFormat: 'hh:mm A', currency: 'INR', locale: 'en-IN', language: 'en', distanceUnit: 'KM', weekStart: 1 },
        },
        channels: u.channels,
        roles: u.roles.map((r) => ({ ...r })),
        permissions: [...u.permissions],
        dataScope: u.dataScope,
        scopesByPermission: mockScopesByPermission(u.permissions, u.dataScope),
        authzVersion: await mockAuthzVersion(deps.kv),
        hierarchy: demoHierarchyFor(u.id),
        employeeProfile: withCorrection(demoEmployeeProfileFor(u.id), s.profiles[u.id]?.correction),
      };
    },
    async registerDevice(input) {
      deps.online();
      await deps.wait();
      await guardMobileRoute();
      const s = await load();
      const u = await currentUser();
      const list = s.devices[u.id] ?? [];
      // Dev scenario = "the admin bound another phone": applies even to this already-known device.
      const forced = (await scenario()) === 'DEVICE_LIMIT_REACHED';
      if (!forced && list.includes(input.deviceId)) return { deviceId: input.deviceId }; // idempotent
      if (forced || list.length >= policy.deviceMaxPerUser) {
        throw new ApiError('DEVICE_LIMIT_REACHED', 'Device limit reached', false, { maxDevices: policy.deviceMaxPerUser }, 403);
      }
      s.devices[u.id] = [...list, input.deviceId];
      await save(s);
      return { deviceId: input.deviceId };
    },
    async heartbeat(): Promise<HeartbeatResponse> {
      deps.online();
      await deps.wait();
      const sc = await scenario();
      const configurationVersion = Number((await deps.kv.getItem(MOCK_CONFIG_VERSION_KEY)) ?? 1) || 1;
      const serverTime = new Date(deps.now()).toISOString();
      if (sc === 'DEVICE_REVOKED_WIPE' || sc === 'DEVICE_REVOKED_KEEP') {
        await consumeScenario();
        return {
          status: 'REVOKED', wipe: sc === 'DEVICE_REVOKED_WIPE', configurationVersion,
          tenantConfigVersion: await mockTenantConfigVersion(deps.kv), authzVersion: await mockAuthzVersion(deps.kv), serverTime,
        };
      }
      await guardMobileRoute();
      return {
        status: 'ACTIVE', wipe: false, configurationVersion, tenantConfigVersion: await mockTenantConfigVersion(deps.kv),
        authzVersion: await mockAuthzVersion(deps.kv), serverTime,
      };
    },
    async acceptLocationDisclosure(input) {
      deps.online();
      await deps.wait();
      await guardMobileRoute();
      if (input.accepted !== true || typeof input.textVersion !== 'string' || !input.textVersion) {
        throw new ApiError('VALIDATION_FAILED', 'accepted must be true and textVersion is required', false, [{ path: input.accepted !== true ? 'accepted' : 'textVersion', code: 'INVALID' }], 400);
      }
      const current = await mockDisclosureVersion(deps.kv);
      if (current && input.textVersion !== current) {
        throw new ApiError('VALIDATION_FAILED', 'Another disclosure text version is current', false, [{ path: 'textVersion', code: 'NOT_CURRENT' }], 400);
      }
      const s = await load();
      const u = await currentUser();
      // Idempotent for the same version: accepting again keeps the first timestamp.
      const prev = s.disclosures[u.id]?.textVersion === input.textVersion ? s.disclosures[u.id] : undefined;
      const acceptedAt = prev?.acceptedAt ?? new Date(deps.now()).toISOString();
      const textVersion = input.textVersion;
      const deviceAcceptedAt = prev ? (prev.deviceAcceptedAt ?? null) : (input.deviceAcceptedAt ?? null);
      s.disclosures[u.id] = { acceptedAt, textVersion, deviceAcceptedAt };
      await save(s);
      return { acceptedAt, textVersion, deviceAcceptedAt };
    },
    async confirmProfile(input) {
      deps.online();
      await deps.wait();
      await guardMobileRoute();
      const s = await load();
      const u = await currentUser();
      if (input.email !== undefined && input.email !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
        throw new ApiError('VALIDATION_FAILED', 'Invalid e-mail', false, [{ path: 'email', code: 'INVALID' }], 400);
      }
      const prev = s.profiles[u.id] ?? {};
      // Idempotent: confirming twice keeps the first timestamp.
      const profileConfirmedAt = prev.profileConfirmedAt ?? new Date(deps.now()).toISOString();
      // Server rules (ProfileConfirmRequest): fields 1–20 non-empty names (≤ 64), note optional ≤ 1000.
      const c = input.correction;
      if (c && (!Array.isArray(c.fields) || c.fields.length < 1 || c.fields.length > 20 || c.fields.some((f) => typeof f !== 'string' || !f.trim() || f.length > 64))) {
        throw new ApiError('VALIDATION_FAILED', 'correction.fields: invalid', false, [{ path: 'correction.fields', code: 'INVALID' }], 400);
      }
      if (c?.note && c.note.length > 1000) {
        throw new ApiError('VALIDATION_FAILED', 'correction.note: too long', false, [{ path: 'correction.note', code: 'TOO_LONG' }], 400);
      }
      // PHASE7 §11.2: an OPEN correction request goes to the admin (a replay does not overwrite the open one).
      const open = prev.correction?.status === 'OPEN' ? prev.correction : undefined;
      const correction: ProfileCorrection | undefined = c
        ? (open ?? { fields: c.fields.map((f) => f.trim()), note: c.note?.trim() || null, requestedAt: new Date(deps.now()).toISOString(), status: 'OPEN', resolvedAt: null, resolvedBy: null, resolution: null })
        : prev.correction;
      s.profiles[u.id] = { ...prev, ...(input.name ? { name: input.name } : {}), ...(input.email ? { email: input.email } : {}), profileConfirmedAt, ...(correction ? { correction } : {}) };
      await save(s);
      return { profileConfirmedAt, correctionRequest: correction ?? null };
    },
  };
}

/** /auth/me employeeProfile with the user's stored correction request (as the server reads it from employee_profiles). */
function withCorrection(p: MeEmployeeProfile | null, c: ProfileCorrection | undefined): MeEmployeeProfile | null {
  // A request stored by an older mock build (no status) is not a ProfileCorrection: ignored.
  return p ? { ...p, correctionRequest: c?.status ? c : p.correctionRequest } : null;
}
