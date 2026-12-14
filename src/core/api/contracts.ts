import type { PlatformVersionPolicy } from '../version/versionPolicy';
import type { PullDataset, PullResponse, PushRequestItem, PushResult } from '../sync/types';

export type Labels = Partial<Record<'en' | 'hi' | 'mr', string>>;

export type WorkflowState = { code: string; category: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED'; labels: Labels };
export type WorkflowDef = { states: WorkflowState[]; transitions: { from: string; to: string; action: string }[] };

/** PHASE3_CONTRACT §5: tenant branding (discover + bootstrap). Colours are #RRGGBB; logoUrl is https. */
export type Branding = { primaryColor: string; secondaryColor: string | null; logoUrl: string | null; appName: string | null };

export type Bootstrap = {
  user: { id: string; name: string; mobile: string; employeeCode: string };
  tenant: {
    id: string; name: string; code: string; branding: Branding; configVersion: number;
    /**
     * Decision (a): false while the organization's subscription is not active (modules is then []). The server bumps
     * tenantConfigVersion when it flips, so the heartbeat refreshes the bootstrap. Missing (older server) = true.
     */
    subscriptionActive?: boolean;
  };
  /** PHASE3_CONTRACT §4: enabled module keys (empty while the subscription is not active). */
  modules: string[];
  permissions: string[];
  policies: { allowOfflineAttendance: boolean; visitRadiusMeters: number };
  workflows: { visit: WorkflowDef };
};

export type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };

/** PHASE2_CONTRACT §3 — login methods come from tenant policy. */
export type LoginMethod = 'OTP' | 'PASSWORD';

/** Optional tenant password policy hints (server stays authoritative: PASSWORD_POLICY_FAILED). */
export type PasswordPolicy = { minLength: number; upper: boolean; lower: boolean; digit: boolean; special: boolean };

export type DiscoverResponse = {
  tenantName: string;
  orgCode: string;
  loginMethods: LoginMethod[];
  passwordPolicy?: Partial<PasswordPolicy>;
  /** PHASE3_CONTRACT §5 (optional on the phone: older servers did not send it). */
  branding?: Branding;
  /** Organization country, ISO 3166-1 alpha-2 (dial code on sign-in screens). */
  country?: string;
};

/** /auth/otp/request, /auth/otp/resend, /auth/password/forgot. */
export type OtpChallenge = { resendAfterSeconds: number; expiresInSeconds: number };

export type Me = {
  user: { id: string; name: string; mobile: string; email: string | null; employeeCode: string; profileConfirmedAt: string | null };
  tenant: { id: string; name: string; orgCode: string; status: string };
  channels: ('WEB' | 'MOBILE')[];
  roles: { key: string; name: string }[];
};

export type DeviceRegistration = {
  deviceId: string;
  platform: string;
  model: string;
  osVersion?: string;
  appVersion?: string;
  appBuild?: number;
};

export type HeartbeatInput = {
  appVersion: string;
  appBuild: number;
  osVersion?: string;
  pushToken?: string;
  batteryLevel?: number;
  locationPermission?: string;
};
export type HeartbeatResponse = { status: 'ACTIVE' | 'REVOKED'; wipe: boolean; configurationVersion: number; tenantConfigVersion?: number; serverTime: string };

export interface BeatplanApi {
  appConfig(): Promise<PlatformVersionPolicy>;
  discover(orgCode: string): Promise<DiscoverResponse>;
  requestOtp(orgCode: string, mobile: string): Promise<OtpChallenge>;
  resendOtp(orgCode: string, mobile: string): Promise<OtpChallenge>;
  verifyOtp(orgCode: string, mobile: string, otp: string): Promise<Tokens>;
  passwordLogin(orgCode: string, identifier: string, password: string): Promise<Tokens>;
  forgotPassword(orgCode: string, mobile: string): Promise<OtpChallenge>;
  resetPassword(input: { orgCode: string; mobile: string; otp: string; newPassword: string }): Promise<{ reset: true }>;
  refresh(refreshToken: string): Promise<Tokens>;
  logout(refreshToken: string): Promise<{ loggedOut: true }>;
  me(): Promise<Me>;
  /** idempotencyKey: one per logical registration (stable across retries of the same sign-in). */
  registerDevice(input: DeviceRegistration, idempotencyKey?: string): Promise<{ deviceId: string }>;
  heartbeat(input: HeartbeatInput): Promise<HeartbeatResponse>;
  /** idempotencyKey: one per logical confirmation (kept with the offline queue entry). */
  confirmProfile(input: { name?: string; email?: string }, idempotencyKey?: string): Promise<{ profileConfirmedAt: string }>;
  bootstrap(): Promise<Bootstrap>;
  syncPush(operations: PushRequestItem[]): Promise<{ results: PushResult[] }>;
  syncPull(dataset: PullDataset, cursor: string | null): Promise<PullResponse>;
}
