import type { BeatplanApi, HeartbeatResponse, Me, OtpChallenge, Tokens } from './contracts';
import { ApiError } from './types';
import { demoBranding, demoTenantPolicy, demoUsers, DEMO_COUNTRY, DEMO_ORG, DEMO_OTP, DEMO_PASSWORD, type DemoUser } from './mockData';
import { failedRules, resolvePasswordPolicy } from '../../validation/password';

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

export async function mockSubscriptionActive(kv: KeyValue): Promise<boolean> {
  return (await kv.getItem(MOCK_SUBSCRIPTION_INACTIVE_KEY)) !== '1';
}

/** Mock tenant config version (starts at 1). */
export async function mockTenantConfigVersion(kv: KeyValue): Promise<number> {
  return Number((await kv.getItem(MOCK_TENANT_CONFIG_KEY)) ?? 1) || 1;
}
export async function mockDisabledModules(kv: KeyValue): Promise<string[]> {
  try {
    const v = JSON.parse((await kv.getItem(MOCK_DISABLED_MODULES_KEY)) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

type KeyValue = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void> };

type AuthState = {
  failures: Record<string, { count: number; lockedUntil: number }>;
  otpSentAt: Record<string, number>;
  /** Pending OTP purpose per mobile (login / reset); mock OTP is always DEMO_OTP. */
  otpExpiresAt: Record<string, number>;
  passwords: Record<string, string>;
  devices: Record<string, string[]>;
  profiles: Record<string, { name?: string; email?: string; profileConfirmedAt?: string }>;
  currentUserId: string | null;
};

const emptyState = (): AuthState => ({ failures: {}, otpSentAt: {}, otpExpiresAt: {}, passwords: {}, devices: {}, profiles: {}, currentUserId: null });

type AuthDeps = { kv: KeyValue; now: () => number; online: () => void; wait: () => Promise<unknown> };

type AuthApi = Pick<
  BeatplanApi,
  'discover' | 'requestOtp' | 'resendOtp' | 'verifyOtp' | 'passwordLogin' | 'forgotPassword' | 'resetPassword' | 'refresh' | 'logout' | 'me' | 'registerDevice' | 'heartbeat' | 'confirmProfile'
> & {
  /** Every authenticated endpoint calls this first (device revoked / account / tenant state). */
  guardSession(): Promise<void>;
  currentUser(): Promise<DemoUser & { name: string }>;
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
    return demoUsers.find((u) => u.mobile === id || u.email.toLowerCase() === id || u.employeeCode.toLowerCase() === id) ?? null;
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
    return { ...u, name: p.name ?? u.name, email: p.email ?? u.email };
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
  }

  return {
    guardSession,
    currentUser,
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
        tenant: { id: 't-demo', name: 'Sumago Demo FMCG', orgCode: DEMO_ORG, status: 'ACTIVE' },
        channels: u.channels,
        roles: u.roles,
      };
    },
    async registerDevice(input) {
      deps.online();
      await deps.wait();
      await guardSession();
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
        return { status: 'REVOKED', wipe: sc === 'DEVICE_REVOKED_WIPE', configurationVersion, serverTime };
      }
      await guardSession();
      return { status: 'ACTIVE', wipe: false, configurationVersion, tenantConfigVersion: await mockTenantConfigVersion(deps.kv), serverTime };
    },
    async confirmProfile(input) {
      deps.online();
      await deps.wait();
      await guardSession();
      const s = await load();
      const u = await currentUser();
      if (input.email !== undefined && input.email !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
        throw new ApiError('VALIDATION_FAILED', 'Invalid e-mail', false, { fields: { email: 'invalid' } }, 422);
      }
      const prev = s.profiles[u.id] ?? {};
      // Idempotent: confirming twice keeps the first timestamp.
      const profileConfirmedAt = prev.profileConfirmedAt ?? new Date(deps.now()).toISOString();
      s.profiles[u.id] = { ...prev, ...(input.name ? { name: input.name } : {}), ...(input.email ? { email: input.email } : {}), profileConfirmedAt };
      await save(s);
      return { profileConfirmedAt };
    },
  };
}
