import type { PlatformVersionPolicy } from '../version/versionPolicy';
import type { PullDataset, PullResponse, PushRequestItem, PushResult } from '../sync/types';

export type Labels = Partial<Record<'en' | 'hi' | 'mr', string>>;

export type WorkflowState = { code: string; category: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED'; labels: Labels };
export type WorkflowDef = { states: WorkflowState[]; transitions: { from: string; to: string; action: string }[] };

export type Bootstrap = {
  user: { id: string; name: string; mobile: string; employeeCode: string };
  tenant: { id: string; name: string; code: string; branding: { primaryColor: string } };
  permissions: string[];
  policies: { allowOfflineAttendance: boolean; visitRadiusMeters: number };
  workflows: { visit: WorkflowDef };
};

export type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };

export interface BeatplanApi {
  appConfig(): Promise<PlatformVersionPolicy>;
  discover(orgCode: string): Promise<{ tenantName: string; orgCode: string; loginMethods: string[] }>;
  requestOtp(orgCode: string, mobile: string): Promise<{ resendAfterSeconds: number }>;
  verifyOtp(orgCode: string, mobile: string, otp: string): Promise<Tokens>;
  refresh(refreshToken: string): Promise<Tokens>;
  registerDevice(input: { deviceId: string; platform: string; model: string }): Promise<{ deviceId: string }>;
  bootstrap(): Promise<Bootstrap>;
  syncPush(operations: PushRequestItem[]): Promise<{ results: PushResult[] }>;
  syncPull(dataset: PullDataset, cursor: string | null): Promise<PullResponse>;
}
