import type { RouteSharing, RouteSharingAnswer } from '../tracking/routeSharing';
import type { HandoverConflict } from '../fieldwork/handover';
import type { UnsentWork } from '../unsent';
import type { DayPlanCreateBody, PlanEditBody } from '../ownPlan';
import type { BootstrapVisitRules } from '../fieldwork/visitRequirements';
import type { PurposeRule } from '../media/capture';
import type { EntityRecordView, PublishedEntity, RecordWorkflow } from '../records/reads';
import type { BatchAnswer, BatchWire } from '../tracking/buffer';
import type { MineApi } from '../mine/api';
import type { TeamApi } from '../team/api';
import type { AttendanceDay, CorrectionRow, DaySummary, ExpenseDistance, LeavePreview, LeavePreviewQuery, MobileLeave, MyExpensePolicy } from '../fieldwork/reads';
import type { PlatformVersionPolicy } from '../version/versionPolicy';
import type { PullDataset, PullResponse, PushMeta, PushRequestItem, PushResult } from '../sync/types';
import type {
  FileMetaLite, FilePresignUploadRequest, FileUploadTicket, NotificationItem, NotificationPage, NotificationPreferences, NotificationPreferencesUpdate, NotificationStatusFilter, PushTokenRequest, TeamBlock, TrackingConfig, TrackingConsent,
  TrackingConsentRequest,
} from '../fieldwork/contract';
import type { ApprovalActionBody, ApprovalActionResult, ApprovalBox, ApprovalCount, ApprovalDetail, InboxPage } from '../approvals';
import type { BootstrapCalendar, BootstrapOrgSettings } from '../calendar';
import type { MeEmployeeProfile, ProfileConfirmInput, ProfileConfirmResult } from '../employeeProfile';
import type { KpiLimits, MyTargets, TargetPeriodKind } from '../targets';
import type { FilterOptions, FilterOptionsQuery, KpiBreakdownRequest, KpiValuesRequest } from '../insights/teamFigures';
import type { KpiBreakdown, KpiValues } from '../insights/kpi';
import type { CalendarAnswer, CalendarQuery } from '../insights/calendar';
import type { LayerMapAnswer, LayerMapQuery } from '../insights/layerMap';
import type { IssueBox, IssueCommentInput, IssueDetail, IssuePage, IssueTransitionInput, NewIssueInput } from '../issues';
import type { MyWeekSummary } from '../weekSummary';
import type { Plan, PlanChangeRequestCreate, PlanChangeRequestResult, PlansOnDay } from '../plans';

export type Labels = Partial<Record<'en' | 'hi' | 'mr', string>>;

