import { createMockApi } from '../core/api/mockApi';
import { MOCK_CONFIG_VERSION_KEY, MOCK_SCENARIO_KEY } from '../core/api/mockAuth';
import { DEMO_PASSWORD } from '../core/api/mockData';

function kvMem() {
  const m = new Map<string, string>();
  return { m, getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
function mk() {
  const kv = kvMem();
  const clock = { now: 1_800_000_000_000 };
  const api = createMockApi({ kv, platform: 'ios', buildNumber: 5, isOnline: () => true, today: () => '2026-12-14', latencyMs: 0, now: () => clock.now });
  const scenario = (s: string) => kv.setItem(MOCK_SCENARIO_KEY, s);
  return { kv, api, clock, scenario };
}
const ORG = 'DEMO';
const EMP = '9876543210';

describe('mock auth — same contract as beatplan_back (PHASE2_CONTRACT §3–4)', () => {
  it('discover returns both login methods and a password policy', async () => {
    const { api } = mk();
    await expect(api.discover('demo')).resolves.toMatchObject({ orgCode: ORG, loginMethods: ['OTP', 'PASSWORD'], passwordPolicy: { minLength: 8 } });
    await expect(api.discover('NOPE')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('password login by mobile, employee code or e-mail', async () => {
    const { api } = mk();
    await expect(api.passwordLogin(ORG, EMP, DEMO_PASSWORD)).resolves.toHaveProperty('accessToken');
    await expect(api.passwordLogin(ORG, 'emp-0001', DEMO_PASSWORD)).resolves.toHaveProperty('refreshToken');
    // The backend demo field user has no e-mail; the admin's e-mail is found.
    await expect(api.passwordLogin(ORG, 'admin@demo.local', DEMO_PASSWORD)).resolves.toHaveProperty('accessToken');
  });

  it('INVALID_CREDENTIALS for a wrong password AND for an unknown user (no enumeration)', async () => {
    const { api } = mk();
    await expect(api.passwordLogin(ORG, EMP, 'wrong')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });
    await expect(api.passwordLogin(ORG, '9000000000', 'wrong')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('ACCOUNT_LOCKED with retryAfterSeconds after 5 failures, until the lock expires', async () => {
    const { api, clock } = mk();
    for (let i = 0; i < 4; i++) await expect(api.passwordLogin(ORG, EMP, 'bad')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(api.passwordLogin(ORG, EMP, 'bad')).rejects.toMatchObject({ code: 'ACCOUNT_LOCKED', details: { retryAfterSeconds: 900 } });
    // Even the right password is refused while locked.
    await expect(api.passwordLogin(ORG, EMP, DEMO_PASSWORD)).rejects.toMatchObject({ code: 'ACCOUNT_LOCKED' });
    clock.now += 901_000;
    await expect(api.passwordLogin(ORG, EMP, DEMO_PASSWORD)).resolves.toHaveProperty('accessToken');
  });

  it('CHANNEL_NOT_ALLOWED for a role without the mobile channel', async () => {
    const { api, scenario } = mk();
    await scenario('CHANNEL_NOT_ALLOWED');
    await expect(api.passwordLogin(ORG, EMP, DEMO_PASSWORD)).rejects.toMatchObject({ code: 'CHANNEL_NOT_ALLOWED', status: 403 });
    await scenario('');
    await expect(api.passwordLogin(ORG, '9876543211', DEMO_PASSWORD)).resolves.toHaveProperty('accessToken'); // manager: WEB+MOBILE
  });

  it('Org Admin (Web + Mobile channel, no portal.mobile.access): every /mobile/* route answers 403 FORBIDDEN { permission }', async () => {
    const { api } = mk();
    await api.passwordLogin(ORG, 'admin@demo.local', DEMO_PASSWORD);
    const reg = { deviceId: 'd1', platform: 'ios', model: 'x', osVersion: '1', appVersion: '1', appBuild: 5 };
    await expect(api.registerDevice(reg, 'k1')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403, details: { permission: 'portal.mobile.access' } });
    await expect(api.bootstrap()).rejects.toMatchObject({ code: 'FORBIDDEN', details: { permission: 'portal.mobile.access' } });
    await expect(api.syncPull('masters', null)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('OTP: server resend timer → RATE_LIMITED with retryAfterSeconds when too soon', async () => {
    const { api, clock } = mk();
    await expect(api.requestOtp(ORG, EMP)).resolves.toEqual({ resendAfterSeconds: 30, expiresInSeconds: 300 });
    clock.now += 10_000;
    await expect(api.resendOtp(ORG, EMP)).rejects.toMatchObject({ code: 'RATE_LIMITED', retryable: true, details: { retryAfterSeconds: 20 } });
    clock.now += 20_000;
    await expect(api.resendOtp(ORG, EMP)).resolves.toMatchObject({ resendAfterSeconds: 30 });
  });

  it('OTP: unknown number gets a normal answer on login (C7) and forgot password; it fails at verify; wrong / expired code fails', async () => {
    const { api, clock } = mk();
    await expect(api.requestOtp(ORG, '9000000000')).resolves.toMatchObject({ resendAfterSeconds: 30 });
    await expect(api.forgotPassword(ORG, '9000000000')).resolves.toMatchObject({ resendAfterSeconds: 30 });
    await expect(api.verifyOtp(ORG, '9000000000', '123456')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await api.requestOtp(ORG, EMP);
    await expect(api.verifyOtp(ORG, EMP, '000000')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await api.requestOtp(ORG, EMP);
    clock.now += 301_000;
    await expect(api.verifyOtp(ORG, EMP, '123456')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await api.requestOtp(ORG, EMP);
    await expect(api.verifyOtp(ORG, EMP, '123456')).resolves.toHaveProperty('accessToken');
  });

  it('forgot → reset password: policy, wrong code, success, then the new password works', async () => {
    const { api } = mk();
    await expect(api.forgotPassword(ORG, EMP)).resolves.toMatchObject({ resendAfterSeconds: 30 });
    await expect(api.resetPassword({ orgCode: ORG, mobile: EMP, otp: '000000', newPassword: 'Newpass1' })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(api.resetPassword({ orgCode: ORG, mobile: EMP, otp: '123456', newPassword: 'weak' })).rejects.toMatchObject({
      code: 'PASSWORD_POLICY_FAILED',
      status: 422,
      details: { rules: ['minLength', 'upper', 'digit'] },
    });
    await expect(api.resetPassword({ orgCode: ORG, mobile: EMP, otp: '123456', newPassword: 'Newpass1' })).resolves.toEqual({ reset: true });
    await expect(api.passwordLogin(ORG, EMP, DEMO_PASSWORD)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(api.passwordLogin(ORG, EMP, 'Newpass1')).resolves.toHaveProperty('accessToken');
  });

  it('device binding: same device is idempotent, a second device → DEVICE_LIMIT_REACHED (maxDevices)', async () => {
    const { api } = mk();
    await api.passwordLogin(ORG, EMP, DEMO_PASSWORD);
    const reg = { platform: 'ios', model: 'iPhone' };
    await expect(api.registerDevice({ deviceId: 'd1', ...reg })).resolves.toEqual({ deviceId: 'd1' });
    await expect(api.registerDevice({ deviceId: 'd1', ...reg })).resolves.toEqual({ deviceId: 'd1' });
    await expect(api.registerDevice({ deviceId: 'd2', ...reg })).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED', details: { maxDevices: 1 } });
  });

  it('/auth/me and one-time profile confirmation (idempotent)', async () => {
    const { api, clock } = mk();
    await api.passwordLogin(ORG, EMP, DEMO_PASSWORD);
    const me = await api.me();
    expect(me).toMatchObject({ user: { id: 'u-1', profileConfirmedAt: null }, tenant: { orgCode: ORG }, channels: ['MOBILE'] });
    const first = await api.confirmProfile({ name: 'Rahul S. Patil', email: 'rahul@demo.local' });
    clock.now += 5000;
    const again = await api.confirmProfile({ name: 'Rahul S. Patil' });
    expect(again.profileConfirmedAt).toBe(first.profileConfirmedAt);
    expect(await api.me()).toMatchObject({ user: { name: 'Rahul S. Patil', email: 'rahul@demo.local', profileConfirmedAt: first.profileConfirmedAt } });
    expect((await api.bootstrap()).user.name).toBe('Rahul S. Patil');
    await expect(api.confirmProfile({ email: 'bad' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400, details: [{ path: 'email', code: 'INVALID' }] });
  });

  it('heartbeat returns configurationVersion from the (dev-bumped) config', async () => {
    const { api, kv } = mk();
    await api.passwordLogin(ORG, EMP, DEMO_PASSWORD);
    await expect(api.heartbeat({ appVersion: '1.0.0', appBuild: 5 })).resolves.toMatchObject({ status: 'ACTIVE', wipe: false, configurationVersion: 1 });
    await kv.setItem(MOCK_CONFIG_VERSION_KEY, '2');
    await expect(api.heartbeat({ appVersion: '1.0.0', appBuild: 5 })).resolves.toMatchObject({ configurationVersion: 2 });
    expect((await api.appConfig()).configurationVersion).toBe(2);
  });

  describe('dev scenarios', () => {
    it.each([
      ['ACCOUNT_INACTIVE', { code: 'ACCOUNT_INACTIVE', status: 403 }],
      ['ACCOUNT_LOCKED', { code: 'ACCOUNT_LOCKED', details: { retryAfterSeconds: 900 } }],
      ['TENANT_SUSPENDED', { code: 'TENANT_SUSPENDED', details: { status: 'SUSPENDED' } }],
      ['TENANT_EXPIRED', { code: 'TENANT_SUSPENDED', details: { status: 'EXPIRED' } }],
      ['CHANNEL_NOT_ALLOWED', { code: 'CHANNEL_NOT_ALLOWED' }],
    ])('%s blocks login', async (sc, expected) => {
      const { api, scenario } = mk();
      await scenario(sc);
      await expect(api.passwordLogin(ORG, EMP, DEMO_PASSWORD)).rejects.toMatchObject(expected);
      await api.requestOtp(ORG, EMP);
      await expect(api.verifyOtp(ORG, EMP, '123456')).rejects.toMatchObject(expected);
    });

    it('DEVICE_LIMIT_REACHED on registration', async () => {
      const { api, scenario } = mk();
      await api.passwordLogin(ORG, EMP, DEMO_PASSWORD);
      await scenario('DEVICE_LIMIT_REACHED');
      await expect(api.registerDevice({ deviceId: 'd1', platform: 'ios', model: 'x' })).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED', details: { maxDevices: 1 } });
    });

    it('RATE_LIMITED once on the next OTP request', async () => {
      const { api, scenario } = mk();
      await scenario('RATE_LIMITED');
      await expect(api.requestOtp(ORG, EMP)).rejects.toMatchObject({ code: 'RATE_LIMITED', details: { retryAfterSeconds: 30 } });
      await expect(api.requestOtp(ORG, EMP)).resolves.toBeDefined();
    });

    it('DEVICE_REVOKED with wipe from any authenticated call (sync), once', async () => {
      const { api, scenario } = mk();
      await api.passwordLogin(ORG, EMP, DEMO_PASSWORD);
      await scenario('DEVICE_REVOKED_WIPE');
      await expect(api.syncPull('customers', null)).rejects.toMatchObject({ code: 'DEVICE_REVOKED', status: 403, details: { wipe: true } });
      await expect(api.syncPull('customers', null)).resolves.toBeDefined();
    });

    it('DEVICE_REVOKED without wipe via heartbeat body', async () => {
      const { api, scenario } = mk();
      await api.passwordLogin(ORG, EMP, DEMO_PASSWORD);
      await scenario('DEVICE_REVOKED_KEEP');
      await expect(api.heartbeat({ appVersion: '1', appBuild: 5 })).resolves.toMatchObject({ status: 'REVOKED', wipe: false });
    });

    it('tenant suspension during a session fails authenticated calls', async () => {
      const { api, scenario } = mk();
      await api.passwordLogin(ORG, EMP, DEMO_PASSWORD);
      await scenario('TENANT_SUSPENDED');
      await expect(api.heartbeat({ appVersion: '1', appBuild: 5 })).rejects.toMatchObject({ code: 'TENANT_SUSPENDED' });
      await expect(api.bootstrap()).rejects.toMatchObject({ code: 'TENANT_SUSPENDED' });
    });
  });
});