export type WorkflowState = { code: string; category: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED'; labels: Labels };
/**
 * A workflow transition (tenant data). PHASE7 §11.7.4: the visit workflow may carry `labels` (the action's name),
 * `reasonRequired` / `evidence.comment` (a comment is needed: sent as `payload.comment`), `evidence.gps` (check-in
 * coordinates needed) and `permissions` (any-of). The server enforces all of them on the sync push.
 */
export type WorkflowTransition = {
  from: string;
  to: string;
  action: string;
  labels?: Labels;
  reasonRequired?: boolean;
  evidence?: { gps?: boolean; comment?: boolean; photo?: boolean; signature?: boolean; form?: string };
  permissions?: string[];
};
export type WorkflowDef = { states: WorkflowState[]; transitions: WorkflowTransition[] };

/** PHASE3_CONTRACT §5: tenant branding (discover + bootstrap). Colours are #RRGGBB; logoUrl is https. */
export type Branding = { primaryColor: string; secondaryColor: string | null; logoUrl: string | null; appName: string | null };

/** PHASE4_CONTRACT §2: login channels (NONE / PLATFORM never reach the phone). */
export type Channel = 'WEB' | 'MOBILE';
/** PHASE4_CONTRACT §5: effective data scope (broadest of the user's granting roles). */
export type DataScope = 'OWN' | 'REPORTING_SUBTREE' | 'TERRITORY_SUBTREE' | 'ORG';
/**
 * PHASE4_CONTRACT "Phase 4 audit close-out" (CR-006): effective data scope per permission key (keys = effective
 * permissions). `maxDepth` limits REPORTING_SUBTREE / TERRITORY_SUBTREE (null = unlimited). The server filters with it;
 * the phone only stores it with the bootstrap (no screen reads scope yet — Profile shows the broadest `dataScope`).
 */
export type ScopesByPermission = Record<string, { dataScope: DataScope; maxDepth: number | null }>;

/**
 * PHASE4_CONTRACT §8: one navigation item the caller may see (server-filtered by permission + enabled module).
 * `permissionKeys` (any of) and `moduleKey` are re-checked on the phone so a cached menu follows a newer bootstrap.
 */
export type NavItem = {
  key: string;
  labels: Labels;
  icon: string | null;
  route: string | null;
  order: number;
  /** Any of these (empty = no permission needed). */
  permissionKeys: string[];
  moduleKey: string | null;
  children: NavItem[];
  /** PHASE10 §11.1: present (true) only on pinned items — they always keep a tab slot. */
  pinned?: boolean;
};
export type Navigation = { tabs: NavItem[]; drawer: NavItem[] };

/**
 * PHASE4_CONTRACT §6/§11: caller's effective policy, by section — `gps`, `attendance`, `visit`, `beat`, `device`,
 * `customer`, `notification` — with the web policy editor's field names (e.g. `attendance.offlineAllowed`).
 */
export const POLICY_SECTIONS = ['gps', 'attendance', 'visit', 'beat', 'device', 'customer', 'notification'] as const;
export type PolicySection = (typeof POLICY_SECTIONS)[number];
export type EffectivePolicy = Partial<Record<PolicySection, Record<string, boolean | number | string>>> &
  Record<string, Record<string, boolean | number | string> | undefined>;

/**
 * PHASE5_CONTRACT §7/§9: one tree position of the signed-in user (primary assignment valid today). `levelLabel` is the
 * tenant's level label (tenant data, e.g. "Area") as { en, hi, mr } (generated LanguageLabels). `breadcrumb` is the path
 * from the top of the tree (it may end with the node itself). Display only: scope stays on the server.
 * Read through core/hierarchy.ts (runtime-validated): a summary cached by an older build with a plain-string label is
 * turned into { en: label }; anything malformed is treated as "no summary".
 */
export type HierarchyPosition = {
  nodeId: string;
  nodeName: string;
  /** node code (tenant data); optional so cached pre-Phase-5 summaries still parse */
  nodeCode?: string;
  levelLabel: Labels;
  breadcrumb: { id: string; name: string; levelLabel: Labels }[];
};
/** `reporting` null = not placed in the reporting tree yet; `territory` null = no territory assignment. */
export type HierarchySummary = { reporting: HierarchyPosition | null; territory: HierarchyPosition | null };

export type Bootstrap = {
  user: { id: string; name: string; mobile: string; employeeCode: string };
  tenant: {
    id: string; name: string; code: string; branding: Branding; configVersion: number;
    /**
     * Decision (a): false while the organization's subscription is not active (modules is then []). The server bumps
     * tenantConfigVersion when it flips, so the heartbeat refreshes the bootstrap. Missing (older server) = true.
     */
    subscriptionActive: boolean;
    /**
     * IANA tenant time zone (PHASE6_CONTRACT §11.10, required on the wire): the organization's day for form `today`.
     * A bootstrap cached by an older build may still lack it — read it only via core/orgTime `orgTimeZone`
     * (falls back to Asia/Kolkata).
     */
    timezone: string;
  };
  /** PHASE3_CONTRACT §4: enabled module keys (empty while the subscription is not active). */
  modules: string[];
  /** PHASE4: catalogue permission keys of the user's granting roles (pre-Phase-4 servers sent legacy keys). */
  permissions: string[];
  /** Phase 1–3 tenant policy flags; Phase 4 `policy` (effective, per user) wins where it has the value. */
  policies: { allowOfflineAttendance: boolean; visitRadiusMeters: number };
  /** PHASE9 §11.11: `task` / `expense_claim` only while those modules are on. */
  workflows: { visit: WorkflowDef; task?: WorkflowDef; expense_claim?: WorkflowDef };
  /**
   * PHASE11 §13.B5-4: the version of `workflows.visit`, and the older versions my visits under way still use (newest
   * first). Read them only through core/workflow/visitWorkflow.ts. Missing = an older server.
   */
  workflowVersions?: { visit?: number };
  olderWorkflows?: { visit?: { version: number; definition: WorkflowDef }[] };
  // ---- PHASE4_CONTRACT §6–8 / §11 (required on the wire; a bootstrap cached by an older build may still lack them,
  // so readers go through core/authz.ts, which treats a missing authzVersion as "permissions unknown") ----
  channels: Channel[];
  /** Broadest scope over all roles — display only (Profile). Filters use scopesByPermission (CR-006). */
  dataScope: DataScope;
  scopesByPermission: ScopesByPermission;
  roles: { key: string; name: string }[];
  /** Bumped by the server on any role / role-assignment / scope change; the heartbeat carries it too. */
  authzVersion: number;
  policy: EffectivePolicy;
  /** true until the user accepted the location disclosure: field actions wait for it. */
  mustAcceptLocationDisclosure: boolean;
  /**
   * Platform setting location_disclosure.current_version (null = any version is accepted). The phone sends it as
   * `textVersion` when accepting; a bootstrap cached by an older build lacks it (→ the app's own version).
   */
  locationDisclosure: { currentVersion: string | null };
  navigation: Navigation;
  /**
   * PHASE5_CONTRACT §7: where the user sits in the hierarchy (stored offline with the bootstrap in the vault; no tree
   * download on mobile). Optional: servers before Phase 5 and bootstraps cached by older builds lack it.
   */
  hierarchy?: HierarchySummary;
  /** Phone-local (never sent by the server): when this copy of `hierarchy` was fetched (epoch ms). */
  hierarchyFetchedAt?: number;
  /**
   * PHASE7_CONTRACT §11.1 (BootstrapOrgSettings): organization settings the phone needs offline (week start, working
   * days, distance unit, currency, date / time format). The server always sends it; optional here because bootstraps
   * cached by older builds lack it. Read through core/calendar.ts `parseOrgSettings` (runtime-validated).
   */
  orgSettings?: BootstrapOrgSettings | null;
  /** PHASE7 §11.1 (BootstrapCalendar, null = no calendar): shifts, weekly offs, holidays ±1 year. Read via `parseCalendar`. */
  calendar?: BootstrapCalendar | null;
  /**
   * PHASE9 §11.5: the tracking config (same object as `GET /mobile/tracking/config`); null when module `gps_tracking`
   * is off or the user lacks gate `mobile.tracking`. Read through `trackingOf` (runtime-validated).
   */
  tracking?: TrackingConfig | null;
  /** PHASE9 §11.10 `BootstrapTeam` (reports-to chain, active people). Read through `teamOf` (runtime-validated). */
  team?: TeamBlock | null;
  /** Backend 115cb33 (simulator H3): visit Complete requirements; absent from older servers / cached bootstraps. */
  visitRules?: BootstrapVisitRules;
  /** PHASE10 §11.2: ACTIVE published forms the user may fill (the phone fetches `GET /forms/:key/published` when moved). */
  forms?: BootstrapForm[];
  /**
   * PHASE11 13.B7a-2/3: what this server can do for the phone (core/api/capabilities.ts). Some optional fields
   * go only to a server that lists them (UNSENT_COUNTS, FOR_USER_ID); the others to every server (P11-M56).
   */
  capabilities?: string[];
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

/** `MeResponse.tenant.formats` (PHASE8 §11.9). */
export type TenantFormats = { timezone: string; dateFormat: string; timeFormat: string; currency: string; locale: string; language: string; distanceUnit: string; weekStart: number };

/** /auth/otp/request, /auth/otp/resend, /auth/password/forgot. */
export type OtpChallenge = { resendAfterSeconds: number; expiresInSeconds: number };

export type Me = {
  user: { id: string; name: string; mobile: string; email: string | null; employeeCode: string; profileConfirmedAt: string | null };
  tenant: {
    id: string; name: string; orgCode: string; status: string; /** IANA tenant time zone (§11.10, required; read via core/orgTime, see Bootstrap). */ timezone: string;
    /** PHASE8 §11.9: the organization's display formats (same values as the bootstrap org settings); older servers omit it. */
    formats?: TenantFormats;
  };
  channels: ('WEB' | 'MOBILE')[];
  /** PHASE4 close-out: each role's own scope and depth (CR-002). */
  roles: { key: string; name: string; dataScope: DataScope; scopeMaxDepth: number | null }[];
  /** PHASE4_CONTRACT §8. */
  permissions: string[];
  /** Broadest — display only. */
  dataScope: DataScope;
  scopesByPermission: ScopesByPermission;
  authzVersion: number;
  /** PHASE5_CONTRACT §7: same summary as the bootstrap (optional: servers before Phase 5). */
  hierarchy?: HierarchySummary;
  /** Phone-local (never sent by the server): when this copy of `hierarchy` was fetched (epoch ms). */
  hierarchyFetchedAt?: number;
  /** PHASE7_CONTRACT §2: profile fields shown for the first-login confirmation (optional: older servers). */
  employeeProfile?: MeEmployeeProfile | null;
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
  /** P11-C51: numbers of what is still on the phone (only to a server with `UNSENT_COUNTS`). */
  unsent?: UnsentWork;
};
export type HeartbeatResponse = { status: 'ACTIVE' | 'REVOKED'; wipe: boolean; configurationVersion: number; tenantConfigVersion: number; authzVersion: number; serverTime: string };

/** POST /mobile/me/location-disclosure (PHASE4_CONTRACT §7). textVersion = the disclosure text the user saw. */
/** 13.B7a-2: `deviceAcceptedAt` = the moment on the phone's clock when the person accepted (sent also when queued). */
/** `forUserId` (P11-C82): the person who answered; only to a server with FOR_USER_ID. */
export type LocationDisclosureInput = { accepted: true; textVersion: string; deviceAcceptedAt?: string; forUserId?: string };
/** `deviceAcceptedAt`: what the server kept of the phone's moment (null: none sent, or not believable). */
export type LocationDisclosureResult = { acceptedAt: string; textVersion: string; deviceAcceptedAt: string | null };

/**
 * GET /forms/:key/published (PHASE6_CONTRACT §3): the published version of a form. `schema` is a form-engine schema
 * (migrated by the engine on read). Stored offline; refetched when the tenant configuration version changes.
 */
export type PublishedForm = { key: string; version: number; schema: unknown; labels?: Labels; purpose?: string | null; entityKey?: string | null };

export interface BeatplanApi extends TeamApi, MineApi {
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
  /** PHASE7 §2: may carry `correction` (fields + note) — the admin gets a correction request. */
  confirmProfile(input: ProfileConfirmInput, idempotencyKey?: string): Promise<ProfileConfirmResult>;
  bootstrap(): Promise<Bootstrap>;
  /** idempotencyKey: one per logical acceptance (kept with the offline queue entry). */
  acceptLocationDisclosure(input: LocationDisclosureInput, idempotencyKey?: string): Promise<LocationDisclosureResult>;
  /** PHASE9 §3.2: `meta.deviceTime` = the phone's clock when the batch is sent (server skew correction). */
  syncPush(operations: PushRequestItem[], meta?: PushMeta): Promise<{ results: PushResult[] }>;
  syncPull(dataset: PullDataset, cursor: string | null): Promise<PullResponse>;
  // ---- PHASE6_CONTRACT §11.4 / §11.6 ----
  publishedForm(key: string): Promise<PublishedForm>;
  /**
   * GET /mobile/work-forms/:key (§11.10 H2): a purpose form (visit / task / claim) for the person doing that work —
   * needs the purpose's sync gate, not form.submission.create. Other purposes → 404 FORM_WITHDRAWN.
   */
  workForm(key: string): Promise<PublishedForm>;
  /**
   * GET /approvals/inbox?box=mine|delegated&status=PENDING&limit&cursor — `mine` = pending requests whose current step
   * waits for me (approver or delegate), `delegated` = the subset where I am a delegate. Keyset paged (envelope).
   */
  approvalsInbox(params: { box: ApprovalBox; cursor?: string | null; limit?: number; status?: string | null }): Promise<InboxPage>;
  /** GET /approvals/inbox/count — ApprovalInboxCount (§11.10.3). */
  approvalCount(): Promise<ApprovalCount>;
  /** GET /approvals/requests/:id — ApprovalRequestDetail (record + form schema + steps + history + can). */
  approvalRequest(id: string): Promise<ApprovalDetail>;
  /**
   * POST /approvals/requests/:id/actions `{ action, operationId, version, comment? }` → ApprovalActionResult. ONLINE
   * ONLY (F.7). Same operationId again → `replayed: true` (also sent as Idempotency-Key).
   */
  approvalAction(id: string, body: ApprovalActionBody): Promise<ApprovalActionResult>;
  // ---- PHASE7_CONTRACT §4 ----
  /** GET /custom-fields/:target — published custom-field schema of a core object (CustomFieldsView). */
  customFields(target: CustomFieldTarget): Promise<CustomFieldsView>;
  // ---- PHASE8_CONTRACT §11 (online only; shapes = docs/openapi.json) ----
  /** GET /mobile/targets/me?periodKind=MONTH|WEEK — my shares of published targets with achievement (MobileTargets). */
  myTargets(periodKind: TargetPeriodKind): Promise<MyTargets>;
  /** GET /kpis?own=true — directions and colour limits of the KPIs about oneself (KpiList, read leniently; P11-M148). */
  ownKpis(): Promise<KpiLimits[]>;
  // ---- PHASE11 §8.2a / §8.2b (online only; the screens keep the last good copy) ----
  /** POST /mobile/kpis/values KpiValuesRequest → KpiValues (read leniently). */
  kpiValues(body: KpiValuesRequest): Promise<KpiValues>;
  /** POST /mobile/kpis/breakdown KpiBreakdownRequest → KpiBreakdown (read leniently). */
  kpiBreakdown(body: KpiBreakdownRequest): Promise<KpiBreakdown>;
  /** GET /mobile/filter-options?for=KPI&key=…&kind=TEAM → FilterOptions. */
  filterOptions(q: FilterOptionsQuery): Promise<FilterOptions>;
  /** PHASE11 §7.1 (B9): GET /mobile/calendar — own (`mine=1`) or a person in scope; ≤ 42 days (CalendarAnswer). */
  calendar(q: CalendarQuery): Promise<CalendarAnswer>;
  /** PHASE11 §7.2 (B9): GET /mobile/map — layers of a day, own or a person in scope (MapAnswer). Online only. */
  layerMap(q: LayerMapQuery): Promise<LayerMapAnswer>;
  /** POST /mobile/plans/:id/change-requests PlanChangeRequestCreate (Idempotency-Key = operationId) → PlanChangeRequestRow. */
  planChangeRequest(planId: string, body: PlanChangeRequestCreate, operationId: string): Promise<PlanChangeRequestResult>;
  /**
   * §11.10: POST /mobile/plans/:id/transitions PlanTransitionRequest (Idempotency-Key = operationId) → WorkPlanDetail
   * (my own WEEK plan): parsed + the record as sent (written to the phone like a `plans` pull change).
   */
  planTransition(planId: string, body: { action: string; version: number; reason?: string }, operationId: string): Promise<{ plan: Plan; record: Record<string, unknown> }>;
  /** GET /mobile/plans?date= — my daily plan of that day with what I may do now (`actions`, §11.9.6); null = none. */
  myDayPlan(date: string): Promise<Plan | null>;
  /** Backend f7bdeee: the same call's closed plans of that day (N6) and the first day I may plan ("Plan my day"). */
  myPlansOn(date: string): Promise<PlansOnDay>;
  /** PHASE10 §11.9.1: POST /mobile/plans/day and /mobile/plans/:id/edit (my own daily plan) → WorkPlanDetail. */
  createDayPlan(body: DayPlanCreateBody, operationId: string): Promise<{ plan: Plan; record: Record<string, unknown> }>;
  editDayPlan(planId: string, body: PlanEditBody, operationId: string): Promise<{ plan: Plan; record: Record<string, unknown> }>;
  /**
   * GET /mobile/issues?box=all|raised|assigned&page&pageSize — one page of my issues (raised by me and / or routed to
   * me), latest change first (review M13; backend §11.9 `box`).
   */
  myIssues(box: IssueBox, page: number): Promise<IssuePage>;
  /** GET /mobile/plans/week-summary?date= — my row of the week summary (§11.6); null = no plan / unreadable. */
  myWeekSummary(date: string): Promise<MyWeekSummary | null>;
  /** GET /mobile/issues/:id — IssueDetail (thread + my actions). */
  issue(id: string): Promise<IssueDetail>;
  /** POST /mobile/issues IssueCreateRequest (Idempotency-Key = operationId) → IssueDetail; owner = my reporting manager. */
  createIssue(input: NewIssueInput): Promise<IssueDetail>;
  /** POST /mobile/issues/:id/comments IssueCommentRequest (Idempotency-Key = operationId) → IssueDetail. */
  commentIssue(id: string, input: IssueCommentInput): Promise<IssueDetail>;
  /** POST /mobile/issues/:id/transitions IssueTransitionRequest → IssueDetail (reopen / close of my resolved issue). */
  issueTransition(id: string, input: IssueTransitionInput): Promise<IssueDetail>;
  // ---- PHASE9_CONTRACT §1 / §2 / §5.1 (online; shapes aligned with §11 as the backend modules land) ----
  /** GET /mobile/tracking/config — TrackingConfig (module gps_tracking): mode, window, consent { required, version, hash }. */
  trackingConfig(): Promise<TrackingConfig>;
  /** POST /mobile/tracking/consent { disclosureVersion, policyHash } → consent state (400 STALE_VERSION when not current). */
  trackingConsent(body: TrackingConsentRequest, idempotencyKey: string): Promise<TrackingConsent>;
  /** GET /mobile/tracking/route-sharing — may recorded points go to Google (MAP_SETTINGS_CONTRACT §2)? */
  routeSharing(): Promise<RouteSharing>;
  /** POST /mobile/tracking/route-sharing → the state after the answer. */
  answerRouteSharing(body: RouteSharingAnswer, idempotencyKey: string): Promise<RouteSharing>;
  /** PHASE10 §2.2 / §11.4: POST /mobile/tracking/batches — idempotent by batchId (≤ 500 samples, deviceTime, meta). */
  trackingBatch(body: BatchWire): Promise<BatchAnswer>;
  /** GET /me/notifications?status&cursor&limit — own inbox, newest first (keyset paged). */
  notifications(params: { status: NotificationStatusFilter; cursor?: string | null; limit?: number }): Promise<NotificationPage>;
  /** PHASE10 §11.5: GET /me/notifications/:id — own only (404 otherwise), marks read, returns the current link. */
  notification(id: string): Promise<NotificationItem>;
  /** GET /me/notification-preferences — channel choices per event (mandatory locked) + effective quiet hours. */
  notificationPreferences(): Promise<NotificationPreferences>;
  /** PUT /me/notification-preferences { version, events[] } — 409 VERSION_CONFLICT / MANDATORY_EVENT. */
  updateNotificationPreferences(body: NotificationPreferencesUpdate): Promise<NotificationPreferences>;
  /** GET /me/notifications/count → { unread }. */
  notificationCount(): Promise<number>;
  /** POST /me/notifications/read { ids? (≤ 500) | all: true } → { updated }. */
  markNotificationsRead(body: { ids?: string[]; all?: true }): Promise<{ updated: number }>;
  /** POST /me/push-tokens { provider, token } (device from X-Device-Id) → { id }. */
  registerPushToken(body: PushTokenRequest): Promise<{ id: string }>;
  /** GET /me/preferences → { language } (null = organization default). Backend 9a47ef3 §11.14. */
  myPreferences(): Promise<{ language: string | null }>;
  /** PATCH /me/preferences { language } — the person's language for notifications (idempotent: a plain set). */
  setMyLanguage(language: string | null): Promise<{ language: string | null }>;
  /** DELETE /me/push-tokens/:id (sign-out; best effort). */
  deletePushToken(id: string): Promise<void>;
  /** POST /files/presign-upload (Idempotency-Key) → FileUploadTicket (fileId = the phone's id; re-presign resumes). */
  presignUpload(body: FilePresignUploadRequest, idempotencyKey: string): Promise<FileUploadTicket>;
  /** POST /files/:id/complete { sha256 } → FileMeta (READY | QUARANTINED | REJECTED …). */
  completeFile(id: string, sha256: string): Promise<FileMetaLite>;
  /** GET /files/:id (review H5: after a complete refused NOT_PENDING). */
  getFile(id: string): Promise<FileMetaLite>;
  // ---- PHASE10 N.11 (Phase 9 server routes; shapes in core/fieldwork/reads.ts) ----
  /** GET /files/purposes → FilePurposeView[] (mime + size the server enforces; checked before queueing). */
  filePurposes(): Promise<PurposeRule[]>;
  /** P11-C49: GET /mobile/visits/handover-conflicts (first page) → rows the phone reads. */
  handoverConflicts(): Promise<HandoverConflict[]>;
  /** GET /mobile/leave → MobileLeave (balances, requests, types, policy). */
  myLeave(): Promise<MobileLeave>;
  /** GET /mobile/leave/preview → LeavePreview (online only; same evaluation as apply, without the 409s). */
  leavePreview(q: LeavePreviewQuery): Promise<LeavePreview>;
  /** GET /mobile/expenses/policy?date → MyExpensePolicy. */
  expensePolicy(date: string): Promise<MyExpensePolicy>;
  /** GET /mobile/expenses/distance?date → ExpenseDistance. */
  expenseDistance(date: string): Promise<ExpenseDistance>;
  /** GET /mobile/attendance/day-summary?date → DaySummary. */
  daySummary(date: string): Promise<DaySummary>;
  /** GET /mobile/attendance/history?month=YYYY-MM → AttendanceRecord[]. */
  attendanceHistory(month: string): Promise<AttendanceDay[]>;
  /** GET /mobile/attendance/corrections → my latest 100. */
  myCorrections(): Promise<CorrectionRow[]>;
  // ---- PHASE10 N.10 (§11.2; shapes in core/records/reads.ts) ----
  /** GET /entities → published entities the caller may see (definition schema, `can`, workflow). */
  publishedEntities(): Promise<PublishedEntity[]>;
  /** GET /entities/:key/records (online search; the phone's own records are in the entity_records dataset). */
  entityRecords(key: string, q?: { search?: string | null; limit?: number }): Promise<EntityRecordView[]>;
  /** GET /entities/:key/records/:id (a record not stored on the phone, opened from an online search). */
  entityRecord(key: string, id: string): Promise<EntityRecordView>;
  /** GET /entities/:key/records/:id/workflow → state + available transitions for the caller. */
  recordWorkflow(key: string, id: string): Promise<RecordWorkflow>;
}

/** GET /custom-fields/:target (PHASE6 §11.3): `schema` is a form-engine schema (migrated on read); version 0 = none. */
/** Core objects with custom fields the phone renders (server WIRED_TARGETS it reads). */
export type CustomFieldTarget = 'customer' | 'user' | 'claim';
export type CustomFieldsView = { target: string; version: number; schema: unknown; publishedAt: string | null; wired: boolean };

/** PHASE10 §11.2 bootstrap form entry. */
export type BootstrapForm = { key: string; version: number; purpose: string; updatedAt: string };
