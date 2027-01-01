/**
 * App composition root: wires storage, API (mock or live), sync engine and stores.
 * Screens talk to `useApp` (state) and `actions` (commands); never to the network directly.
 */
import { LEARNED_YEAR_RANGE_MS, restoreYearRange, setYearRange, yearRangeIn, type LearnedYearRange } from './forms/yearRange';
import { COMMENT_QUEUE, CommentQueue } from './mine/commentQueue';
import { SEND_COMMENT_CLIENT_ID } from './mine/api';
import { customerTimelineSchema, localSubmission, mergeSubmissions, mySubmissionPageSchema, type CustomerPhoto, type MySubmission, type QueuedComment, type SubmissionRow } from './mine/reads';
import { exceptionDetailSchema, exceptionListSchema, livePositionsSchema, memberDaySchema, parseOr, replanDetailSchema, replanListSchema, teamLiveSchema, teamSummarySchema, teamTaskDetailSchema, teamTaskListSchema, timelineSchema } from './team/reads';
import type { ApprovalBulkBody, Delegation, DelegationBody, ExceptionActionBody, ReplanCreateBody, ReplanTransitionBody, TeamTaskCreateBody, TeamTaskQuery, TeamTaskTransitionBody } from './team/api';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import { Appearance, AppState, Platform } from 'react-native';
import { create } from 'zustand';
import i18n, { setOrgFormat, setTenantTerminology, setWebSignIn } from '../i18n';
import { env } from '../config/env';
import { createHttpClient, type RefreshOutcome } from './api/http';
import { createLiveApi } from './api/liveApi';
import { createMockApi, MOCK_POLICY_KEY, type MockPolicyOverride } from './api/mockApi';
import {
  MOCK_AUTH_STATE_KEY, MOCK_AUTHZ_VERSION_KEY, MOCK_CONFIG_VERSION_KEY, MOCK_DISABLED_MODULES_KEY, MOCK_REVOKED_PERMISSIONS_KEY, MOCK_SCENARIO_KEY,
  MOCK_DEACTIVATED_CUSTOMERS_KEY, MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY, MOCK_SUBSCRIPTION_INACTIVE_KEY, MOCK_TENANT_CONFIG_KEY,
  mockAuthzVersion, mockDeactivatedCustomers, mockDisabledModules, mockOutOfScopeCustomers, mockResetLocationDisclosures, mockRevokedPermissions, mockTenantConfigVersion,
  type MockScenario,
} from './api/mockAuth';
import {
  can, canActOnApprovals, canCreateUnplannedVisit, hasAnyPermission, canRequestPlanChange, canSubmitOwnPlan, PLAN_SUBMIT_PERMISSION, canPlanOwnDay, PLAN_OWN_PERMISSIONS, policyValue, canUseIssues, canViewPlans, canViewTargets, ISSUE_PERMISSIONS, PLAN_CHANGE_PERMISSIONS, TARGET_VIEW_PERMISSIONS, canPullDataset, canViewApprovals, isMobileAccessForbidden, LOCATION_DISCLOSURE_REASON, MOBILE_ACCESS_PERMISSION, mobileAccessAllowed, mobileChannelAllowed,
  needsLocationDisclosure,
  releasableForbiddenOps, SYNC_PULL_PERMISSIONS, VISIT_UNPLANNED_PERMISSION, type Capability,
} from './authz';
import type { BeatplanApi, Bootstrap, CustomFieldTarget, Branding, LocationDisclosureInput, LoginMethod, Me, OtpChallenge, PasswordPolicy, PublishedForm, Tokens, WorkflowDef, WorkflowTransition } from './api/contracts';
import { ApiError, isAlreadySaved, isNoAccess, isPersonMismatch, isResultUnknown, detailString, RESULT_UNKNOWN_ASK_AFTER_MS } from './api/types';
import { withErrorInterceptor } from './api/interceptor';
import { sendNamed, serverCan } from './api/capabilities';
import { inFront, noteAppState, noteFocus } from './appFront';
import { EndedSessions } from './security/endedSessions';
import { BackgroundSend } from './sync/backgroundSend';
import { fixTimeOf, withFixTime } from './fixTime';
import type { AccountStateCode } from './api/errorText';
import { checkDatabaseKeyIfWaiting, checkDatabaseKeyWithoutOpening, destroyDatabase, getDb, isDatabaseOpenFailure, onDatabaseKeyGoneStarts, onDatabaseOpenFailures, tryOpenAgain, wipeDatabase } from './db/database';
import { lockDatabaseUntilSignIn, unlockDatabase } from './db/dbLock';
import { removeStored, sessionVault } from './db/sessionVault';
import { bootstrapStale, heartbeatDue, processHeartbeat } from './device/heartbeat';
import { authenticateBiometric, getBiometricCapability, takeBackQuestion, type BiometricCapability, type BiometricKind, type BiometricResult } from './security/biometric';
import { LOCK_POLICY, lockApplies, shouldLockOnColdStart, shouldLockOnResume, shouldOfferBiometric } from './security/lockPolicy';
import { followLockInRecents } from './security/recentsCover';
import { clearLocalData, type WipeKeys } from './security/wipe';
import { addDays, parseCalendar as parseOrgCalendar, parseOrgSettings, shiftFromYesterday } from './calendar';
import { positionEvidence, type Coords } from './location';
import { native, setSimulatedDevice } from './native/registry';
import { devicePermissionReport } from './native/report';
import type { BackgroundSample, PushAdapter } from './native/types';
import type { Attendance, Customer, Visit, WithSync } from './db/models';
import { createRepositories } from './db/repositories';
import { SqliteCursorStore, SqliteFileRefStore, SqliteOutboxStore } from './db/sqliteStores';
import { DUPLICATE_SUSPECTED, refersTo, replaceRefs, SyncEngine, TransportError } from './sync/syncEngine';
import { isAcceptedStatus, EMPTY_COUNTS, unsyncedTotal, type NewOperation, type OutboxOperation, type PullDataset, type SyncCounts, type SyncReport } from './sync/types';
import { gainedModules, isModuleEnabled, isSubscriptionActive, lostModules } from './modules';
import { setPhoneCountry } from '../config/phone';
import { checkVersion, type CachedPolicy } from './version/versionService';
import { evaluateVersionPolicy, gateBlocks, type GateDecision } from './version/versionPolicy';
import { KEYS, kv, secure } from './storage';
import { flushNo, queuedNo, queueNo, routeNoWaiting, withNo, type RouteSharing, type RouteSharingAnswer } from './tracking/routeSharing';
import { countQueued, moveLegacyQueued, QUEUED_ACCEPTANCE_KEYS, readQueued, removeQueued, writeQueued, type QueuedAcceptanceKey } from './queuedAcceptances';
import { needsComment, needsGps, nextStateFor, stateOf, transitionFor, unplannedEntryState } from './workflow/workflow';
import { withValidHierarchy } from './hierarchy';
import { createScopeRefresh } from './sync/scopeRefresh';
import {
  approvalCountSchema,
  actionBody, approvalErrorReason, inboxBoxOf, parseInboxPage, decisionFailure, historyShowsDecision, migrateLegacyDecisions, pendingDecisionKey, REASON_MAX, reasonError, summaryOf,
  type ApprovalAction, type ApprovalActionResult, type ApprovalOtherAction, type ApprovalDetail, type ApprovalSummary, type InboxBox, type LegacyDecisionNote,
  type PendingDecision, type PendingDecisions,
} from './approvals';
import { refreshTenantConfig } from './configRefresh';
import { createPayload, CUSTOMER_STATUS_LIST, emptyCustomer, initialVerificationState, updatePayload, type CustomerInput, type DuplicateOverride } from './customers/record';
import { orgDayOf, orgTimeZone, zonedInstant, zonedParts } from './orgTime';
import { correctionAllowed, correctionState, trackingHolds, type CorrectionState } from './tracking/holds';
import { visitServerFacts, visitWorkflowMissing, visitWorkflowOf } from './workflow/visitWorkflow';
import { attendanceRefused, checkInWaitedFor, needsDayCheckIn, requeueAfterCheckIn, type ServerDay } from './sync/dayCheckIn';
import { CUSTOMER_LEFT_SCOPE, DEPENDENCY_REFUSED, handedOver, handedOverSeen, PHASE9_PULL_DATASETS } from './sync/types';
import { type NoFixReason, attendanceGate } from './fieldwork/visitRequirements';
import { completionExtrasIssues, visitActionWire, visitCreateWire, type VisitActionWire, type VisitCompletionExtras, type VisitFollowUpWire, type VisitFormWire } from './fieldwork/visitWire';
import { duplicateRules, findDuplicates, type DuplicateCandidate, type DuplicateProbe } from './customers/duplicates';
import type { ProfileConfirmInput, ProfileConfirmResult } from './employeeProfile';
import { mockDecideElsewhere, mockResetApprovals } from './api/mockApprovals';
import { MASTER_LIST, remarkRequired } from './masterLists';
import { isOwnVisit, visitPhase } from './visitProgress';
import { parseKpiLimits, parseMyTargets, TARGETS_CACHE_KEY, type CachedTargets, type KpiLimits, type TargetPeriodKind } from './targets';
import { changeRequestBody, planHasWork, type Plan, type PlanChange, type PlansOnDay } from './plans';
import { ownPlanClosedForGood, type DayPlanCreateBody, type PlanEditBody } from './ownPlan';
import { draftOwner } from './fieldwork/deadDrafts';
import { leftDraftKind, visitOfDraft, parseVisitLeft, VISIT_FORM_DRAFT_ENTITY, VISIT_LEFT_ENTITY, type LeftDraft } from './fieldwork/leftDrafts';
import { flagsOf } from './fieldwork/flags';
import type { IssueBox, IssueCommentInput, IssueTransitionInput, NewIssueInput } from './issues';
import type { MyWeekSummary } from './weekSummary';
import { canDiscard, checkInOnServer, collapseLeftScope, completionRefusal, isFinalRefusal, leftScopeIssue, rekeyableCheckIn } from './sync/refusals';
import { BREAK_END, BREAK_START, breakState, closedDayOp, earlierCheckOut, earlyCheckOut, isBreakOp, obsoleteBreakFollowers, stuckCheckIns, trackBreaks, type BreakState } from './fieldwork/breaks';
import { clearLegacyUrlCache, EVIDENCE_DIR, nativeFs, sweepEvidence, wipeEvidenceFiles } from './fieldwork/localFiles';
import { resolveUploadUrl, verifyPutResponse } from './fieldwork/uploadPut';
import { canBeTracked, canExecuteTasks, canFillForms, canRequestCorrection, canSubmitExpenses, canUseLeave, canUseRecords, canViewCustomerActivity, canViewExpenses, canViewTasks, webChannelAllowed } from './authz';
import { captureMedia, type CaptureRequest, type PurposeRule } from './media/capture';
import { parsePushData, pushUid, samePushUser, type PushHint, type PushPayload } from './push/payload';
import { handlePush, INBOX_LINK, resumePendingOpen, type OpenDeps, type OpenSession } from './push/openHandler';
import { DEFAULT_RETENTION_DAYS, UPLOAD_EVERY_MS, waitHolds, type BatchAnswer, type GpsBuffer, type HeldDay, type SampleRange, type SampleStore, type StoredSample } from './tracking/buffer';
import { clearHeadlessBlock } from './tracking/headless';
import { inRefreshTurn, inStoreTurn, raiseSessionNumber, sessionChanged, sessionNumber } from './api/refreshTurn';
import { migrateStoredFileUris, releaseFoundFiles, resolveUri } from './fieldwork/fileUri';
import { closeTrackingWindow, configureTrackingSink, decideWindowStart, handleLocationError, loadTrackingWindow, noteClockAhead, noticeStandsStill, noticeSwitchedOff, openTrackingWindow, persistDelivery, persistSamples, saveOffText, savePausedText, saveReopenText, saveTrackingWindow, splitByWindow, stopUpdates, takeBackRecordingNotice, TRACKING_WINDOW_KEY, TRACKING_WINDOW_START_KEY, trackingBuffer, trackingStore, waitForHours, type SwitchedOff } from './tracking/sink';
import { isUsable } from './native/permissionState';
import { handledWaitMs, plannedIntervalMs } from './tracking/readingPlan';
import { backgroundNeeded, usePermissions } from './native/permissionStore';
import { takeOverflowed } from './native/backgroundHub';
import { backgroundConfigFor, nextWindowEdge, recordingBegins, recordingUntil, trackingDecision, type TrackDay } from './tracking/tracker';
import { FOLLOW_UP_REQUESTED_KEY, followUpKinds } from './fieldwork/followUp';
import { calendarQuery, parseCalendar, personOptionsQuery } from './insights/calendar';
import { cutLayers, layerMapQuery, parseLayerMap, type LayerMapAnswer, type MapLayer } from './insights/layerMap';
import { parseTeamFigures, peopleRequest, TEAM_FIGURE_CODES_FALLBACK, TEAM_FIGURES_PERMISSIONS, teamOptionsQuery, valuesRequest, type TeamFiguresQuery } from './insights/teamFigures';
import { parsePublishedEntities, publishedFormSchema, type EntityRecordView, type PublishedEntity, type PublishedFormView, type RecordWorkflow } from './records/reads';
import {
  daySummarySchema, expenseDistanceSchema, parseAttendanceHistory, parseCorrections, parseExpensePolicy, parseFilePurposes, parseMobileLeave,
  type CorrectionRow, type LeavePreview, type LeavePreviewQuery,
} from './fieldwork/reads';
import { parseHandoverConflicts, type HandoverConflict } from './fieldwork/handover';
import { activityRows, syncInfoById, syncInfoOf, type ActivityRow, type LocalSyncInfo } from './fieldwork/views';
import { LOCAL_CORRECTIONS, type FieldRecordRow } from './fieldwork/records';
import { notificationPreferencesSchema, parseWith, trackingOf, type NotificationItem, type NotificationPreferencesUpdate, type PushTokenRequest, type TrackingConfig, type TrackingConsentRequest } from './fieldwork/contract';
import { consentBody, isStaleConsent, needsTrackingConsent, queuedConsentStillCurrent, switchedOffConfig, waitingConsentAnswers, withLocalConsent, type AcceptedConsent } from './fieldwork/tracking';
import { linkOf, type AppLink, markReadLocally, mergeNotifications, mockPushToken, NOTIFICATION_CACHE_MAX, pushTokenNeedsRegistration, unreadOf, type StoredPushToken } from './fieldwork/notifications';
import { clockOffsetMs } from './fieldwork/clock';
import { createUnsentCache, NOTHING_UNSENT, queueChanged, unsentOf, type UnsentWork } from './unsent';
import { evidenceStateOf, FileReadError, FileUploadQueue, fileCounts, filesOfRemovedOps, localCopyReleasable, ownerOf, type FileCounts, type FileTransport, type LocalFileRef, type NewFileRef } from './fieldwork/files';
import {
  cancelOp, changedKeys, correctionOp, entityRecordCreateOp, entityRecordTransitionOp, entityRecordUpdateOp, expenseActionOp, expenseDraftOp, formSubmissionOp,
  leaveRequestOp, taskActionOp, taskProgressOp, type CorrectionInput, type ExpenseDraftInput, type FieldOp, type FormContext, type LeaveInput, type TaskEvidence,
} from './fieldwork/ops';

export const uuid = () => Crypto.randomUUID();
/** The stored copy a draft of an existing record started from (review M4). */
export type DraftBase = { version: number | null; values: Record<string, unknown> };

/** Issues are online-only and gated by `mobile.issues` (PHASE8 §11.0). */
function assertIssues() {
  if (!canUseIssues(useApp.getState().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: ISSUE_PERMISSIONS[0], anyOf: [...ISSUE_PERMISSIONS] });
  if (!useApp.getState().online) throw new ApiError('NETWORK_ERROR', 'Issues need a connection', true);
}
/**
 * Today in the organization's time zone (review LOW 7: attendance and tracking used the phone's own date, so a phone
 * set to another zone saw the wrong day around midnight). Same as `orgToday()`.
 */
export const todayStr = () => orgToday();

type AppStore = {
  online: boolean;
  devOffline: boolean;
  gate: GateDecision | null;
  gateChecked: boolean;
  session: 'unknown' | 'signedOut' | 'signedIn';
  orgCode: string | null;
  bootstrap: Bootstrap | null;
  syncing: boolean;
  /** Review 2 #20: drafts removed after a sync because their visit / plan closed (the Sync screen says so). */
  droppedDrafts: number;
  /** Simulator round 3 T3: waiting changes closed because they no longer fit the server's copy the person kept. */
  closedObsolete: number;
  /** P11-M142: the server refused waiting work because it takes this phone for another person's; it all waits here. */
  otherPersonAtServer: boolean;
  lastSyncAt: number | null;
  lastReport: SyncReport | null;
  counts: SyncCounts;
  /**
   * Branding for the sign-in screens (before a bootstrap exists): /auth/discover, cleared at sign-in, and seeded
   * from the organization's latest bootstrap branding at sign-out. One source rule: see ui/branding activeBranding.
   */
  discoverBranding: Branding | null;
  /** Organization country from /auth/discover (ISO alpha-2), drives the dial code. */
  country: string | null;
  /** Modules the organization just switched off while the app was in use: notice on Home (dismiss only). */
  moduleNotice: { keys: string[] } | null;
  /** Bumped after any local write so screens reload from SQLite. */
  dataVersion: number;
  // ---- Phase 2: auth, sessions, devices ----
  loginMethods: LoginMethod[];
  passwordPolicy: Partial<PasswordPolicy> | null;
  me: Me | null;
  /** MB-05: one-time profile confirmation still required. */
  needsProfileConfirm: boolean;
  /** Confirmation captured offline, waiting to be sent. */
  profileConfirmQueued: boolean;
  biometric: { available: boolean; kind: BiometricKind; enabled: boolean };
  biometricOfferPending: boolean;
  /** The lock was switched off because the phone has no fingerprint or face any more; until the person has read it. */
  lockGone: boolean;
  /** Biometric app lock is showing (MB-04). */
  locked: boolean;
  /**
   * Simulator report 1, F5: with the app lock on, the content is covered as soon as the app leaves the foreground (so
   * the app switcher shows no customer data either) and uncovered only once it is decided that no lock is due (the
   * root layout keeps it covered while a redirect to the lock screen is pending).
   */
  covered: boolean;
  /** Why the user was stopped (state screens). Shown by /account-state. */
  authNotice: AuthNotice | null;
  /** Phase 11: signed out while checked in, on this date: the sign-in screens say that the day is open and nothing is recorded. */
  dayLeftOpen: string | null;
  /**
   * A different person is signing in while the previous user's work is still unsynced on this phone (M9).
   * Sign-in is paused on /(auth)/previous-user-data until they cancel or explicitly discard that work.
   */
  previousUserPending: ({ count: number } & Partial<PendingWork>) | null;
  // ---- Phase 4: authorization ----
  /** The user chose "Not now" on the location disclosure this session: it opens again on the next field action. */
  disclosureDeferred: boolean;
  /** Disclosure accepted offline, waiting to be sent (field actions are allowed meanwhile; sent before any push). */
  disclosureQueued: boolean;
  /** The server refused the disclosure version this phone sent (the text was updated): ask again with a notice. */
  disclosureTextUpdated: boolean;
  // ---- Phase 9 ----
  /** PHASE9 §5.1: the tracking config (null = module off / older server / not fetched yet). Consent queued offline counts as accepted. */
  trackingConfig: TrackingConfig | null;
  /** PHASE10 §2.2: background tracker state (running + why not) and the GPS buffer (samples waiting, last sent). */
  tracker: TrackerState;
  /** A tracking consent accepted offline, waiting to be sent. */
  consentQueued: boolean;
  /**
   * Round 5 (6) / round 6 (1): the database file itself could not be read (not a key, lock, full disk or migration
   * problem) in DB_RESET_OFFER_AFTER app starts in a row. The app then offers a reset that deletes the file — only after
   * the person confirms and one more open failed the same way, never by itself.
   */
  dbUnreadable: boolean;
  /**
   * Round 6b: on DB_RESET_OFFER_AFTER app starts in a row the key store answered that the key of the existing database
   * file is gone (no error, phone unlocked, app in the foreground). The same reset is offered, with its own text.
   */
  dbKeyGone: boolean;
  /**
   * Round 6 (4): at the start, the signed-in person's session could not be read from the encrypted storage (key store
   * locked before the first unlock, file busy …), also after a few tries. The tokens and everything else are kept;
   * the person is told and can try again. "Could not be read" is never taken as "nobody is signed in".
   */
  storageUnavailable: boolean;
  /**
   * Review of 5f6e767 (7): the storage could not be read at STORAGE_HINT_AFTER app starts in a row (a key store that
   * fails at every start): the message adds what the person can do — restart the phone, then ask the administrator.
   * No reset is offered for this.
   */
  storageHint: boolean;
  /**
   * Review of 0588066: the storage could not be opened while a sign-in was being finished (nobody is signed in): the
   * message says so, without "you are still signed in".
   */
  storageAtSignIn: boolean;
  /** The server refused the consent pair this phone sent (text or policy changed meanwhile): ask again with a notice. */
  consentStale: boolean;
  /** May recorded points go to Google (tracking/routeSharing.ts); null = not known or no tracking. */
  routeSharing: RouteSharing | null;
  /** PHASE9 §2: unread in-app notifications (drawer badge); refreshed on foreground / sync. */
  notificationsUnread: number;
  /** PHASE10 §5: where a push open wants to go (the root layout navigates and clears it). */
  pushNav: AppLink | null;
  /** PHASE10 §2.4: a notification arrived while the app is in front — shown as an in-app toast. */
  pushToast: { notificationId: string | null; eventCode: string; link: AppLink | null; at: number } | null;
  /** PHASE10 §5 hint `team.changed`: bumped so open team screens reload. */
  teamVersion: number;
  /** Settings: system | light | dark (device-level, kept across sign-out). */
  themePreference: ThemePreference;
  /** Phone clock − server clock (ms) at the last heartbeat (§3.2 skew warning); null = unknown. */
  clockOffsetMs: number | null;
  /** PHASE9 §1: local evidence files waiting / refused / missing (Sync centre). */
  fileCounts: FileCounts;
};

export type AuthNoticeCode = AccountStateCode | 'ACCOUNT_LOCKED' | 'SESSION_EXPIRED' | 'SIGN_IN_INCOMPLETE';

/**
 * The live API stores tokens through `secure`, which falls back to AsyncStorage (plain localStorage) on web.
 * The web build is a mock-mode demo only: with a live server it shows a blocking message instead.
 */
export const LIVE_API_BLOCKED_ON_WEB = Platform.OS === 'web' && env.apiMode === 'live';

/** Thrown by finishSignIn when another user's unsynced work is on this phone (see previousUserPending). */
/** Review M1: everything a logout / user switch would delete that the server does not have yet. */
/**
 * `unknown`: a part could not be read (third review of 12f7f38, must 2) — the counts are a lower bound, and "nothing
 * unsent" must not be concluded: never wipe on unknown.
 */
/**
 * What "Sign in with OTP or password" on the locked screen did: signed out, or nothing because the phone is offline or
 * our server did not answer (round 5 (1)).
 */
export type LockFallbackResult = 'SIGNED_OUT' | 'OFFLINE' | 'UNREACHABLE' | 'BLOCKED';
export type PendingWork = {
  ops: number; files: number; samples: number; drafts: number;
  /** Round 5 (3): a queued profile confirmation (with its correction request), tracking consent or location disclosure. */
  acceptances?: number;
  /** Among them the no to "my route to Google": named, because dropping it leaves a yes standing. */
  routeNo?: true;
  unknown?: true;
};
/** The sign-in of another person stopped: whether the previous person's work is all on the server could not be read. */
export const PENDING_WORK_UNKNOWN = 'PENDING_WORK_UNKNOWN';
/** Review of e7b22d3 (5): a queued answer of this person could not be read at the sign-in (tried a few times). */
export const QUEUED_ANSWERS_UNKNOWN = 'QUEUED_ANSWERS_UNKNOWN';
export const pendingWorkTotal = (w: PendingWork) => w.ops + w.files + w.samples + w.drafts + (w.acceptances ?? 0);
/**
 * Round 5 (3): answers given on this phone and not on the server yet. Unsent work like the outbox: a session end that
 * keeps the work keeps them (they go with the next sign-in of the same person); only a wipe — "Log out anyway", the
 * confirmed switch to another person, a revocation with wipe — removes them. Consent is evidence: never lost silently.
 */
async function removeQueuedAcceptances(): Promise<void> {
  // round 6 (5): in the encrypted storage (and an older build's plain copy)
  await Promise.all(QUEUED_ACCEPTANCE_KEYS.map((k) => removeQueued(k)));
}
/**
 * Round 6 (5): the signed-in person and the session epoch now. `live()` says whether the session is still the same:
 * an answer that comes back later is written (or applied) only then — never into the next person's session.
 */
function sessionMark() {
  const epoch = sessionEpoch;
  const userId = get().me?.user.id ?? null;
  return { userId, live: () => epoch === sessionEpoch && (get().me?.user.id ?? null) === userId };
}

export class PreviousUserDataError extends Error {
  constructor(public readonly count: number) {
    super('Unsynced work of another user is on this phone');
    this.name = 'PreviousUserDataError';
  }
}
export type AuthNotice = { code: AuthNoticeCode; details?: Record<string, unknown> };

// PHASE10 §2.2 (defined before the store: its initial state uses it).
// Simulator round 4 H1: `held` = points kept for a check-in not accepted yet; `lastAcceptedAt` = when the server last
// stored points; `lastResult` = its last answer (received / stored) — "sent" is said only of what the server kept.
export type TrackerState = {
  running: boolean; reason: string | null; error: string | null; provider: string | null; waiting: number; held?: number; heldForCorrection?: number; lastSentAt: number | null;
  lastAcceptedAt?: number | null; lastResult?: BatchAnswer | null; droppedPending: number; droppedTotal: number; uploadError: string | null;
};
export const IDLE_TRACKER: TrackerState = { running: false, reason: null, error: null, provider: null, waiting: 0, held: 0, heldForCorrection: 0, lastSentAt: null, lastAcceptedAt: null, lastResult: null, droppedPending: 0, droppedTotal: 0, uploadError: null };

export const useApp = create<AppStore>(() => ({
  online: true,
  devOffline: false,
  gate: null,
  gateChecked: false,
  session: 'unknown',
  orgCode: null,
  bootstrap: null,
  syncing: false,
  droppedDrafts: 0,
  closedObsolete: 0,
  otherPersonAtServer: false,
  lastSyncAt: null,
  lastReport: null,
  counts: EMPTY_COUNTS,
  discoverBranding: null,
  country: null,
  moduleNotice: null,
  dataVersion: 0,
  loginMethods: ['OTP'],
  passwordPolicy: null,
  me: null,
  needsProfileConfirm: false,
  profileConfirmQueued: false,
  biometric: { available: false, kind: 'generic', enabled: false },
  lockGone: false,
  biometricOfferPending: false,
  locked: false,
  covered: false,
  authNotice: null,
  dayLeftOpen: null,
  previousUserPending: null,
  disclosureDeferred: false,
  disclosureQueued: false,
  disclosureTextUpdated: false,
  trackingConfig: null,
  tracker: IDLE_TRACKER,
  consentQueued: false,
  dbUnreadable: false,
  dbKeyGone: false,
  storageUnavailable: false,
  storageHint: false,
  storageAtSignIn: false,
  consentStale: false,
  routeSharing: null,
  notificationsUnread: 0,
  pushNav: null,
  pushToast: null,
  teamVersion: 0,
  themePreference: 'system',
  clockOffsetMs: null,
  fileCounts: { pending: 0, failed: 0, missing: 0, held: 0 },
}));

// PHASE7 UI review M12 / L12: every date, time and distance on the phone follows the organization's localisation
// (bootstrap.orgSettings: date format, 12 / 24 h, km / mi). Signed out / older bootstrap → defaults.
// Phase 11: and every time on the organization's clock (the tenant time zone), whatever the phone's zone.
useApp.subscribe((s, prev) => {
  if (s.bootstrap?.orgSettings !== prev.bootstrap?.orgSettings || s.bootstrap !== prev.bootstrap || s.me !== prev.me) {
    setOrgFormat(s.bootstrap?.orgSettings ?? null, s.bootstrap || s.me ? orgTimeZone(s.bootstrap, s.me) : null);
  }
  if (s.bootstrap?.channels !== prev.bootstrap?.channels) setWebSignIn(webChannelAllowed(s.bootstrap));
});
const set = useApp.setState;
const get = useApp.getState;

/** Round 6 (4): waits between the tries to read a stored session at the start (then the person can try again). */
export const STORAGE_RETRY_DELAYS_MS = [300, 1000] as const;
/**
 * Round 6 (4): a stored session value. Throws when the encrypted storage cannot be read: that is not "nothing there".
 * Only after a read that worked is a plain copy of an older build looked for (and moved).
 */
async function readStoredSession<T>(key: string): Promise<T | null> {
  const v = await sessionVault.getJSONStrict<T>(key);
  return v !== null ? v : sessionVault.getJSON<T>(key);
}
/** Review of 0588066: an error of opening the database itself (tests may mock the module without it). */
const dbOpenFailed = (e: unknown) => typeof isDatabaseOpenFailure === 'function' && isDatabaseOpenFailure(e);
/** Review of e7b22d3 (5): a queued answer read at the sign-in, tried again a few times; never "none" on an error. */
async function readQueuedAtSignIn(key: QueuedAcceptanceKey, userId: string): Promise<object | null> {
  for (let i = 0; ; i++) {
    try {
      return await readQueued<object>(key, userId);
    } catch (e) {
      if (i >= STORAGE_RETRY_DELAYS_MS.length) {
        // review of 0588066: the storage itself cannot be opened → the storage message (finishSignIn), not this error
        if (dbOpenFailed(e)) throw e;
        throw new ApiError('INTERNAL_ERROR', 'A saved answer on this phone could not be read', true, { reason: QUEUED_ANSWERS_UNKNOWN });
      }
      await new Promise((r) => setTimeout(r, STORAGE_RETRY_DELAYS_MS[i]));
    }
  }
}

/**
 * The stored token, bootstrap and profile, tried again a few times; null when they could not be read. Review of
 * e7b22d3 (3): a key store that throws (locked before the first unlock) on the token read is the same as an
 * unreadable storage — never "nobody signed in".
 */
async function readStoredSessionWithRetry(): Promise<{ token: string | null; boot: Bootstrap | null; me: Me | null } | null> {
  for (let i = 0; ; i++) {
    try {
      const token = await secure.get(KEYS.accessToken);
      if (!token) return { token: null, boot: null, me: null };
      const [boot, me] = await Promise.all([readStoredSession<Bootstrap>(KEYS.bootstrap), readStoredSession<Me>(KEYS.me)]);
      return { token, boot, me };
    } catch {
      if (i >= STORAGE_RETRY_DELAYS_MS.length) return null;
      await new Promise((r) => setTimeout(r, STORAGE_RETRY_DELAYS_MS[i]));
    }
  }
}

/** Round 6 (1c): what a confirmed reset did. */
export type DbResetOutcome = 'NOT_OFFERED' | 'OPENS_AGAIN' | 'NOT_DELETED' | 'RESET';
/** Round 6 (1): after how many app starts in a row with an unreadable database file the reset is offered. */
export const DB_RESET_OFFER_AFTER = 3;
// (a test may replace the database module without this function)
if (typeof onDatabaseOpenFailures === 'function') {
  onDatabaseOpenFailures((failures) => {
    const unreadable = failures >= DB_RESET_OFFER_AFTER;
    if (unreadable !== get().dbUnreadable) set({ dbUnreadable: unreadable });
  });
}
if (typeof onDatabaseKeyGoneStarts === 'function') {
  // review of b55c2cf (B): and only once the phone was restarted since the first counted start
  onDatabaseKeyGoneStarts((starts, restartSeen) => {
    const gone = starts >= DB_RESET_OFFER_AFTER && restartSeen;
    if (gone !== get().dbKeyGone) set({ dbKeyGone: gone });
  });
}

/**
 * Phase 7 review H3: "today" of every Phase 7 rule (beat windows, holidays / weekly offs, an unplanned visit's planned
 * date, upcoming / recent visits) is the ORGANIZATION's day (§11.8.6, tenant time zone), never the device date.
 */
/** P10-B2: modules behind the follow-up kinds (VISIT = visits, TASK = tasks). */
export function followUpModules(b: Bootstrap | null | undefined) {
  return { visits: isModuleEnabled(b?.modules, 'visits'), tasks: isModuleEnabled(b?.modules, 'tasks') };
}
export const orgToday = (now: Date = new Date()) => orgDayOf(orgTimeZone(get().bootstrap, get().me), now);
/** Phase 11: the time now on the organization's clock, 'HH:MM' (a time picker's "Now"). */
export const orgClockNow = (now: Date = new Date()) => zonedParts(now.toISOString(), orgTimeZone(get().bootstrap, get().me))?.time ?? '00:00';
/** The organization's day for screens (re-renders when the bootstrap / profile time zone changes). */
export function useOrgToday(): string {
  return useApp((s) => orgDayOf(orgTimeZone(s.bootstrap, s.me)));
}

let accessToken: string | null = null;
/** Review of e7b22d3 (2): one "Try again" / return to the front at a time. */
let retryingStart: Promise<void> | null = null;
/** Review of 5f6e767 (7): app starts in a row whose stored session could not be read, before the hint shows. */
export const STORAGE_HINT_AFTER = 3;
/**
 * Counts app starts (not retries) whose storage could not be read; a start that reads sets it back to 0. Returns
 * whether the hint shows. The count lives in plain AsyncStorage (no personal data), which is not the failing part.
 */
async function noteStorageStart(unavailable: boolean): Promise<boolean> {
  try {
    if (!unavailable) {
      if ((await kv.getItem(KEYS.storageUnavailableStarts)) !== null) await kv.removeItem(KEYS.storageUnavailableStarts);
      return false;
    }
    let n = Number(await kv.getItem(KEYS.storageUnavailableStarts)) || 0;
    if (!startIsRetry) {
      n += 1;
      await kv.setItem(KEYS.storageUnavailableStarts, String(n));
    }
    return n >= STORAGE_HINT_AFTER;
  } catch {
    return false;
  }
}
/** Review of 5f6e767 (5): the start running is a retry (Try again / back in front), not a cold start. */
let startIsRetry = false;
let deviceId: string | null = null;

let backgroundedAt: number | null = null;
/** Counts up each time the lock is due: an answer to a question of an earlier lock opens nothing (P11-M131). */
let lockTurn = 0;
/** Stored in place of on / off: the lock was switched off by itself, and the person has not read it yet. */
const LOCK_GONE = 'GONE';
/** Android with a face and a fingerprint sensor may say NONE for a moment: only the same answer at a later moment counts. */
let noneSince: number | null = null;
function noneForSure(cap: BiometricCapability): boolean {
  if (cap.enrolment !== 'NONE') noneSince = null;
  else if (Platform.OS !== 'android') return true;
  else if (noneSince === null) noneSince = performance.now();
  else return performance.now() - noneSince >= LOCK_POLICY.noneAgainAfterMs;
  return false;
}
/** The phone has no fingerprint or face any more: nothing could ever open the lock. The person is told (P11-M134). */
async function switchLockOff() {
  useApp.setState((s) => ({ biometric: { ...s.biometric, enabled: false }, locked: false, lockGone: true }));
  await kv.setItem(KEYS.biometricEnabled, LOCK_GONE).catch(() => undefined);
}
let lastHeartbeatAt: number | null = null;
/** Idempotency key of the current sign-in's device registration (same key on every retry of that sign-in). */
let registerKey: string | null = null;

/**
 * Session epoch (M8): bumped whenever a session ends or a new one starts. A sync run remembers the epoch it
 * started in; its outbox / cursor / applier writes are refused once the epoch changed, so a run still in flight
 * can never write the previous session's data into a wiped (or another user's) database.
 */
let sessionEpoch = 0;
let syncRunEpoch: number | null = null;
/** P11-C82: whose work the current run sends (the person it began with, not whoever is signed in later). */
let syncRunPerson: string | null = null;
const personHere = () => get().me?.user.id ?? get().bootstrap?.user.id ?? null;
/** P11-C82: with the person's name where the server takes it; refused by a server set back meanwhile, once more without. */
const named = async <T>(person: string | null | undefined, send: (whose: { forUserId?: string }) => Promise<T>): Promise<T> => {
  const held = refusedAs?.person === person ? refusedAs : null;
  if (held && (held.asking || waitHolds(held.until, Date.now()))) throw held.error;
  if (held) held.asking = true; // the wait is over: this one asks, everything else waits for its answer
  const mine = sessionNumber();
  try {
    const answer = await sendNamed(get().bootstrap, person, send, () => void refreshBootstrap().catch(() => undefined));
    if (mine === sessionNumber() && refusedAs) {
      await askPersonAgain();
      if (held) setTimeout(() => void actions.syncNow().catch(() => null), 0); // what waited behind the question
    }
    return answer;
  } catch (e) {
    if (held) held.asking = false;
    if (mine === sessionNumber() && person && isPersonMismatch(e)) {
      noteOtherPerson({ person, until: Date.now() + UPLOAD_EVERY_MS, error: e });
      await gpsBuffer().pauseForOtherPerson().catch(() => undefined);
    }
    throw e;
  }
};
/**
 * P11-M142: the server took this phone for somebody else's (409 PERSON_MISMATCH). The work waits as it was, the Sync centre
 * says so. It goes again when the person asks (a forced sync), with the next sign-in, or (P11-M145) once by itself
 * after 15 minutes: one question, and refused again the next 15 minutes begin. The time is stored with the waiting
 * points, where the background upload finds it and a new process takes it up again.
 */
let refusedAs: { person: string; until: number; error: unknown; asking?: boolean } | null = null;
let refusedTimer: ReturnType<typeof setTimeout> | null = null;
function noteOtherPerson(refusal: typeof refusedAs) {
  refusedAs = refusal;
  askAfterTheWait();
  if (get().otherPersonAtServer !== !!refusal) set({ otherPersonAtServer: !!refusal });
}
/**
 * Behind the screen Android runs this timer with the next position; without one the work goes when the app opens. No
 * answer at all (no connection) is no refusal: then the usual tries go on, as for all waiting work.
 */
function askAfterTheWait() {
  if (refusedTimer) clearTimeout(refusedTimer);
  refusedTimer = refusedAs && setTimeout(() => {
    refusedTimer = null;
    if (waitHolds(refusedAs?.until, Date.now())) askAfterTheWait(); // the clock was set back a little
    else if (refusedAs) void actions.syncNow().catch(() => null);
  }, Math.min(Math.max(refusedAs.until - Date.now(), 0), UPLOAD_EVERY_MS) + 1_000);
}
async function askPersonAgain() {
  noteOtherPerson(null);
  await gpsBuffer().askPersonAgain().catch(() => undefined);
}
/** A new process goes on with the wait of the one before (also one that the background upload began). */
async function restoreOtherPerson() {
  const until = await gpsBuffer().otherPersonUntil();
  const person = personHere();
  if (until && person) noteOtherPerson({ person, until, error: new ApiError('PERSON_MISMATCH', 'Waiting after a refusal', false, undefined, 409) });
}
/** The answers of one person (consent, disclosure, route sharing, profile) go out under their name. */
const answersOf = (person: string | null | undefined) => ({
  routeSharing: () => api.routeSharing(),
  answerRouteSharing: (b: RouteSharingAnswer, key: string) => named(person, (whose) => api.answerRouteSharing({ ...b, ...whose }, key)),
  acceptLocationDisclosure: (b: LocationDisclosureInput, key: string) => named(person, (whose) => api.acceptLocationDisclosure({ ...b, ...whose }, key)),
  confirmProfile: (b: ProfileConfirmInput, key: string) => named(person, (whose) => api.confirmProfile({ ...b, ...whose }, key)),
  trackingConsent: (b: TrackingConsentRequest, key: string) => named(person, (whose) => api.trackingConsent({ ...b, ...whose }, key)),
});
export class StaleSessionError extends Error {
  readonly code = 'STALE_SESSION';
  constructor() {
    super('The session changed while sync was running');
    this.name = 'StaleSessionError';
  }
}
function assertSyncEpoch() {
  if (engine.isRunning() && syncRunEpoch !== null && syncRunEpoch !== sessionEpoch) throw new StaleSessionError();
}
/** Database access for the sync engine (outbox, cursors, applier): refused after the session changed. */
async function syncDb() {
  assertSyncEpoch();
  const db = await getDb();
  assertSyncEpoch();
  return db;
}
function newSessionEpoch() {
  sessionEpoch = raiseSessionNumber();
  noteOtherPerson(null);
}

/** How long a session end / wipe waits for a sync run in flight before going ahead anyway. */
const SYNC_STOP_TIMEOUT_MS = 5_000;
/** Third review of 12f7f38 (5): how long the locked screen waits for our server before it signs anything out. */
const LOCK_REACH_TIMEOUT_MS = 5_000;
/** Sign-out: how long the last try for waiting points may hold up the question. */
const LAST_POINTS_TIMEOUT_MS = 3_000;
/** All waits of one sign-out together: the last try for points before the question, the last report, stopping. */
const SIGN_OUT_WAIT_MS = 5_000;
/** Of that, always kept for stopping the recording and a sync under way. */
const SIGN_OUT_STOP_MIN_MS = 1_500;
/** What the last try before the question used up. */
let waitedBeforeQuestion = 0;

/** One short call to our server (the public app configuration); its answer, or null when none came in time. */
async function serverPolicy(timeoutMs: number): Promise<Awaited<ReturnType<typeof api.appConfig>> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([api.appConfig(), late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Blocking codes from the HTTP client / sync engine. DEVICE_REVOKED is handled by the API interceptor (it needs details.wipe). */
function blockFromServer(code: string, details?: Record<string, unknown>) {
  if (code === 'FORCE_UPDATE_REQUIRED') {
    // Simulator M3: the server's details (ForceUpdateDetails) say why and where; else keep what the phone already knew.
    const prev = get().gate?.kind === 'FORCE_UPDATE' ? (get().gate as Extract<GateDecision, { kind: 'FORCE_UPDATE' }>) : null;
    const d = details ?? {};
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const reason = d.reason === 'BLOCKED_BUILD' || d.reason === 'BELOW_MINIMUM' ? d.reason : prev?.reason ?? 'SERVER_REJECTED';
    set({ gate: { kind: 'FORCE_UPDATE', reason, storeUrl: str(d.storeUrl) ?? prev?.storeUrl ?? '', latestVersionName: str(d.latestVersionName) ?? prev?.latestVersionName ?? '' } });
    if (!str(d.storeUrl) && !prev?.storeUrl) {
      // the last app-config this phone saw names the store
      void kv.getJSON<CachedPolicy>(KEYS.versionPolicy).then((c) => {
        const url = c?.policy?.storeUrl;
        const g = get().gate;
        if (typeof url === 'string' && url && g?.kind === 'FORCE_UPDATE' && !g.storeUrl) set({ gate: { ...g, storeUrl: url } });
      }).catch(() => undefined);
    }
  } else if (code === 'MAINTENANCE_BLOCKED') {
    // Sim run 2 L4: the admin's text comes in details.message (text or per-language map) — shown at once, not only
    // after "Try again"; else the message the phone already had.
    const raw = (details as { message?: unknown } | undefined)?.message;
    const message = typeof raw === 'string' && raw.trim() ? { en: raw.trim() } : raw && typeof raw === 'object' ? (raw as Partial<Record<string, string>>) : undefined;
    const prev = get().gate?.kind === 'MAINTENANCE' ? (get().gate as Extract<GateDecision, { kind: 'MAINTENANCE' }>).message : undefined;
    set({ gate: { kind: 'MAINTENANCE', ...(message ?? prev ? { message: message ?? prev } : {}) } });
  } else if (code === 'UNAUTHENTICATED' && get().session === 'signedIn') {
    void endSession({ code: 'SESSION_EXPIRED', ...(details?.reason ? { details: { reason: details.reason } } : {}) });
  }
}

/** Account / tenant / device states that end a running session with their own state screen. */
const SESSION_ENDING_CODES = new Set(['ACCOUNT_INACTIVE', 'ACCOUNT_LOCKED', 'TENANT_SUSPENDED', 'CHANNEL_NOT_ALLOWED', 'DEVICE_NOT_ALLOWED']);

/**
 * Simulator run C1: calls that speak for the whole session. CHANNEL_NOT_ALLOWED from one of them means the person lost
 * mobile access; from any other call (a WEB-only action such as bulk approval) it refuses only that action — the screen
 * shows the message and the session stays.
 */
export const SESSION_LEVEL_CALLS: ReadonlySet<string> = new Set(['refresh', 'me', 'bootstrap', 'heartbeat', 'registerDevice', 'verifyOtp', 'passwordLogin']);

/** App-wide reaction to API errors from ANY call (login, refresh, heartbeat, sync, …). Runs once per error. */
/** Phase 11: the server named its year range in a refusal — the phone checks against it from now on (kept). */
function learnYearRange(details: unknown): void {
  const r = yearRangeIn(details);
  if (!r) return;
  // Second review (5): learned for a day (each refusal that names it renews it); then the default again
  const learnedAt = Date.now();
  setYearRange(r, learnedAt + LEARNED_YEAR_RANGE_MS);
  void kv.setJSON(KEYS.yearRange, { minYear: r.minYear, maxYear: r.maxYear, learnedAt } satisfies LearnedYearRange).catch(() => undefined);
}
/**
 * A late answer says that the device was revoked: the server keeps devices per person, so it says nothing about someone who
 * has signed in (or is about to) since. The first person's data went, or goes, with that sign-in. With nobody signed in, or
 * while the session still ends, it counts: what the phone holds is theirs.
 */
const someoneElseIsHere = () => !ending && (accessToken !== null || get().session === 'signedIn');
function onApiError(e: unknown, method?: string, late = false) {
  if (!(e instanceof ApiError)) return;
  if (e.code === 'VALIDATION_FAILED') learnYearRange(e.details);
  if (e.code === 'CHANNEL_NOT_ALLOWED' && method && !SESSION_LEVEL_CALLS.has(method)) return;
  if (e.code === 'DEVICE_REVOKED' && late && someoneElseIsHere()) return;
  if (e.code === 'DEVICE_REVOKED') {
    const wipe = (e.details as { wipe?: unknown } | undefined)?.wipe === true;
    void actions.handleDeviceRevoked(wipe);
  } else if (e.code === 'FORCE_UPDATE_REQUIRED' || e.code === 'MAINTENANCE_BLOCKED') {
    blockFromServer(e.code, (e.details ?? undefined) as Record<string, unknown> | undefined);
  } else if (late && !ending) {
    // About a person who is signed out by now: the next one's session stays. (While it ends, the notice may still gain.)
  } else if (isMobileAccessForbidden(e.code, e.details) && get().session === 'signedIn') {
    // Review M5: the role lost the mobile access permission (it may keep the MOBILE channel): every /mobile/* route
    // answers 403, so nothing would ever sync. End the session like CHANNEL_NOT_ALLOWED; unsynced work stays encrypted.
    void endSession(mobileAccessNotice());
  } else if (SESSION_ENDING_CODES.has(e.code) && get().session === 'signedIn') {
    // ARCHIVED tenants are read-only: keep the session, writes simply fail.
    if (e.code === 'TENANT_SUSPENDED' && detailString(e, 'status') === 'ARCHIVED') return;
    const details = (e.details as Record<string, unknown> | undefined) ?? undefined;
    // PHASE5_CONTRACT §11: an administrator deactivated the user → 401 ACCOUNT_INACTIVE on the session's next call
    // (or 403 with status INACTIVE). Say so ("account deactivated") instead of the generic session-ended text;
    // unsynced work stays encrypted on the phone as for every session end.
    if (e.code === 'ACCOUNT_INACTIVE' && (e.status === 401 || details?.status === 'INACTIVE')) {
      void endSession({ code: 'ACCOUNT_INACTIVE', details: { ...(details ?? {}), deactivated: true } });
      return;
    }
    void endSession({ code: e.code as AuthNoticeCode, details });
  }
}

/**
 * Session-end notice when the mobile access permission is missing (shown as "Mobile app not available").
 * `sessionEnded` tells the state screen this user WAS signed in (lost access mid-session); a refusal at sign-in
 * (e.g. an Org Admin who never had mobile access) carries only `permission` and gets the plain "not for your role" text.
 */
function mobileAccessNotice(): AuthNotice {
  return { code: 'CHANNEL_NOT_ALLOWED', details: { permission: MOBILE_ACCESS_PERMISSION, sessionEnded: true } };
}

/** Refresh failures that say nothing about the session: keep the tokens and try again later. */
function isTransientRefreshFailure(e: ApiError) {
  if (['NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'INTERNAL_ERROR', 'CONFLICT', 'MAINTENANCE_BLOCKED', 'FORCE_UPDATE_REQUIRED'].includes(e.code)) return true;
  return (e.status ?? 0) >= 500;
}

/** One refresh at a time, for the session the call began in (it may have to wait: core/api/refreshTurn.ts). */
function refreshTokens(): Promise<RefreshOutcome> {
  const epoch = sessionEpoch;
  return inRefreshTurn(() => refreshStoredToken(epoch));
}
async function refreshStoredToken(epoch: number): Promise<RefreshOutcome> {
  // Signed out (or someone else signed in) meanwhile: never resurrect old tokens, never use or end the new session.
  const over = (): RefreshOutcome => ({ transient: sessionChanged() });
  if (epoch !== sessionEpoch) return over();
  const rt = await secure.get(KEYS.refreshToken);
  if (epoch !== sessionEpoch) return over();
  if (!rt) return { rejected: true, code: 'UNAUTHENTICATED' };
  try {
    const tokens = await api.refresh(rt);
    return await inStoreTurn(async () => {
      const now = await secure.get(KEYS.refreshToken);
      if (epoch !== sessionEpoch) return over();
      if (now === rt) {
        await writeTokens(tokens.accessToken, tokens.refreshToken);
        return { token: tokens.accessToken };
      }
      // This answer took longer than its turn and the sending behind the screen refreshed meanwhile: its pair is the
      // newer one, the server ends the session when the older one is used.
      const newer = now ? await secure.get(KEYS.accessToken) : null;
      if (epoch !== sessionEpoch || !newer) return over();
      accessToken = newer;
      return { token: newer };
    });
  } catch (e) {
    if (epoch !== sessionEpoch) return over();
    if (!(e instanceof ApiError)) return { transient: new ApiError('NETWORK_ERROR', String(e), true) };
    if (isTransientRefreshFailure(e)) {
      // 409 (C5/C6) and friends arrive as retryable=false sometimes: sync must back off, not give up.
      return { transient: e.retryable ? e : new ApiError(e.code, e.message, true, e.details, e.status) };
    }
    return { rejected: true, code: e.code, error: e };
  }
}

const http = createHttpClient({
  baseUrl: env.apiBaseUrl,
  platform: env.platform,
  appVersion: env.appVersion,
  buildNumber: env.buildNumber,
  getOrgCode: () => get().orgCode,
  getDeviceId: () => deviceId,
  getAccessToken: () => accessToken,
  refresh: refreshTokens,
  onBlocked: blockFromServer,
  uuid,
  // backend b2e4d64: an online write already saved by its first attempt — the current state comes with a sync
  onAlreadySaved: () => {
    if (get().session === 'signedIn') setTimeout(() => void actions.syncNow(), 0);
  },
});

const rawApi: BeatplanApi =
  env.apiMode === 'live'
    ? createLiveApi(http, uuid)
    : createMockApi({
        kv,
        platform: env.platform,
        buildNumber: env.buildNumber,
        isOnline: () => get().online,
        today: todayStr,
        latencyMs: env.mockLatencyMs,
      });
export const api: BeatplanApi = withErrorInterceptor(rawApi, onApiError);

// §11.10: plans older than the organization's pull window (policy planning.syncPullWindowDays) are pruned.
const plansWindowDays = () => policyValue(get().bootstrap, 'planning.syncPullWindowDays') as number | undefined;
export const repos = createRepositories(getDb, { today: () => orgToday(), plansWindowDays });
/** The sync engine's own view of the database: every access is checked against the session epoch. */
const syncRepos = createRepositories(syncDb, { today: () => orgToday(), plansWindowDays });

const outboxStore = new SqliteOutboxStore(syncDb);
export const engine = new SyncEngine({
  store: outboxStore,
  cursors: new SqliteCursorStore(syncDb),
  applier: syncRepos.applier,
  // Security audit 3 A2: a check-out refused as too early is replaced by the next one: what waits on it keeps waiting.
  isFinalRefusal: (o) => isFinalRefusal(o) && !earlyCheckOut(o),
  // Simulator round 4 H1: a check-in refused DUPLICATE without a reason (its id cannot be used: an older build reused the
  // id of the server's row of the day, since changed or removed) goes again once under a new id, with what waits on it.
  // ALREADY_CHECKED_IN (a real check-in on the server) is final; refused again → final (checkInFinal).
  rekeyOnDuplicate: (o) => rekeyableCheckIn(o),
  onRekey: async (entity, fromId, toId) => {
    if (entity !== 'attendance') return;
    const d = await getDb();
    await d.runAsync('UPDATE attendance SET id = ? WHERE id = ?', [toId, fromId]);
    await d.runAsync("UPDATE files SET parent_id = ? WHERE parent_id = ? AND parent_type = 'attendance_day'", [toId, fromId]);
    await d.runAsync('UPDATE files SET owner_entity_id = ? WHERE owner_entity_id = ?', [toId, fromId]);
  },
  // Code review H1 #1 / re-check P1: a visit action the server checks attendance for never overtakes the check-in of its
  // own day still on this phone (also a visit added on the spot, whose own CREATE it waits on) — never one of another
  // day, never when the server already has a day covering it; refused ATTENDANCE_REQUIRED / DAY_CHECKED_OUT, it holds
  // the later ops of its visit until a day covers it (requeueAfterDayCheckIn).
  alsoWaitsFor: (op, all) => visitWaitsFor(op, all),
  holdsFollowers: (op) => attendanceRefused(op),
  // Simulator round 3 T3: after "Keep server copy" a break action that no longer fits the server's day closes quietly.
  obsoleteAfterServerWin: (server, followers) => obsoleteBreakFollowers(server, followers),
  onObsolete: (ops) => set((s) => ({ closedObsolete: s.closedObsolete + ops.length })),
  uuid,
  transport: {
    async push(ops, meta) {
      try {
        // P11-C51: what stays on the phone besides this push (numbers only; to a server that takes them)
        const unsent = serverTakesUnsent() ? await unsentOnPhone(new Set(ops.map((o) => o.operationId))) : null;
        // Approval decisions never reach the outbox (online-only, PHASE6_CONTRACT §11.6 / F.7).
        if (unsent) pushLeftSome = true;
        const { results } = await named(syncRunPerson, (whose) =>
          api.syncPush(ops, unsent || whose.forUserId ? { deviceTime: meta?.deviceTime ?? new Date().toISOString(), ...meta, ...(unsent ? { unsent } : {}), ...whose } : meta));
        if (ops.some((o) => o.entity === 'attendance' && o.op === 'CREATE' && results.some((x) => x.operationId === o.operationId && isAcceptedStatus(x.status)))) checkInSent = true;
        if (unsent) pushLeftSome = ops.some((o) => !results.some((x) => x.operationId === o.operationId && isAcceptedStatus(x.status)));
        return results;
      } catch (e) {
        throw asTransportError(e);
      }
    },
    async pull(ds, cursor) {
      try {
        return await api.syncPull(ds, cursor);
      } catch (e) {
        throw asTransportError(e);
      }
    },
  },
  onBlocked: blockFromServer,
  modules: () => get().bootstrap?.modules,
  subscriptionActive: () => isSubscriptionActive(get().bootstrap),
  onModuleDisabled: (key) => void markModuleDisabled(key, syncRunEpoch ?? sessionEpoch),
  onSubscriptionInactive: () => void markSubscriptionInactive(syncRunEpoch ?? sessionEpoch),
  // Review M4: a dataset the role may not read any more is forgotten (rows with unsynced work stay).
  datasetAllowed: (ds) => canPullDataset(get().bootstrap, ds),
  isSessionForbidden: (details) => isMobileAccessForbidden('FORBIDDEN', details),
  // PHASE5: scope_version changed (position moved in the tree, role/scope changed): fetch the new bootstrap
  // (hierarchy summary, scopes) once per change; offline / errors keep the stored copy.
  onResetRequired: () => void refreshBootstrapOnce(),
  // Review M2: duplicate resolution / re-keys run as one SQLite transaction (under the engine's sync lock).
  transaction: async <T>(fn: () => Promise<T>): Promise<T> => {
    const db = await syncDb();
    let out: T | undefined;
    await db.withTransactionAsync(async () => {
      out = await fn();
    });
    return out as T;
  },
});

/**
 * PHASE9 §1: evidence files follow their record (uploaded only once the record's ops reached the server). The PUT goes
 * straight to the storage URL of the ticket (no auth header); mock tickets (`mock://`) need no bytes.
 */
/** Dataset that brings a record back after its refused op was removed (server wins). Corrections: local group only. */
const DISCARD_REFETCH: Partial<Record<string, PullDataset>> = {
  customer: 'customers', visit: 'visits', attendance: 'attendance', task: 'tasks', expense_claim: 'expenses', leave_request: 'leave',
};

/** PHASE10 §11.9.3: task comments waiting on the phone (their route takes them one by one, not through sync push). */
const commentQueue = new CommentQueue({
  list: () => repos.fieldRecords.list(COMMENT_QUEUE),
  // P11-C51: a comment written or removed changes the numbers of unsent work
  put: (row) => repos.fieldRecords.put(row).finally(queueChanged),
  remove: (id) => repos.fieldRecords.remove(COMMENT_QUEUE, id).finally(queueChanged),
  // review of e7b22d3 (4): the comment's id is its client id (P11-K38), sent once the server takes it
  send: (taskId, body, key) => named(personHere(), (whose) => api.taskComment(taskId, body, key, SEND_COMMENT_CLIENT_ID ? key : undefined, whose.forUserId)),
  // round 6 (6): the thread as the server has it now (not the cached copy); one that does not read as one: asked
  readThread: async (taskId) => parseOr(teamTaskDetailSchema, await api.taskThread(taskId))?.history ?? [],
  myUserId: () => get().me?.user.id ?? null,
  uuid,
  now: () => Date.now(),
});
async function sendComments() {
  const epoch = sessionEpoch;
  const live = () => epoch === sessionEpoch && get().session === 'signedIn' && get().online;
  await commentQueue.flush(live);
}

async function pendingWorkOnPhone(): Promise<PendingWork> {
  // Third review of 12f7f38 (must 2): a part that cannot be read is "unknown", never "none".
  let unknown = false;
  const orUnknown = (p: Promise<number>) => p.catch(() => ((unknown = true), 0));
  const [ops, files, samples, drafts, comments, acceptances, no] = await Promise.all([
    // Review of 6a1e12d (4): handed-over work is on the server (kept for the office); a sign-out deletes nothing of it.
    // Its files are counted with the files.
    orUnknown(
      Promise.all([engine.counts(), engine.listOperations()]).then(([c, all]) => unsyncedTotal(c) - all.filter((o) => handedOver(o) && !handedOverSeen(o)).length),
    ),
    orUnknown(
      new SqliteFileRefStore(getDb).listAll().then((all) => {
        const c = fileCounts(all);
        return c.pending + c.failed + c.missing;
      }),
    ),
    orUnknown(gpsStore().count()),
    orUnknown(repos.fieldRecords.list(DRAFT_ENTITY).then((r) => r.length)),
    orUnknown(commentQueue.unsent().then((c) => c.length)),
    orUnknown(countQueued()),
    orUnknown(routeNoWaiting().then(Number)),
  ]);
  // A comment still on the phone is a change that a logout would lose, like a queued one.
  return { ops: ops + comments, files, samples, drafts, acceptances, ...(no ? { routeNo: true as const } : {}), ...(unknown ? { unknown: true as const } : {}) };
}

/**
 * Phase 11 (CPU use with the screen off): work the server does not have yet and that a try could send. Positions: only
 * when tracking is off — while it runs every delivered position looks after them (listenToBackground).
 */
async function waitingToSend(): Promise<boolean> {
  const s = get();
  if (s.session !== 'signedIn') return false;
  if (s.disclosureQueued || s.consentQueued || (await engine.counts()).pending) return true;
  if (fileCounts(await new SqliteFileRefStore(getDb).listAll()).pending || (await commentQueue.unsent()).length || (await routeNoWaiting())) return true;
  if (s.tracker.running) return false;
  const points = await gpsBuffer().counts();
  return points.waiting > points.held;
}
const backgroundSend = new BackgroundSend({
  ready: () => get().online && get().session === 'signedIn' && get().gate?.kind !== 'FORCE_UPDATE',
  waiting: waitingToSend,
  // maintenance may be over: asked first, nothing is sent into it
  send: async () => {
    if (gateBlocks(get().gate) && gateBlocks(await actions.checkGate())) return null;
    return actions.syncNow();
  },
});
/** A push-only run on its way: a complete sync asked for meanwhile comes after it (it would join it and read nothing). */
let sendingOnly: Promise<unknown> | null = null;

/** Sessions ended here that the server has not confirmed (security/endedSessions): told now and at every chance. */
const endedSessions = new EndedSessions({
  load: () => secure.get(KEYS.endedSessions),
  save: (v) => (v === null ? secure.remove(KEYS.endedSessions) : secure.set(KEYS.endedSessions, v)),
  tell: (refreshToken) => rawApi.logout(refreshToken),
  online: () => get().online,
});
/** Before the tokens go: the server must hear that this session is over. Never waits for the server, never throws. */
async function tellServerSessionEnded(refreshToken: string | null): Promise<void> {
  if (!refreshToken) return;
  try {
    await endedSessions.add(refreshToken);
    void endedSessions.flush();
  } catch {
    // the key store refused it: at least the one try there always was
    if (get().online) void rawApi.logout(refreshToken).catch(() => undefined);
  }
}

/**
 * P11-C51: the numbers of what is still on this phone for the office (no contents), or null when a part cannot be read
 * (then nothing is sent: the server keeps the last numbers). `exclude`: the operations of the push that carries them.
 */
async function unsentOnPhone(exclude: ReadonlySet<string> = new Set()): Promise<UnsentWork | null> {
  try {
    const [ops, files, comments, acceptances] = await Promise.all([
      engine.listOperations(),
      new SqliteFileRefStore(getDb).listAll(),
      commentQueue.unsent(),
      countQueued(),
    ]);
    const waitingFiles = files.filter((f) => evidenceStateOf(f) !== 'uploaded');
    const oldestComment = comments.reduce<number | null>((m, c) => {
      const t = Date.parse(c.createdAt);
      return Number.isFinite(t) && (m === null || t < m) ? t : m;
    }, null);
    // handed over to the office: on the server already (as in the sign-out question)
    const outbox = ops.filter((o) => !(handedOver(o) && !handedOverSeen(o)));
    return unsentOf(outbox, waitingFiles, [{ count: comments.length, oldest: oldestComment }, { count: acceptances, oldest: null }], exclude);
  } catch {
    return null;
  }
}
/**
 * A push reports what stays besides its own changes. One the server did not take (refused, no result, no answer at all)
 * is still here, so the office has too small a number until the next heartbeat: runSync sends one after such a push.
 */
let pushLeftSome = false;
/** P11-M127: the server took a check-in in this run: what it said about tracking before that was about no shift. */
let checkInSent = false;
/** Every heartbeat carries the numbers; while nothing was written the last count is used again. */
const unsentCache = createUnsentCache(() => unsentOnPhone());
/** How long a sign-out waits for its last report (it never blocks the sign-out for longer). */
export const UNSENT_SIGN_OUT_WAIT_MS = 3_000;
/**
 * P11-C51: before a sign-out, one heartbeat with the numbers that stay on the phone — the session still valid; after
 * it the phone cannot report any more. A wipe leaves nothing (0). Offline or failed: the server keeps the last report.
 */
async function reportUnsentBeforeSignOut(wipe: boolean, waitMs: number): Promise<void> {
  if (get().session !== 'signedIn' || !serverTakesUnsent() || waitMs <= 0) return;
  // counting is inside the limit too: a storage that does not answer never holds the sign-out up
  let late = false;
  const report = async () => {
    const unsent = wipe ? NOTHING_UNSENT : await unsentOnPhone();
    if (unsent && !late) await api.heartbeat({ appVersion: env.appVersion, appBuild: env.buildNumber, osVersion: String(Platform.Version), unsent });
  };
  await settledWithin(report(), waitMs);
  late = true;
}
function serverTakesUnsent(): boolean {
  return serverCan(get().bootstrap, 'UNSENT_COUNTS');
}

/**
 * Simulator run M3: a wipe removes the evidence files on the phone too — every own file a local reference points to,
 * plus the evidence folders. Never throws (logout / revoke must finish).
 */
async function wipeLocalEvidence(): Promise<void> {
  resetDefinitionPrefetch(); // H9: the next session fetches its definitions again
  let uris: string[] = [];
  try {
    uris = (await new SqliteFileRefStore(syncDb).listAll()).map((f) => resolveUri(f.localUri));
  } catch {
    // Database already gone / locked: the folders are still removed.
  }
  await noteWipe(wipeEvidenceFiles(nativeFs, uris));
}
/** Review of 7eb7d14 (2): a wipe that left files or folders behind is remembered, so it is tried again. */
async function noteWipe(failed: number): Promise<void> {
  await (failed > 0 ? kv.setItem(KEYS.wipeUnfinished, String(failed)) : kv.removeItem(KEYS.wipeUnfinished)).catch(() => undefined);
}
/**
 * …again while nobody is signed in (app start without a session, or a sign-in before its data comes).
 * Second review of 7eb7d14..db2af86 (must-fix): by now somebody may have taken photos again — the next person, or the
 * previous one whose work waits behind the "unsent work" question. So the evidence folder is never removed as a whole
 * here: the temporary folders are emptied, then the evidence folder is swept like at an app start (what a draft or an
 * unsent change names stays; nothing goes when the database cannot be read). The whole-folder wipes stay only where
 * the data goes in the same step (logout with "Log out anyway", the confirmed user switch, a revocation with wipe).
 */
async function finishUnfinishedWipe(): Promise<void> {
  if (!(await kv.getItem(KEYS.wipeUnfinished).catch(() => null))) return;
  const failed = wipeEvidenceFiles(nativeFs, [], { evidence: false });
  // Third review of 12f7f38 (8): the note stays until the evidence folder is clean too — a file nothing names that
  // could not be deleted, a folder or references that could not be read keep it for the next try.
  const sweep = { left: 0 };
  await sweepOrphanEvidence(sweep).catch(() => void (sweep.left += 1));
  await noteWipe(failed + sweep.left);
}

export const fileTransport: FileTransport = {
  presign: ({ forUserId, ...body }, key) => named(forUserId, (whose) => api.presignUpload({ ...body, ...whose }, key)),
  complete: (id, sha256) => api.completeFile(id, sha256),
  get: (id) => api.getFile(id),
  async put(ticket, file) {
    if (ticket.url.startsWith('mock://')) return;
    let blob: Blob;
    try {
      blob = await (await fetch(resolveUri(file.localUri))).blob();
    } catch {
      throw new FileReadError();
    }
    // H2: a relative link (local storage driver) is resolved against the API host; the answer must prove the bytes
    // were stored (never a dev-server page / manifest), else the queue retries.
    let res: Response;
    try {
      res = await fetch(resolveUploadUrl(ticket.url, env.apiBaseUrl), { method: 'PUT', headers: ticket.headers, body: blob });
    } catch {
      throw new ApiError('NETWORK_ERROR', 'Upload failed (network)', true);
    }
    await verifyPutResponse(res);
  },
};
/**
 * P11-C49: the unsent changes of a record that its files wait for. Work answered HANDED_OVER is on the server (kept
 * for the office, the visit stays the parent): its files may go now, so it does not count.
 */
async function opsHoldingFiles(ownerId: string): Promise<OutboxOperation[]> {
  return (await engine.unsyncedOpsFor(ownerId)).filter((o) => !handedOver(o));
}
/**
 * P11-C49: handed-over work the person has seen goes from the phone once none of its record's files still waits to
 * be sent (the server has confirmed them, or they stopped for their own reason, shown under Files). Logged.
 * Review of 6a1e12d (must 1): the pull skipped the record's changes while this work waited, so once nothing of it is
 * left on the phone the local copy is forgotten and the server's copy fetched again (as removeUnsendable does): a visit
 * that left the person goes, one that came back shows as the server has it (planned again), never "completed" for good.
 */
async function settleHandedOver(): Promise<number> {
  const seen = (await engine.listOperations()).filter(handedOverSeen);
  if (!seen.length) return 0;
  const files = await new SqliteFileRefStore(syncDb).listAll();
  const settled: OutboxOperation[] = [];
  for (const op of seen) {
    if (files.some((f) => ownerOf(f) === op.entityId && (f.status === 'PENDING_UPLOAD' || f.status === 'UPLOADING'))) continue;
    const gone = await engine.discard(op.operationId, handedOverSeen, (o) =>
      syncRepos.opLog.add('HANDED_OVER_SEEN', o, { userId: get().bootstrap?.user.id ?? null, details: o.lastErrorDetails ?? null }),
    );
    if (gone) settled.push(gone);
  }
  const refetch = new Set<PullDataset>();
  for (const r of new Map(settled.map((o) => [`${o.entity}:${o.entityId}`, o])).values()) {
    if ((await engine.unsyncedOpsFor(r.entityId)).length) continue;
    // P11-M71: who has the visit now, kept beside a draft typed for it (the Sync centre names them)
    const to = (r.lastErrorDetails as { toUserName?: unknown } | null | undefined)?.toUserName;
    await syncRepos.applier.forgetRecord?.(r.entity, r.entityId, typeof to === 'string' && to.trim() ? to.trim() : null);
    const ds = DISCARD_REFETCH[r.entity];
    if (ds) refetch.add(ds);
  }
  for (const ds of refetch) await engine.refetchDataset(ds);
  return settled.length;
}
export const fileQueue = new FileUploadQueue({
  store: new SqliteFileRefStore(syncDb),
  transport: fileTransport,
  uuid,
  person: personHere,
  // Review H6 / L8: the owner record (op entity) of the file, looked up by index.
  async parentSynced(ownerId) {
    return (await opsHoldingFiles(ownerId)).length === 0;
  },
  // Review M8: once the server has the bytes the local copy goes — never while a draft or an unsynced op refers to it.
  async onUploaded(f) {
    const uri = resolveUri(f.localUri);
    const owner = ownerOf(f);
    const ownerUnsynced = owner ? (await opsHoldingFiles(owner)).length > 0 : false;
    if (!localCopyReleasable(f, ownerUnsynced, (await draftFileUris()).has(uri))) return;
    wipeEvidenceFiles(nativeFs, [uri], { folders: false });
  },
});
/**
 * Android test 1fd44bb: a refused file says that it is tried again after an app update. Once per build number, before the
 * first upload of a session. The build is noted afterwards: an app ended in between tries again.
 */
async function retryFilesAfterUpdate(): Promise<void> {
  try {
    const build = String(env.buildNumber);
    if ((await kv.getItem(KEYS.filesTriedBuild)) === build) return;
    await fileQueue.retryAfterUpdate();
    await kv.setItem(KEYS.filesTriedBuild, build);
  } catch {
    // the next start tries it again
  }
}

/**
 * Review M8: evidence files nothing refers to any more (cancelled captures, removed photos, discarded drafts, copies
 * whose delete failed) are removed at start, before any screen can be capturing. Files still waiting to upload or
 * referenced by a draft are kept.
 */
/** File names in the evidence folder of the documents directory (none when it cannot be read). */
function evidenceNamesOnPhone(): Set<string> {
  try {
    return new Set((nativeFs.listDirectory?.('document', EVIDENCE_DIR) ?? []).map((u) => u.slice(u.lastIndexOf('/') + 1)));
  } catch {
    return new Set();
  }
}

export async function sweepOrphanEvidence(report?: { left: number }): Promise<number> {
  const keep: string[] = [];
  try {
    const drafts = await draftFileUris();
    keep.push(...drafts);
    for (const f of await new SqliteFileRefStore(syncDb).listAll()) {
      const owner = ownerOf(f);
      const ownerUnsynced = owner ? (await opsHoldingFiles(owner)).length > 0 : false;
      const uri = resolveUri(f.localUri);
      if (!localCopyReleasable(f, ownerUnsynced, drafts.has(uri))) keep.push(uri);
    }
  } catch {
    if (report) report.left += 1;
    return 0; // without the references nothing is deleted
  }
  return sweepEvidence(nativeFs, keep, report);
}

/** Local file URIs (resolved) referenced by any saved draft. Throws when the drafts cannot be read. */
async function draftFileUris(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const d of await repos.fieldRecords.list(DRAFT_ENTITY)) {
    const files = (d.record as { files?: { localUri?: unknown }[] }).files;
    if (Array.isArray(files)) for (const f of files) if (typeof f?.localUri === 'string') out.add(resolveUri(f.localUri));
  }
  return out;
}

/** Scope resets (review L13): one refresh at a time, never beside a push / pull in flight. */
const refreshBootstrapOnce = createScopeRefresh({ exclusive: (fn) => engine.exclusive(fn), refresh: refreshBootstrapNow });

function asTransportError(e: unknown) {
  if (e instanceof ApiError) return new TransportError(e.code, e.message, e.retryable, (e.details as Record<string, unknown> | undefined) ?? undefined);
  return new TransportError('NETWORK_ERROR', String(e));
}

const storeTokens = (access: string, refresh: string) => inStoreTurn(() => writeTokens(access, refresh));
async function writeTokens(access: string, refresh: string) {
  accessToken = access;
  await secure.set(KEYS.accessToken, access);
  await secure.set(KEYS.refreshToken, refresh);
}

/** Encrypted DB (session vault, wiped with the session): notes of legacy decisions that were not sent. */
const LEGACY_APPROVAL_NOTES_KEY = 'approvals.legacyDecisionNotes';

/**
 * Builds before 2026-12-16 queued approval decisions in the offline outbox. Approvals are online-only now (F.7): such
 * decisions are NOT sent automatically — a decision taken offline on a possibly outdated request would be applied
 * without the approver seeing the current state. They are kept as a visible note on the approvals screens ("decide
 * again") and only THEN taken out of the outbox (review M1, see migrateLegacyDecisions); the requests themselves stay
 * in the inbox while pending. DECISIONS_LOG 2026-12-16. Never throws (start-up must finish).
 */
export async function migrateLegacyApprovals() {
  try {
    const { dropped } = await migrateLegacyDecisions({
      exclusive: (fn) => engine.exclusive(fn),
      listOperations: () => engine.listOperations(),
      dropOperations: (match) => engine.dropOperations(match),
      readNotes: () => sessionVault.getJSONStrict<LegacyDecisionNote[]>(LEGACY_APPROVAL_NOTES_KEY),
      writeNotes: (notes) => sessionVault.setJSON(LEGACY_APPROVAL_NOTES_KEY, notes),
    });
    if (dropped) await refreshCounts();
  } catch {
    // DB not ready / vault write failed: nothing was dropped; tried again at the next start / sign-in. The engine never
    // sends them (no approval sync entity).
  }
}

/**
 * Review M2: decisions sent without an answer, by request id + version, in the session vault (survive a restart,
 * removed at sign-out via SESSION_KEYS). `pendingMemory` mirrors it for this run and is read only when the vault cannot
 * be read; it is cleared with the session too.
 */
let pendingMemory: PendingDecisions = {};
async function readPendingDecisions(): Promise<PendingDecisions> {
  try {
    return (await sessionVault.getJSONStrict<PendingDecisions>(KEYS.pendingDecisions)) ?? {};
  } catch {
    return { ...pendingMemory }; // vault unreadable: this run's mirror
  }
}
async function writePendingDecision(key: string, value: PendingDecision | null) {
  const all = await readPendingDecisions();
  if (value) all[key] = value;
  else delete all[key];
  if (value) pendingMemory[key] = value;
  else delete pendingMemory[key];
  try {
    await sessionVault.setJSON(KEYS.pendingDecisions, all);
  } catch {
    // vault unavailable: the in-memory copy still covers retries in this run
  }
}

/** Badge counts are cosmetic: never let a failed read (e.g. DB being wiped) become an unhandled rejection. */
async function refreshCounts() {
  try {
    const counts = await engine.counts();
    // Simulator round 5 L2: a customer that left the list with several edits is ONE issue on the Sync screen; the
    // badges count it once too.
    if (counts.failed > 1) {
      const also = collapseLeftScope((await engine.listOperations()).filter((o) => o.status === 'FAILED')).also;
      counts.failed -= [...also.values()].reduce((n, l) => n + l.length, 0);
    }
    set({ counts });
    set({ fileCounts: fileCounts(await new SqliteFileRefStore(syncDb).listAll()) });
  } catch {
    // keep the previous counts; the next local write or sync refreshes them
  }
}

/** Forms-table key of the customer custom-field schema (stored with the published forms, refreshed with them). */
export const CUSTOMER_FIELDS_FORM_KEY = 'custom-fields:customer';

/** Published form by key, or a custom-field schema (`custom-fields:<target>`) in the same stored shape. */
/**
 * §11.10 H2: a purpose form (visit / task / claim, as the bootstrap lists it) comes from the work-forms route, which a
 * field employee without form.submission.create may read; every other form from /forms/:key/published.
 */
const WORK_PURPOSES = new Set(['visit', 'task', 'claim']);
function fetchPublished(key: string): Promise<PublishedForm> {
  const listed = get().bootstrap?.forms?.find((f) => f.key === key);
  return listed && WORK_PURPOSES.has(listed.purpose) ? api.workForm(key) : api.publishedForm(key);
}

async function fetchFormOrCustomFields(key: string): Promise<PublishedForm> {
  if (key.startsWith('custom-fields:')) {
    const target = key.slice('custom-fields:'.length) as CustomFieldTarget;
    const v = await api.customFields(target);
    return { key, version: v.version, schema: v.schema, purpose: 'custom_fields' };
  }
  return fetchPublished(key);
}

/** Effective policy (PHASE4 §6) `customer` section: does a new customer wait for a manager's verification? */
export function customerVerificationRequired(boot: Pick<Bootstrap, 'policy'> | null | undefined = get().bootstrap): boolean {
  const c = boot?.policy?.customer as Record<string, unknown> | undefined;
  return c?.verificationRequired === true || c?.onboardingNeedsVerification === true;
}

async function afterLocalWrite() {
  set((s) => ({ dataVersion: s.dataVersion + 1 }));
  await refreshCounts();
  if (get().online) void actions.syncNow();
}

let pushSource: PushAdapter | null = null;
let pushOff: (() => void) | null = null;

export type ThemePreference = 'system' | 'light' | 'dark';
const THEME_PREFS: readonly ThemePreference[] = ['system', 'light', 'dark'];
function applyTheme(pref: ThemePreference) {
  try {
    // RN: 'unspecified' (newer) / null (older) = follow the OS.
    Appearance.setColorScheme((pref === 'system' ? 'unspecified' : pref) as never);
  } catch {
    // platform without an override (web): the OS setting applies
  }
}

/** The person the phone is signed in as, for push checks (§5). */
function pushSession(): OpenSession {
  const s = get();
  const boot = s.bootstrap;
  const signedIn = s.session === 'signedIn' && !!boot;
  return {
    signedIn,
    uid: signedIn && boot ? pushUid(boot.tenant.id, boot.user.id) : null,
    blocked: s.locked || gateBlocks(s.gate) || !!s.authNotice || s.needsProfileConfirm,
    online: s.online,
  };
}

function pushDeps(): OpenDeps {
  return {
    session: pushSession,
    fetchNotification: (id) => api.notification(id),
    savePending: async (p) => (p ? kv.setJSON(KEYS.pushPendingOpen, p) : kv.removeItem(KEYS.pushPendingOpen)),
    loadPending: async () => (await kv.getJSON<PushPayload>(KEYS.pushPendingOpen).catch(() => null)) ?? null,
    async markReadLater(id) {
      const list = (await kv.getJSON<string[]>(KEYS.notificationsReadLater).catch(() => null)) ?? [];
      if (!list.includes(id)) await kv.setJSON(KEYS.notificationsReadLater, [...list, id].slice(-500));
    },
    navigate: (link) => set({ pushNav: link }),
    // Signed out: the root layout already shows organization / sign-in; the link waits (savePending).
    openSignIn: () => undefined,
    hint: (code) => actions.applyHint(code),
  };
}

/** Notifications opened offline from a push: marked read once online (one call, ≤ 500 ids). */
async function flushReadLater(): Promise<void> {
  const ids = (await kv.getJSON<string[]>(KEYS.notificationsReadLater).catch(() => null)) ?? [];
  if (!ids.length) return;
  await api.markNotificationsRead({ ids: ids.slice(0, 500) });
  await kv.removeItem(KEYS.notificationsReadLater);
}

let started = false;
const disposers: (() => void)[] = [];

export const actions = {
  /** Called once from the root layout. */
  async start() {
    if (started) return;
    started = true;
    // P10-S8: the app runs and handles what stopped background uploads (revoke, update, session) itself.
    void clearHeadlessBlock();
    if (LIVE_API_BLOCKED_ON_WEB) {
      // Nothing is restored or stored: the root layout shows "use the phone app" instead.
      set({ session: 'signedOut', gateChecked: true });
      return;
    }
    await ensureDeviceId();
    const devOffline = (await kv.getItem(KEYS.devOffline)) === '1';
    const theme = (await kv.getItem(KEYS.themePreference).catch(() => null)) as ThemePreference | null;
    if (theme && THEME_PREFS.includes(theme) && theme !== 'system') {
      applyTheme(theme);
      set({ themePreference: theme });
    }
    // PHASE10 §2.1: Developer tools "Simulated device" (mock mode only) survives a restart.
    if (env.apiMode === 'mock' && (await kv.getItem(KEYS.devSimulatedDevice)) === '1') setSimulatedDevice(true);
    const net = await NetInfo.fetch();
    set({ devOffline, online: isOnline(net.isConnected, net.isInternetReachable, devOffline) });

    noteAppState(null);
    const unNet = NetInfo.addEventListener((s) => {
      const was = get().online;
      const now = isOnline(s.isConnected, s.isInternetReachable, get().devOffline);
      set({ online: now });
      if (!was && now) void actions.onReconnect();
    });
    const appStateSub = AppState.addEventListener('change', (st) => actions.onAppState(st));
    // Android only: the iPhone does not tell
    const focusSubs = [AppState.addEventListener('blur', () => noteFocus(false)), AppState.addEventListener('focus', () => noteFocus(true))];
    disposers.push(() => focusSubs.forEach((sub) => sub?.remove?.()));
    disposers.push(followLockInRecents(useApp));
    // review of 5f6e767 (4): removed with the start's other listeners (a retry / fast refresh starts again)
    const unCounts = engine.subscribe(() => void refreshCounts());
    disposers.push(unCounts);
    // Every minute in the foreground: sync, and a heartbeat (throttled to 30 s) so a change made by the Org Admin
    // while the app stays open — person moved in the hierarchy, role / permission / scope changed (authzVersion),
    // tenant settings — reaches the phone within about a minute. A pull only says resetRequired when the user's data
    // scope binding changed, which an OWN-scope person moved to another node never sees (PHASE5 mobile test).
    const timer = setInterval(() => void actions.foregroundTick(), 60_000);
    disposers.push(watchNotificationPermission());
    disposers.push(() => clearInterval(timer), () => appStateSub?.remove?.(), () => (typeof unNet === 'function' ? unNet() : undefined));

    // Phase 11: the year range the server last named (forms/yearRange); the default until it names one
    restoreYearRange(await kv.getJSON<LearnedYearRange>(KEYS.yearRange).catch(() => null));
    // Session restore (works offline: data and bootstrap are local).
    // Bootstrap and profile are in the encrypted database (review L4): only opened when there is a session.
    // Round 6 (4): a session that cannot be read now is not "no session": the tokens stay, the person is told.
    const stored = await readStoredSessionWithRetry();
    const storageUnavailable = stored === null;
    const storageHint = await noteStorageStart(storageUnavailable);
    const storedToken = stored?.token ?? null;
    if (stored && !storedToken) {
      await finishUnfinishedWipe().catch(() => undefined);
      // Review of b55c2cf (A): no session → the database is not opened; whether its key is gone is still checked.
      if (typeof checkDatabaseKeyWithoutOpening === 'function') await checkDatabaseKeyWithoutOpening().catch(() => undefined);
      await finishForgettingReads();
    }
    const [at, org, boot, last, me, methods, pwPolicy, needsConfirm, queuedConfirm, bioOn, notice, cap, discBranding, country, queuedDisclosure] = await Promise.all([
      Promise.resolve(storedToken),
      kv.getItem(KEYS.orgCode),
      Promise.resolve(stored?.boot ?? null),
      kv.getItem(KEYS.lastSyncAt),
      Promise.resolve(stored?.me ?? null),
      kv.getJSON<LoginMethod[]>(KEYS.loginMethods),
      kv.getJSON<Partial<PasswordPolicy>>(KEYS.passwordPolicy),
      kv.getItem(KEYS.needsProfileConfirm),
      Promise.resolve(null),
      kv.getItem(KEYS.biometricEnabled),
      kv.getJSON<AuthNotice>(KEYS.authNotice),
      getBiometricCapability(),
      kv.getJSON<Branding>(KEYS.discoverBranding),
      kv.getItem(KEYS.country),
      Promise.resolve(null),
    ]);
    setPhoneCountry(country);
    // Simulator low: an older build's HTTP cache (signed URLs with tokens) goes once, signed in or not.
    if (!(await kv.getItem(KEYS.legacyUrlCacheCleared).catch(() => null))) {
      if (!clearLegacyUrlCache(nativeFs, env.appId ?? null)) await kv.setItem(KEYS.legacyUrlCacheCleared, '1').catch(() => undefined);
    }
    const signedIn = !!(at && boot);
    accessToken = signedIn ? at : null;
    // Round 6 (5): queued answers are in the encrypted storage, each with its person. An older build's plain copies
    // move over for the person whose session (or kept work) is on the phone.
    let queuedOwnConfirm: unknown = queuedConfirm;
    let queuedOwnDisclosure: unknown = queuedDisclosure;
    if (!storageUnavailable) {
      // review of e7b22d3 (5): the last person as the fallback when the profile copy is missing
      const last = await kv.getItem(KEYS.lastUserId).catch(() => null);
      const owner = signedIn ? (me?.user.id ?? last) : last;
      await moveLegacyQueued(owner).catch(() => undefined);
      if (signedIn) {
        [queuedOwnConfirm, queuedOwnDisclosure] = await Promise.all([
          readQueued(KEYS.pendingProfileConfirm, me?.user.id).catch(() => null),
          readQueued(KEYS.pendingLocationDisclosure, me?.user.id).catch(() => null),
        ]);
      }
    }
    const gone = signedIn && bioOn === '1' && noneForSure(cap);
    if (gone) await kv.setItem(KEYS.biometricEnabled, LOCK_GONE).catch(() => undefined);
    const biometric = { available: cap.available, kind: cap.kind, enabled: bioOn === '1' && !gone };
    set({
      orgCode: org,
      // Review L14: cached copies are validated too (an older build's or a damaged summary never crashes Profile).
      bootstrap: withValidHierarchy(boot),
      me: withValidHierarchy(me),
      loginMethods: methods?.length ? methods : ['OTP'],
      passwordPolicy: pwPolicy,
      discoverBranding: discBranding,
      country,
      lastSyncAt: last ? Number(last) : null,
      // Round 6 (4): storage not readable → neither signed in nor out (the splash says so and offers to try again)
      session: signedIn ? 'signedIn' : storageUnavailable ? 'unknown' : 'signedOut',
      storageUnavailable,
      storageHint,
      storageAtSignIn: false,
      needsProfileConfirm: signedIn && needsConfirm === '1',
      profileConfirmQueued: signedIn && !!queuedOwnConfirm,
      disclosureQueued: signedIn && !!queuedOwnDisclosure,
      biometric,
      lockGone: signedIn && (gone || bioOn === LOCK_GONE),
      locked: shouldLockOnColdStart({ signedIn, biometricEnabled: biometric.enabled }),
      // A half-finished sign-in cannot be resumed after a restart (its tokens were dropped above).
      authNotice: signedIn || notice?.code === 'SIGN_IN_INCOMPLETE' ? null : notice,
      dayLeftOpen: signedIn ? null : await kv.getItem(KEYS.dayLeftOpen).catch(() => null),
    });
    if (signedIn) {
      await getDb();
      await restoreOtherPerson().catch(() => undefined);
      await engine.recoverAfterRestart(); // app was killed mid-sync → re-queue (server is idempotent)
      await new SqliteFileRefStore(syncDb).resetInFlight().catch(() => 0);
      await retryFilesAfterUpdate();
      await migrateLegacyApprovals();
      await loadTerminology();
      await restoreFieldworkState();
      // Simulator round 5 H3: also offline, before any visit is opened.
      await repos.visits.restorePurposesFromCreates().catch(() => 0);
      await migrateStoredFileUris(await getDb(), DRAFT_ENTITY).catch(() => undefined);
      // Sim run 2 M5: files an older build lost through an old container path, but present now, upload again.
      await releaseFoundFiles(await getDb(), evidenceNamesOnPhone(), Date.now()).catch(() => 0);
      // review of 5f6e767 (5): not in a retry of the start — the app is running, screens may hold files being written
      if (!startIsRetry) await sweepOrphanEvidence().catch(() => 0);
      await refreshCounts();
      void actions.heartbeat(true);
      void actions.flushProfileConfirm();
      void actions.flushLocationDisclosure();
      // Review H5: subscribe to the OS task (and re-decide the tracker) at every cold start, offline too — not only
      // when a later sync or check-in happens to call it.
      void actions.syncTracking().catch(() => undefined);
      // Simulator M14: waiting work goes right after a cold start, not at the first 60 s tick.
      void actions.syncNow().catch(() => null);
    } else if (!storageUnavailable) {
      // Simulator H2: signed out (logout / revoke / session end, maybe before the OS task was stopped): the OS location
      // updates are stopped again at every start, so nothing keeps recording on a phone nobody is signed in to.
      await saveTrackingWindow({ active: false, until: null });
      void stopUpdates();
    }
    if (!signedIn && at && !storageUnavailable) {
      // Tokens without a finished sign-in (app killed mid sign-in): start clean — the server has a session for them.
      await tellServerSessionEnded(await secure.get(KEYS.refreshToken).catch(() => null));
      accessToken = null;
      await secure.remove(KEYS.accessToken);
      await secure.remove(KEYS.refreshToken);
    }
    void endedSessions.flush();
    if (!inFront()) backgroundSend.enter(); // the system started the app behind the screen (a position on iPhone)
    // PHASE10 §5: push opens / receipts (also signed out: a tap then waits for the same person's sign-in).
    void actions.startPush().catch(() => undefined);
  },

  /** Round 6 (4): "Try again" when the stored session could not be read at the start: the start runs again. */
  async retryStart() {
    // Review of e7b22d3 (2): the message stays until start() itself sets session and storageUnavailable at its end —
    // no moment with 'unknown' and no message, in which the splash would send the person to the sign-in screen.
    if (retryingStart) return retryingStart;
    startIsRetry = true;
    retryingStart = (async () => {
      actions.dispose();
      await actions.start();
    })().finally(() => {
      retryingStart = null;
      startIsRetry = false;
    });
    return retryingStart;
  },

  /** Stops timers and listeners started by start() (tests / fast refresh). */
  dispose() {
    while (disposers.length) disposers.pop()?.();
    backgroundSend.leave();
    noteAppState(null);
    endWindowTimer();
    if (refusedTimer) clearTimeout(refusedTimer);
    refusedTimer = null;
    started = false;
  },

  /**
   * The one-minute foreground timer: heartbeat (throttled to 30 s; picks up authz / tenant changes) and a sync.
   * Phase 11: nothing behind the screen (the tracking service keeps JavaScript alive there); onResume catches up.
   */
  async foregroundTick() {
    if (!inFront()) return;
    void endedSessions.flush();
    if (!get().online || get().session !== 'signedIn') return;
    await Promise.all([actions.heartbeat(), actions.syncNow(), actions.refreshUnreadCount()]);
  },

  /** App returned to foreground: biometric lock, version gate, heartbeat, pending work. */
  /** The app went to the background / became inactive / came to the front (AppState). */
  onAppState(st: string) {
    noteAppState(st);
    if (st === 'background' || st === 'inactive') {
      if (st === 'background') {
        backgroundedAt = Date.now();
        backgroundSend.enter();
      }
      // F5: the app leaves the foreground — with the app lock on, nothing of the content stays visible
      const s = get();
      if (!s.covered && lockApplies({ signedIn: s.session === 'signedIn', biometricEnabled: s.biometric.enabled })) set({ covered: true });
    } else if (st === 'active') {
      void actions.onResume();
    }
  },

  async onResume() {
    if (noticeDue) setTimeout(showTrackingNotice, NOTICE_AFTER_MS);
    backgroundSend.leave();
    void endedSessions.flush();
    if (get().session === 'signedOut') void stopUpdates(() => get().session === 'signedOut');
    // Review of e7b22d3 (3): the storage (or the key store) could not be read at the start — try the start again now
    // the app is in front (the phone was unlocked meanwhile). The message shows no content: uncovered.
    if (get().storageUnavailable) {
      set({ covered: false });
      return void (await actions.retryStart().catch(() => undefined));
    }
    // Review of b55c2cf (A): a start in the background left the check of the database key for now.
    if (typeof checkDatabaseKeyIfWaiting === 'function') void checkDatabaseKeyIfWaiting().catch(() => undefined);
    const s = get();
    const lockInputs = { signedIn: s.session === 'signedIn', biometricEnabled: s.biometric.enabled };
    if (shouldLockOnResume(lockInputs, backgroundedAt, Date.now())) {
      lockTurn++;
      if (!s.locked) set({ locked: true });
    }
    // F5: decided (synchronously, before any render) — a lock that is due keeps the content covered in the root layout
    // until the lock screen is on top
    if (get().covered) set({ covered: false });
    backgroundedAt = null;
    // Enrolment may have changed in OS settings while we were away.
    void actions.refreshBiometric();
    void actions.checkGate();
    if (get().session === 'signedIn') void actions.syncTracking().catch(() => undefined).then(refreshGpsCounts);
    if (get().online && get().session === 'signedIn') {
      void actions.heartbeat();
      void actions.flushProfileConfirm();
      void actions.refreshUnreadCount();
      void actions.syncNow(); // sends a disclosure accepted offline first
    }
  },

  async checkGate() {
    if (LIVE_API_BLOCKED_ON_WEB) return { kind: 'OK' } as GateDecision;
    const res = await checkVersion({
      fetchPolicy: () => api.appConfig(),
      readCache: () => kv.getJSON<CachedPolicy>(KEYS.versionPolicy),
      writeCache: (c) => kv.setJSON(KEYS.versionPolicy, c),
      buildNumber: env.buildNumber,
    });
    let decision = res.decision;
    if (decision.kind === 'RECOMMENDED_UPDATE') {
      const dismissed = Number((await kv.getItem(KEYS.dismissedRecommendedBuild)) ?? 0);
      if (dismissed >= decision.latestBuild) decision = { kind: 'OK' };
    }
    const was = get().gate;
    set({ gate: decision, gateChecked: true });
    // Simulator part 2: when an update is no longer required (or maintenance ends) what waited — changes, files,
    // comments, points — goes at once, not with the next round of the timer.
    if (gateBlocks(was) && !gateBlocks(decision) && get().session === 'signedIn' && get().online) setTimeout(() => void actions.syncNow().catch(() => undefined), 0);
    return decision;
  },

  async dismissRecommended(latestBuild: number) {
    await kv.setItem(KEYS.dismissedRecommendedBuild, String(latestBuild));
    set({ gate: { kind: 'OK' } });
  },

  async onReconnect() {
    void endedSessions.flush();
    if (!inFront()) {
      // Phase 11: behind the screen a network that comes and goes only sends what waits; the rest comes with onResume.
      await gpsBuffer().clearPause().catch(() => undefined);
      if (get().session !== 'signedIn') return;
      backgroundSend.enter();
      await actions.flushProfileConfirm();
      if (await waitingToSend().catch(() => true)) await actions.syncNow();
      else await actions.uploadGps().catch(() => undefined);
      return;
    }
    await actions.checkGate();
    // P10-S8: back online — the points wait no longer than the next sync (the pause after a failed upload ends).
    await gpsBuffer().clearPause().catch(() => undefined);
    if (get().session === 'signedIn') {
      void actions.heartbeat();
      await actions.flushProfileConfirm();
      await actions.syncNow();
    }
  },

  /**
   * Code review 3 G: the customer's newest position before a radius refusal — online, one sync (its customers pull
   * brings a position moved on the web) waited for at most `timeoutMs`; the sync goes on in the background after that.
   * Offline (or no answer in time): null, the phone's copy decides.
   */
  async freshCustomer(id: string, timeoutMs = 4000): Promise<Customer | null> {
    if (!get().online || get().session !== 'signedIn') return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), timeoutMs)));
    const done = await Promise.race([actions.syncNow(true).then(() => 'done' as const, () => 'done' as const), late]);
    clearTimeout(timer);
    return done === 'done' ? repos.customers.get(id) : null;
  },
  /**
   * Phase 11: behind the screen a sync nobody asked for (`force`) only sends — no pull, no definitions, and the
   * screens read nothing again unless something was sent. onResume runs the complete one.
   */
  async syncNow(force = false): Promise<SyncReport | null> {
    if (!force && !inFront()) {
      const run = actions.runSync(false, true);
      sendingOnly = run;
      return run.finally(() => {
        if (sendingOnly === run) sendingOnly = null;
        void backgroundSend.check();
      });
    }
    if (sendingOnly) await sendingOnly.catch(() => null);
    return actions.runSync(force, false);
  },
  async runSync(force: boolean, sendOnly: boolean): Promise<SyncReport | null> {
    if (!get().online || get().session !== 'signedIn') return null;
    if (gateBlocks(get().gate)) return null;
    if (force) await askPersonAgain();
    set({ syncing: true });
    // A disclosure accepted offline must reach the server before field ops are pushed (else 403 LOCATION_DISCLOSURE).
    if (get().disclosureQueued && !engine.isRunning()) await actions.flushLocationDisclosure();
    if (get().consentQueued && !engine.isRunning()) await actions.flushTrackingConsent();
    // "Sync now" in the sign-out question names this answer too. It never stops the sync.
    if (!engine.isRunning()) await flushNo(answersOf(get().me?.user.id), get().me?.user.id).catch(() => undefined);
    // A run already in flight keeps the epoch it started with (single flight in the engine).
    if (!engine.isRunning()) {
      syncRunEpoch = sessionEpoch;
      syncRunPerson = personHere();
    }
    const epoch = syncRunEpoch;
    try {
      // Simulator round 5 H3: visits made before the purpose was kept with them take it from their CREATE.
      await repos.visits.restorePurposesFromCreates().catch(() => 0);
      await releaseStuckCheckIns().catch(() => 0);
      await releaseCorrectionsHeldOnCheckIn().catch(() => 0);
      await loadServerDays().catch(() => undefined);
      await requeueAfterDayCheckIn().catch(() => 0);
      const report = await engine.syncNow(sendOnly ? { force, pull: false } : { force });
      await reopenEarlyCheckOuts().catch(() => 0);
      // The session ended / changed during the run: report it, but record nothing for the next session.
      if (epoch !== sessionEpoch || report.skipped === 'PAUSED') return report;
      const patch: Partial<AppStore> = { lastReport: report };
      if (!report.error && !sendOnly) {
        patch.lastSyncAt = Date.now();
        await kv.setItem(KEYS.lastSyncAt, String(patch.lastSyncAt));
      }
      // Android report 1 (seen once): the break card still said "Saved on this phone" 4 s after it was sent — the
      // screens re-read only at the end of the run, after files, comments, GPS and definitions. What the server
      // accepted (or sent) shows as soon as the push / pull is done.
      if (report.pushed || report.pulled) patch.dataVersion = get().dataVersion + 1;
      set(patch);
      // P11-M127: settings read before a waiting check-in arrived know no shift (after midnight into a day off they end
      // the recording). Asked again now, not in the next minute: put away by then, Android starts nothing again. Below
      // set(patch) (P11-M129): an answer that does not come must not keep "Saved on this phone" on the screen.
      if (checkInSent) {
        checkInSent = false;
        await actions.refreshTrackingConfig().catch(() => null);
        if (epoch !== sessionEpoch) return report;
      }
      // P11-C51: not after a run that failed (the server is not there now); the next push or heartbeat has the number
      if (pushLeftSome && !report.error) {
        pushLeftSome = false;
        // whatever goes wrong with this report, the rest of the sync (files, comments, positions) goes on
        await actions.heartbeat(true).catch(() => undefined);
        if (epoch !== sessionEpoch) return report; // it was told that the session or the device is over
      }
      if (report.pulled) await loadTerminology();
      // P11-M103: once per contact, whatever the answer brings; until then the newest version's actions are offered
      if (!report.error && !sendOnly && (await visitVersionMissing().catch(() => false))) await refreshBootstrap().catch(() => false);
      if (report.failed) for (const o of await engine.listOperations()) if (o.status === 'FAILED' && o.lastErrorCode === 'VALIDATION_FAILED') learnYearRange(o.lastErrorDetails);
      // Review M11: a "Start field work" accepted in this run lifts the visit ops held FIELD_WORK_NOT_STARTED; they
      // go as the same operations in the next run (never in the same batch as the start).
      if (!report.error && (await releaseForbiddenOps()) > 0) setTimeout(() => void actions.syncNow(), 0);
      // Code review H1 #1: the day got its check-in in this run (accepted, or a correction pulled): what was refused
      // ATTENDANCE_REQUIRED goes again, once per check-in (never a loop).
      else if (!report.error && (await requeueAfterDayCheckIn().catch(() => 0)) > 0) setTimeout(() => void actions.syncNow(), 0);
      // PHASE9 §1 / §10.3: files after data — evidence of records the server now has goes up.
      if (!report.error) await releaseRefusedFormFiles().catch(() => 0);
      if (!report.error) await fileQueue.run().catch(() => undefined);
      // P11-C49: handed-over work that was seen goes once its files are sent
      await settleHandedOver().catch(() => 0);
      // PHASE10 §11.9.3: comments after the changes of their tasks.
      if (!report.error) await sendComments().catch(() => undefined);
      // Code review re-check P2: a decision on a correction whose day's points wait on the phone is read with the sync
      // (an approval also comes as the day itself with the attendance pull; a rejection only from this list).
      if (!report.error && !sendOnly) await refreshCorrectionsForHolds().catch(() => undefined);
      // PHASE10 §2.2: GPS batches every 15 min / at 200 samples / on reconnect and foreground (this run covers all).
      if (!report.error) await actions.uploadGps().catch(() => undefined);
      // Simulator H9: record and form definitions come with the normal sync, so nothing needs opening online first.
      if (!report.error && !sendOnly) await prefetchDefinitions().catch(() => undefined);
      if (!report.error && !sendOnly) await actions.pruneDeadDrafts().catch(() => 0);
      if (!sendOnly) set((s) => ({ dataVersion: s.dataVersion + 1 }));
      return report;
    } finally {
      set({ syncing: false });
      await refreshCounts();
    }
  },

  // ---------- auth (MB-01..05, PHASE2_CONTRACT §3–5) ----------
  async discover(orgCode: string) {
    const res = await api.discover(orgCode.trim().toUpperCase());
    const methods = res.loginMethods?.length ? res.loginMethods : (['OTP'] as LoginMethod[]);
    await Promise.all([
      kv.setItem(KEYS.orgCode, res.orgCode),
      kv.setJSON(KEYS.loginMethods, methods),
      res.passwordPolicy ? kv.setJSON(KEYS.passwordPolicy, res.passwordPolicy) : kv.removeItem(KEYS.passwordPolicy),
      res.branding ? kv.setJSON(KEYS.discoverBranding, res.branding) : kv.removeItem(KEYS.discoverBranding),
      res.country ? kv.setItem(KEYS.country, res.country) : kv.removeItem(KEYS.country),
    ]);
    setPhoneCountry(res.country);
    set({
      orgCode: res.orgCode,
      loginMethods: methods,
      passwordPolicy: res.passwordPolicy ?? null,
      discoverBranding: res.branding ?? null,
      country: res.country ?? null,
    });
    return res;
  },
  requestOtp: (mobile: string): Promise<OtpChallenge> => api.requestOtp(get().orgCode ?? '', mobile),
  resendOtp: (mobile: string): Promise<OtpChallenge> => api.resendOtp(get().orgCode ?? '', mobile),
  async verifyOtp(mobile: string, otp: string) {
    const tokens = await api.verifyOtp(get().orgCode ?? '', mobile, otp);
    await completeSignIn(tokens);
  },
  async passwordLogin(identifier: string, password: string) {
    const tokens = await api.passwordLogin(get().orgCode ?? '', identifier.trim(), password);
    await completeSignIn(tokens);
  },
  forgotPassword: (mobile: string): Promise<OtpChallenge> => api.forgotPassword(get().orgCode ?? '', mobile),
  resetPassword: (mobile: string, otp: string, newPassword: string) =>
    api.resetPassword({ orgCode: get().orgCode ?? '', mobile, otp, newPassword }),

  /**
   * Steps after tokens: device registration → /auth/me → bootstrap. Safe to retry (device
   * registration is idempotent), so a network failure here shows "retry" instead of a re-login.
   */
  async finishSignIn(opts: { discardPreviousUserData?: boolean } = {}) {
    // Review of 502eebe (2): a sign-out whose wipe failed (resetSessionState never reached) leaves no tracking off for good
    sessionEnding = false;
    // Phase 11: whatever an ended session left behind, recording is off until this one decides (never its old window)
    if (get().session !== 'signedIn') await saveTrackingWindow({ active: false, until: null });
    unlockDatabase(); // a new sign-in may use the database again (locked after a device wipe)
    try {
      // C8: body.deviceId must equal the X-Device-Id header, so both come from the same stored id.
      const id = await ensureDeviceId();
      registerKey ??= uuid();
      await api.registerDevice({
        deviceId: id,
        platform: Platform.OS,
        // PHASE10 §2.1 (closes GAPS "iOS device model"): the marketing model name from expo-device.
        model: native().device.facts().model ?? String(Platform.constants && 'Model' in Platform.constants ? (Platform.constants as { Model?: string }).Model : Platform.OS),
        osVersion: String(Platform.Version),
        appVersion: env.appVersion,
        appBuild: env.buildNumber,
      }, registerKey);
      // Review L14: the hierarchy summary is validated (malformed → treated as absent) and stamped with its fetch time.
      const me = withValidHierarchy(await api.me(), Date.now());
      if (!me.channels.includes('MOBILE')) {
        throw new ApiError('CHANNEL_NOT_ALLOWED', 'Mobile login is not allowed for this account', false, { allowedChannels: me.channels });
      }
      // A different person signing in on this phone never sees the previous user's local data — but the
      // previous user's unsynced work is never wiped silently either (M9): ask first.
      await finishUnfinishedWipe().catch(() => undefined);
      await finishForgettingReads();
      await askPersonAgain(); // a wait begun by another sign-in says nothing about this one
      const lastUser = await kv.getItem(KEYS.lastUserId);
      if (lastUser && lastUser !== me.user.id) {
        if (!opts.discardPreviousUserData) {
          // Review M1: files still uploading, GPS positions and saved drafts count too, not only queued changes.
          const work = await pendingWorkOnPhone();
          // Third review of 12f7f38 (must 2): not known whether something is unsent → nothing is wiped; the sign-in
          // stops with an error that can be tried again (the previous person's work stays as it is).
          if (work.unknown) throw new ApiError('INTERNAL_ERROR', 'Unsent work on this phone could not be checked', true, { reason: PENDING_WORK_UNKNOWN });
          const unsynced = pendingWorkTotal(work);
          if (unsynced > 0) {
            set({ previousUserPending: { count: unsynced, ...work } });
            throw new PreviousUserDataError(unsynced);
          }
        }
        await wipeLocalEvidence();
        await wipeDatabase();
        await removeQueuedAcceptances(); // round 5 (3): the previous person's answers go with their data
      }
      const fetched = withValidHierarchy(await api.bootstrap(), Date.now());
      // PHASE4_CONTRACT §2/§7: a role without the mobile channel never gets a session on the phone.
      // Review M5: the MOBILE channel without the mobile access permission cannot use any /mobile/* route either.
      if (!mobileAccessAllowed(fetched)) {
        throw new ApiError('CHANNEL_NOT_ALLOWED', 'Mobile login is not allowed for this account', false, { allowedChannels: fetched.channels, permission: MOBILE_ACCESS_PERMISSION });
      }
      // round 6 (5): only this person's queued answers count (another person's are removed, never used)
      // Review of e7b22d3 (5): one that cannot be read is not "none" — the question would be asked again and the new
      // answer would replace the old one. The sign-in stops instead; nothing is changed, it can be tried again.
      const queuedDisclosure = await readQueuedAtSignIn(KEYS.pendingLocationDisclosure, me.user.id);
      const boot = withLocalDisclosure(fetched, !!queuedDisclosure);
      const queued = await readQueuedAtSignIn(KEYS.pendingProfileConfirm, me.user.id);
      const needsProfileConfirm = !me.user.profileConfirmedAt && !queued;
      const cap = await getBiometricCapability();
      const offered = (await kv.getItem(KEYS.biometricOffered)) === '1';
      const enabled = (await kv.getItem(KEYS.biometricEnabled)) === '1';
      await Promise.all([
        kv.setItem(KEYS.lastUserId, me.user.id),
        sessionVault.setJSON(KEYS.me, me),
        sessionVault.setJSON(KEYS.bootstrap, boot),
        kv.setItem(KEYS.bootstrapFetchedAt, String(Date.now())),
        typeof boot.tenant.configVersion === 'number' ? kv.setItem(KEYS.tenantConfigVersion, String(boot.tenant.configVersion)) : Promise.resolve(),
        typeof boot.authzVersion === 'number' ? kv.setItem(KEYS.authzVersion, String(boot.authzVersion)) : kv.removeItem(KEYS.authzVersion),
        kv.setItem(KEYS.needsProfileConfirm, needsProfileConfirm ? '1' : '0'),
        kv.removeItem(KEYS.authNotice),
        kv.removeItem(KEYS.dayLeftOpen),
        // Signed in: branding now comes from the bootstrap only (M-L4); the discover copy is stale from here on.
        kv.removeItem(KEYS.discoverBranding),
      ]);
      await getDb();
      await engine.recoverAfterRestart(); // ops left SYNCING by a run the previous session ended
      await migrateLegacyApprovals();
      // The session end reset the terms to the defaults; the same user signing in again keeps the database and the
      // pull cursors, so the first pull brings no change and would never re-apply them (mobile test P6: "Customers"
      // instead of the tenant's "Outlets" until the next restart).
      await loadTerminology();
      lastHeartbeatAt = null;
      set({
        me,
        bootstrap: boot,
        session: 'signedIn',
        needsProfileConfirm,
        profileConfirmQueued: !!queued,
        biometric: { available: cap.available, kind: cap.kind, enabled },
        biometricOfferPending: shouldOfferBiometric({ biometricAvailable: cap.available, alreadyOffered: offered }),
        locked: false,
        authNotice: null,
        dayLeftOpen: null,
        previousUserPending: null,
        moduleNotice: null,
        discoverBranding: null,
        disclosureDeferred: false,
        disclosureQueued: !!queuedDisclosure,
      });
      registerKey = null;
      // Review LOW 5: an upload cut off by the sign-out / app kill starts again (UPLOADING → waiting).
      await new SqliteFileRefStore(syncDb).resetInFlight().catch(() => 0);
      await retryFilesAfterUpdate();
      engine.resume();
    } catch (caught) {
      // A /mobile/* route refused for the missing mobile access permission = this role cannot use the app (M5).
      const e =
        caught instanceof ApiError && isMobileAccessForbidden(caught.code, caught.details)
          ? new ApiError('CHANNEL_NOT_ALLOWED', 'Mobile login is not allowed for this account', false, { permission: MOBILE_ACCESS_PERMISSION }, 403)
          : caught;
      if (e instanceof PreviousUserDataError) {
        // Tokens are kept: the user decides on /(auth)/previous-user-data (cancel → logout(false)).
        throw e;
      }
      if (e instanceof ApiError && (e.code === 'NETWORK_ERROR' || e.code === 'TIMEOUT')) {
        // Tokens are kept so "Retry" can finish without a new OTP/password.
        actions.showAuthNotice({ code: 'SIGN_IN_INCOMPLETE' });
      } else {
        // Account / device / channel problem: the half-created session must not survive.
        await dropTokens(true);
      }
      // Review of 0588066: the storage cannot be opened (e.g. a file a wipe left behind that cannot be deleted yet) —
      // the person sees the storage message with "Try again", not a failed sign-in without a reason.
      if (dbOpenFailed(e)) set({ storageUnavailable: true, storageAtSignIn: true });
      throw e;
    }
    void actions.heartbeat(true);
    await actions.refreshTrackingConfig();
    void actions.registerPushToken();
    void actions.syncLanguage();
    void actions.refreshUnreadCount();
    await actions.syncNow(true);
    // Simulator M7: the first sync brought today's attendance; the tracker decides again with it (was "not checked in"
    // until the app was reopened).
    await actions.syncTracking().catch(() => undefined);
  },

  /** Where to go after sign-in / unlock: profile confirmation (MB-05) → biometric offer (MB-04) → home. */
  nextRoute(): '/(app)/profile-confirm' | '/(app)/location-disclosure' | '/(app)/biometric-setup' | '/(app)/(tabs)' {
    const s = get();
    if (s.needsProfileConfirm) return '/(app)/profile-confirm';
    // PHASE4_CONTRACT §7: prominent location disclosure before field work (shown once per sign-in; "Not now" allowed).
    if (needsLocationDisclosure(s.bootstrap) && !s.disclosureDeferred) return '/(app)/location-disclosure';
    // PHASE9 §5.1: versioned consent (new disclosure version or tracking policy) — the same screen asks again.
    if (needsTrackingConsent(s.trackingConfig) && !s.disclosureDeferred) return '/(app)/location-disclosure';
    if (s.biometricOfferPending) return '/(app)/biometric-setup';
    return '/(app)/(tabs)';
  },

  /**
   * Location disclosure accepted (PHASE4_CONTRACT §7). Online → POST now. Offline / server unreachable → saved on the
   * phone and sent before the next push (idempotent), so field work is never blocked by a missing connection.
   */
  async acceptLocationDisclosure(): Promise<'ACCEPTED' | 'QUEUED' | 'TEXT_UPDATED'> {
    // PHASE9 §5.1: with the tracking module the versioned consent (disclosure version + policy hash) is what the user
    // agrees to; the server records it in the same acceptance table as the Phase 4 disclosure (alias route).
    // The Phase 4 acceptance still goes too while the bootstrap asks for it (older server / idempotent alias).
    const phase4Needed = needsLocationDisclosure(get().bootstrap);
    if (needsTrackingConsent(get().trackingConfig)) {
      const r = await actions.acceptTrackingConsent();
      if (r === 'STALE') return 'TEXT_UPDATED';
      if (!phase4Needed) return r === 'QUEUED' ? 'QUEUED' : 'ACCEPTED';
    }
    const idempotencyKey = uuid();
    // 13.B7a-2: the moment of acceptance on the phone's clock, kept with the queued copy (the server judges it).
    // Review of 86b1d3c (A1): only to a server that takes it (an older one refuses the field: strict body); decided now,
    // so the queued copy never changes.
    const body = { accepted: true as const, textVersion: disclosureTextVersion(get().bootstrap), ...(serverCan(get().bootstrap, 'DEVICE_CONSENT_TIME') ? { deviceAcceptedAt: new Date().toISOString() } : {}) };
    const mark = sessionMark();
    if (!mark.userId) throw new StaleSessionError();
    if (get().online) {
      try {
        await answersOf(mark.userId).acceptLocationDisclosure(body, idempotencyKey);
        if (!mark.live()) throw new StaleSessionError();
        await applyDisclosureAccepted(false);
        return 'ACCEPTED';
      } catch (e) {
        if (isDisclosureVersionRefused(e)) {
          // The platform published a new text version after our bootstrap: re-read it, explain, ask again.
          await refreshBootstrap();
          set({ disclosureTextUpdated: true });
          return 'TEXT_UPDATED';
        }
        if (deviceMomentRefused(e, body)) {
          // Review of dc7fe09 (MUST): the server was rolled back and no longer takes the moment — once more without it,
          // under a new key; the bootstrap is read again (its capabilities). Refused again → as any refusal.
          const plain = withoutDeviceMoment(body);
          const key2 = uuid();
          void refreshBootstrap().catch(() => undefined);
          try {
            await answersOf(mark.userId).acceptLocationDisclosure(plain, key2);
            if (!mark.live()) throw new StaleSessionError();
            await applyDisclosureAccepted(false);
            return 'ACCEPTED';
          } catch (e2) {
            if (!(e2 instanceof ApiError) || (!e2.retryable && !isPersonMismatch(e2))) throw e2;
            if (!mark.live()) throw new StaleSessionError();
            await writeQueued(KEYS.pendingLocationDisclosure, mark.userId, { ...plain, idempotencyKey: key2 } satisfies QueuedDisclosure);
            await applyDisclosureAccepted(true);
            return 'QUEUED';
          }
        }
        if (!(e instanceof ApiError) || (!e.retryable && !isPersonMismatch(e))) throw e;
      }
    }
    if (!mark.live()) throw new StaleSessionError(); // round 6 (5): never into the next person's session
    await writeQueued(KEYS.pendingLocationDisclosure, mark.userId, { ...body, idempotencyKey } satisfies QueuedDisclosure);
    await applyDisclosureAccepted(true);
    return 'QUEUED';
  },
  /** "Not now": the app stays usable for viewing and syncing; the disclosure opens again on a field action. */
  deferLocationDisclosure() {
    set({ disclosureDeferred: true });
  },
  async flushLocationDisclosure(): Promise<void> {
    if (!get().online || get().session !== 'signedIn') return;
    const mark = sessionMark();
    const queued = await readQueued<QueuedDisclosure & { userId?: string }>(KEYS.pendingLocationDisclosure, mark.userId).catch(() => null);
    if (!queued || !mark.live()) return;
    const { idempotencyKey, userId: _owner, ...body } = queued;
    void _owner;
    const done = async () => {
      if (!mark.live()) return; // round 6 (5): the session changed meanwhile — nothing is written
      await removeQueued(KEYS.pendingLocationDisclosure);
      set({ disclosureQueued: false });
      // Review M6: ops pushed while the acceptance was still queued were refused (LOCATION_DISCLOSURE): send them now.
      if ((await releaseForbiddenOps()) > 0 && !engine.isRunning()) void actions.syncNow();
    };
    try {
      await answersOf(mark.userId).acceptLocationDisclosure(body, idempotencyKey);
      await done();
    } catch (e) {
      // backend b2e4d64: saved by the first attempt → done, and the state read again
      if (isAlreadySaved(e)) {
        await done();
        void refreshBootstrap();
        return;
      }
      // backend 58f69c9: not known whether it was saved → kept; retryable → the same key next time; otherwise the
      // server's state decides (accepted there → done; else it stays queued)
      if (isResultUnknown(e)) {
        if (!(e as ApiError).retryable && (await serverHas(async () => !(await api.bootstrap()).mustAcceptLocationDisclosure))) await done();
        return;
      }
      if (!mark.live()) return;
      // Review of dc7fe09 (MUST): a rolled-back server refuses the moment the phone remembered it takes — the one
      // allowed change of a queued body: once more without it under a new key; the queued answer stays until one of
      // the two is accepted, and the bootstrap is read again.
      let refused: unknown = e;
      if (deviceMomentRefused(e, body) && mark.userId) {
        const plain = withoutDeviceMoment(body);
        const key2 = uuid();
        await writeQueued(KEYS.pendingLocationDisclosure, mark.userId, { ...plain, idempotencyKey: key2 } satisfies QueuedDisclosure);
        void refreshBootstrap().catch(() => undefined);
        try {
          await answersOf(mark.userId).acceptLocationDisclosure(plain, key2);
          await done();
          return;
        } catch (e2) {
          if (isAlreadySaved(e2)) {
            await done();
            return;
          }
          if (isResultUnknown(e2) || isPersonMismatch(e2) || !(e2 instanceof ApiError) || e2.retryable || !mark.live()) return; // kept, sent again
          refused = e2;
        }
      }
      if (refused instanceof ApiError && !refused.retryable && refused.code !== 'DEVICE_REVOKED' && !isPersonMismatch(refused)) {
        const e = refused;
        // Refused (e.g. an older text version): ask again instead of retrying forever, and say why.
        await removeQueued(KEYS.pendingLocationDisclosure);
        const boot = get().bootstrap;
        const next = boot ? { ...boot, mustAcceptLocationDisclosure: true } : boot;
        if (next) await sessionVault.setJSON(KEYS.bootstrap, next);
        set({ disclosureQueued: false, bootstrap: next, disclosureDeferred: false, disclosureTextUpdated: isDisclosureVersionRefused(e) });
        if (isDisclosureVersionRefused(e)) void refreshBootstrap();
      }
    }
  },

  /**
   * MB-05. Online → PATCH now. Offline → saved on the phone and sent automatically on reconnect /
   * resume (idempotent PATCH), so a field user is never blocked from working. See DECISIONS_LOG.
   */
  async confirmProfile(input: ProfileConfirmInput): Promise<'CONFIRMED' | 'QUEUED'> {
    // 13.B7a-2: the phone's moment and one clientId per confirmation, both kept in the queued copy, so a repetition days
    // later (also after "send again") never makes a second correction request on the server.
    const body: ProfileConfirmInput = {
      ...(input.name ? { name: input.name } : {}),
      ...(input.email ? { email: input.email } : {}),
      ...(input.correction ? { correction: input.correction } : {}),
      ...(serverCan(get().bootstrap, 'DEVICE_CONSENT_TIME') ? { deviceConfirmedAt: new Date().toISOString() } : {}),
      clientId: uuid(),
    };
    // One logical confirmation = one idempotency key, also when it is retried later from the offline queue.
    const idempotencyKey = uuid();
    const mark = sessionMark();
    if (!mark.userId) throw new StaleSessionError();
    if (get().online) {
      try {
        const result = await answersOf(mark.userId).confirmProfile(body, idempotencyKey);
        if (!mark.live()) throw new StaleSessionError(); // round 6 (5): never on the next person's profile
        await applyProfileConfirmed(body, result);
        return 'CONFIRMED';
      } catch (e) {
        // backend 58f69c9: not known whether it was saved → queued with the same key (the queue decides), never lost
        if (!(e instanceof ApiError) || (!e.retryable && !isResultUnknown(e) && !isPersonMismatch(e))) throw e;
      }
    }
    const queued: QueuedProfileConfirm = { ...body, idempotencyKey };
    if (!mark.live()) throw new StaleSessionError();
    await writeQueued(KEYS.pendingProfileConfirm, mark.userId, queued);
    await kv.setItem(KEYS.needsProfileConfirm, '0');
    set({ needsProfileConfirm: false, profileConfirmQueued: true });
    return 'QUEUED';
  },
  async flushProfileConfirm(): Promise<void> {
    if (!get().online || get().session !== 'signedIn') return;
    // Round 6 (5): only the signed-in person's entry; whatever comes back is written only while it is the same session.
    const mark = sessionMark();
    const own = await readQueued<QueuedProfileConfirm & { userId?: string }>(KEYS.pendingProfileConfirm, mark.userId).catch(() => undefined);
    if (own === undefined || !mark.live()) return; // the storage cannot be read now: tried again later
    if (!own) return recheckProfileAfterRemoval();
    const { userId: _owner, ...queued } = own;
    void _owner;
    if (profileAwaitsDecision(queued, Date.now())) return; // the person decides in the Sync centre
    const { idempotencyKey, unknownSince, ...body } = queued;
    if (!idempotencyKey) {
      // Queued by an older build without a key: give it one now and keep it for every later retry.
      await writeQueued(KEYS.pendingProfileConfirm, mark.userId!, { ...queued, idempotencyKey: uuid() });
      return actions.flushProfileConfirm();
    }
    try {
      const result = await answersOf(mark.userId).confirmProfile(body, idempotencyKey);
      if (!mark.live()) return;
      await removeQueued(KEYS.pendingProfileConfirm);
      await applyProfileConfirmed(body, result);
    } catch (e) {
      if (!mark.live()) return; // round 6 (5): A's late answer never lands in B's session
      // backend b2e4d64: saved by the first attempt → done; the profile as the server has it now
      if (isAlreadySaved(e)) {
        await removeQueued(KEYS.pendingProfileConfirm);
        await applyProfileFromServer(body);
        return;
      }
      // backend 58f69c9: not known whether it was saved → kept (never dropped); retryable → the same key next time;
      // otherwise the server's profile decides: confirmed there with this name and e-mail → done; else it stays
      // queued. A queued correction request is never concluded from the profile (third review of 12f7f38, 7).
      if (isResultUnknown(e)) {
        const found = !(e as ApiError).retryable && (await serverHas(async () => profileOnServerMatches(await api.me(), body)));
        if (!mark.live()) return;
        if (found) {
          await removeQueued(KEYS.pendingProfileConfirm);
          await applyProfileFromServer(body);
        } else if (unknownSince == null) {
          await writeQueued(KEYS.pendingProfileConfirm, mark.userId!, { ...queued, unknownSince: Date.now() });
        }
        return;
      }
      if (e instanceof ApiError && !e.retryable && e.code !== 'DEVICE_REVOKED' && !isPersonMismatch(e)) {
        // Server rejected what was typed offline (e.g. e-mail): ask the user again.
        await removeQueued(KEYS.pendingProfileConfirm);
        await kv.setItem(KEYS.needsProfileConfirm, '1');
        set({ needsProfileConfirm: true, profileConfirmQueued: false });
      }
    }
  },

  /** Heartbeat on launch and resume (PHASE2_CONTRACT §4). */
  async heartbeat(force = false) {
    if (get().session !== 'signedIn' || !get().online) return;
    const now = Date.now();
    if (!force && !heartbeatDue(lastHeartbeatAt, now)) return;
    lastHeartbeatAt = now;
    const mine = sessionNumber();
    let res;
    // P11-C51: the numbers of unsent work with every heartbeat, zeros included (counted again only after a write)
    const unsent = serverTakesUnsent() ? await unsentCache.get() : null;
    const permissions = await devicePermissionReport();
    if (mine !== sessionNumber()) return; // these numbers are the first person's
    try {
      res = await api.heartbeat({
        appVersion: env.appVersion,
        appBuild: env.buildNumber,
        osVersion: String(Platform.Version),
        ...permissions,
        ...(unsent ? { unsent } : {}),
      });
    } catch {
      return; // DEVICE_REVOKED / account states are handled by the interceptor; network → next time
    }
    if (mine !== sessionNumber()) {
      const late = processHeartbeat(res, null);
      if (late.kind === 'REVOKED' && !someoneElseIsHere()) await actions.handleDeviceRevoked(late.wipe);
      return; // the versions in it are of the first person's session
    }
    // PHASE9 §3.2: how far the phone clock is from the server's (warning on Attendance; the server corrects times).
    set({ clockOffsetMs: clockOffsetMs(res.serverTime, Date.now()) });
    void noteClockAhead(get().clockOffsetMs).catch(() => undefined);
    const stored = await kv.getItem(KEYS.configVersion);
    const outcome = processHeartbeat(res, stored === null ? null : Number(stored));
    if (outcome.kind === 'REVOKED') {
      await actions.handleDeviceRevoked(outcome.wipe);
      return;
    }
    if (outcome.configChanged) {
      await kv.setItem(KEYS.configVersion, String(outcome.configurationVersion));
      await actions.checkGate(); // re-check version / maintenance policy
    }
    // Tenant settings (branding, policies, …) or authorization (roles, permissions, PHASE4 authzVersion) changed on the
    // server: reload bootstrap without a new sign-in.
    const [knownTenant, knownAuthz, fetchedAt] = await Promise.all([kv.getItem(KEYS.tenantConfigVersion), kv.getItem(KEYS.authzVersion), kv.getItem(KEYS.bootstrapFetchedAt)]);
    const tenantChanged = typeof res.tenantConfigVersion === 'number' && knownTenant !== String(res.tenantConfigVersion);
    const authzChanged = typeof res.authzVersion === 'number' && knownAuthz !== String(res.authzVersion);
    // PHASE7 §11.7.8: the holiday window (today ± 1 year) does not move by itself → also refresh at least daily.
    const stale = bootstrapStale(fetchedAt === null ? null : Number(fetchedAt), now);
    if (stale && !tenantChanged && !authzChanged) {
      await refreshBootstrap();
    } else if ((tenantChanged || authzChanged) && (await refreshBootstrap())) {
      if (typeof res.tenantConfigVersion === 'number') await kv.setItem(KEYS.tenantConfigVersion, String(res.tenantConfigVersion));
      // PHASE6: a published form / master / terminology change bumps config_version → refetch them.
      // (Not on the first heartbeat after sign-in: the first sync pulls everything anyway.)
      if (tenantChanged && knownTenant !== null) void actions.refreshTenantConfig(typeof res.tenantConfigVersion === 'number' ? res.tenantConfigVersion : null);
      // The bootstrap's own authzVersion was stored by refreshBootstrap; the heartbeat's wins if they differ.
      if (typeof res.authzVersion === 'number') await kv.setItem(KEYS.authzVersion, String(res.authzVersion));
    }
    // PHASE9 §5.1: a tracking-policy change shows up as a new policy hash (no tenant-config bump is promised for it).
    await actions.refreshTrackingConfig();
    void actions.registerPushToken();
    void actions.syncLanguage();
    return outcome;
  },

  /** DEVICE_REVOKED from any call (incl. sync) or heartbeat. Single-flight. */
  handleDeviceRevoked(wipe: boolean): Promise<void> {
    revoking ??= (async () => {
      accessToken = null;
      newSessionEpoch();
      engine.pause();
      // Review H4: the OS location service (and its notification) stops before anything is wiped or locked.
      await stopTrackerInTurn('LOGGED_OUT');
      // Let a sync run in flight finish or fail (its writes are refused by the epoch check) before the file goes.
      await engine.whenIdle(SYNC_STOP_TIMEOUT_MS);
      if (wipe) await wipeLocalEvidence(); // M3: evidence bytes go with the data (read the references first)
      if (wipe) lockDatabaseUntilSignIn(); // nothing may re-create the DB until the next sign-in
      await clearLocalData(
        wipe,
        { destroyDatabase, clearDatabase: wipeDatabase, removeSecure: secure.remove, removeKv: removeStored },
        wipe ? REVOKE_WIPE_KEYS : SESSION_KEYS,
      );
      if (!wipe) await forgetKeptReads(); // a wipe took the whole database
      resetSessionState(wipe);
      actions.showAuthNotice({ code: 'DEVICE_REVOKED', details: { wipe } });
    })().finally(() => {
      revoking = null;
    });
    return revoking;
  },

  dismissModuleNotice() {
    set({ moduleNotice: null });
  },

  showAuthNotice(notice: AuthNotice) {
    set({ authNotice: notice });
    void kv.setJSON(KEYS.authNotice, notice);
  },
  clearAuthNotice() {
    set({ authNotice: null });
    void kv.removeItem(KEYS.authNotice);
  },

  // ---------- biometric lock (MB-04) ----------
  async refreshBiometric() {
    const cap = await getBiometricCapability();
    set((s) => ({ biometric: { ...s.biometric, available: cap.available, kind: cap.kind } }));
    if (noneForSure(cap) && get().session === 'signedIn' && get().biometric.enabled) await switchLockOff();
    return cap;
  },
  /** The person has read that the lock is off. */
  async lockGoneRead() {
    set({ lockGone: false });
    if ((await kv.getItem(KEYS.biometricEnabled).catch(() => null)) === LOCK_GONE) await kv.setItem(KEYS.biometricEnabled, '0');
  },
  /** Turning ON requires one successful scan, so nobody enables it on someone else's face. */
  async setBiometricEnabled(on: boolean, labels: BiometricLabels): Promise<BiometricResult | 'disabled'> {
    const epoch = sessionEpoch;
    if (!on) {
      // a success that comes late must not switch it on again
      if (typeof takeBackQuestion === 'function') await takeBackQuestion();
      await kv.setItem(KEYS.biometricEnabled, '0');
      set((s) => ({ biometric: { ...s.biometric, enabled: false } }));
      return 'disabled';
    }
    const result = await authenticateBiometric(labels);
    if (result === 'success') noneSince = null; // something is set up: an earlier NONE was a moment
    if (epoch !== sessionEpoch) return 'cancelled'; // signed out meanwhile: not the next person's lock
    if (result === 'success') {
      await kv.setItem(KEYS.biometricEnabled, '1');
      set((s) => ({ biometric: { ...s.biometric, enabled: true } }));
    }
    return result;
  },
  async completeBiometricOffer(enable: boolean, labels: BiometricLabels) {
    const epoch = sessionEpoch;
    const result = await actions.setBiometricEnabled(enable, labels);
    if (epoch !== sessionEpoch) return 'cancelled';
    await kv.setItem(KEYS.biometricOffered, '1');
    set({ biometricOfferPending: false });
    return result;
  },
  /** UNAVAILABLE stays locked: the sensor cannot be used now, or it is not certain that nothing is set up any more. */
  async unlock(labels: BiometricLabels): Promise<BiometricResult | 'off'> {
    const turn = lockTurn;
    const result = await authenticateBiometric(labels);
    if (result === 'success') noneSince = null; // something is set up: an earlier NONE was a moment
    // P11-M134: "not available" is no key. Only when the phone surely has nothing set up any more, the lock is switched off.
    const none = result === 'unavailable' && noneForSure(await getBiometricCapability());
    if (result !== 'success' && !none) return result;
    // P11-M131: the answer came late, and the app was away so long meanwhile that it is locked anew: asked again
    const s = get();
    const away = shouldLockOnResume({ signedIn: s.session === 'signedIn', biometricEnabled: s.biometric.enabled }, backgroundedAt, Date.now());
    if (turn !== lockTurn || away) return 'cancelled';
    if (none) {
      await switchLockOff();
      return 'off';
    }
    // Answered while the app was already leaving: how long it is away still counts.
    if (inFront()) backgroundedAt = null;
    set({ locked: false });
    return result;
  },
  /**
   * Fallback when biometrics fail: re-login with OTP/password. Unsynced work stays (encrypted).
   * Android report 1 K7: signing in needs the internet — offline nothing happens (false): the session, the queue and the
   * tracking stay as they are and the lock screen explains it. A revoked device / session still ends elsewhere.
   */
  async lockFallbackToLogin(): Promise<LockFallbackResult> {
    if (!get().online) return 'OFFLINE';
    // Third review of 12f7f38 (5): "online" can be a network without our server (captive portal, server down). Signing
    // in again needs it: no answer → nothing is signed out (the screen says that signing in needs the internet).
    const policy = await serverPolicy(LOCK_REACH_TIMEOUT_MS);
    if (!policy) return 'UNREACHABLE';
    // Round 5 (2): maintenance or a forced update → that screen, not a sign-out (signing in could not work anyway)
    const decision = evaluateVersionPolicy(env.buildNumber, policy);
    if (gateBlocks(decision)) {
      await kv.setJSON(KEYS.versionPolicy, { policy, fetchedAt: Date.now() } satisfies CachedPolicy).catch(() => undefined);
      set({ gate: decision, gateChecked: true });
      return 'BLOCKED';
    }
    if (!get().online || get().session !== 'signedIn') return 'OFFLINE';
    await endSession(null);
    return 'SIGNED_OUT';
  },

  /** K7: what signing in again would interrupt — the open day (tracking stops until the next sign-in) and unsent work. */
  async lockFallbackImpact(): Promise<{ online: boolean; dayOpen: boolean; work: PendingWork | null }> {
    const dayOpen = await actions.dayOpen();
    const work = await pendingWorkOnPhone().catch(() => null);
    return { online: get().online, dayOpen, work };
  },
  /** Checked in and not checked out (or recording): a sign-out now leaves the day open without positions. */
  async dayOpen(): Promise<boolean> {
    const window = await loadTrackingWindow().catch(() => null);
    const day = await actions.workingDay().then((w) => w.day).catch(() => null);
    return !!window?.active || (!!day?.checkInAt && !day.checkOutAt);
  },

  /** Review M1: what a logout would delete that is not on the server (changes, files, positions, drafts). */
  pendingWork(): Promise<PendingWork> {
    return pendingWorkOnPhone();
  },

  /** Before the sign-out question: waiting points get one more try, so it names only what is really left. Never throws. */
  async lastTryForPoints(): Promise<void> {
    waitedBeforeQuestion = 0; // of an earlier question that was cancelled
    if (!get().online || get().session !== 'signedIn') return;
    const send = async () => {
      if ((await gpsStore().count()) > 0) await actions.uploadGps(true);
    };
    const from = Date.now();
    await settledWithin(send(), LAST_POINTS_TIMEOUT_MS);
    waitedBeforeQuestion = Date.now() - from;
  },

  async logout(wipe = true) {
    const end = Date.now() + SIGN_OUT_WAIT_MS - Math.min(waitedBeforeQuestion, SIGN_OUT_WAIT_MS);
    waitedBeforeQuestion = 0;
    const left = () => Math.max(0, end - Date.now());
    const refreshToken = await secure.get(KEYS.refreshToken);
    // P11-C51: the last report while the session is still valid — what stays on the phone (nothing when it is wiped)
    if (refreshToken && get().online) await reportUnsentBeforeSignOut(wipe, Math.min(UNSENT_SIGN_OUT_WAIT_MS, left() - SIGN_OUT_STOP_MIN_MS));
    await tellServerSessionEnded(refreshToken);
    accessToken = null;
    registerKey = null;
    newSessionEpoch();
    engine.pause();
    // side by side, so they share what is left of the time
    const [openDay] = await Promise.all([openDayAtSignOut(), stopTrackerInTurn('LOGGED_OUT', left()), engine.whenIdle(left())]);
    if (wipe) {
      await wipeLocalEvidence(); // M3: evidence photos / signatures / documents of this user go too
      await wipeDatabase();
      await removeQueuedAcceptances(); // round 5 (3): "Log out anyway" — counted in the question before
    }
    await clearLocalData(false, { destroyDatabase, clearDatabase: wipeDatabase, removeSecure: secure.remove, removeKv: removeStored }, SESSION_KEYS);
    await forgetKeptReads();
    resetSessionState(false);
    set({ previousUserPending: null });
    await rememberOpenDay(openDay);
  },

  /** M9 dialog: the new user chose to discard the previous user's unsynced work and continue signing in. */
  async discardPreviousUserDataAndContinue() {
    await actions.finishSignIn({ discardPreviousUserData: true });
  },

  // ---------- field actions (offline-first: local write + outbox in ONE transaction) ----------
  /** `noFixReason` (simulator H8, §11.8): why there is no position when the radius rule applies (server flags NO_FIX). */
  async checkInVisit(visitId: string, loc: Coords | null, noFixReason: NoFixReason | null = null) {
    assertFieldAction('visit.execute');
    return transitionVisit(visitId, 'check_in', { checkInAt: new Date().toISOString(), ...(!loc && noFixReason ? { noFixReason } : {}) }, loc);
  },
  /**
   * `loc`: the device position now — sent as `lat` / `lng` (§11.8.7), stored by the server as check-out GPS.
   * PHASE9 §11.6: `extras` (outcomes, form values, evidence file ids, follow-up, custom data) travel inside the same
   * `complete` op, so an offline completion is atomic; file ids may name files not uploaded yet (§1).
   */
  /**
   * P10-B1: `formFiles` = files captured into the visit form; only those its values name go with the completion
   * (purpose FORM_FILE, parent the visit — the server attaches them to the submission). The form's draft goes once
   * the completion is queued.
   */
  async completeVisit(
    visitId: string, outcome: string, notes: string | null, loc: Coords | null = null, extras: VisitCompletionExtras = {}, files: readonly NewFileRef[] = [],
    formFiles: readonly NewFileRef[] = [],
  ) {
    assertFieldAction('visit.execute');
    const issues = completionExtrasIssues(extras);
    if (extras.followUp && !followUpKinds(followUpModules(get().bootstrap)).includes(extras.followUp.kind)) issues.push({ path: 'followUp.kind', code: 'NOT_ALLOWED' });
    if (issues.length) throw new ApiError('VALIDATION_FAILED', 'Invalid completion data', false, issues);
    // Sim run 2 C1: the server attaches the form's files to the form submission it makes (forms.service submit), never
    // to the visit, and refuses an upload naming the visit (VALIDATION_FAILED parent MISMATCH). They go without a
    // parent (the server's reference keeps its own) and wait for the visit's completion (owner).
    const named = extras.form ? formFilesOfVisit(filesFor(formFiles, extras.form.values, 'visit', visitId), visitId) : [];
    await transitionVisit(visitId, 'complete', { outcome, notes, completedAt: new Date().toISOString(), ...extras }, loc, [...files, ...named]);
    // Review 2 #4: the form's draft goes only when its answers went with the completion (a form that could not be
    // shown keeps its saved answers).
    if (extras.form) {
      await actions.discardDraft(visitFormDraftKey(visitId, extras.form.formKey)).catch(() => undefined);
      await actions.discardDraft(visitFormDraftKey(visitId, null)).catch(() => undefined);
    }
  },
  /**
   * Simulator round 5 H3: the visit's completion the server refused for something added on the visit (photos,
   * signature, the purpose's form, an outcome, the minimum time), or null. `missing` = the server's items
   * (`minimum_time` for a too-short visit); `minutes` = lasted / required when the server said.
   */
  /**
   * The visit's completion refused for something the person adds on the visit, or null. `place`: sending it again takes
   * a NEW position (review 3bcfab4 #1: only when the GPS position was what was missing, or after a minimum-time refusal —
   * new time and new place together); otherwise the position recorded with the completion goes again unchanged and
   * nothing is located. `gps`: that new position is required. `at`: the completion's recorded time — the time the
   * server measures the minimum at, unless `retimed` (after a minimum-time refusal it ends now).
   */
  async refusedCompletion(visitId: string): Promise<{
    operationId: string; missing: string[]; minutes: { lasted: number; required: number } | null; gps: boolean; place: boolean; at: string; retimed: boolean;
  } | null> {
    const wf = await workflowOfVisit(visitId);
    for (const op of (await engine.unsyncedOpsFor(visitId)).filter((o) => o.entity === 'visit')) {
      const r = completionRefusal(op, isCompletionOp(wf, op));
      if (!r) continue;
      const retimed = r.missing.includes('minimum_time');
      const place = retimed || r.missing.includes('gps');
      return { operationId: op.operationId, ...r, gps: place && (r.missing.includes('gps') || needsGps(completionTransition(wf, op))), place, at: op.clientTime, retimed };
    }
    return null;
  },
  /**
   * Simulator round 5 H3: "add what is missing and send again" — everything the refused completion carried goes back
   * into the visit's Complete form (outcome, notes, follow-up, photos, signature, documents) and into the purpose
   * form's draft (its answers and files), so the person sees it all again, adds what is missing and sends it. Nothing
   * is removed: the op stays refused until it is sent again (`resendCompletion`). False when there is no such op.
   */
  async reopenRefusedCompletion(operationId: string): Promise<boolean> {
    const op = (await engine.listOperations()).find((o) => o.operationId === operationId);
    if (!op || !completionRefusal(op, isCompletionOp(await workflowOfVisit(op.entityId), op))) return false;
    const p = op.payload as Omit<VisitActionWire, 'form' | 'followUp'> & { form?: Partial<VisitFormWire>; followUp?: VisitFollowUpWire };
    const stored = new Map((await new SqliteFileRefStore(syncDb).listAll()).map((f) => [f.id, f]));
    const ref = (id: unknown, slot: 'photo' | 'signature' | 'doc') => {
      const f = typeof id === 'string' ? stored.get(id) : undefined;
      return f ? { ...newFileRefOf(f), slot } : null;
    };
    const files = [
      ...(p.photoFileIds ?? []).map((id) => ref(id, 'photo')),
      ref(p.signatureFileId, 'signature'),
      ...(p.documentFileIds ?? []).map((id) => ref(id, 'doc')),
    ].filter((f): f is NonNullable<typeof f> => !!f);
    const fu = p.followUp;
    const followUp = fu ? { kind: fu.kind, date: fu.date, note: fu.note ?? '', purposeCode: fu.purposeCode ?? null, taskCategoryCode: fu.taskCategoryCode ?? null } : null;
    // review 3bcfab4 #5: a reason typed for the transition went as `comment` when no notes were sent
    const typed = typeof p.notes === 'string' && p.notes ? p.notes : typeof (p as { comment?: unknown }).comment === 'string' ? (p as { comment: string }).comment : '';
    await actions.saveDraft(draftKey('visit', 'complete', op.entityId), { choice: p.outcome ?? null, notes: typed, ...(followUp ? { followUp } : {}) }, files as NewFileRef[]);
    if (p.form && typeof p.form.formKey === 'string' && p.form.values && typeof p.form.values === 'object') {
      const named = new Set<string>();
      const walk = (v: unknown): void => (typeof v === 'string' ? void named.add(v) : Array.isArray(v) ? v.forEach(walk) : undefined);
      Object.values(p.form.values).forEach(walk);
      const formFiles = [...named].map((id) => stored.get(id)).filter((f): f is LocalFileRef => !!f).map(newFileRefOf);
      await actions.saveDraft(visitFormDraftKey(op.entityId, p.form.formKey), p.form.values, formFiles);
    }
    return true;
  },
  /**
   * Review 3bcfab4 #3: "Put the visit back in progress" — a refused completion the person cannot fix now (a signature
   * needed and the customer gone) is taken back, confirmed on the visit. Everything it carried goes into the visit's
   * drafts first (outcome, notes, follow-up, photos, signature, documents, form answers); then, in ONE transaction, the
   * op is closed (DISCARDED, logged), the visit's copy goes back to the state it completed from, the upload rows of
   * its files go (the files the drafts name stay on the phone, the others are deleted) and the visits are pulled again
   * whole (the server's copy). Offline too. An app stopped after the drafts and before the transaction finds the op
   * still refused and the same drafts — doing it again is safe. False when there is no such refusal.
   */
  async withdrawRefusedCompletion(operationId: string): Promise<boolean> {
    assertFieldAction('visit.execute');
    const op = (await engine.listOperations()).find((o) => o.operationId === operationId);
    const wf = op ? await workflowOfVisit(op.entityId) : null;
    if (!op || !completionRefusal(op, isCompletionOp(wf, op))) return false;
    const v = await repos.visits.get(op.entityId);
    if (!v) throw new ApiError('NOT_FOUND', 'Visit not found', false);
    if (!(await actions.reopenRefusedCompletion(operationId))) return false;
    const formKey = (op.payload as { form?: { formKey?: unknown } }).form?.formKey;
    const drafts = await Promise.all([
      actions.loadDraft(draftKey('visit', 'complete', v.id)),
      typeof formKey === 'string' ? actions.loadDraft(visitFormDraftKey(v.id, formKey)) : Promise.resolve(null),
    ]);
    const kept = new Set(drafts.flatMap((d) => (d?.files ?? []).map((f) => f.id)));
    const tr = completionTransition(wf, op);
    const back = tr && wf && stateOf(wf, tr.from) ? tr.from : (wf?.states.find((x) => x.category === 'IN_PROGRESS')?.code ?? v.status);
    const store = new SqliteFileRefStore(syncDb);
    const wiped: LocalFileRef[] = [];
    // what waited on the completion (a later step of the same visit) cannot go without it
    const dependents = await engine.dependentsOf(operationId);
    const closed = await engine.discard(operationId, (o) => o.status === 'FAILED', async (o) => {
      await syncRepos.opLog.add('WITHDRAWN_COMPLETION', o, { userId: get().bootstrap?.user.id ?? null, lastErrorCode: o.lastErrorCode ?? null, details: o.lastErrorDetails ?? null });
      const cur = (await repos.visits.get(v.id)) ?? v;
      await repos.visits.upsert({ ...cur, status: back, outcome: null, completedAt: null, checkOutAt: null, checkOutLat: null, checkOutLng: null });
      const COMPLETION_KEYS = ['outcomes', 'photoFileIds', 'signatureFileId', 'documentFileIds', 'formSubmissionId', FOLLOW_UP_REQUESTED_KEY];
      const extras = await repos.visits.extras(v.id);
      await repos.visits.setExtras(v.id, Object.fromEntries(Object.entries(extras).filter(([k]) => !COMPLETION_KEYS.includes(k))));
      for (const f of filesOfRemovedOps(await store.listAll(), [o.payload], new Set())) {
        await store.remove(f.id);
        if (!kept.has(f.id)) wiped.push(f);
      }
      const ds = DISCARD_REFETCH.visit;
      if (ds) await engine.refetchDataset(ds);
    });
    if (!closed) return false;
    for (const d of dependents) {
      await engine.discard(d.operationId, () => true, (x) => syncRepos.opLog.add('WITHDRAWN_COMPLETION', x, { userId: get().bootstrap?.user.id ?? null, dependsOn: operationId }));
    }
    if (wiped.length) wipeEvidenceFiles(nativeFs, wiped.map((f) => resolveUri(f.localUri)), { folders: false });
    await afterLocalWrite();
    return true;
  },
  /**
   * Simulator round 5 H3: the refused completion goes again with what the person has now (the whole completion as
   * entered, under a NEW operationId; the server judges it again). Files new since are queued with it, files taken out
   * are dropped (never uploaded); the visit's copy shows the new completion. A completion refused as too short is
   * made again now (its recorded time is now). One transaction with the outbox.
   */
  async resendCompletion(
    operationId: string, outcome: string, notes: string | null, loc: Coords | null = null, extras: VisitCompletionExtras = {}, files: readonly NewFileRef[] = [],
    formFiles: readonly NewFileRef[] = [],
  ) {
    assertFieldAction('visit.execute');
    const issues = completionExtrasIssues(extras);
    if (extras.followUp && !followUpKinds(followUpModules(get().bootstrap)).includes(extras.followUp.kind)) issues.push({ path: 'followUp.kind', code: 'NOT_ALLOWED' });
    if (issues.length) throw new ApiError('VALIDATION_FAILED', 'Invalid completion data', false, issues);
    const old = (await engine.listOperations()).find((o) => o.operationId === operationId);
    const wf = old ? await workflowOfVisit(old.entityId) : null;
    const refusal = old ? completionRefusal(old, isCompletionOp(wf, old)) : null;
    if (!old || !refusal) throw new ApiError('NOT_FOUND', 'This completion is no longer waiting to be sent again', false);
    const v = await repos.visits.get(old.entityId);
    if (!v) throw new ApiError('NOT_FOUND', 'Visit not found', false);
    const tr = completionTransition(wf, old);
    const again = refusal.missing.includes('minimum_time');
    // Review 3bcfab4 #1: the position is evidence of where the person was WHEN the visit ended. It goes again as
    // recorded (lat, lng, accuracy, fake-location flag) — no new position — unless the position was what was missing,
    // or the visit ends now (minimum time): then a new one, or none at all (as a completion without GPS), never the
    // old place with the new time.
    const place = again || refusal.missing.includes('gps');
    const here = place ? loc : null;
    const oldPayload = old.payload as Record<string, unknown>;
    const recorded = place ? {} : Object.fromEntries((['lat', 'lng', 'accuracyM', 'isMock'] as const).filter((k) => oldPayload[k] !== undefined && oldPayload[k] !== null).map((k) => [k, oldPayload[k]]));
    const missing: string[] = [];
    if (place && (needsGps(tr) || refusal.missing.includes('gps')) && !here) missing.push('gps');
    if (needsComment(tr) && !notes?.trim()) missing.push('comment');
    if (missing.length) throw new ApiError('EVIDENCE_REQUIRED', 'Add the required evidence', false, { missing });
    const to = String((old.payload as { status?: unknown }).status ?? v.status);
    const now = new Date().toISOString();
    const named = extras.form ? formFilesOfVisit(filesFor(formFiles, extras.form.values, 'visit', v.id), v.id) : [];
    const payload = visitActionWire({
      ...extras, status: to, outcome, notes,
      ...(needsComment(tr) && notes?.trim() ? { comment: notes.trim() } : {}),
      ...recorded,
      ...(here ? { lat: here.lat, lng: here.lng, ...positionEvidence(here) } : {}),
    });
    const EXTRA_KEYS = ['outcomes', 'photoFileIds', 'signatureFileId', 'documentFileIds', 'customData'] as const;
    const shown: Record<string, unknown> = Object.fromEntries(EXTRA_KEYS.map((k) => [k, extras[k] ?? null]));
    shown[FOLLOW_UP_REQUESTED_KEY] = extras.followUp ? { ...extras.followUp, at: now } : undefined;
    const placeOf = here ? visitGpsPatch(wf, to, here) : place ? { checkOutAt: null, checkOutLat: null, checkOutLng: null } : {};
    const local = { outcome, notes, ...(again || !v.completedAt ? { completedAt: now } : {}), ...placeOf };
    // Files of the refused completion that are not in this one: never uploaded now.
    const keep = new Set([...(extras.photoFileIds ?? []), ...(extras.signatureFileId ? [extras.signatureFileId] : []), ...(extras.documentFileIds ?? []), ...named.map((f) => f.id)]);
    const store = new SqliteFileRefStore(syncDb);
    const before = await store.listAll();
    const dropped = filesOfRemovedOps(before, [old.payload], new Set()).filter((f) => !keep.has(f.id));
    const known = new Set(before.map((f) => f.id));
    const sent = await engine.resubmitWithPayload(operationId, payload as Record<string, unknown>, {
      replace: true,
      ...(again ? { clientTime: now } : {}),
      localChange: { ...local, ...Object.fromEntries(Object.entries(shown).map(([k, x]) => [k, x === undefined ? null : x])) },
      alongside: async () => {
        await repos.visits.upsert({ ...v, ...local });
        await repos.visits.setExtras(v.id, Object.fromEntries(Object.entries({ ...(await repos.visits.extras(v.id)), ...shown }).filter(([, x]) => x !== undefined)));
        for (const f of dropped) await store.remove(f.id);
        for (const file of [...files, ...named]) if (!known.has(file.id)) await fileQueue.add({ ...file, ownerEntityId: file.ownerEntityId ?? v.id });
      },
    });
    // Review 3bcfab4 #4: nothing was queued (sent meanwhile, or no longer refused): said, and nothing is cleaned up.
    if (!sent) throw new ApiError('NOT_FOUND', 'This completion is no longer waiting to be sent again', false);
    if (dropped.length) wipeEvidenceFiles(nativeFs, dropped.map((f) => resolveUri(f.localUri)), { folders: false });
    if (extras.form) {
      await actions.discardDraft(visitFormDraftKey(v.id, extras.form.formKey)).catch(() => undefined);
      await actions.discardDraft(visitFormDraftKey(v.id, null)).catch(() => undefined);
    }
    await afterLocalWrite();
  },
  /**
   * P10-B1: the visit purpose's form for Complete. READY = a published copy on the phone (fetched when online and
   * missing / older); NOT_CACHED = no copy and no connection (or the fetch failed); UNAVAILABLE = the organization does
   * not offer it to this person (not in the bootstrap's forms, or the server answers 403 / 404). `newer` = the phone
   * has an older copy than the bootstrap lists and could not fetch the new one.
   */
  async visitForm(key: string): Promise<{ status: 'READY'; form: PublishedFormView; newer: boolean } | { status: 'NOT_CACHED' | 'UNAVAILABLE' }> {
    const boot = get().bootstrap;
    const listed = boot?.forms ? (boot.forms.find((f) => f.key === key) ?? null) : undefined;
    // A bootstrap that lists forms but not this one: not offered (inactive, unpublished or another purpose).
    if (listed === null) return { status: 'UNAVAILABLE' };
    const raw = await repos.forms.get(key).catch(() => null);
    const stored = raw ? parseWith(publishedFormSchema, { ...raw, key, labels: raw.labels ?? {} }) : null;
    if (stored && (!listed || stored.version >= listed.version)) return { status: 'READY', form: stored, newer: false };
    if (get().online) {
      try {
        const fetched = await fetchPublished(key);
        await repos.forms.put(fetched, boot?.tenant.configVersion ?? null);
        const form = parseWith(publishedFormSchema, fetched);
        if (form) return { status: 'READY', form, newer: false };
      } catch (e) {
        const code = (e as { code?: string })?.code;
        if (code === 'FORBIDDEN' || code === 'NOT_FOUND') return { status: 'UNAVAILABLE' };
      }
    }
    return stored ? { status: 'READY', form: stored, newer: true } : { status: 'NOT_CACHED' };
  },

  /**
   * PHASE8 §3: missed visit offline — reason from master `missed_reason`; a remark is needed when the reason's metadata
   * says so (checked here from the offline master list before anything is queued; the server checks again and opens
   * the exception event for the manager when the queued transition arrives).
   */
  async markVisitMissed(visitId: string, reason: string, notes: string | null, loc: Coords | null = null) {
    assertFieldAction('visit.execute');
    const reasons = await repos.masters.list(MASTER_LIST.missedReason, { includeInactive: true });
    const value = reasons.find((m) => m.code === reason);
    // Masters not on the phone yet (first sync): the server decides.
    if (reasons.length && (!value || value.active === false)) throw new ApiError('VALIDATION_FAILED', 'Unknown missed reason', false, [{ path: 'missedReason', code: 'INVALID' }]);
    if (remarkRequired(value) && !notes?.trim()) throw new ApiError('VALIDATION_FAILED', 'A remark is required', false, [{ path: 'notes', code: 'REQUIRED' }]);
    return transitionVisit(visitId, 'mark_missed', { missedReason: reason, notes: notes?.trim() || null }, loc);
  },
  /**
   * PHASE7 §11.7.4: any other workflow action of a visit (seed v2: `cancel`, `request_reschedule`). A transition with
   * `reasonRequired` / `evidence.comment` needs the comment (refused here with EVIDENCE_REQUIRED { missing: ['comment'] }
   * before anything is queued); it is sent as `payload.comment` and becomes the visit notes on the server.
   */
  async runVisitAction(visitId: string, action: string, comment: string | null, loc: Coords | null = null) {
    assertFieldAction('visit.execute');
    const text = comment?.trim() || null;
    return transitionVisit(visitId, action, text ? { comment: text } : {}, loc);
  },
  /**
   * PHASE7 §11.7.4: a visit added on the spot (no plan): local row + CREATE op with `payload.status` = the workflow's
   * unplanned entry state (seed UNPLANNED), in ONE transaction. Needs visit.unplanned.create. Returns the new visit id.
   */
  /** PHASE9 §6.3: `purposeCode` = master `visit_purpose` code chosen on the spot (optional). */
  async createUnplannedVisit(customerId: string, purposeCode?: string | null): Promise<string> {
    assertFieldAction('visit.execute');
    const boot = get().bootstrap;
    if (!canCreateUnplannedVisit(boot)) throw new ApiError('FORBIDDEN', 'Your role does not allow unplanned visits', false, { permission: VISIT_UNPLANNED_PERMISSION });
    const entry = boot ? unplannedEntryState(boot.workflows.visit) : null;
    if (!entry) throw new ApiError('INVALID_TRANSITION', 'The visit workflow has no unplanned entry state', false);
    const customer = await repos.customers.get(customerId);
    if (!customer) throw new ApiError('NOT_FOUND', 'Customer not found', false);
    // H3: planned for the organization's day, not the device date.
    const visit = {
      id: uuid(), customerId, plannedDate: orgToday(), sequence: null, status: entry.code, outcome: null, notes: null,
      missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: null,
      userId: boot?.user.id ?? null,
    };
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      await repos.visits.upsert(visit);
      // Simulator round 5 H3: the purpose (and that the visit is unplanned) is kept with the visit where a pulled visit
      // has it (its stored record), in the same transaction: the purpose's rules (form, photos, signature, minimum time,
      // outcome) apply on the phone at once, as after a sync. Later local writes merge into this record; the server's
      // copy (with the same purpose) replaces it once nothing of the visit waits.
      await repos.visits.setExtras(visit.id, { purposeCode: purposeCode || null, source: 'UNPLANNED' });
      // H2: a customer created on this phone may not be on the server yet (queued, or refused as a duplicate): the
      // visit waits for that CREATE (like updateCustomer); "use existing" repoints and re-keys it.
      const ops = await engine.listOperations();
      const customerCreate = ops.find((o) => o.entity === 'customer' && o.entityId === customerId && o.op === 'CREATE' && o.status !== 'SYNCED');
      await engine.enqueue({
        entity: 'visit', entityId: visit.id, op: 'CREATE',
        payload: visitCreateWire({ customerId, plannedDate: visit.plannedDate, status: entry.code, ...(purposeCode ? { purposeCode } : {}) }), baseVersion: null,
        dependsOn: customerCreate?.operationId ?? null,
      });
    });
    await afterLocalWrite();
    return visit.id;
  },
  /**
   * PHASE7 §11.7.4: the server refused a visit action with EVIDENCE_REQUIRED (`details.missing`): the user adds what
   * was missing (a comment, the GPS position) under Sync › Issues. The same op goes again with the evidence under a NEW
   * operationId (the server remembers the refusal under the old one); the local visit shows it too.
   */
  async supplyVisitEvidence(operationId: string, evidence: { comment?: string | null; location?: { lat: number; lng: number } | null }) {
    const patch: Record<string, unknown> = {};
    const comment = evidence.comment?.trim();
    if (comment) patch.comment = comment;
    // §11.8.7: the position goes as `lat` / `lng` (the server reads `lat ?? checkInLat`).
    if (evidence.location) Object.assign(patch, { lat: evidence.location.lat, lng: evidence.location.lng });
    const op = await engine.resubmitWithPayload(operationId, patch);
    if (op && op.entity === 'visit') {
      const v = await repos.visits.get(op.entityId);
      if (v) {
        const wf = await workflowOfVisit(v.id);
        const target = typeof (op.payload as { status?: unknown }).status === 'string' ? String((op.payload as { status: string }).status) : v.status;
        await repos.visits.upsert({
          ...v,
          ...(comment && !v.notes ? { notes: comment } : {}),
          ...(evidence.location ? visitGpsPatch(wf, target, evidence.location) : {}),
        });
      }
    }
    await afterLocalWrite();
    return op;
  },
  /**
   * PHASE7 §4/§8: add a customer from the field — local row + CREATE op in ONE transaction (offline-first). The server
   * may still answer DUPLICATE_SUSPECTED (it is the authority): the op then waits under Sync › Issues for the user.
   * `duplicateOverride` = the user already chose "create with reason" on the phone's own pre-check.
   */
  async createCustomer(input: CustomerInput, opts: { duplicateOverride?: DuplicateOverride | null; photos?: NewFileRef[] } = {}) {
    assertFieldAction('customers.create');
    const id = uuid();
    const verificationRequired = customerVerificationRequired();
    // M4: until the server answers, the published workflow's pending state as this phone has seen it (never a
    // hard-coded code); none seen → "waiting for the server".
    const verification = verificationRequired
      ? initialVerificationState(await repos.customers.verificationStates().catch(() => []))
      : { verificationStatus: null, verificationCategory: null, verificationLabels: null };
    const customer = {
      ...emptyCustomer(id),
      ...input,
      ...verification,
      territoryNodeId: get().bootstrap?.hierarchy?.territory?.nodeId ?? null,
      territoryName: get().bootstrap?.hierarchy?.territory?.nodeName ?? null,
      assignedUserId: get().bootstrap?.user.id ?? null,
    };
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      await repos.customers.upsert(customer);
      await engine.enqueue({ entity: 'customer', entityId: id, op: 'CREATE', payload: createPayload(input, opts.duplicateOverride), baseVersion: null });
      // PHASE10 §1 #20: photos (CUSTOMER_PHOTO, parent customer) upload after the CREATE is accepted.
      for (const f of opts.photos ?? []) await fileQueue.add({ ...f, purpose: 'CUSTOMER_PHOTO', parentType: 'customer', parentId: id, ownerEntityId: id });
    });
    if (opts.photos?.length) await refreshCounts();
    await afterLocalWrite();
    return id;
  },
  /** PHASE7 §8: edit a customer (only changed fields are sent; waits for its own unsynced CREATE). */
  async updateCustomer(id: string, input: CustomerInput, opts: { duplicateOverride?: DuplicateOverride | null; photos?: NewFileRef[] } = {}) {
    assertFieldAction('customers.edit');
    const before = await repos.customers.get(id);
    if (!before) throw new ApiError('NOT_FOUND', 'Customer not found', false);
    const payload = updatePayload(before, input);
    if (opts.duplicateOverride) payload.duplicateOverride = opts.duplicateOverride;
    const photos = opts.photos ?? [];
    // Phase 11 (same way out as a record): a customer the server never took (its CREATE refused — a date of year 0027 —
    // nothing stored) goes again as its CREATE with the corrected whole customer, under a new operation id in the same
    // queue place. What waited on it (unplanned visits and their steps, files, forms) waits on that again and goes
    // after it; its own earlier edits (an older build queued them as UPDATEs) are in the new CREATE and close. Never an
    // UPDATE that would wait on the refused CREATE for ever.
    const refused = before.version == null ? await refusedCustomerCreate(id) : null;
    if (refused && (Object.keys(payload).length || refused.edits.length)) {
      const whole = { ...before, ...input };
      const override = opts.duplicateOverride ?? (refused.create.payload.duplicateOverride as DuplicateOverride | undefined) ?? null;
      const sent = await engine.resubmitWithPayload(refused.create.operationId, createPayload(whole, override), {
        replace: true,
        alongside: async (next) => {
          await engine.closeForRecreate(refused.edits, next.operationId);
          await repos.customers.upsert(whole);
          for (const f of photos) await fileQueue.add({ ...f, purpose: 'CUSTOMER_PHOTO', parentType: 'customer', parentId: id, ownerEntityId: id });
        },
      });
      if (sent) {
        if (photos.length) await refreshCounts();
        await afterLocalWrite();
        return true;
      }
    }
    if (Object.keys(payload).length === 0) {
      if (!photos.length) return false;
      // Only new photos: no record change to send; they upload once the customer is on the server. Review LOW 4: all of
      // them in one transaction (a kill midway keeps none, never some).
      const db0 = await getDb();
      await db0.withTransactionAsync(async () => {
        for (const f of photos) await fileQueue.add({ ...f, purpose: 'CUSTOMER_PHOTO', parentType: 'customer', parentId: id, ownerEntityId: id });
      });
      await refreshCounts();
      await afterLocalWrite();
      return true;
    }
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      for (const f of photos) await fileQueue.add({ ...f, purpose: 'CUSTOMER_PHOTO', parentType: 'customer', parentId: id, ownerEntityId: id });
      await repos.customers.upsert({ ...before, ...input });
      const ops = await engine.listOperations();
      const createOp = ops.find((o) => o.entityId === id && o.op === 'CREATE' && o.status !== 'SYNCED');
      await engine.enqueue({ entity: 'customer', entityId: id, op: 'UPDATE', payload, baseVersion: before.version, dependsOn: createOp?.operationId ?? null });
    });
    if (photos.length) await refreshCounts();
    await afterLocalWrite();
    return true;
  },
  /** PHASE7 §4: offline duplicate PRE-check on the customers stored on this phone (the server stays the authority). */
  async findCustomerDuplicates(probe: DuplicateProbe): Promise<DuplicateCandidate[]> {
    const policy = get().bootstrap?.policy?.customer as Record<string, unknown> | undefined;
    const statuses = await repos.masters.list(CUSTOMER_STATUS_LIST, { includeInactive: true }).catch(() => []);
    const rules = duplicateRules(policy);
    // M8: SQL pre-filter (keys + radius bounding box); the matcher decides on that short list.
    return findDuplicates(probe, await repos.customers.duplicateRows(probe, rules.radiusM), rules, statuses);
  },
  /**
   * The user's answer to a server DUPLICATE_SUSPECTED in the Sync centre. USE_EXISTING drops the local copy (it never
   * reached the server), closes its later edits (the sheet asked first, review M1) and repoints work that referenced it
   * — outbox payloads AND local visits — re-keyed and re-queued (H2). CREATE_WITH_REASON re-sends it with the reason.
   * One transaction under the sync lock (M2).
   */
  async resolveCustomerDuplicate(
    operationId: string,
    choice: { kind: 'CREATE_WITH_REASON'; reason: string; candidateIds?: string[] } | { kind: 'USE_EXISTING'; existingId: string },
  ) {
    const op = await engine.resolveDuplicate(operationId, choice, async (closed, existingId) => {
      if (closed.entity !== 'customer') return;
      await syncRepos.visits.repointCustomer(closed.entityId, existingId);
      if (closed.op === 'CREATE') await syncRepos.customers.remove(closed.entityId);
      // Review M2: local copies that refer to the dropped id (a task's / claim's / record's customer) follow it.
      const db = await syncDb();
      const rows = await db.getAllAsync<{ entity: string; id: string; record: string }>("SELECT entity, id, record FROM field_records WHERE record LIKE '%' || ? || '%'", [closed.entityId]);
      for (const r of rows) {
        try {
          const rec = JSON.parse(r.record) as unknown;
          if (refersTo(rec, closed.entityId)) await db.runAsync('UPDATE field_records SET record = ? WHERE entity = ? AND id = ?', [JSON.stringify(replaceRefs(rec, closed.entityId, existingId)), r.entity, r.id]);
        } catch {
          // not JSON: leave it
        }
      }
      // Photos taken for the local copy belong to the existing customer now.
      const store = new SqliteFileRefStore(syncDb);
      for (const f of await store.listAll()) {
        if (f.parentType === 'customer' && f.parentId === closed.entityId && f.status !== 'UPLOADED') await store.update(f.id, { parentId: existingId, ownerEntityId: existingId });
      }
    });
    await afterLocalWrite();
    return op;
  },
  /**
   * M3: an edit of a customer that left the user's scope can never be sent: the user removes it from the phone. It
   * stops counting as unsynced work; the op (payload kept) and a local log entry record it. Only for that issue.
   */
  async discardLeftScopeOp(operationId: string) {
    const op = await engine.discard(
      operationId,
      (o) => o.lastErrorCode === CUSTOMER_LEFT_SCOPE.code && (o.lastErrorDetails as { reason?: unknown } | null | undefined)?.reason === CUSTOMER_LEFT_SCOPE.reason,
      (o) => syncRepos.opLog.add('DISCARDED_LEFT_SCOPE', o, { userId: get().bootstrap?.user.id ?? null, lastErrorCode: o.lastErrorCode ?? null, details: o.lastErrorDetails ?? null }),
    );
    await afterLocalWrite();
    return op;
  },
  /**
   * §11.12: remove an op that can never be sent as it is — the day needs an attendance correction (DATE_MISMATCH /
   * DAY_CLOSED), the server already has the record (DUPLICATE), or the customer left the user's scope. Kept in the
   * local operation log with what it carried; the server copy (server wins) comes with the next pull.
   */
  async discardUnsendableOp(operationId: string) {
    // Server wins: the server's copy is loaded right after, so this needs a connection (the Sync card says so).
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Removing needs a connection', true);
    const all = await engine.listOperations();
    const target = all.find((o) => o.operationId === operationId);
    // review of f098e13 (blocker): never the only copy of a check-out time the server's day does not have — also when
    // the server has an earlier check-out (review of f1b789d): only keepServerCheckOut, confirmed, removes that one
    if (await keepsCheckOut(target, all)) return null;
    // Phase 11: …nor that check-out itself through its own card (while the day states load, or from an older screen)
    const checkIn = target && target.entity === 'attendance' && target.op !== 'CREATE' && target.payload.checkOut === true
      ? all.find((o) => o.entityId === target.entityId && o.op === 'CREATE' && o.status !== 'SYNCED')
      : undefined;
    if (checkIn && (await keepsCheckOut(checkIn, all))) return null;
    return removeUnsendable(operationId, await settledCheckIn(target, all));
  },
  /**
   * Review of f1b789d: the server's day has an earlier check-out than this phone's; the person chose to keep the
   * server's and confirmed it with both times. The server's day is read again first: if it is no longer what the dialog
   * showed (another check-out, or none), nothing is removed ('CHANGED'). Only the check-in and that day's own changes go.
   */
  async keepServerCheckOut(checkInOperationId: string, seen: EarlierCheckOut): Promise<'REMOVED' | 'CHANGED' | 'GONE'> {
    // Phase 11: already removed (a second dialog of the same day after the first confirmed) — said as such
    const gone = async () => {
      const o = (await engine.listOperations()).find((x) => x.operationId === checkInOperationId);
      return !o || (o.status === 'SYNCED' && o.resolution === 'DISCARDED');
    };
    if (await gone()) return 'GONE';
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Removing needs a connection', true);
    // Review of 50789b7: a run in flight may have read the day already — wait for it, then read the day again; a read
    // that failed (the run, or only the attendance data) removes nothing.
    if (!(await engine.whenIdle(SYNC_STOP_TIMEOUT_MS))) throw new ApiError('NETWORK_ERROR', 'The day could not be read', true);
    await engine.refetchDataset('attendance');
    const report = await actions.syncNow(true);
    if (!report || report.error || report.skipped || report.skippedDatasets?.includes('attendance')) throw new ApiError('NETWORK_ERROR', 'The day could not be read', true);
    const all = await engine.listOperations();
    const target = all.find((o) => o.operationId === checkInOperationId);
    if (await gone()) return 'GONE';
    if (!target || target.entity !== 'attendance' || target.op !== 'CREATE' || typeof target.payload.date !== 'string') return 'CHANGED';
    const days = await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, target.payload.date).catch(() => []);
    const now = earlierCheckOutOf(target, all, days);
    const same = (a: string, b: string) => Date.parse(a) === Date.parse(b);
    if (!now || now.othersWait || !same(now.serverOut, seen.serverOut) || !same(now.phoneOut, seen.phoneOut)) return 'CHANGED';
    if (!(await removeUnsendable(checkInOperationId, true))) return 'CHANGED';
    // Review of 7eb7d14 (1): nothing is deleted here — the server's time and the phone's are on different clocks. The
    // hold ends with the check-in; the points go up and the server keeps only what lies in its day (it corrects the
    // phone's clock by the batch's device time, tracking.service).
    await refreshGpsCounts().catch(() => undefined);
    return 'REMOVED';
  },
  /**
   * M3: the customer is back in the user's list (stored on the phone again): the left-scope edit goes again, under a new
   * operationId (the server may remember a refusal under the old one). Refused while the customer is still away.
   */
  async retryLeftScopeOp(operationId: string) {
    const op = (await engine.listOperations()).find((o) => o.operationId === operationId);
    if (!op || !(await repos.customers.get(op.entityId))) return null;
    const again = await engine.resubmitWithPayload(operationId, {});
    await afterLocalWrite();
    return again;
  },
  /**
   * Published custom fields of customers (PHASE6 §11.3 GET /custom-fields/customer), stored offline with the tenant
   * configuration version: refetched online when the version moved; offline → the stored copy (or none).
   */
  async customerCustomFields(): Promise<{ schema: unknown; version: number } | null> {
    return actions.customFieldsFor('customer');
  },
  /**
   * Published custom fields of a core object (GET /custom-fields/:target; P10 §3.3: `claim` for expense claims), same
   * offline rule as the customer's: stored with the configuration version, refetched online when it moved.
   */
  async customFieldsFor(target: CustomFieldTarget): Promise<{ schema: unknown; version: number } | null> {
    const key = target === 'customer' ? CUSTOMER_FIELDS_FORM_KEY : `custom-fields:${target}`;
    const cv = get().bootstrap?.tenant.configVersion ?? null;
    const stored = await repos.forms.get(key).catch(() => null);
    if (stored && (stored.configVersion === cv || !get().online)) return { schema: stored.schema, version: stored.version };
    if (!get().online) return null;
    try {
      const form = await fetchFormOrCustomFields(key);
      await repos.forms.put(form, cv);
      return { schema: form.schema, version: form.version };
    } catch {
      return stored ? { schema: stored.schema, version: stored.version } : null;
    }
  },
  // ---------- PHASE9: tracking consent (§5.1) ----------
  /** Fetch the tracking config (module gps_tracking + tracked role); offline / errors keep the stored copy. */
  async refreshTrackingConfig(): Promise<TrackingConfig | null> {
    const boot = get().bootstrap;
    if (get().session !== 'signedIn' || !boot) return null;
    if (!isModuleEnabled(boot.modules, 'gps_tracking') || !canBeTracked(boot)) {
      await applyTrackingConfig(null);
      void actions.refreshRouteSharing(); // a no that waits still goes
      return null;
    }
    if (!get().online) return get().trackingConfig;
    const epoch = sessionEpoch;
    const asked = ++trackingConfigAsked;
    // P11-M129: a slow answer that was asked for before the one in force knows less (a check-in sent since then).
    const overtaken = () => epoch !== sessionEpoch || asked < trackingConfigApplied;
    try {
      const askedAt = (trackingConfigReadAt = Date.now());
      const fetched = await api.trackingConfig();
      if (epoch !== sessionEpoch) return null;
      if (overtaken()) return get().trackingConfig;
      trackingConfigApplied = asked;
      await applyTrackingConfig(fetched && { ...fetched, askedAt });
      trackingConfigReads += 1;
      if (inFront()) void actions.refreshRouteSharing(); // Phase 11: behind the screen only the policy counts
    } catch (e) {
      // Older server without the route (404) or the module switched off: the Phase 4 disclosure flow stays.
      if (e instanceof ApiError && (e.code === 'NOT_FOUND' || e.code === 'MODULE_NOT_ENABLED') && !overtaken()) {
        trackingConfigApplied = asked;
        await applyTrackingConfig(null).catch(() => undefined);
        void actions.refreshRouteSharing();
      }
    }
    return get().trackingConfig;
  },
  /**
   * The user agreed to the disclosure + tracking settings the screen showed (exactly the server's pair). Online → POST;
   * STALE_VERSION (text or policy changed meanwhile) → re-read and ask again; offline → kept and sent before the next
   * push (field work is not blocked by a missing connection, like the Phase 4 disclosure).
   */
  async acceptTrackingConsent(): Promise<'ACCEPTED' | 'QUEUED' | 'STALE' | 'NONE'> {
    const config = get().trackingConfig;
    if (!config) return 'NONE';
    const body = consentBody(config, disclosureTextVersion(get().bootstrap), serverCan(get().bootstrap, 'DEVICE_CONSENT_TIME') ? new Date() : null);
    const idempotencyKey = uuid();
    const mark = sessionMark();
    if (!mark.userId) throw new StaleSessionError();
    if (get().online) {
      try {
        const consent = await answersOf(mark.userId).trackingConsent(body, idempotencyKey);
        if (!mark.live()) throw new StaleSessionError(); // round 6 (5)
        await rememberConsent(body);
        await applyTrackingConfig({ ...config, consent: { ...consent, accepted: true } });
        await applyDisclosureAccepted(false);
        set({ consentStale: false });
        void actions.uploadGps(true).catch(() => undefined); // points refused for the missing consent: now, not after the pause
        if ((await releaseForbiddenOps()) > 0) void actions.syncNow();
        return 'ACCEPTED';
      } catch (e) {
        if (isStaleConsent(e)) {
          set({ consentStale: true });
          await actions.refreshTrackingConfig();
          return 'STALE';
        }
        // backend 58f69c9: not known whether it was saved → queued with the same key (the queue decides), never lost
        if (!(e instanceof ApiError) || (!e.retryable && !isResultUnknown(e) && !isPersonMismatch(e))) throw e;
      }
    }
    if (!mark.live()) throw new StaleSessionError();
    await writeQueued(KEYS.pendingTrackingConsent, mark.userId, { ...body, idempotencyKey });
    set({ consentQueued: true, consentStale: false });
    await applyTrackingConfig(config);
    await applyDisclosureAccepted(true);
    return 'QUEUED';
  },
  async flushTrackingConsent(): Promise<void> {
    if (!get().online || get().session !== 'signedIn') return;
    const mark = sessionMark();
    const queued = await readQueued<TrackingConsentRequest & { idempotencyKey: string; userId?: string }>(KEYS.pendingTrackingConsent, mark.userId).catch(() => null);
    if (!queued || !mark.live()) return;
    const { idempotencyKey, userId: _owner, ...body } = queued;
    void _owner;
    const done = async () => {
      if (!mark.live()) return; // round 6 (5): the session changed meanwhile — nothing is written
      await rememberConsent(body); // first: at no moment is it in neither place (noteTrackingOff)
      await removeQueued(KEYS.pendingTrackingConsent);
      set({ consentQueued: false });
      await actions.refreshTrackingConfig();
      void actions.uploadGps(true).catch(() => undefined);
      if ((await releaseForbiddenOps()) > 0 && !engine.isRunning()) void actions.syncNow();
    };
    try {
      await answersOf(mark.userId).trackingConsent(body, idempotencyKey);
      await done();
    } catch (e) {
      // backend b2e4d64: saved by the first attempt → done (the configuration is read again in done())
      if (isAlreadySaved(e)) return done();
      // backend 58f69c9: not known whether it was saved → kept (never dropped); retryable → the same key next time;
      // otherwise the server's configuration decides (this exact consent accepted there → done; else it stays queued)
      if (isResultUnknown(e)) {
        if (!(e as ApiError).retryable && (await serverHas(async () => consentAcceptedOnServer(await api.trackingConfig(), body)))) await done();
        return;
      }
      if (!mark.live()) return;
      if (e instanceof ApiError && !e.retryable && e.code !== 'DEVICE_REVOKED' && !isPersonMismatch(e)) {
        // The pair is not current any more: ask again (never retried forever), and say why.
        await removeQueued(KEYS.pendingTrackingConsent);
        set({ consentQueued: false, consentStale: isStaleConsent(e), disclosureDeferred: false });
        await actions.refreshTrackingConfig();
      }
    }
  },
  // ---------- may recorded points go to Google (MAP_SETTINGS_CONTRACT §2) ----------
  async refreshRouteSharing(): Promise<void> {
    if (!get().online || get().session !== 'signedIn') return;
    const mark = sessionMark();
    try {
      await flushNo(answersOf(mark.userId), mark.userId); // also with tracking switched off: a no is always taken
      if (!get().trackingConfig) return;
      const fetched = await api.routeSharing();
      if (mark.live()) await applyRouteSharing(fetched);
    } catch (e) {
      // an older server without the question; anything else keeps the last known answer
      if (e instanceof ApiError && e.code === 'NOT_FOUND' && mark.live()) await applyRouteSharing(null);
    }
  },
  /** A yes needs the server. A no always works: offline it waits and goes with the next points. */
  async answerRouteSharing(accepted: boolean): Promise<'SENT' | 'QUEUED' | 'NOT_TAKEN'> {
    const cur = get().routeSharing;
    const mark = sessionMark();
    if (!mark.userId || !cur) throw new StaleSessionError();
    if (accepted) {
      // answers reach the server in the order they were given
      if ((await flushNo(answersOf(mark.userId), mark.userId)) === 'LATER') throw new ApiError('NETWORK_ERROR', 'The earlier answer still waits', true);
      const r = await answersOf(mark.userId).answerRouteSharing({ textVersion: cur.textVersion, accepted: true, answeredAt: new Date().toISOString() }, uuid());
      if (mark.live()) await applyRouteSharing(r);
      return r.accepted ? 'SENT' : 'NOT_TAKEN';
    }
    const at = new Date().toISOString();
    await queueNo(mark.userId, cur.textVersion, at, uuid());
    if (mark.live()) await applyRouteSharing({ ...cur, accepted: false, at });
    if (!get().online) return 'QUEUED';
    return (await flushNo(answersOf(mark.userId), mark.userId)) === 'LATER' ? 'QUEUED' : 'SENT';
  },
  async lastAcceptedConsent(): Promise<AcceptedConsent | null> {
    return kv.getJSON<AcceptedConsent>(KEYS.lastTrackingConsent);
  },

  // ---------- PHASE9: in-app notifications + push token (§2) ----------
  async refreshUnreadCount(): Promise<number> {
    const boot = get().bootstrap;
    if (!get().online || get().session !== 'signedIn' || !isModuleEnabled(boot?.modules, 'notifications')) return get().notificationsUnread;
    try {
      await flushReadLater();
      const unread = await api.notificationCount();
      set({ notificationsUnread: unread });
      void native().push.setBadge(unread).catch(() => undefined);
    } catch {
      // keep the last count (offline / older server)
    }
    return get().notificationsUnread;
  },
  /** Cached list (offline) — the last fetched page(s). */
  async cachedNotifications(): Promise<NotificationItem[]> {
    return (await sessionVault.getJSON<NotificationItem[]>(KEYS.notificationsCache)) ?? [];
  },
  /** Online fetch; `cursor` null = first page (replaces the cache, server wins). */
  /**
   * `shown`: the list on screen when loading more (review L6: older pages stay on screen; only the newest
   * NOTIFICATION_CACHE_MAX are kept offline).
   */
  async loadNotifications(cursor: string | null, shown?: readonly NotificationItem[]): Promise<{ items: NotificationItem[]; nextCursor: string | null }> {
    const epoch = sessionEpoch;
    const page = await api.notifications({ status: 'all', cursor, limit: 30 });
    const base = cursor !== null && shown ? shown : await actions.cachedNotifications();
    const merged = mergeNotifications(base, page.items, cursor === null);
    if (epoch !== sessionEpoch) throw new StaleSessionError(); // never into an ended or another person's session
    await sessionVault.setJSON(KEYS.notificationsCache, merged.slice(0, NOTIFICATION_CACHE_MAX));
    if (cursor === null) void actions.refreshUnreadCount();
    return { items: merged, nextCursor: page.nextCursor };
  },
  /** Mark read (ids, or all when null). Optimistic locally; the server answer keeps the badge honest. Online only. */
  async markNotificationsRead(ids: string[] | null): Promise<NotificationItem[]> {
    const before = await actions.cachedNotifications();
    const targets = ids ?? null;
    if (targets && !targets.length) return before;
    const epoch = sessionEpoch;
    await api.markNotificationsRead(targets ? { ids: targets.slice(0, 500) } : { all: true });
    if (epoch !== sessionEpoch) throw new StaleSessionError();
    const after = markReadLocally(before, targets, new Date().toISOString());
    await sessionVault.setJSON(KEYS.notificationsCache, after);
    set({ notificationsUnread: Math.max(0, targets ? get().notificationsUnread - (unreadOf(before) - unreadOf(after)) : 0) });
    void native().push.setBadge(get().notificationsUnread).catch(() => undefined);
    void actions.refreshUnreadCount();
    return after;
  },
  notificationLink: linkOf,

  // ---------- PHASE10 §2.4 / §5: push opens, hints, foreground toast ----------
  /** The person tapped a push (cold start, background or foreground). */
  pushOpened: (data: unknown) => handlePush(data, pushDeps(), true),
  /** A push arrived while the app is in front: hints refresh; a notification refreshes the badge and shows a toast. */
  async pushReceived(data: unknown): Promise<void> {
    const p = parsePushData(data);
    if (!p) return;
    if (p.kind === 'hint') {
      await handlePush(data, pushDeps(), false);
      return;
    }
    const s = pushSession();
    if (!s.signedIn || !samePushUser(p.uid, s.uid)) return;
    set({ pushToast: { notificationId: p.notificationId, eventCode: p.eventCode, link: linkOf(p.route ? { route: p.route, params: p.params } : null, p.eventCode, null), at: Date.now() } });
    void actions.refreshUnreadCount();
  },
  /** The in-app toast was tapped: open like a push (server check first). */
  async openPushToast(): Promise<void> {
    const toast = get().pushToast;
    set({ pushToast: null });
    if (!toast) return;
    const s = pushSession();
    await handlePush({ v: 1, kind: 'notification', notificationId: toast.notificationId, eventCode: toast.eventCode, route: null, params: {}, uid: s.uid }, { ...pushDeps(), navigate: (l) => set({ pushNav: l.pathname === INBOX_LINK.pathname && toast.link ? toast.link : l }) }, true);
  },
  dismissPushToast: () => set({ pushToast: null }),
  /** This install's device id (Settings › Device; shown shortened). */
  deviceIdNow: () => deviceId,
  /** Settings: theme for this phone (system follows the OS). Applied through Appearance; stored device-wide. */
  async setThemePreference(pref: ThemePreference): Promise<void> {
    applyTheme(pref);
    set({ themePreference: pref });
    await kv.setItem(KEYS.themePreference, pref);
  },
  /** Settings: my notification channels per event (online; last copy offline). */
  notificationPreferences: () =>
    cachedRead('notificationPreferences', isModuleEnabled(get().bootstrap?.modules, 'notifications'), () => api.notificationPreferences(), (r) => {
      const p = notificationPreferencesSchema.safeParse(r);
      return p.success ? p.data : null;
    }),
  updateNotificationPreferences: (body: NotificationPreferencesUpdate) => online(() => api.updateNotificationPreferences(body)),
  /** After sign-in / unlock / a gate cleared: a push link that waited (same person only). */
  resumePushOpen: () => resumePendingOpen(pushDeps()),
  clearPushNav: () => set({ pushNav: null }),
  /** Subscribes to the push adapter once per run (opens, foreground receipts, the push that cold-started the app). */
  async startPush(): Promise<void> {
    const push = native().push;
    // Once per adapter: Developer tools "Simulated device" swaps the native layer, so listeners follow the new one.
    if (pushSource === push) return;
    pushOff?.();
    pushSource = push;
    const offOpen = push.onOpen((o) => void actions.pushOpened(o.data));
    const offReceive = push.onReceive((d) => void actions.pushReceived(d));
    pushOff = () => {
      offOpen();
      offReceive();
      pushSource = null;
      pushOff = null;
    };
    disposers.push(() => pushOff?.());
    const first = await push.initialOpen().catch(() => null);
    if (first) await actions.pushOpened(first.data);
  },
  /** §5 hints: refresh what changed; nothing is shown. */
  async applyHint(code: PushHint): Promise<void> {
    if (code === 'authz.changed' || code === 'config.changed') await actions.heartbeat(true);
    if (code === 'config.changed') void actions.syncNow();
    if (code === 'team.changed') set((st) => ({ teamVersion: st.teamVersion + 1 }));
    if (code === 'approvals.changed') void actions.refreshApprovals();
  },
  /**
   * Backend 9a47ef3 §11.14: the server sends notifications in the person's language. The phone's language goes to
   * PATCH /me/preferences when it differs from what the server has: after sign-in (read first), on a language switch,
   * and — when that happened offline — on the next heartbeat (the pending state is "not confirmed for this user and
   * language"). A plain set, so sending it again is harmless.
   */
  async syncLanguage(): Promise<void> {
    const userId = get().bootstrap?.user?.id;
    if (!get().online || get().session !== 'signedIn' || !userId) return;
    const language = (i18n.language || '').split('-')[0] || null;
    if (!language) return;
    try {
      const known = await kv.getJSON<{ userId: string; language: string | null }>(KEYS.languageOnServer);
      if (known?.userId === userId && known.language === language) return;
      // First time for this user on this phone: the server may already have it (no write then).
      const server = known?.userId === userId ? known.language : (await api.myPreferences()).language;
      if (server !== language) await api.setMyLanguage(language);
      await kv.setJSON(KEYS.languageOnServer, { userId, language });
    } catch {
      // offline / older server (404): tried again on the next heartbeat or language switch
    }
  },
  /** After a language switch: texts the system holds outside the app (channel names, the tracking notification). */
  async refreshSystemTexts(): Promise<void> {
    await native().push.ensureChannels(channelNames()).catch(() => undefined);
    if (get().session === 'signedIn') await actions.syncTracking().catch(() => undefined);
  },
  /** Mock push provider until FCM / APNs keys and the dev-client build exist (GAPS). Idempotent per device + user. */
  async registerPushToken(): Promise<void> {
    const boot = get().bootstrap;
    const userId = boot?.user?.id;
    if (!get().online || get().session !== 'signedIn' || !userId || !isModuleEnabled(boot.modules, 'notifications')) return;
    try {
      const adapter = native().push;
      await adapter.ensureChannels(channelNames()).catch(() => undefined);
      // PHASE10 §2.4: the device token from the adapter; the mock provider (simulator, Jest, no keys) has a stable one.
      const real = await adapter.getToken().catch(() => null);
      const req: PushTokenRequest | null = real ?? (native().kind === 'mock' || env.push === 'mock' ? mockPushToken(await ensureDeviceId()) : null);
      if (!req) return; // permission not granted yet / no token (simulator without APNs): tried again later
      const stored = await kv.getJSON<StoredPushToken>(KEYS.pushTokenRegistration);
      if (!pushTokenNeedsRegistration(stored, req.token, userId)) return;
      const { id } = await api.registerPushToken(req);
      await kv.setJSON(KEYS.pushTokenRegistration, { id, token: req.token, userId } satisfies StoredPushToken);
    } catch {
      // older server (404) / offline: tried again on the next heartbeat
    }
  },

  // ---------- PHASE9: offline field operations (§3.4, §4, §7, §8; screens are Phase 10) ----------
  /** Leave request (gate mobile.leave). Returns the new request id. */
  /** `files`: the supporting document (LEAVE_DOCUMENT), uploaded after the request reaches the server. */
  async requestLeave(input: LeaveInput, files: readonly NewFileRef[] = []): Promise<string> {
    if (!canUseLeave(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: 'leave.request.create' });
    const id = uuid();
    const doc = files[0];
    await queueFieldOp(leaveRequestOp(id, { ...input, ...(doc ? { documentFileId: doc.id } : {}) }), files.map((f) => ({ ...f, parentType: f.parentType ?? 'leave_request', parentId: f.parentId ?? id })));
    return id;
  },
  async cancelLeave(id: string, comment?: string | null) {
    const row = await repos.fieldRecords.get('leave_request', id);
    await queueFieldOp(cancelOp('leave_request', id, row?.version ?? null, comment));
  },
  /** Attendance correction (gate mobile.attendance.correction). Returns the new request id. */
  /** `files`: evidence (CORRECTION_EVIDENCE, ≤ 5), uploaded after the correction reaches the server. */
  async requestCorrection(input: CorrectionInput, files: readonly NewFileRef[] = []): Promise<string> {
    if (!canRequestCorrection(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: 'att.correction.request' });
    const id = uuid();
    const ids = [...(input.evidenceFileIds ?? []), ...files.map((f) => f.id)];
    await queueFieldOp(correctionOp(id, { ...input, ...(ids.length ? { evidenceFileIds: ids } : {}) }, orgToday()), files.map((f) => ({ ...f, parentType: f.parentType ?? 'attendance_correction', parentId: f.parentId ?? id })));
    return id;
  },
  async cancelCorrection(id: string) {
    const row = await repos.fieldRecords.get('attendance_correction', id);
    await queueFieldOp(cancelOp('attendance_correction', id, row?.version ?? null));
  },
  /** Task action (accept / start / submit …, gate mobile.task.execute); evidence files must be referenced first. */
  async taskAction(id: string, action: string, evidence: TaskEvidence = {}, files: readonly NewFileRef[] = []) {
    if (!canExecuteTasks(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: 'task.record.execute' });
    const row = await repos.fieldRecords.get('task', id);
    // The new evidence files are named by the op (review M9: refs written with it).
    const ids = [...(evidence.evidenceFileIds ?? []), ...files.map((f) => f.id).filter((x) => !evidence.evidenceFileIds?.includes(x))];
    // Simulator M10: the local copy moves to the target state so the next step can be chained offline.
    const wf = get().bootstrap?.workflows?.task;
    const status = typeof row?.record.status === 'string' ? row.record.status : null;
    const to = wf && status ? nextStateFor(wf, status, action) : null;
    // Simulator round 5 H3 audit: the new state's own labels and category (never the old state's under the new code).
    const toState = wf && to ? stateOf(wf, to) : undefined;
    const next = row && to ? { current: row.record, status: to, statusCategory: toState?.category ?? null, statusLabels: (toState?.labels as Record<string, unknown> | undefined) ?? null } : null;
    await queueFieldOp(taskActionOp(id, action, row?.version ?? null, { ...evidence, ...(ids.length ? { evidenceFileIds: ids } : {}) }, next), files);
  },
  async taskProgress(id: string, note: string) {
    const row = await repos.fieldRecords.get('task', id);
    await queueFieldOp(taskProgressOp(id, row?.version ?? null, note));
  },
  /** Expense claim draft: CREATE the first time, UPDATE (whole draft) after. Returns the claim id. */
  /** `files`: new receipts (parent expense_item; they wait for the claim op — review H6 / M9). */
  /** Review 2 #6: `baseVersion` = the version the edit started from (a draft restored after the claim changed conflicts). */
  async saveExpenseDraft(id: string | null, draft: ExpenseDraftInput, files: readonly NewFileRef[] = [], opts: { baseVersion?: number | null } = {}): Promise<string> {
    if (!canSubmitExpenses(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: 'exp.claim.submit' });
    const claimId = id ?? uuid();
    const row = id ? await repos.fieldRecords.get('expense_claim', id) : null;
    const unsent = id ? await engine.unsyncedOpsFor(claimId) : [];
    // Sim run 2 M3 / code review 3 B1: a claim the server does not have (no server version) and whose CREATE is not on
    // its way (refused — an extra field, nothing stored — or closed earlier, leaving UPDATEs refused NOT_FOUND) is saved
    // as a fresh CREATE; the refused operations close in the same transaction, and only after the new one was checked.
    const onItsWay = unsent.some((o) => o.op === 'CREATE' && o.status !== 'FAILED');
    const fresh = row?.version == null && !onItsWay;
    const op = expenseDraftOp(claimId, draft, fresh ? null : { version: opts.baseVersion !== undefined ? opts.baseVersion : (row?.version ?? null) });
    // Simulator round 5 H3 audit: a claim made on this phone shows what the server's copy will say — the workflow's
    // first state (so Submit is offered offline) and the policy's currency (list and Home totals) — until it comes.
    if (op.local && !(typeof row?.record.status === 'string' && row.record.status)) {
      // review 3bcfab4 #9: the server's rule (expenses.service: the state marked initial, else the first)
      const states = (get().bootstrap?.workflows.expense_claim?.states ?? []) as (WorkflowDef['states'][number] & { initial?: boolean })[];
      const first = states.find((x) => x.initial === true) ?? states[0];
      // Simulator round 6 L3: the server takes the organization's currency (org settings, in the bootstrap): the
      // first claim on a phone (no policy read yet) shows it too.
      const currency =
        typeof row?.record.currency === 'string' && row.record.currency
          ? row.record.currency
          : ((await storedExpenseCurrency(draft.periodTo)) ?? parseOrgSettings(get().bootstrap?.orgSettings)?.currency ?? null);
      op.local.record = {
        ...op.local.record,
        ...(first ? { status: first.code, statusCategory: first.category ?? null, statusLabels: first.labels ?? null } : {}),
        ...(currency ? { currency } : {}),
      };
    }
    await queueFieldOp(op, files, fresh && unsent.length ? () => engine.closeForRecreate(unsent) : undefined);
    return claimId;
  },
  async expenseAction(id: string, action: 'submit' | 'withdraw', comment?: string | null) {
    const row = await repos.fieldRecords.get('expense_claim', id);
    await queueFieldOp(expenseActionOp(id, action, row?.version ?? null, comment));
  },
  /** PHASE9 §1: refer to a local file (evidence) — the record may name its id at once; the upload follows the data. */
  async addEvidenceFile(input: NewFileRef) {
    const f = await fileQueue.add(input);
    await refreshCounts();
    return f;
  },
  /** Simulator M15: a file's upload state on this phone (null = not kept here: the server has it). */
  async fileState(id: string): Promise<{ status: string; localUri: string | null } | null> {
    const f = await new SqliteFileRefStore(syncDb).get(id).catch(() => null);
    return f ? { status: f.status, localUri: f.localUri ?? null } : null;
  },
  async retryFile(id: string) {
    await fileQueue.retry(id);
    await refreshCounts();
    if (get().online) void fileQueue.run({ force: true }).then(refreshCounts, () => undefined);
  },
  async evidenceFiles() {
    return new SqliteFileRefStore(getDb).listAll();
  },
  /**
   * P11-C49 (coordinator, 2026-12-29): files still waiting to upload whose record has a change the server refused for
   * good — they are not sent while that change is on the phone (correct it and send again, or remove it). File id →
   * the record (entity + id) the person opens to deal with it.
   */
  async filesBehindRefusal(): Promise<Map<string, FileHeldBy>> {
    // Review of 86b1d3c (7): also a change in conflict or one the person can fix (it waits for them too), told apart.
    const held = new Map<string, Omit<FileHeldBy, 'name'>>();
    for (const o of await engine.listOperations()) {
      if ((o.status !== 'FAILED' && o.status !== 'CONFLICT') || handedOver(o)) continue;
      const kind: FileHeldBy['kind'] = o.status === 'CONFLICT' ? 'CONFLICT' : refusedForGood(o) ? 'REFUSED' : 'FIXABLE';
      const prev = held.get(o.entityId);
      if (!prev || (prev.kind !== 'REFUSED' && kind === 'REFUSED')) held.set(o.entityId, { entity: o.entity, entityId: o.entityId, kind });
    }
    const out = new Map<string, FileHeldBy>();
    if (!held.size) return out;
    const names = new Map<string, string | null>();
    for (const f of await new SqliteFileRefStore(getDb).listAll()) {
      const owner = ownerOf(f);
      const h = owner ? held.get(owner) : undefined;
      if (f.status !== 'PENDING_UPLOAD' || !owner || !h) continue;
      if (!names.has(owner)) {
        const v = h.entity === 'visit' ? await repos.visits.get(owner).catch(() => null) : null;
        const c = v?.customerId ? await repos.customers.get(v.customerId).catch(() => null) : null;
        names.set(owner, (c as { name?: string } | null)?.name ?? null);
      }
      out.set(f.id, { ...h, name: names.get(owner) ?? null });
    }
    return out;
  },
  /**
   * What "Remove" of a refused change deletes for good (with the changes that wait on it): its photos / files not on
   * the server, and whether it carried typed notes. Said in the question before (coordinator, 2026-12-29).
   */
  async unsendableLoss(operationId: string): Promise<{ files: number; notes: boolean }> {
    const all = await engine.listOperations();
    const op = all.find((o) => o.operationId === operationId);
    if (!op) return { files: 0, notes: false };
    const removed = [op, ...(await engine.dependentsOf(operationId))];
    const ids = new Set(removed.map((r) => r.operationId));
    const orphaned = new Set<string>();
    for (const r of removed) if (all.every((o) => o.entityId !== r.entityId || o.status === 'SYNCED' || ids.has(o.operationId))) orphaned.add(r.entityId);
    const files = filesOfRemovedOps(await new SqliteFileRefStore(getDb).listAll(), removed.map((r) => r.payload), orphaned);
    // Review of 86b1d3c (1): typed text anywhere in the change (a follow-up's note, an issue's description, a reason).
    const TEXT_KEYS = new Set(['notes', 'note', 'comment', 'remarks', 'remark', 'description', 'reason', 'progressNote']);
    // Review of dc7fe09 (4): form answers stay as a draft when the change goes (keepFormAnswers) — not looked at.
    const typedIn = (v: unknown, depth = 0): boolean =>
      depth < 6 && !!v && typeof v === 'object' &&
      Object.entries(v as Record<string, unknown>).some(([k, x]) => k !== 'form' && ((TEXT_KEYS.has(k) && typeof x === 'string' && x.trim().length > 0) || typedIn(x, depth + 1)));
    const notes = removed.some((r) => typedIn(r.payload));
    return { files: files.length, notes };
  },

  // ---------- PHASE10 N.9: capture → process → store → hash (core/media/capture.ts) ----------
  /** null = cancelled. Throws DevicePermissionError / CaptureRefused (the screen explains both). */
  async captureMedia(req: CaptureRequest): Promise<NewFileRef | null> {
    const purposes = await cachedPurposes();
    if (get().online) void refreshPurposes(purposes);
    return captureMedia(req, { native: native(), uuid, purposes: purposes?.data ?? null });
  },

  // ---------- PHASE10 N.11: online reads of the field screens, last good copy kept (works offline) ----------
  myLeave: () => cachedRead('leave', canUseLeave(get().bootstrap), () => api.myLeave(), parseMobileLeave),
  async leavePreview(q: LeavePreviewQuery): Promise<LeavePreview> {
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Offline', true);
    return api.leavePreview(q);
  },
  expensePolicy: (date: string) => cachedRead(`expensePolicy:${date}`, canViewExpenses(get().bootstrap), () => api.expensePolicy(date), parseExpensePolicy),
  expenseDistance: (date: string) =>
    cachedRead(`expenseDistance:${date}`, canViewExpenses(get().bootstrap), () => api.expenseDistance(date), (r) => parseWith(expenseDistanceSchema, r)),
  daySummary: (date: string) => cachedRead(`daySummary:${date}`, true, () => api.daySummary(date), (r) => parseWith(daySummarySchema, r)),
  attendanceHistory: (month: string) => cachedRead(`attendanceHistory:${month}`, true, () => api.attendanceHistory(month), (r) => (Array.isArray(r) ? parseAttendanceHistory(r) : null)),
  /**
   * Simulator round 5 L3: a correction of `date` already asked for — SENDING (on this phone, not sent yet) or PENDING
   * (waiting for approval) — or null. The server takes one pending correction per day, so a second is not offered.
   */
  /**
   * A correction of `date` waiting (SENDING: still on the phone; PENDING: with the server), else REJECTED when the
   * requests of that date were all turned down (simulator round 6 L2: said, and a new one offered), else null.
   */
  async correctionWaitingFor(date: string): Promise<'SENDING' | 'PENDING' | 'REJECTED' | null> {
    const unsent = new Set((await engine.listOperations()).filter((o) => o.entity === 'attendance_correction' && o.op === 'CREATE' && o.status !== 'SYNCED' && !(o.status === 'FAILED' && isFinalRefusal(o))).map((o) => o.entityId));
    let found: 'SENDING' | 'PENDING' | null = null;
    let rejected = false;
    let approved = false;
    for (const r of await repos.fieldRecords.list('attendance_correction')) {
      if (r.record.date !== date) continue;
      if (unsent.has(r.id)) return 'SENDING';
      const st = typeof r.record.status === 'string' ? r.record.status : null;
      if (st === 'PENDING') found = 'PENDING';
      // only the requests that give the day its times (a day marked present by the manager is no answer to them)
      if (!correctionState(r.record).givesCheckIn) continue;
      if (st === 'REJECTED') rejected = true;
      if (st === 'APPROVED') approved = true;
    }
    return found ?? (rejected && !approved ? 'REJECTED' : null);
  },
  /**
   * Review of 7eb7d14 (8): the newest request for a day's check-out (MISSED_CHECK_OUT, or any with a check-out time) as
   * the person's card shows it — on its way, waiting, or decided (with the decision's comment and who gave it).
   */
  async checkOutCorrectionFor(date: string): Promise<{ state: 'SENDING' | 'PENDING' | 'REJECTED' | 'APPROVED'; comment: string | null; by: string | null } | null> {
    const unsent = new Set((await engine.listOperations()).filter((o) => o.entity === 'attendance_correction' && o.op === 'CREATE' && o.status !== 'SYNCED' && !(o.status === 'FAILED' && isFinalRefusal(o))).map((o) => o.entityId));
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    const rows = (await repos.fieldRecords.list('attendance_correction'))
      .filter((r) => r.record.date === date)
      .filter((r) => r.record.kind === 'MISSED_CHECK_OUT' || !!str(r.record.requestedCheckOutAt) || !!str((r.record.requested as { checkOutAt?: unknown } | null | undefined)?.checkOutAt))
      .sort((a, b) => String(b.record.createdAt ?? '').localeCompare(String(a.record.createdAt ?? '')));
    if (rows.some((r) => unsent.has(r.id))) return { state: 'SENDING', comment: null, by: null };
    if (rows.some((r) => r.record.status === 'PENDING')) return { state: 'PENDING', comment: null, by: null };
    const last = rows.find((r) => ['PENDING', 'REJECTED', 'APPROVED'].includes(String(r.record.status)));
    if (!last) return null;
    return { state: last.record.status as 'PENDING' | 'REJECTED' | 'APPROVED', comment: str(last.record.decisionComment), by: str(last.record.decidedByName) };
  },
  /** Simulator round 6 L2: a correction shown as waiting is read again now (online), so a decision is seen at once. */
  async refreshCorrections(): Promise<void> {
    if (!get().online || !canRequestCorrection(get().bootstrap)) return;
    await actions.myCorrections().catch(() => undefined);
    await reconcileTrackingHold().catch(() => undefined);
  },
  async myCorrections() {
    const r = await cachedRead('corrections', canRequestCorrection(get().bootstrap), () => api.myCorrections(), (x) => (Array.isArray(x) ? parseCorrections(x) : null));
    // Code review re-check P2: the server's rows are kept with the phone's own (field_records), so a decision is known
    // to the rules that use it (held location points) — never over a request with changes still waiting to be sent.
    if (!r.error && r.cached) await storeCorrections(r.cached.data).catch(() => undefined);
    return r;
  },
  /**
   * Code review re-check P1: the check-in a queued visit action waits for before it is sent (the Sync card says so),
   * with its date; null when it waits for none.
   */
  async checkInWaits(ops: readonly OutboxOperation[]): Promise<Record<string, { date: string | null }>> {
    await loadServerDays().catch(() => undefined);
    const byId = new Map(ops.map((o) => [o.operationId, o]));
    const out: Record<string, { date: string | null }> = {};
    for (const o of ops) {
      if (o.status !== 'QUEUED') continue;
      const w = visitWaitsFor(o, ops);
      const ci = w ? byId.get(w) : null;
      if (ci) out[o.operationId] = { date: typeof ci.payload.date === 'string' ? ci.payload.date : null };
    }
    return out;
  },
  /**
   * Simulator round 6 R2: refused changes that wait for a day's correction — the day's check-in refused for good in a
   * way a correction fixes, with a correction waiting or still allowed for that date (the same rule that keeps the
   * day's points, core/tracking/holds.ts). GOES: a visit step refused ATTENDANCE_REQUIRED / DAY_CHECKED_OUT inside such
   * a day, or held DEPENDENCY_REFUSED on one (directly on the check-in for a visit step; through a visit step for a
   * completion, task, form, claim …): it goes again by itself once the server has the day (requeueAfterDayCheckIn and
   * the engine's release of what waited on it). DAY: a change of the day itself (a break, field work) held on the
   * check-in: a correction carries only the times, so it never goes by itself — but it is not removed while the
   * correction may still come (the Sync card says so). `settled`: refused check-ins whose day the server now has (the
   * correction was applied) and whose waiting changes are only that day's own: the Sync card offers to remove them.
   */
  async correctionWaits(ops: readonly OutboxOperation[]): Promise<CorrectionWaits> {
    const checkIns = ops.filter((o) => o.entity === 'attendance' && o.op === 'CREATE' && o.status !== 'SYNCED' && typeof o.payload.checkInAt === 'string');
    if (!checkIns.some((o) => o.status === 'FAILED')) return { waits: {}, settled: [], applied: {}, corrected: [], keepsCheckOut: [], earlier: {} };
    const dates = checkIns.map((o) => String(o.payload.date ?? '')).filter(Boolean).sort();
    const [rows, days] = await Promise.all([
      repos.fieldRecords.list('attendance_correction').catch(() => []),
      dates.length ? repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, dates[0]!).catch(() => []) : Promise.resolve([]),
    ]);
    const serverDates = new Set(days.map((d) => d.date));
    const held = new Set(
      trackingHolds(ops, correctionStatesOf(ops, rows), serverDates, get().trackingConfig?.rawRetentionDays ?? null, Date.now(), correctionOpenOn())
        .filter((h) => h.reason === 'CORRECTION')
        .map((h) => h.date),
    );
    const byId = new Map(ops.map((o) => [o.operationId, o]));
    const heldDate = (o: OutboxOperation) => (o.entity === 'attendance' && o.op === 'CREATE' && o.status === 'FAILED' && held.has(String(o.payload.date ?? '')) ? String(o.payload.date) : null);
    const resolve = (o: OutboxOperation, depth: number): { date: string; kind: 'GOES' | 'DAY' } | null => {
      if (depth > 12 || o.status !== 'FAILED') return null;
      const d = (o.lastErrorDetails ?? {}) as { dependsOn?: unknown; reason?: unknown };
      if (o.lastErrorCode === DEPENDENCY_REFUSED) {
        const head = byId.get(typeof d.dependsOn === 'string' ? d.dependsOn : (o.dependsOn ?? ''));
        if (!head) return null;
        const date = heldDate(head);
        if (date) return o.entity === 'visit' ? { date, kind: 'GOES' } : o.entity === 'attendance' && o.entityId === head.entityId ? { date, kind: 'DAY' } : null;
        const up = resolve(head, depth + 1);
        // what follows a visit step goes with it; a day's own change (a break end after its start) stays with the day
        return up && (up.kind === 'GOES' || (o.entity === 'attendance' && o.entityId === head.entityId)) ? up : null;
      }
      if (o.entity === 'visit' && (d.reason === 'ATTENDANCE_REQUIRED' || d.reason === 'DAY_CHECKED_OUT')) {
        const ci = checkIns.filter((c) => String(c.payload.checkInAt) <= o.clientTime).sort((a, b) => (String(a.payload.checkInAt) < String(b.payload.checkInAt) ? -1 : 1)).at(-1);
        const date = ci ? heldDate(ci) : null;
        return date ? { date, kind: 'GOES' } : null;
      }
      return null;
    };
    const waits: Record<string, { date: string; kind: 'GOES' | 'DAY' }> = {};
    for (const o of ops) {
      if (o.status !== 'FAILED' || (o.entity === 'attendance' && o.op === 'CREATE')) continue;
      const w = resolve(o, 0);
      if (w) waits[o.operationId] = w;
    }
    const settledIds = settledCheckIns(ops, days);
    const settledOps = checkIns.filter((o) => settledIds.has(o.operationId));
    // review of f098e13 (blocker): the server has the day but not this check-out — the check-out card asks for it
    const keeps = checkIns.filter((o) => o.status === 'FAILED' && isFinalRefusal(o) && serverDates.has(String(o.payload.date ?? '')) && !settledIds.has(o.operationId) && !!unsentCheckOutOf(o, ops));
    // (4): "the correction was applied" only where a request with times was approved; else "the server has this day"
    const corrected = [...new Set(correctionStatesOf(ops, rows).filter((c) => c.givesCheckIn && c.status === 'APPROVED').map((c) => c.date))];
    // L6: that day's own changes held on such a check-in (check-out, breaks) go with it when it is removed
    const applied: Record<string, string> = {};
    for (const ci of settledOps) {
      const ids = new Set([ci.operationId]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const o of ops) {
          if (o.status === 'FAILED' && o.dependsOn && ids.has(o.dependsOn) && !ids.has(o.operationId)) {
            ids.add(o.operationId);
            applied[o.operationId] = String(ci.payload.date);
            grew = true;
          }
        }
      }
    }
    // Review of f1b789d: the server's day has a check-out, but an earlier one than this phone's — the person chooses
    const earlier: Record<string, EarlierCheckOut> = {};
    for (const o of keeps) {
      const e = earlierCheckOutOf(o, ops, days);
      if (e) earlier[o.operationId] = e;
    }
    return { waits, settled: settledOps.map((o) => o.operationId), applied, corrected, keepsCheckOut: keeps.map((o) => o.operationId), earlier };
  },
  // ---------- PHASE10 N.10: custom records, standalone forms, drafts (§11.2, §3.3) ----------
  /** Published entities (`GET /entities`), last good copy offline. */
  entities: () => cachedRead('entities', canUseRecords(get().bootstrap), () => api.publishedEntities(), parsePublishedEntities),
  /** The phone's last copy of the published entities, without a network call (Sync centre labels, M1). */
  async storedEntities(): Promise<PublishedEntity[]> {
    const kept = await sessionVault.getJSON<{ data: unknown }>(FIELD_READ_PREFIX + 'entities').catch(() => null);
    return (kept ? parsePublishedEntities(kept.data) : null) ?? [];
  },
  /** Online search of an entity's records (other people's records are online only, §11.2). */
  async searchEntityRecords(key: string, search: string | null): Promise<EntityRecordView[]> {
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Offline', true);
    return api.entityRecords(key, { search, limit: 30 });
  },
  /** A record from the server (opened from a search; not kept on the phone). */
  async entityRecord(key: string, id: string): Promise<EntityRecordView> {
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Offline', true);
    return api.entityRecord(key, id);
  },
  /** A record's workflow for the caller (state + available transitions); online only. */
  // ---------- PHASE10 §4 / §11.3 manager mirrors (online; last good copy kept for offline reading) ----------
  teamLive: () => cachedRead('teamLive', teamAllowed(TEAM_LIVE_KEYS), () => api.teamLive(), (r) => parseOr(teamLiveSchema, r)),
  /** §11.9.2 Home card: counts of the whole team (no names, no positions). */
  teamSummary: () => cachedRead('teamSummary', teamAllowed(TEAM_LIVE_KEYS), () => api.teamSummary(), (r) => parseOr(teamSummarySchema, r)),
  /**
   * PHASE11 P2 Team figures: tiles and the first page of people, one copy per period and team. The copy carries the
   * authz version in its key, so a copy from before a role or scope change is never shown (§10 "never after a scope
   * change"). A list that is not open (403 / 404) leaves the tiles standing.
   */
  teamFigures: (q: TeamFiguresQuery) =>
    cachedRead(
      `teamFigures:${get().bootstrap?.authzVersion ?? 0}:${q.period}:${q.teamId ?? ''}`,
      teamAllowed(TEAM_FIGURES_PERMISSIONS),
      async () => {
        const codes = TEAM_FIGURE_CODES_FALLBACK;
        const values = await api.kpiValues(valuesRequest(q, codes));
        const shown = values.items.map((i) => i.code);
        const people = shown.length
          ? await api.kpiBreakdown(peopleRequest(q, shown)).catch((e: unknown) => {
              if (isNoAccess(e)) return null;
              throw e;
            })
          : null;
        return { values, people };
      },
      parseTeamFigures,
    ),
  /** The next page of people (online only, not kept). */
  teamPeoplePage: (q: TeamFiguresQuery, codes: readonly string[], page: number) => online(() => api.kpiBreakdown(peopleRequest(q, codes, page))),
  /** Teams the caller may filter by (§8.2b); online only. */
  teamFilterOptions: (search?: string | null) => online(() => api.filterOptions(teamOptionsQuery(TEAM_FIGURE_CODES_FALLBACK, search))),
  /**
   * PHASE11 P3 calendar (§7.1, §10): the last answer per own month is kept on the phone and shown offline with
   * the time it was read. The authz version is in its key, so a copy from before a role or scope change is never shown;
   * a no-access answer (403 / 404) removes it (cachedRead).
   */
  calendar: (month: string, userId: string | null) =>
    // P3 review P3 (§10): only the own months are kept for offline; another person's calendar is online only, so
    // six colleagues never push the own month out of the kept copies.
    userId && userId !== get().me?.user.id
      ? online(() => api.calendar(calendarQuery(month, userId))).then(
          (raw) => { const data = parseCalendar(raw); return data ? { cached: { data, fetchedAt: Date.now() } } : { cached: null, error: new ApiError('INTERNAL_ERROR', 'Unreadable answer', true) }; },
          (error: unknown) => ({ cached: null, error }),
        )
      : cachedRead(`calendar:${get().bootstrap?.authzVersion ?? 0}:me:${month}`, true, () => api.calendar(calendarQuery(month, null)), parseCalendar),
  /** People the caller may open the calendar or map of (§8.2b); online only. */
  placePeople: (surface: 'CALENDAR' | 'MAP', search?: string | null) => online(() => api.filterOptions(personOptionsQuery(surface, search))),
  /**
   * PHASE11 P3 map layers (§7.2, §10): only the own day is kept on the phone (per day and layers), as the calendar's
   * months; another person's map and the map of the whole team are online only, and copies of them kept by an earlier
   * build are removed (P3 review should 2: colleagues' positions do not stay on the phone). Offline, a kept copy of the
   * same day that holds every asked layer answers with those layers (should 3).
   */
  layerMap: async (layers: readonly MapLayer[], date: string, userId: string | null) => {
    await forgetOthersMaps().catch(() => undefined);
    if (userId !== get().me?.user.id)
      return online(() => api.layerMap(layerMapQuery(layers, date, userId))).then(
        (raw) => {
          const data = parseLayerMap(raw);
          return data ? { cached: { data, fetchedAt: Date.now() } } : { cached: null, error: new ApiError('INTERNAL_ERROR', 'Unreadable answer', true) };
        },
        (error: unknown) => ({ cached: null, error }),
      );
    const prefix = `layerMap:${get().bootstrap?.authzVersion ?? 0}:me:${date}:`;
    const r = await cachedRead(`${prefix}${layers.join(',')}`, true, () => api.layerMap(layerMapQuery(layers, date, userId)), parseLayerMap);
    if (r.cached || !(r.error instanceof ApiError) || r.error.code !== 'NETWORK_ERROR') return r;
    return { cached: await keptMapWith(prefix, layers), error: r.error };
  },
  memberDay: (userId: string, date: string) =>
    cachedRead(`memberDay:${userId}:${date}`, teamAllowed(MEMBER_DAY_KEYS), () => api.teamMemberDay(userId, date), (r) => parseOr(memberDaySchema, r)),
  liveTracking: () => cachedRead('liveTracking', teamAllowed(['gps.live.view']), () => api.liveTracking(), (r) => livePositionsSchema.parse(r)),
  trackingTimeline: (userId: string, date: string) =>
    cachedRead(`timeline:${userId}:${date}`, teamAllowed(['gps.timeline.view']), () => api.trackingTimeline(userId, date), (r) => parseOr(timelineSchema, r)),
  teamExceptions: (status: string | null) =>
    cachedRead(`teamExceptions:${status ?? 'ALL'}`, teamAllowed(EXCEPTION_VIEW_KEYS), () => api.teamExceptions({ status }), (r) => exceptionListSchema.parse(r)),
  teamException: (id: string) => cachedRead(`teamException:${id}`, teamAllowed(EXCEPTION_VIEW_KEYS), () => api.teamException(id), (r) => parseOr(exceptionDetailSchema, r)),
  replanningEvents: () => cachedRead('replanning', teamAllowed(REPLAN_VIEW_KEYS), () => api.replanningEvents({ status: null }), (r) => replanListSchema.parse(r)),
  replanningEvent: (id: string) => cachedRead(`replanningEvent:${id}`, teamAllowed(REPLAN_VIEW_KEYS), () => api.replanningEvent(id), (r) => parseOr(replanDetailSchema, r)),
  teamTasks: (q: TeamTaskQuery) => cachedRead(`teamTasks:${JSON.stringify(q)}`, teamAllowed(TEAM_TASK_KEYS), () => api.teamTasks(q), (r) => teamTaskListSchema.parse(r)),
  teamTask: (id: string) => cachedRead(`teamTask:${id}`, teamAllowed(TEAM_TASK_KEYS), () => api.teamTask(id), (r) => parseOr(teamTaskDetailSchema, r)),
  /**
   * Manager decisions are online-only (like approvals, F.7). `key` is the screen's idempotency key for THIS attempt:
   * a retry after a lost answer reuses it (the server replays), a new decision gets a new key.
   */
  exceptionAction: (id: string, body: ExceptionActionBody, key: string) => online(() => api.exceptionAction(id, body, key)),
  createReplanning: (body: ReplanCreateBody, key: string) => online(() => api.createReplanning(body, key)),
  replanningTransition: (id: string, body: ReplanTransitionBody, key: string) => online(() => api.replanningTransition(id, body, key)),
  createTeamTask: (body: TeamTaskCreateBody, key: string) => online(() => api.createTeamTask(body, key)),
  reassignTeamTask: (id: string, body: { version: number; userId: string; reason: string }, key: string) => online(() => api.reassignTeamTask(id, body, key)),
  teamTaskTransition: (id: string, body: TeamTaskTransitionBody, key: string) => online(() => api.teamTaskTransition(id, body, key)),
  teamTaskComment: (id: string, body: string, key: string) => online(() => api.teamTaskComment(id, { body }, key)),
  // ---------- PHASE10 §11.9: customer page, task thread, my form submissions ----------
  /** Pictures with short-lived links: online only, handed to the open screen and never kept. */
  customerPhotos: (id: string): Promise<CustomerPhoto[]> => online(() => api.customerPhotos(id)),
  /** Pictures of this customer still waiting to upload from this phone. */
  async waitingCustomerPhotos(id: string): Promise<{ id: string; uri: string; failed: boolean }[]> {
    return (await new SqliteFileRefStore(getDb).listAll())
      .filter((f) => f.parentType === 'customer' && f.parentId === id && f.status !== 'UPLOADED' && f.status !== 'LOCAL_MISSING' && f.mime.startsWith('image/'))
      .map((f) => ({ id: f.id, uri: resolveUri(f.localUri), failed: f.status === 'FAILED' }));
  },
  /** First page kept for offline; older pages are read when asked for. */
  customerTimeline: (id: string) =>
    cachedRead(`customerTimeline:${id}`, canViewCustomerActivity(get().bootstrap), () => api.customerTimeline(id), (r) => parseOr(customerTimelineSchema, r)),
  moreCustomerTimeline: (id: string, cursor: string) => online(() => api.customerTimeline(id, cursor)),
  /** A task I see with its comments. Comments this phone sent before the answer are in it: their local copies go. */
  async taskThread(id: string) {
    const sent = (await commentQueue.all().catch(() => [])).filter((c) => c.taskId === id && c.state === 'SENT').map((c) => c.id);
    const res = await cachedRead(`taskThread:${id}`, canViewTasks(get().bootstrap), () => api.taskThread(id), (r) => parseOr(teamTaskDetailSchema, r));
    if (res.cached && !res.error && sent.length) await commentQueue.forgetSent(sent).catch(() => undefined);
    return res;
  },
  async queuedComments(taskId?: string): Promise<QueuedComment[]> {
    const all = await commentQueue.all();
    return taskId ? all.filter((c) => c.taskId === taskId) : all.filter((c) => c.state !== 'SENT');
  },
  /** Saved on the phone first, sent with the next sync (at once when online). */
  async addTaskComment(taskId: string, body: string) {
    if (!canViewTasks(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false);
    if (!body.trim()) return;
    await commentQueue.add(taskId, body.trim());
    await afterLocalWrite();
  },
  /**
   * Round 5 (6) / round 6 (1c): the person confirmed the reset of an app storage that cannot be opened. Directly before
   * it the file is opened once more: it opens → nothing is deleted (OPENS_AGAIN); it fails for any reason but an
   * unreadable file (key store locked, key missing or changed, busy, full …) → nothing is deleted (NOT_DELETED). Only
   * then is the file itself deleted (destroyDatabase): wipeDatabase would have to open it first. What only it held is
   * gone (unsent changes, photos waiting to upload, positions, drafts, comments, and — round 6 (5) — queued profile
   * confirmations, consents and disclosure answers). The session ends (its profile copy
   * was in the file): the person signs in again. Does nothing unless offered.
   */
  async resetUnreadableDatabase(): Promise<DbResetOutcome> {
    const { dbUnreadable, dbKeyGone } = get();
    if (!dbUnreadable && !dbKeyGone) return 'NOT_OFFERED';
    const again = await tryOpenAgain();
    if (again.opened) {
      // round 6b: the key is there again (or the file reads again): nothing is deleted
      set((s) => ({ dbUnreadable: false, dbKeyGone: false, dataVersion: s.dataVersion + 1 }));
      // simulator report 1, F6: the session behind the storage message is read again now (the message goes)
      if (get().storageUnavailable) await actions.retryStart().catch(() => undefined);
      return 'OPENS_AGAIN';
    }
    // only for the reason that was offered, found again right now
    const confirmed = (dbUnreadable && again.kind === 'UNREADABLE_FILE') || (dbKeyGone && again.kind === 'KEY_GONE');
    if (!confirmed) return 'NOT_DELETED';
    await destroyDatabase();
    await wipeLocalEvidence(); // their references were in the file: the photos can never be sent now
    set((s) => ({ dbUnreadable: false, dbKeyGone: false, dataVersion: s.dataVersion + 1 }));
    // Simulator report 1, F3 / F7: also a session that could not be read (unknown, behind the storage message) ends —
    // its tokens and session keys (the app lock among them) go, and the message ("still signed in, nothing deleted")
    // is no longer true: it goes too, straight to a clean sign-in.
    if (get().session !== 'signedOut') await actions.logout(false);
    await kv.removeItem(KEYS.storageUnavailableStarts).catch(() => undefined);
    set({ session: 'signedOut', storageUnavailable: false, storageHint: false, storageAtSignIn: false, locked: false });
    return 'RESET';
  },
  /** Third review of 12f7f38 (9): a profile correction request that could not be confirmed for about a day. */
  async unconfirmedProfileCorrection(): Promise<{ since: number; fields: string[] } | null> {
    const q = await readQueued<QueuedProfileConfirm>(KEYS.pendingProfileConfirm, get().me?.user.id).catch(() => null);
    return q && profileAwaitsDecision(q, Date.now()) ? { since: q.unknownSince!, fields: [...(q.correction?.fields ?? [])] } : null;
  },
  /** The person chose to send it again (it may then be there twice): sent as new, with a new key. */
  async resendProfileCorrection() {
    const userId = get().me?.user.id;
    const q = await readQueued<QueuedProfileConfirm>(KEYS.pendingProfileConfirm, userId);
    if (!q || !userId) return;
    // Review of 86b1d3c (8): an entry queued by an older build has no clientId — it gets one now (kept from here on).
    await writeQueued(KEYS.pendingProfileConfirm, userId, { ...q, clientId: q.clientId ?? uuid(), unknownSince: null, idempotencyKey: uuid() });
    set((s) => ({ dataVersion: s.dataVersion + 1 }));
    await actions.flushProfileConfirm();
  },
  /** The person removes it from the phone; the profile as the server has it decides again at the next read. */
  async discardProfileCorrection() {
    await removeQueued(KEYS.pendingProfileConfirm);
    set((s) => ({ profileConfirmQueued: false, dataVersion: s.dataVersion + 1 }));
    // Round 5 (7): offline (or the read fails) /auth/me decides at the next refresh — flushProfileConfirm, which runs at
    // every start, reconnect and sync, reads it then.
    await kv.setItem(KEYS.profileRecheck, '1');
    await recheckProfileAfterRemoval();
  },
  /**
   * P11-C49: the person has read that their work on a handed-over visit went to the office. It stays listed (marked
   * seen) until its files are sent, then goes from the phone (logged).
   */
  async markHandedOverSeen(operationId: string): Promise<void> {
    const op = await outboxStore.get(operationId);
    if (!op || !handedOver(op) || handedOverSeen(op)) return;
    await outboxStore.update(operationId, { lastErrorDetails: { ...(op.lastErrorDetails ?? {}), seenAt: new Date().toISOString() }, updatedAt: Date.now() });
    await settleHandedOver().catch(() => 0);
    await afterLocalWrite();
  },
  /** P11-C49: work refused after a hand-over that I sent or that concerns my visit (first page, kept for offline). */
  handoverConflicts: () =>
    cachedRead('handoverConflicts', isModuleEnabled(get().bootstrap?.modules, 'visits') && can(get().bootstrap, 'visits.view'), () => api.handoverConflicts(), parseHandoverConflicts) as Promise<{ cached: CachedRead<HandoverConflict[]> | null; error?: unknown }>,
  async retryTaskComment(id: string) {
    await commentQueue.retry(id);
    await afterLocalWrite();
  },
  async discardTaskComment(id: string) {
    await commentQueue.discard(id);
    set((s) => ({ dataVersion: s.dataVersion + 1 }));
  },
  /** First page kept for offline; the ones on this phone are merged in by `submissionRows`. */
  mySubmissions: () => cachedRead('mySubmissions', canFillForms(get().bootstrap), () => api.mySubmissions(), (r) => parseOr(mySubmissionPageSchema, r)),
  moreSubmissions: (cursor: string) => online(() => api.mySubmissions(cursor)),
  async submissionRows(server: readonly MySubmission[]): Promise<SubmissionRow<LocalSyncInfo>[]> {
    const local = (await actions.fieldRecordsWithSync('form_submission')).flatMap(({ row, sync }) => {
      const item = localSubmission(row.record, row.id);
      return item ? [{ item, sync }] : [];
    });
    return mergeSubmissions(server, local);
  },
  approvalsBulk: (body: ApprovalBulkBody, key: string) => online(() => api.approvalsBulk(body, key)),
  approvalDelegations: () => cachedRead('delegations', canViewApprovals(get().bootstrap), () => api.approvalDelegations(), (r) => (Array.isArray(r) ? (r as Delegation[]) : null)),
  createDelegation: (body: DelegationBody, key: string) => online(() => api.createDelegation(body, key)),
  /**
   * PHASE10 §4 "Join visit": queued offline as sync `visit` ACTION `join` (the server checks `visit.joint.create`,
   * scope and NOT_JOINABLE; its answer brings the visit to this phone as a read-only JOINT copy).
   */
  async joinVisit(visitId: string, loc: Coords | null) {
    if (!hasAnyPermission(get().bootstrap, ['visit.joint.create'])) throw new ApiError('FORBIDDEN', 'You may not join visits', false, { permission: 'visit.joint.create' });
    if (await pendingTechnical(visitId, 'join')) return;
    await engine.enqueue({ entity: 'visit', entityId: visitId, op: 'ACTION', action: 'join', payload: loc ? { lat: loc.lat, lng: loc.lng, ...positionEvidence(loc) } : {}, baseVersion: null });
    await afterLocalWrite();
  },
  /** "Leave joint" (screen 21): my participation ends; the visit stays the owner's. */
  async leaveJointVisit(visitId: string, loc: Coords | null) {
    if (await pendingTechnical(visitId, 'leave_joint')) return;
    await engine.enqueue({ entity: 'visit', entityId: visitId, op: 'ACTION', action: 'leave_joint', payload: loc ? { lat: loc.lat, lng: loc.lng, ...positionEvidence(loc) } : {}, baseVersion: null });
    await afterLocalWrite();
  },
  /** Join / leave ops still on this phone (waiting, failed or refused), by visit id — shown on member day / visit. */
  async technicalVisitOps(): Promise<Record<string, { action: string; status: string; errorCode: string | null; reason: string | null }>> {
    const out: Record<string, { action: string; status: string; errorCode: string | null; reason: string | null }> = {};
    // Oldest first: the newest change of a visit is the one left in `out` (code review 3 A: listAll is newest first).
    for (const o of (await engine.listOperations()).sort((a, b) => a.seq - b.seq)) {
      if (o.entity !== 'visit' || o.op !== 'ACTION' || (o.action !== 'join' && o.action !== 'leave_joint') || o.status === 'SYNCED') continue;
      out[o.entityId] = { action: o.action, status: o.status, errorCode: o.lastErrorCode ?? null, reason: ((o.lastErrorDetails as { reason?: string } | null)?.reason) ?? null };
    }
    return out;
  },
  async recordWorkflow(key: string, id: string): Promise<RecordWorkflow> {
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Offline', true);
    return api.recordWorkflow(key, id);
  },
  /** CREATE (offline): the record id is made here; files (FORM_FILE) go after the record. Returns the id. */
  async createEntityRecord(entityKey: string, data: Record<string, unknown>, files: readonly NewFileRef[] = []): Promise<string> {
    if (!canUseRecords(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: `entity.${entityKey}.create` });
    const id = uuid();
    await queueFieldOp(entityRecordCreateOp(id, entityKey, data, new Date().toISOString()), filesFor(files, data, 'entity_record', id));
    await actions.discardDraft(draftKey('record', entityKey, 'new'));
    return id;
  },
  /** UPDATE of the changed keys against the stored version (a pending approval / newer server copy → CONFLICT, kept visible). */
  async updateEntityRecord(id: string, data: Record<string, unknown>, files: readonly NewFileRef[] = [], base: DraftBase | null = null): Promise<boolean> {
    const row = await repos.fieldRecords.get('entity_record', id);
    if (!row) throw new ApiError('NOT_FOUND', 'Record not on this phone', false);
    // Review M4: diff against (and send the version of) the copy the edit started from, not today's local copy.
    const before = base?.values ?? (row.record.data as Record<string, unknown> | undefined) ?? {};
    const changed = changedKeys(before, data);
    if (!Object.keys(changed).length) return false;
    // Code review 3 B1 (same pattern as a claim): a record the server never took (its CREATE refused — nothing stored)
    // goes again as a fresh CREATE with the whole record; the refused operations close in the same transaction, after
    // the new one was built. An UPDATE would wait on the refused CREATE for ever.
    const unsent = await engine.unsyncedOpsFor(id);
    const refusedCreate = row.version == null && !unsent.some((o) => o.op === 'CREATE' && o.status !== 'FAILED') && unsent.some((o) => o.status === 'FAILED');
    if (refusedCreate) {
      const whole = { ...((row.record.data as Record<string, unknown> | undefined) ?? {}), ...changed };
      const created = typeof row.record.createdAt === 'string' ? row.record.createdAt : new Date().toISOString();
      await queueFieldOp(entityRecordCreateOp(id, String(row.record.entityKey ?? ''), whole, created), filesFor(files, changed, 'entity_record', id), () => engine.closeForRecreate(unsent));
    } else {
      await queueFieldOp(entityRecordUpdateOp(id, base ? base.version : row.version, changed, row.record), filesFor(files, changed, 'entity_record', id));
    }
    await actions.discardDraft(draftKey('record', String(row.record.entityKey ?? ''), id));
    return true;
  },
  async transitionEntityRecord(id: string, transitionKey: string, comment?: string | null) {
    const row = await repos.fieldRecords.get('entity_record', id);
    await queueFieldOp(entityRecordTransitionOp(id, row?.version ?? null, transitionKey, comment));
  },
  /** Published form by key: the stored copy unless the bootstrap lists a newer version (then refetched online). */
  async formFor(key: string): Promise<PublishedFormView | null> {
    const listed = get().bootstrap?.forms?.find((f) => f.key === key) ?? null;
    const stored = await repos.forms.get(key).catch(() => null);
    const fresh = stored && (!listed || stored.version >= listed.version);
    if (stored && (fresh || !get().online)) return parseWith(publishedFormSchema, { ...stored, key, labels: stored.labels ?? {} });
    if (!get().online) return null;
    try {
      const form = await fetchPublished(key);
      await repos.forms.put(form, get().bootstrap?.tenant.configVersion ?? null);
      return parseWith(publishedFormSchema, form);
    } catch {
      return stored ? parseWith(publishedFormSchema, { ...stored, key, labels: stored.labels ?? {} }) : null;
    }
  },
  /** Standalone / entity form submission (offline CREATE). Returns the submission id. */
  async submitForm(formKey: string, formVersion: number | null, values: Record<string, unknown>, context: FormContext = {}, files: readonly NewFileRef[] = []): Promise<string> {
    if (!canFillForms(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: 'form.submission.create' });
    const id = uuid();
    await queueFieldOp(formSubmissionOp(id, formKey, formVersion, values, context, new Date().toISOString()), filesFor(files, values, 'form_submission', id));
    await actions.discardDraft(draftKey('form', formKey, context.recordId ?? context.customerId ?? 'new'));
    return id;
  },
  /** Draft of a form being filled (values + captured files), in the encrypted DB; survives an app kill (§3.3). */
  /**
   * Review M4: a draft of an existing record keeps the copy it started from (`base`: version + values), so a draft
   * restored after the server copy moved on is diffed against what the person actually changed and sent with the
   * old baseVersion — the server answers CONFLICT and the person sees it, nothing is silently overwritten.
   */
  async saveDraft(key: string, values: Record<string, unknown>, files: readonly NewFileRef[], base: DraftBase | null = null) {
    await repos.fieldRecords.put({ entity: DRAFT_ENTITY, id: key, dataset: DRAFT_ENTITY, version: null, record: { values, files: [...files], savedAt: Date.now(), ...(base ? { base } : {}) } });
  },
  async loadDraft(key: string): Promise<{ values: Record<string, unknown>; files: NewFileRef[]; savedAt: number; base: DraftBase | null } | null> {
    const row = await repos.fieldRecords.get(DRAFT_ENTITY, key).catch(() => null);
    if (!row) return null;
    const r = row.record as { values?: Record<string, unknown>; files?: NewFileRef[]; savedAt?: number; base?: DraftBase };
    const base = r.base && typeof r.base === 'object' && r.base.values && typeof r.base.values === 'object' ? { version: typeof r.base.version === 'number' ? r.base.version : null, values: r.base.values } : null;
    return { values: r.values ?? {}, files: Array.isArray(r.files) ? r.files : [], savedAt: r.savedAt ?? 0, base };
  },
  /** Review 2 #20: after a sync — drafts of visits / plans that closed are removed (the Sync screen says how many). */
  pruneDeadDrafts: () => pruneDeadDrafts(),
  async discardDraft(key: string) {
    await repos.fieldRecords.remove(DRAFT_ENTITY, key).catch(() => undefined);
  },
  /**
   * P11-M71: drafts typed for visits that are not on this phone any more (handed to somebody else, or no longer sent),
   * newest first. A visit that came back is the draft's owner again: it leaves this list (and what was kept about it
   * goes). Nothing here is sent or deleted by itself.
   */
  async leftVisitDrafts(): Promise<LeftDraft[]> {
    const [left, drafts] = await Promise.all([repos.fieldRecords.list(VISIT_LEFT_ENTITY), repos.fieldRecords.list(DRAFT_ENTITY)]);
    const out: LeftDraft[] = [];
    const byVisit = new Map(left.map((row) => [row.id, row]));
    const listed = new Set<string>();
    for (const d of drafts) {
      const k = leftDraftKind(d.id);
      const visitId = visitOfDraft(d.id);
      if (!k || !visitId || (await repos.visits.get(visitId))) continue;
      listed.add(visitId);
      const savedAt = (d.record as { savedAt?: unknown }).savedAt;
      out.push({ ...parseVisitLeft(visitId, byVisit.get(visitId)?.record), draftKey: d.id, kind: k.kind, formKey: k.formKey, savedAt: typeof savedAt === 'number' ? savedAt : null });
    }
    for (const row of left) if (!listed.has(row.id)) await repos.fieldRecords.remove(VISIT_LEFT_ENTITY, row.id).catch(() => undefined);
    return out.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  },
  /** P11-M71: one such draft, read only; null when it is gone or its visit is back (then it opens on the visit). */
  async leftVisitDraft(key: string): Promise<(LeftDraft & { values: Record<string, unknown>; files: NewFileRef[] }) | null> {
    const entry = (await actions.leftVisitDrafts()).find((d) => d.draftKey === key);
    const draft = entry ? await actions.loadDraft(key) : null;
    return entry && draft ? { ...entry, values: draft.values, files: draft.files } : null;
  },
  /** P11-M71: "Discard" (after the question): the draft and what was kept about its visit go; logged. Offline too. */
  async discardLeftVisitDraft(key: string): Promise<boolean> {
    const entry = (await actions.leftVisitDrafts()).find((d) => d.draftKey === key);
    if (!entry) return false;
    await actions.discardDraft(key);
    await syncRepos.opLog
      .add('DISCARDED_LEFT_DRAFT', { operationId: `left-draft:${key}`, entity: 'visit', entityId: entry.visitId, payload: { draftKey: key, kind: entry.kind } }, { userId: get().bootstrap?.user.id ?? null })
      .catch(() => undefined);
    if (!(await actions.leftVisitDrafts()).some((d) => d.visitId === entry.visitId)) await repos.fieldRecords.remove(VISIT_LEFT_ENTITY, entry.visitId).catch(() => undefined);
    set((s) => ({ dataVersion: s.dataVersion + 1 }));
    return true;
  },
  /** Field records of an entity with their local sync state (waiting / failed / conflict stay visible). */
  async fieldRecordsWithSync(entity: string): Promise<{ row: FieldRecordRow; sync: LocalSyncInfo | null }[]> {
    const [rows, ops] = await Promise.all([repos.fieldRecords.list(entity), engine.listOperations()]);
    const info = syncInfoById(ops.filter((o) => o.entity === entity));
    return rows.map((row) => ({ row, sync: info.get(row.id) ?? null }));
  },
  async fieldRecordWithSync(entity: string, id: string): Promise<{ row: FieldRecordRow | null; sync: LocalSyncInfo | null }> {
    const [row, ops] = await Promise.all([repos.fieldRecords.get(entity, id), engine.unsyncedOpsFor(id)]);
    return { row, sync: ops.length ? syncInfoOf(ops) : null };
  },
  /** My recent actions on this phone (activity history, last 30 days). */
  async activity(): Promise<ActivityRow[]> {
    return activityRows(await engine.listOperations(), Date.now());
  },

  /**
   * Check in (offline). PHASE10 N.9: an optional selfie (ATTENDANCE_SELFIE, front camera) goes as `selfieFileId`; its
   * upload waits for this CREATE. Policy `attendance.selfieRequired` + `selfieMissingAction: BLOCK` is asked on the
   * screen before this runs (the server refuses EVIDENCE_REQUIRED { missing: ['selfie'] } otherwise).
   */
  async attendanceCheckIn(loc: Coords | null, selfie: NewFileRef | null = null) {
    assertFieldAction('attendance.mark');
    // P10-S1: an earlier day still open (night shift / left open past midnight) is checked out first — the server
    // refuses CONFLICT OPEN_DAY_EXISTS otherwise; never a silent return.
    const { day: working, today, carried } = await actions.workingDay();
    // P11-M128: after midnight, for the shift that began yesterday: its day (the next night is then free)
    const late = carried ? null : await actions.lateShift();
    const existing = late ? late.day : working;
    const date = late?.date ?? today;
    if (carried && existing) throw new ApiError('CONFLICT', 'Check out of your earlier day first', false, { reason: 'OPEN_DAY_EXISTS', date: existing.date, dayId: existing.id });
    if (existing?.checkInAt) throw new ApiError('INVALID_TRANSITION', 'Already checked in', false, { reason: existing.checkOutAt ? 'ALREADY_CHECKED_OUT' : 'ALREADY_CHECKED_IN', date: existing.date });
    // Simulator round 4 H1: a row of today without a check-in is the server's placeholder (approved leave, a day closed
    // ABSENT / WEEKLY_OFF / HOLIDAY). The check-in is a NEW record (the server refuses an id it already has, and replaces
    // the placeholder with the new record); the placeholder goes from the phone in the same transaction, its leave
    // kept on the new day until the server's copy (which keeps the leave too) arrives. Never the placeholder's id.
    // Code review H1 #5: a day marked present by a correction without times is not a placeholder — the server refuses a
    // check-in over it (MARKED_BY_CORRECTION); the times go into a correction request instead.
    if (existing && !existing.checkInAt && (await repos.attendance.extras(existing.id)).source === 'CORRECTION') {
      throw new ApiError('INVALID_TRANSITION', 'Marked by a correction', false, { reason: 'MARKED_BY_CORRECTION', date: existing.date, dayId: existing.id });
    }
    const placeholder = existing && !existing.checkInAt ? existing : null;
    const placeholderBusy = placeholder ? (await engine.unsyncedOpsFor(placeholder.id)).length > 0 : false;
    const id = uuid();
    // An earlier day's check-out still on this phone goes first (the server would see that day open otherwise).
    // Review 2 #2: only the newest one the server can still take (never a refused / closed-day one: it would hold the
    // check-in for ever).
    const earlierOut = earlierCheckOut(await engine.listOperations(), id);
    // Review of 7eb7d14 (3): the newest stored point at the check-in — an earlier off-duty time ends there by place too
    const lastPointId = await gpsBuffer().newestId().then((n) => n ?? 0, () => null);
    const rec = { id, userId: get().bootstrap?.user.id ?? null, date, checkInAt: new Date().toISOString(), checkInLat: loc?.lat ?? null, checkInLng: loc?.lng ?? null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: null };
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      if (placeholder) {
        const was = await repos.attendance.extras(placeholder.id);
        const leave = typeof was.leaveTypeCode === 'string' && was.leaveTypeCode ? { leaveTypeCode: was.leaveTypeCode } : {};
        if (!placeholderBusy) await repos.attendance.remove(placeholder.id);
        await repos.attendance.upsert(rec);
        await repos.attendance.setExtras(rec.id, { ...leave, replacesDayId: placeholder.id });
      } else await repos.attendance.upsert(rec);
      // PHASE9 §3.3: accuracy / mock flag as evidence (optional; the server applies the policies).
      await engine.enqueue({ entity: 'attendance', entityId: rec.id, op: 'CREATE', payload: { ...omitKey(rec, 'userId'), ...positionEvidence(loc), ...(selfie ? { selfieFileId: selfie.id } : {}) }, baseVersion: null, dependsOn: earlierOut?.operationId ?? null, ...(lastPointId === null ? {} : { localChange: { lastPointId } }) });
      if (selfie) await fileQueue.add({ ...selfie, purpose: 'ATTENDANCE_SELFIE', parentType: selfie.parentType ?? 'attendance_day', parentId: selfie.parentId ?? id, ownerEntityId: selfie.ownerEntityId ?? id });
    });
    if (selfie) await refreshCounts();
    await afterLocalWrite();
    await actions.syncTracking();
  },
  async attendanceCheckOut(loc: Coords | null) {
    assertFieldAction('attendance.mark');
    // P10-S1: the open day may be an earlier one (night shift / left open past midnight); it is the one closed.
    const { day: first } = await actions.workingDay();
    if (!first?.checkInAt) throw new ApiError('INVALID_TRANSITION', 'Not checked in', false, { reason: 'NOT_CHECKED_IN' });
    if (first.checkOutAt) throw new ApiError('INVALID_TRANSITION', 'Already checked out', false, { reason: 'ALREADY_CHECKED_OUT', date: first.date });
    // Simulator round 3 T1: the route ends where the day ends (the OS may still hold the last minute of points).
    await recordTrackingPoint(loc);
    // Phase 11 (gaps of 47f1fda, 2): the newest point at the check-out — if the check-out stays on the phone, only
    // points stored after it are off duty, whatever the clock said
    const lastPointId = await gpsBuffer().newestId().then((n) => n ?? 0, () => null);
    const patch = { checkOutAt: new Date().toISOString(), checkOutLat: loc?.lat ?? null, checkOutLng: loc?.lng ?? null };
    // Review of 7eb7d14 (5): the window closes BEFORE the check-out is saved — an app killed in between never goes on
    // recording a day that is over. Saving the check-out does not depend on it; if the save fails, the window is decided
    // again from the day as it is (still open).
    await saveTrackingWindow({ active: false, until: null, userId: get().bootstrap?.user.id ?? null });
    try {
      // Second review (3): opening the database belongs inside — if it throws, the window is decided again too
      const db = await getDb();
      await db.withTransactionAsync(async () => {
        // Code review H1 #7: the day is read again here, after the position wait — its check-in may have moved to a new id
        // meanwhile (re-key after DUPLICATE); the check-out goes on the id the check-in has now.
        const a = await dayInTransaction(first);
        await repos.attendance.upsert({ ...a, ...patch });
        // Depends on the check-in CREATE reaching the server first.
        const ops = await engine.listOperations();
        const createOp = ops.find((o) => o.entityId === a.id && o.op === 'CREATE' && o.status !== 'SYNCED');
        // Server contract (AttendanceUpdatePayload): checkOut must be true; the server stamps checkOutAt itself.
        const payload = { checkOut: true, checkOutLat: patch.checkOutLat, checkOutLng: patch.checkOutLng, ...positionEvidence(loc) };
        const next = await engine.enqueue({ entity: 'attendance', entityId: a.id, op: 'UPDATE', payload, baseVersion: a.version, dependsOn: createOp?.operationId ?? null, localChange: { ...patch, lastPointId } });
        // Security audit 3 A2: a check-out the server refused as too early is replaced by this one (same transaction);
        // what waited on it (the next day's check-in) now waits on this one.
        const early = ops.filter((o) => o.entityId === a.id && earlyCheckOut(o));
        if (early.length) await engine.closeForRecreate(early, next.operationId);
      });
    } catch (e) {
      await actions.syncTracking().catch(() => undefined);
      throw e;
    }
    await afterLocalWrite();
    await actions.syncTracking();
  },
  /**
   * PHASE10 §11.4 Start field work (S04-457): attendance ACTION `start_field_work { lat, lng, accuracyM?, isMock? }` on
   * the open day, after its check-in reaches the server. Only when policy `attendance.startFieldWorkStep` is on; the
   * tracking window and visit check-ins then wait for it (FIELD_WORK_NOT_STARTED is lifted once it syncs).
   */
  async startFieldWork(loc: Coords | null) {
    assertFieldAction('attendance.mark');
    if (!startFieldWorkStep(get().bootstrap)) throw new ApiError('VALIDATION_FAILED', 'Start field work is off', false, [{ path: 'action', code: 'NOT_ALLOWED' }]);
    const { day: first } = await actions.workingDay();
    if (!first?.checkInAt || first.checkOutAt) throw new ApiError('INVALID_TRANSITION', 'The day is not open', false, { reason: first?.checkOutAt ? 'DAY_CHECKED_OUT' : 'ATTENDANCE_REQUIRED' });
    if ((await repos.attendance.extras(first.id)).fieldWorkStartedAt) return;
    if (!loc) throw new ApiError('VALIDATION_FAILED', 'Location needed', false, [{ path: 'lat', code: 'REQUIRED' }]);
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      // Code review H1 #7: the day as it is now (a re-key may have given its check-in a new id).
      const a = await dayInTransaction(first);
      const extras = await repos.attendance.extras(a.id);
      if (extras.fieldWorkStartedAt) return;
      const fieldWorkStartedAt = new Date().toISOString();
      await repos.attendance.setExtras(a.id, { ...extras, fieldWorkStartedAt });
      const ops = await engine.listOperations();
      const createOp = ops.find((o) => o.entityId === a.id && o.op === 'CREATE' && o.status !== 'SYNCED');
      await engine.enqueue({ entity: 'attendance', entityId: a.id, op: 'ACTION', action: START_FIELD_WORK, payload: { lat: loc.lat, lng: loc.lng, ...positionEvidence(loc) }, baseVersion: a.version, dependsOn: createOp?.operationId ?? null, localChange: { fieldWorkStartedAt } });
    });
    await afterLocalWrite();
    await actions.syncTracking();
  },
  /**
   * PHASE9 §3.3 breaks: ACTION `break_start` | `break_end` on the open day (also one carried past midnight), after its
   * check-in reaches the server. Only when policy `attendance.trackBreaks` is on. Visits, field work and tracking are
   * not changed by a break (the server and policies set no rule for them during a break — P10-MF20).
   */
  async attendanceBreak(kind: 'start' | 'end', loc: Coords | null = null) {
    // One break action at a time: a second tap waits for the first and then sees its break (never two starts).
    return serialBreak(() => recordBreak(kind, loc));
  },
  /** The working day's breaks (server values + this phone's unsent break actions). */
  async dayBreaks(): Promise<BreakState | null> {
    const { day: a } = await actions.workingDay();
    if (!a?.checkInAt) return null;
    return breakState(await repos.attendance.extras(a.id), await engine.listOperations(), { id: a.id, checkOutAt: a.checkOutAt });
  },
  /**
   * A check-out / break sent for a day the server had already closed (automatic check-out): nothing more is needed.
   * CONFLICT → the server's closed day is kept (works offline); a refusal → removed like any refused change.
   */
  async clearClosedDayOp(operationId: string) {
    const op = (await engine.listOperations()).find((o) => o.operationId === operationId);
    if (!op || !closedDayOp(op)) return null;
    if (op.status === 'CONFLICT') return actions.resolveConflict(operationId, 'KEEP_SERVER');
    // Review 2 #3: only this change is closed (server won); what waits on it (the next day's check-in, its visits) is
    // never taken with it — it goes on its own. Works offline; the server's day comes with the next pull.
    await outboxStore.update(operationId, { status: 'SYNCED', resolution: 'SERVER_WON', updatedAt: Date.now() });
    await syncRepos.opLog.add('CLOSED_DAY_CLEARED', op, { userId: get().bootstrap?.user.id ?? null, lastErrorCode: op.lastErrorCode ?? null, details: op.lastErrorDetails ?? null });
    await releaseStuckCheckIns();
    if (get().online) await engine.refetchDataset('attendance').catch(() => undefined);
    await afterLocalWrite();
    if (get().online) void actions.syncNow();
    return null;
  },
  /**
   * P10-S1: the attendance day the actions work on — the latest day still open (a night shift, a day left open past
   * midnight), else today's row (organization day). `carried` = the open day is an earlier date than today.
   */
  async workingDay(): Promise<{ day: WithSync<Attendance> | null; today: string; carried: boolean }> {
    const today = todayStr();
    // Review 2 #1: only my own days (a manager's phone holds the team's too).
    const me = get().bootstrap?.user.id ?? null;
    let open = await repos.attendance.openDay(today, me);
    // P11-M130: a check-in the server refused because the night has its check-in on another date (another phone) opens no
    // day; it stays on its Sync card.
    while (open && open.date < today && (await refusedForAnotherDay(open))) open = await repos.attendance.openDay(addDays(open.date, -1), me);
    if (open) return { day: open, today, carried: open.date < today };
    return { day: await repos.attendance.forDate(today, me), today, carried: false };
  },
  /**
   * P11-M128: the running night shift of the day before, when it has no check-in yet: a check-in now is dated that day.
   * Only for a server that takes it after its day close (else that day would answer DAY_CLOSED), and never over a leave,
   * a day off or a correction of that day (the server keeps those).
   */
  async lateShift(): Promise<{ date: string; until: number; day: WithSync<Attendance> | null } | null> {
    const boot = get().bootstrap;
    if (!serverCan(boot, 'LATE_SHIFT_CHECK_IN')) return null;
    const { day, today } = await actions.workingDay();
    if (day?.checkInAt || (day && (await repos.attendance.extras(day.id)).source === 'CORRECTION')) return null;
    const shift = shiftFromYesterday(parseOrgSettings(boot?.orgSettings), parseOrgCalendar(boot?.calendar), today, orgTimeZone(boot, get().me));
    if (!shift || Date.now() >= shift.until) return null;
    const before = await repos.attendance.forDate(shift.date, boot?.user.id ?? null);
    if (!before) return { ...shift, day: null };
    const x = await repos.attendance.extras(before.id);
    return before.checkInAt || x.source !== 'JOB' || x.leaveTypeCode ? null : { ...shift, day: before };
  },
  /** The working day's field-work start (local copy; the server's record replaces it after sync). */
  async fieldWorkStartedAt(): Promise<string | null> {
    const { day: a } = await actions.workingDay();
    if (!a) return null;
    const v = (await repos.attendance.extras(a.id)).fieldWorkStartedAt;
    return typeof v === 'string' ? v : null;
  },

  // ---------- PHASE10 §2.2 background tracking + GPS buffer ----------
  /** Starts / stops the background tracker from the policy, consent and today's day (idempotent). */
  async syncTracking() {
    const epoch = windowTimerEpoch;
    // Review of e9cbf7b (race R1): decisions run one after the other (inTrackingTurn), so a check-out's stop can never
    // be followed by an older decision that read the day as open. A native call that hangs holds nobody up for good:
    // the caller goes on after the bound, and if the day / session / policy now say "off", recording ends here.
    const done = inTrackingTurn((turn) => decideTracking(epoch, turn));
    if (await settledWithin(done, trackingTurnWaitMs * 2)) return done;
    await trackingTurnTimedOut();
  },
  /** Uploads waiting samples when due (or `force`), in idempotent batches; the buffer keeps anything not answered. */
  async uploadGps(force = false) {
    if (!get().online || get().session !== 'signedIn' || !isModuleEnabled(get().bootstrap?.modules, 'gps_tracking')) return;
    const epoch = sessionEpoch;
    const person = personHere();
    const buffer = gpsBuffer();
    // Send now (the person tapped it): the pause after a failed upload ends.
    // An upload under way is waited for first: its refusal must not set the pause again.
    if (force) {
      await askPersonAgain();
      await buffer.whenIdle();
      await buffer.clearPause();
    }
    // Code review H1 #6: points of days without a check-in on the server stay on the phone (core/tracking/holds.ts).
    await reconcileTrackingHold().catch(() => undefined);
    if (!force && ((await buffer.otherPerson()) || !(await buffer.due()))) return inFront() ? refreshGpsCounts() : undefined;
    let off: string | null = null;
    // Several batches one after the other: none of this person's goes out once someone else is signed in.
    const askedAt = Date.now(); // a consent given from here on is newer than this upload's refusal
    const r = await buffer.upload(withNo(() => get().me?.user.id ?? null, async (b) => {
      if (epoch !== sessionEpoch) throw sessionChanged();
      const answer = await named(person, (whose) => api.trackingBatch({ ...b, ...whose }));
      off = answer.active ? null : answer.inactiveReason;
      return answer;
    }), native().background.provider);
    // Phase 11: behind the screen no heartbeat brings a new policy — the upload's answer does (a new consent is needed,
    // tracking was switched off), and otherwise it is read again with an upload every 15 minutes.
    if (r.stoppedBy instanceof ApiError && r.stoppedBy.code === 'CONSENT_REQUIRED') off = 'CONSENT_REQUIRED';
    const cfg = get().trackingConfig;
    const differsFrom = (c: TrackingConfig | null) => (off === 'CONSENT_REQUIRED' && !needsTrackingConsent(c)) || (off === 'MODE_DISABLED' && backgroundNeeded(c));
    // Asked once per difference: a consent given offline that still waits differs with every upload.
    const difference = differsFrom(cfg) ? [off, cfg?.mode, cfg?.consent?.policyHash, cfg?.consent?.disclosureVersion].join('|') : null;
    const news = difference !== null && difference !== trackingDifference;
    trackingDifference = difference;
    if (news || (!inFront() && !r.stoppedBy && Date.now() - trackingConfigReadAt >= TRACKING_CONFIG_AGAIN_MS)) {
      const reads = trackingConfigReads;
      const refusal = r.stoppedBy;
      void actions.refreshTrackingConfig().then(async (c) => {
        const unread = reads === trackingConfigReads;
        // it could not be read: asked again with the next upload; until then the server's refusal counts
        if (unread || !differsFrom(c)) trackingDifference = null;
        if (unread && news && epoch === sessionEpoch) await noteTrackingOff(off as SwitchedOff, refusal, cfg, askedAt);
      }).catch(() => undefined);
    }
    if (off === 'NOT_CHECKED_IN') void readDayBehindScreen();
    await refreshGpsCounts();
  },
  /**
   * Own samples of the working day on the phone (own map, oldest first). Review 2 no. 18: from its check-in, so a day
   * carried past midnight keeps its start; when there are too many the newest stay, so "latest" is the latest.
   */
  async todaysSamples(): Promise<StoredSample[]> {
    const zone = orgTimeZone(get().bootstrap, get().me);
    const midnight = zonedInstant(todayStr(), '00:00', zone);
    const { day } = await actions.workingDay().catch(() => ({ day: null }));
    if (!day?.checkInAt) return gpsStore().since(midnight, 2000);
    // The server corrects the check-in to its clock; samples carry the phone's. A phone that is behind starts earlier.
    const start = Date.parse(day.checkInAt) + Math.min(0, get().clockOffsetMs ?? 0);
    return gpsStore().since(Number.isFinite(start) ? new Date(start).toISOString() : midnight, 2000);
  },

  async retryOp(operationId: string) {
    await engine.retry(operationId);
    await afterLocalWrite();
  },
  async resolveConflict(operationId: string, choice: 'KEEP_SERVER' | 'KEEP_MINE') {
    const closed = choice === 'KEEP_SERVER' ? ((await engine.listOperations()).find((o) => o.operationId === operationId && o.status === 'CONFLICT') ?? null) : null;
    await engine.resolveConflict(operationId, choice);
    // Review 2 #5: the server's copy won over a completion that asked for a follow-up: it was never asked.
    if (closed) await forgetFollowUp(closed);
    // Review 2 #12: …and the answers of its form are back in the form's draft.
    if (closed) await keepFormAnswers(closed, new Set());
    // Review LOW 9: the server's copy won, so the photos / files only that change carried would upload with no record
    // using them. They go (row + local copy) unless the server's copy, another waiting change or a draft names them.
    if (closed) {
      try {
        const store = new SqliteFileRefStore(syncDb);
        const named = filesOfRemovedOps(await store.listAll(), [closed.payload], new Set());
        if (named.length) {
          const stillNamed = new Set<string>();
          const walk = (v: unknown) => {
            if (typeof v === 'string') stillNamed.add(v);
            else if (Array.isArray(v)) v.forEach(walk);
            else if (v && typeof v === 'object') Object.values(v).forEach(walk);
          };
          walk(closed.serverRecord ?? null);
          for (const o of await engine.listOperations()) if (o.operationId !== closed.operationId && o.status !== 'SYNCED') walk(o.payload);
          const drafts = await draftFileUris();
          const gone = named.filter((f) => !stillNamed.has(f.id) && !drafts.has(resolveUri(f.localUri)));
          for (const f of gone) await store.remove(f.id);
          if (gone.length) wipeEvidenceFiles(nativeFs, gone.map((f) => resolveUri(f.localUri)), { folders: false });
        }
      } catch {
        // without every reference nothing is removed (the start-up sweep keeps waiting files)
      }
    }
    await afterLocalWrite();
  },

  // ---------- Phase 6: configuration, published forms, approvals ----------

  /** Tenant configuration version changed: re-pull masters / terminology, refetch stored published forms. */
  async refreshTenantConfig(configVersion: number | null) {
    if (get().session !== 'signedIn') return null;
    try {
      const result = await refreshTenantConfig(
        {
          exclusive: (fn) => engine.exclusive(fn),
          cursors: new SqliteCursorStore(getDb),
          forms: repos.forms,
          fetchForm: fetchFormOrCustomFields,
          sync: () => (get().online ? actions.syncNow() : Promise.resolve(null)),
        },
        configVersion,
      );
      set((s) => ({ dataVersion: s.dataVersion + 1 }));
      return result;
    } catch {
      return null; // DB / network trouble: the next bump or sync tries again
    }
  },

  /**
   * Fetches the inbox (online) into the phone's cache. Only `box=mine` is fetched: it already holds everything waiting
   * for me, and `delegated` is its subset, classified from each item's `mine.delegatedFrom` / `mine.via` (review M8 —
   * no second, redundant box fetch). Offline → the cached copy stays readable.
   */
  async refreshApprovals(): Promise<{ ok: boolean; error?: unknown }> {
    if (!canViewApprovals(get().bootstrap)) return { ok: false, error: new ApiError('FORBIDDEN', 'Missing permission', false, { permission: 'approval.inbox.view' }) };
    if (!get().online) return { ok: false, error: new ApiError('NETWORK_ERROR', 'Offline', true) };
    try {
      const items: ApprovalSummary[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 20; page++) {
        const res = await api.approvalsInbox({ box: 'mine', cursor, limit: 50 });
        items.push(...res.items);
        cursor = res.nextCursor;
        if (!cursor) break;
      }
      const seen = new Set<string>();
      const entries: { item: ApprovalSummary; box: InboxBox }[] = [];
      for (const item of items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        entries.push({ item, box: inboxBoxOf(item) });
      }
      await repos.approvals.replaceInbox(entries);
      set((s) => ({ dataVersion: s.dataVersion + 1 }));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e };
    }
  },

  /** Fresh detail (online) stored for offline use; the stored copy otherwise. */
  async approvalDetail(id: string): Promise<{ detail: ApprovalDetail | null; error?: unknown }> {
    if (get().online) {
      try {
        const detail = await api.approvalRequest(id);
        await repos.approvals.putDetail(detail, summaryOf(detail));
        set((s) => ({ dataVersion: s.dataVersion + 1 }));
        return { detail };
      } catch (e) {
        const cached = await repos.approvals.get(id);
        return { detail: cached?.detail ?? null, error: e };
      }
    }
    return { detail: (await repos.approvals.get(id))?.detail ?? null };
  },

  /**
   * Approve / reject / return — ONLINE ONLY (BUILD_GUIDE F.7, PHASE6_CONTRACT §11.6). Offline → NETWORK_ERROR at once
   * (the screen disables the buttons). Sent with `{ action, operationId, version, comment? }`; when no answer came back
   * (network / timeout / 5xx) the same decision on the same version reuses its operationId, so a retry is replayed by
   * the server instead of applied twice. After any answer the request is reloaded (server wins: a conflict shows the
   * server's state). Reject / return need a reason (validated here and by the server).
   */
  async decideApproval(request: Pick<ApprovalSummary, 'id' | 'version'>, action: ApprovalAction, comment: string): Promise<ApprovalActionResult> {
    if (!canActOnApprovals(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Your role does not allow this action', false, { permission: 'approval.request.act' });
    const problem = reasonError(action, comment);
    if (problem) throw new ApiError('VALIDATION_FAILED', problem === 'REQUIRED' ? 'A reason is required' : 'Reason too long', false, [problem === 'REQUIRED' ? { path: 'comment', code: 'REQUIRED' } : { path: 'comment', code: 'MAX', params: { kind: 'length', limit: REASON_MAX } }]);
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Approvals need a connection', true);
    const key = pendingDecisionKey(request.id, request.version);
    const pending = (await readPendingDecisions())[key] ?? null;
    // A decision on this version is still waiting for its answer: only that same decision may be retried (the screen
    // locks the action and reason). Anything else would be a second, different decision on the same step.
    if (pending && (pending.action !== action || pending.comment !== comment.trim())) {
      throw new ApiError('CONFLICT', 'An earlier decision on this request is still waiting for an answer', false, { reason: 'DECISION_PENDING' });
    }
    const attempt: PendingDecision = pending ?? { operationId: uuid(), action, comment: comment.trim(), at: new Date().toISOString() };
    if (!pending) await writePendingDecision(key, attempt);
    try {
      const res = await api.approvalAction(request.id, actionBody(action, attempt.operationId, request.version, attempt.comment));
      await writePendingDecision(key, null);
      await actions.approvalDetail(request.id);
      void actions.refreshApprovals();
      return res;
    } catch (e) {
      const failure = decisionFailure(e);
      if (failure === 'RETRY') throw e; // kept: the next try resends the same operationId / action / reason
      await writePendingDecision(key, null);
      // Server wins: reload what the server holds now (decided elsewhere / next step / no longer mine).
      const { detail } = await actions.approvalDetail(request.id);
      void actions.refreshApprovals();
      // A retry refused with NOT_APPROVER: the first attempt may have landed (ALL step: I am no longer pending).
      // The history decides — my decision there means it was applied, not refused.
      if (pending && approvalErrorReason(e) === 'NOT_APPROVER') {
        const landed = historyShowsDecision(detail, get().bootstrap?.user.id, attempt);
        if (landed && detail) {
          return { requestId: request.id, action, status: detail.status, stepIndex: landed.stepIndex ?? detail.step.index, replayed: true, version: detail.version };
        }
      }
      throw e;
    }
  },

  /** §11.10.3: how many requests wait for my decision (Home card; review 2 no. 14: one small call, not the inbox). */
  approvalCount: () => cachedRead('approvalCount', canViewApprovals(get().bootstrap), () => api.approvalCount(), (r) => parseOr(approvalCountSchema, r)),
  /** PHASE10 §4: my own requests (`requested`) or the ones I decided (`decided`), any status; last copy offline. */
  approvalsBox: (box: 'requested' | 'decided') =>
    cachedRead(`approvalsBox:${box}`, canViewApprovals(get().bootstrap), async () => (await api.approvalsInbox({ box, limit: 100, status: null })).items, (r) => (Array.isArray(r) ? parseInboxPage(r).items : null)),
  /**
   * PHASE10 §4: comment (participant), cancel (my own request) or delegate this step (pending approver → a person in
   * scope; reason required). Online; `key` is the operationId of this attempt (kept for a retry, server replays it).
   */
  async approvalOtherAction(request: Pick<ApprovalSummary, 'id' | 'version'>, action: ApprovalOtherAction, input: { comment: string; delegateToUserId?: string }, key: string): Promise<ApprovalActionResult> {
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Approvals need a connection', true);
    const comment = input.comment.trim();
    if ((action === 'COMMENT' || action === 'DELEGATE') && !comment) throw new ApiError('VALIDATION_FAILED', 'A reason is required', false, [{ path: 'comment', code: 'REQUIRED' }]);
    if (comment.length > REASON_MAX) throw new ApiError('VALIDATION_FAILED', 'Reason too long', false, [{ path: 'comment', code: 'MAX', params: { kind: 'length', limit: REASON_MAX } }]);
    if (action === 'DELEGATE' && !input.delegateToUserId) throw new ApiError('VALIDATION_FAILED', 'Pick a person', false, [{ path: 'delegateToUserId', code: 'REQUIRED' }]);
    const res = await api.approvalAction(request.id, { action, operationId: key, version: request.version, ...(comment ? { comment } : {}), ...(input.delegateToUserId ? { delegateToUserId: input.delegateToUserId } : {}) });
    await actions.approvalDetail(request.id);
    void actions.refreshApprovals();
    return res;
  },
  /**
   * PHASE10 §4 bulk decision: rows of ONE entity type, at most BULK_APPROVAL_MAX, one operationId per row (a retry of
   * the same batch reuses `key` and the same row ids → the server replays). REJECT needs a reason.
   */
  async bulkDecide(rows: Pick<ApprovalSummary, 'id' | 'version' | 'entityKey'>[], action: 'APPROVE' | 'REJECT', comment: string, key: string) {
    if (!hasAnyPermission(get().bootstrap, ['approval.request.bulk_act'])) throw new ApiError('FORBIDDEN', 'Your role does not allow this action', false, { permission: 'approval.request.bulk_act' });
    if (!rows.length || rows.length > BULK_APPROVAL_MAX || new Set(rows.map((r) => r.entityKey)).size > 1) throw new ApiError('VALIDATION_FAILED', 'Pick up to 50 requests of one kind', false, [{ path: 'items', code: 'INVALID' }]);
    if (action === 'REJECT' && !comment.trim()) throw new ApiError('VALIDATION_FAILED', 'A reason is required', false, [{ path: 'comment', code: 'REQUIRED' }]);
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Approvals need a connection', true);
    const res = await api.approvalsBulk({ action, ...(comment.trim() ? { comment: comment.trim() } : {}), items: rows.map((r, i) => ({ requestId: r.id, version: r.version, operationId: bulkOperationId(key, i) })) }, key);
    void actions.refreshApprovals();
    return res;
  },
  /** The decision on this request version still waiting for an answer (the screen locks action + reason), if any. */
  async pendingApprovalDecision(request: Pick<ApprovalSummary, 'id' | 'version'>): Promise<PendingDecision | null> {
    if (get().session !== 'signedIn') return null;
    return (await readPendingDecisions())[pendingDecisionKey(request.id, request.version)] ?? null;
  },

  /** Decisions queued offline by a build before 2026-12-16 that were not sent (see migrateLegacyApprovals). */
  async legacyApprovalNotes(): Promise<LegacyDecisionNote[]> {
    if (get().session !== 'signedIn') return [];
    return (await sessionVault.getJSON<LegacyDecisionNote[]>(LEGACY_APPROVAL_NOTES_KEY)) ?? [];
  },
  async dismissLegacyApprovalNotes() {
    await sessionVault.remove(LEGACY_APPROVAL_NOTES_KEY);
    set((s) => ({ dataVersion: s.dataVersion + 1 }));
  },

  // ---------- Phase 8: targets, plan change requests, issues (ONLINE; PHASE8_CONTRACT §3) ----------

  /** My targets for the month / week: fetched online and kept (encrypted) for offline reading; else the kept copy. */
  async myTargets(kind: TargetPeriodKind): Promise<{ cached: CachedTargets | null; error?: unknown }> {
    const all = (await sessionVault.getJSON<Partial<Record<TargetPeriodKind, CachedTargets>>>(TARGETS_CACHE_KEY).catch(() => null)) ?? {};
    const keptOk = readKeptTargets(all[kind]);
    if (!canViewTargets(get().bootstrap)) return { cached: null, error: new ApiError('FORBIDDEN', 'Missing permission', false, { permission: TARGET_VIEW_PERMISSIONS[0], anyOf: [...TARGET_VIEW_PERMISSIONS] }) };
    if (!get().online) return { cached: keptOk, error: new ApiError('NETWORK_ERROR', 'Offline', true) };
    const epoch = sessionEpoch;
    try {
      const asked = api.ownKpis().catch(() => null);
      const data = await api.myTargets(kind);
      // P11-M148: the colour limits come from the KPI settings. They never hold the figures up: a list that is late or
      // refused leaves the one sent last, of either period.
      await settledWithin(asked, KPI_LIMITS_WAIT_MS);
      const sent = await Promise.race([asked, Promise.resolve(null)]);
      const live = () => epoch === sessionEpoch && get().session === 'signedIn';
      if (!live()) return { cached: null, error: new StaleSessionError() };
      // read again: with a busy server this took a while, and the other period may have been kept meanwhile
      const now = (await sessionVault.getJSON<Partial<Record<TargetPeriodKind, CachedTargets>>>(TARGETS_CACHE_KEY).catch(() => null)) ?? {};
      if (!live()) return { cached: null, error: new StaleSessionError() };
      const last = Object.values(now).filter((c) => c?.limits).sort((a, b) => b.fetchedAt - a.fetchedAt)[0]?.limits;
      const fresh: CachedTargets = { data, fetchedAt: Date.now(), limits: sent ?? readLimits(last) };
      await sessionVault.setJSON(TARGETS_CACHE_KEY, { ...now, [kind]: fresh }).catch(() => undefined);
      // The Home card (still mounted under this screen) reads the kept copy through useLocalQuery: tell it to re-read.
      set((s) => ({ dataVersion: s.dataVersion + 1 }));
      return { cached: fresh };
    } catch (e) {
      return { cached: keptOk, error: e };
    }
  },
  /** Kept targets only (no network): Home card. */
  async cachedTargets(kind: TargetPeriodKind): Promise<CachedTargets | null> {
    const all = await sessionVault.getJSON<Partial<Record<TargetPeriodKind, CachedTargets>>>(TARGETS_CACHE_KEY).catch(() => null);
    return readKeptTargets(all?.[kind]);
  },

  /**
   * Propose a change to one of my plans (PHASE8 §11.1) — ONLINE only, gate `mobile.plan.change` + policy
   * `planning.fieldCanProposeChanges`. The screen keeps one operationId per draft (the Idempotency-Key), so a retry after
   * a lost answer gets the same request back, never a second one. The plan version sent is the copy on the phone (a
   * newer server copy → 409 VERSION_CONFLICT: the next pull brings it; no version at all → refused, sync started).
   */
  async requestPlanChange(plan: Pick<Plan, 'id' | 'version'>, input: { operationId: string; reason: string; changes: readonly PlanChange[] }) {
    if (!canRequestPlanChange(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Your role does not allow plan changes', false, { permission: PLAN_CHANGE_PERMISSIONS[0], anyOf: [...PLAN_CHANGE_PERMISSIONS] });
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Plan changes need a connection', true);
    // Review L8: never `version: 0` — a copy without a version is refused here and the plan is pulled again.
    if (plan.version === null || plan.version === undefined) {
      void actions.syncNow();
      throw new ApiError('CONFLICT', 'The plan on this phone has no version; sync first', true, { reason: 'PLAN_VERSION_UNKNOWN' });
    }
    const res = await api.planChangeRequest(plan.id, changeRequestBody(plan, input.reason, input.changes), input.operationId);
    void actions.syncNow();
    return res;
  },

  /**
   * §11.10 (B1): send my own weekly plan (a draft-side, OPEN-category state) for approval — ONLINE only, permission
   * `plan.record.submit`. One operationId per attempt from the screen (Idempotency-Key: a retry after a lost answer is
   * replayed). The approval goes to my manager (owner-based routing); the result comes back through the `plans` pull.
   */
  async submitMyPlan(plan: Pick<Plan, 'id' | 'version' | 'kind'> & Partial<Pick<Plan, 'items'>>, operationId: string): Promise<Plan> {
    if (!canSubmitOwnPlan(get().bootstrap)) throw new ApiError('FORBIDDEN', 'Your role cannot send plans for approval', false, { permission: PLAN_SUBMIT_PERMISSION });
    // backend e1311b2: the phone sees the plan is empty → said before sending (the server answers 409 PLAN_EMPTY too)
    if (plan.kind === 'WEEK' && plan.items && !planHasWork({ items: plan.items })) throw new ApiError('CONFLICT', 'An empty plan cannot be submitted', false, { reason: 'PLAN_EMPTY' });
    if (!get().online) throw new ApiError('NETWORK_ERROR', 'Sending a plan needs a connection', true);
    if (plan.version === null || plan.version === undefined) {
      void actions.syncNow();
      throw new ApiError('CONFLICT', 'The plan on this phone has no version; sync first', true, { reason: 'PLAN_VERSION_UNKNOWN' });
    }
    const { version } = plan;
    return keepPlanAnswer(() => api.planTransition(plan.id, { action: 'submit', version }, operationId));
  },
  /** PHASE10 §11.9.1: my own daily plan, online only (the typed plan stays a draft on the phone until this succeeds). */
  async createOwnDayPlan(body: DayPlanCreateBody, operationId: string): Promise<Plan> {
    assertOwnPlan();
    return keepPlanAnswer(() => api.createDayPlan(body, operationId));
  },
  async editOwnDayPlan(planId: string, body: PlanEditBody, operationId: string): Promise<Plan> {
    assertOwnPlan();
    return keepPlanAnswer(() => api.editDayPlan(planId, body, operationId));
  },
  /**
   * Backend f7bdeee: my plans of a day that closed (rejected / cancelled, N6) and where "Plan my day" starts. Online only;
   * null offline or without a plan permission (the screens then keep their offline view).
   */
  async plansOn(date: string): Promise<PlansOnDay | null> {
    const b = get().bootstrap;
    if (!get().online || !(canViewPlans(b) || canPlanOwnDay(b))) return null;
    return api.myPlansOn(date);
  },
  /** My daily plan of a day as the server sees it now, with what I may do (§11.9.6). */
  async ownDayPlan(date: string): Promise<Plan | null> {
    assertOwnPlan();
    return api.myDayPlan(date);
  },
  async ownPlanStep(plan: Pick<Plan, 'id' | 'version'>, action: 'submit' | 'withdraw', operationId: string): Promise<Plan> {
    assertOwnPlan();
    return keepPlanAnswer(() => api.planTransition(plan.id, { action, version: plan.version ?? 0 }, operationId));
  },

  /** Issues (PHASE8 §11.5): online only, gate `mobile.issues`; nothing is kept on the phone. */
  async myIssues(box: IssueBox = 'all', page = 1) {
    assertIssues();
    return api.myIssues(box, page);
  },
  /** My week in figures (§11.6, `GET /mobile/plans/week-summary`): online only; null offline / without permission. */
  async myWeekSummary(date: string): Promise<MyWeekSummary | null> {
    if (!get().online || !canViewPlans(get().bootstrap) || !isModuleEnabled(get().bootstrap?.modules, 'beat_planning')) return null;
    return api.myWeekSummary(date);
  },
  async issueDetail(id: string) {
    assertIssues();
    return api.issue(id);
  },
  /** Raise an issue to my manager (the server routes it). One operationId per draft (retry = replay). */
  async createIssue(input: NewIssueInput) {
    assertIssues();
    return api.createIssue({ ...input, title: input.title.trim(), description: input.description?.trim() || null });
  },
  async commentIssue(id: string, input: IssueCommentInput) {
    assertIssues();
    return api.commentIssue(id, { ...input, body: input.body.trim() });
  },
  /** Reopen / close my resolved issue (the actions the server lists in the detail). */
  async issueTransition(id: string, input: IssueTransitionInput) {
    assertIssues();
    return api.issueTransition(id, input);
  },

  // ---------- dev tools (mock mode only) ----------
  async setDevOffline(on: boolean) {
    await kv.setItem(KEYS.devOffline, on ? '1' : '0');
    const net = await NetInfo.fetch();
    const online = isOnline(net.isConnected, net.isInternetReachable, on);
    const was = get().online;
    set({ devOffline: on, online });
    if (!was && online) void actions.onReconnect();
  },
  async setMockScenario(scenario: MockScenario | null) {
    await kv.setItem(MOCK_SCENARIO_KEY, scenario ?? '');
    // In-session scenarios (revoked, suspended, inactive) are noticed at the next heartbeat.
    if (scenario && get().session === 'signedIn') await actions.heartbeat(true);
  },
  /** Mock only: another approver decides one of my pending requests (to see the conflict). */
  async mockDecideApprovalElsewhere() {
    const userId = get().bootstrap?.user.id ?? 'u-2';
    return mockDecideElsewhere(kv, userId);
    // Not refreshed on purpose: the phone still shows it pending, so deciding it now shows the conflict.
  },
  async mockResetApprovals() {
    await mockResetApprovals(kv);
    return actions.refreshApprovals();
  },
  async bumpMockConfigVersion() {
    const v = Number((await kv.getItem(MOCK_CONFIG_VERSION_KEY)) ?? 1) || 1;
    await kv.setItem(MOCK_CONFIG_VERSION_KEY, String(v + 1));
    return actions.heartbeat(true);
  },
  /** Mock "Org Admin" publishes a form / edits masters or terminology: tenant config_version bump (PHASE6 §0). */
  async mockPublishConfigChange() {
    await kv.setItem(MOCK_TENANT_CONFIG_KEY, String((await mockTenantConfigVersion(kv)) + 1));
    if (get().session === 'signedIn') await actions.heartbeat(true);
  },
  /** Mock "Super Admin" switches a module on/off: config version bump → the heartbeat reloads bootstrap. */
  async setMockModuleEnabled(key: string, enabled: boolean) {
    const disabled = new Set(await mockDisabledModules(kv));
    if (enabled) disabled.delete(key);
    else disabled.add(key);
    await kv.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify([...disabled]));
    await kv.setItem(MOCK_TENANT_CONFIG_KEY, String((await mockTenantConfigVersion(kv)) + 1));
    if (get().session === 'signedIn') await actions.heartbeat(true);
  },
  /** Mock "Super Admin" activates / lets lapse the subscription: config version bump (decision (a)). */
  async setMockSubscriptionActive(active: boolean) {
    if (active) await kv.removeItem(MOCK_SUBSCRIPTION_INACTIVE_KEY);
    else await kv.setItem(MOCK_SUBSCRIPTION_INACTIVE_KEY, '1');
    await kv.setItem(MOCK_TENANT_CONFIG_KEY, String((await mockTenantConfigVersion(kv)) + 1));
    if (get().session === 'signedIn') await actions.heartbeat(true);
  },
  /** Mock "Org Admin" removes / gives back a permission on every role: authzVersion bump → the heartbeat refreshes. */
  async setMockPermissionRevoked(key: string, revoked: boolean) {
    const list = new Set(await mockRevokedPermissions(kv));
    if (revoked) list.add(key);
    else list.delete(key);
    await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify([...list]));
    await kv.setItem(MOCK_AUTHZ_VERSION_KEY, String((await mockAuthzVersion(kv)) + 1));
    if (get().session === 'signedIn') await actions.heartbeat(true);
  },
  /**
   * Mock "manager" moves a customer out of / back into the user's scope (§11.8.7): the next delta pull tombstones it
   * (or sends it again); queued edits on it become Sync issues.
   */
  async setMockCustomerOutOfScope(customerId: string, out: boolean) {
    const list = new Set(await mockOutOfScopeCustomers(kv));
    if (out) list.add(customerId);
    else list.delete(customerId);
    await kv.setItem(MOCK_OUT_OF_SCOPE_CUSTOMERS_KEY, JSON.stringify([...list]));
    if (get().session === 'signedIn' && get().online) await actions.syncNow(true);
  },
  /**
   * Mock "Org Admin" deactivates / activates a customer (§11.9.5): the next sync drops it from the beats and brings its
   * future planned visits back cancelled.
   */
  async setMockCustomerDeactivated(customerId: string, deactivated: boolean) {
    const list = new Set(await mockDeactivatedCustomers(kv));
    if (deactivated) list.add(customerId);
    else list.delete(customerId);
    await kv.setItem(MOCK_DEACTIVATED_CUSTOMERS_KEY, JSON.stringify([...list]));
    if (get().session === 'signedIn' && get().online) await actions.syncNow(true);
  },
  /** Mock "Org Admin" withdraws the location-disclosure acceptance (the next bootstrap asks again). */
  async resetMockLocationDisclosure() {
    await mockResetLocationDisclosures(kv);
    await kv.setItem(MOCK_AUTHZ_VERSION_KEY, String((await mockAuthzVersion(kv)) + 1));
    if (get().session === 'signedIn') await actions.heartbeat(true);
  },
  async resetMockAuth() {
    await kv.removeItem(MOCK_AUTH_STATE_KEY);
    await kv.setItem(MOCK_SCENARIO_KEY, '');
  },
  async setMockPolicy(override: MockPolicyOverride | null) {
    if (override) await kv.setJSON(MOCK_POLICY_KEY, override);
    else await kv.removeItem(MOCK_POLICY_KEY);
    await kv.removeItem(KEYS.dismissedRecommendedBuild);
    return actions.checkGate();
  },
};

/**
 * §11.8.7: where a transition's position is kept, like the server — check-in GPS when the target state's category is
 * IN_PROGRESS, check-out GPS (with the time) for any other transition.
 */
/** Simulator round 5 H3: the transition a queued visit ACTION makes (its action into the state it sends). */
function completionTransition(wf: WorkflowDef | null | undefined, op: Pick<OutboxOperation, 'action' | 'payload'>): WorkflowTransition | undefined {
  const to = (op.payload as { status?: unknown }).status;
  return wf?.transitions.find((t) => t.action === op.action && t.to === to);
}
/** The op completes the visit: it moves it into a DONE-category state of the tenant's workflow. */
function isCompletionOp(wf: WorkflowDef | null | undefined, op: Pick<OutboxOperation, 'entity' | 'action' | 'payload'>): boolean {
  if (op.entity !== 'visit' || !wf) return false;
  const to = (op.payload as { status?: unknown }).status;
  return typeof to === 'string' && stateOf(wf, to)?.category === 'DONE';
}
/** A stored file reference as the screens hold it (to put it back into a draft). */
function newFileRefOf(f: LocalFileRef): NewFileRef {
  return {
    id: f.id, purpose: f.purpose, localUri: f.localUri, mime: f.mime, sizeBytes: f.sizeBytes, sha256: f.sha256, parentType: f.parentType, parentId: f.parentId,
    ownerEntityId: f.ownerEntityId, fileName: f.fileName, capturedAt: f.capturedAt, lat: f.lat, lng: f.lng,
  };
}
/** P11-M103: the workflow this visit runs in (its own version, else the newest). */
async function workflowOfVisit(visitId: string): Promise<WorkflowDef | null> {
  return visitWorkflowOf(get().bootstrap, await repos.visits.extras(visitId));
}
function visitGpsPatch(wf: WorkflowDef | null, targetState: string, loc: Coords): Partial<Visit> {
  const category = wf ? stateOf(wf, targetState)?.category : undefined;
  return category === 'IN_PROGRESS'
    ? { checkInLat: loc.lat, checkInLng: loc.lng }
    : { checkOutAt: new Date().toISOString(), checkOutLat: loc.lat, checkOutLng: loc.lng };
}

async function transitionVisit(visitId: string, action: string, patch: Record<string, unknown>, loc: Coords | null = null, files: readonly NewFileRef[] = []) {
  const boot = get().bootstrap;
  const v = await repos.visits.get(visitId);
  if (!boot || !v) throw new ApiError('NOT_FOUND', 'Visit not found', false);
  // Review B4: a team member's visit (pulled through a manager's data scope) is never worked on from this phone.
  if (!isOwnVisit(v, boot.user.id)) throw new ApiError('FORBIDDEN', 'This visit belongs to someone else', false, { reason: 'NOT_OWN_VISIT' });
  const wf = visitWorkflowOf(boot, await repos.visits.extras(visitId)) ?? boot.workflows.visit;
  const to = nextStateFor(wf, v.status, action);
  if (!to) throw new ApiError('INVALID_TRANSITION', `${action} not allowed from ${v.status}`, false);
  // Simulator re-test (1): attendance first, checked here before anything is queued (the server checks again).
  if (stateOf(wf, to)?.category === 'IN_PROGRESS') {
    const { day } = await actions.workingDay();
    const started = day ? (await repos.attendance.extras(day.id)).fieldWorkStartedAt : null;
    const gate = attendanceGate(boot.policy?.visit, day, { step: startFieldWorkStep(boot), startedAt: typeof started === 'string' ? started : null });
    if (gate) throw new ApiError('FORBIDDEN', 'Check in for the day first', false, { reason: gate });
  }
  // PHASE7 §11.7.4: evidence the transition needs is asked for before anything is queued (the server checks again).
  const tr = transitionFor(wf, v.status, action);
  const missing: string[] = [];
  if (needsGps(tr) && !loc) missing.push('gps');
  if (needsComment(tr) && !(patch.comment ?? patch.notes)) missing.push('comment');
  if (missing.length) throw new ApiError('EVIDENCE_REQUIRED', 'Add the required evidence', false, { missing });
  // §11.8.7 VisitActionPayload: the device position at the transition is `lat` / `lng` (any transition).
  // PHASE9 §6.3: accuracy / mock flag of that position (optional evidence).
  // PHASE9 §11.6: only the server's VisitActionPayload fields go on the wire (phone-only times stay local).
  const payload = visitActionWire({ ...patch, status: to, ...(loc ? { lat: loc.lat, lng: loc.lng, ...positionEvidence(loc) } : {}) });
  // The server stores the comment as the visit notes when no notes were sent: the phone shows the same.
  const local = {
    ...patch, status: to, ...(loc ? visitGpsPatch(wf, to, loc) : {}), ...(patch.comment && patch.notes === undefined ? { notes: patch.comment } : {}),
  };
  // §11.6 completion extras live in the visit's extended record (`data`), like the server's VisitRecord, so the phone
  // shows them offline; the server's record replaces them on the next pull.
  const EXTRA_KEYS = ['outcomes', 'photoFileIds', 'signatureFileId', 'documentFileIds', 'customData'] as const;
  const extras: Record<string, unknown> = Object.fromEntries(EXTRA_KEYS.filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]]));
  // P10-B2: what the person asked for stays next to the visit (phone-only, kept across pulls) to show what the server did.
  // Review 2 #5: each completion replaces it (none asked → none shown).
  if (patch.followUp) extras[FOLLOW_UP_REQUESTED_KEY] = { ...patch.followUp, at: new Date().toISOString() };
  else if (action === 'complete' || patch.completedAt !== undefined) extras[FOLLOW_UP_REQUESTED_KEY] = undefined;
  for (const k of ['comment', 'form', 'followUp', ...EXTRA_KEYS]) delete (local as Record<string, unknown>)[k];
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await repos.visits.upsert({ ...v, ...(local as object) } as typeof v);
    if (Object.keys(extras).length) await repos.visits.setExtras(v.id, { ...(await repos.visits.extras(v.id)), ...extras });
    // Code review 3 F: what this change shows on the phone, re-applied if an earlier change of the visit is discarded.
    const localChange = { ...(local as Record<string, unknown>), ...Object.fromEntries(Object.entries(extras).map(([k, x]) => [k, x === undefined ? null : x])) };
    const op: NewOperation = { entity: 'visit', entityId: v.id, op: 'ACTION', action, payload, baseVersion: v.version, localChange };
    // Review M10: after today's attendance / the visit's own CREATE that are not on the server yet.
    await engine.enqueue({ ...op, dependsOn: await dependencyOf(op, false) });
    // Review M9: evidence refs in the same transaction; they wait for this visit's op.
    for (const file of files) await fileQueue.add({ ...file, ownerEntityId: file.ownerEntityId ?? v.id });
  });
  await afterLocalWrite();
  if (files.length) await refreshCounts();
}

export type BiometricLabels = { prompt: string; cancel: string; fallback: string };

let revoking: Promise<void> | null = null;

/** What a normal sign-out removes (nothing sensitive stays in plain storage). */
const SESSION_KEYS: WipeKeys = {
  sessionSecure: [KEYS.accessToken, KEYS.refreshToken],
  wipeSecure: [],
  // Round 5 (3): the queued profile confirmation, location disclosure and tracking consent are unsent work — not here
  // (QUEUED_ACCEPTANCE_KEYS, removed only with a wipe).
  sessionKv: [KEYS.bootstrap, KEYS.me, KEYS.lastSyncAt, KEYS.needsProfileConfirm, KEYS.profileRecheck, KEYS.biometricEnabled, KEYS.biometricOffered, KEYS.configVersion, KEYS.tenantConfigVersion, KEYS.authzVersion, KEYS.bootstrapFetchedAt, KEYS.pendingDecisions,
    KEYS.trackingConfig, KEYS.routeSharing, KEYS.routeSharingLater, KEYS.lastTrackingConsent, KEYS.pushTokenRegistration, KEYS.notificationsCache, KEYS.languageOnServer, KEYS.notificationsReadLater,
    // Security audit 4 P2: the work window and its start name the person (sign-out and wipe leave nothing of them).
    TRACKING_WINDOW_KEY, TRACKING_WINDOW_START_KEY],
  wipeKv: [],
};
/** Device revoked with wipe: also the DB key, remembered org and user (fresh-install state; language and device id stay). */
const REVOKE_WIPE_KEYS: WipeKeys = {
  ...SESSION_KEYS,
  wipeSecure: [KEYS.dbKey, KEYS.dbKeyCopy],
  wipeKv: [KEYS.pushPendingOpen, KEYS.orgCode, KEYS.lastUserId, KEYS.loginMethods, KEYS.passwordPolicy, KEYS.dismissedRecommendedBuild, KEYS.discoverBranding, KEYS.country, ...QUEUED_ACCEPTANCE_KEYS],
};

function resetSessionState(forgetOrg: boolean) {
  sessionEnding = false;
  unsentCache.reset();
  pushLeftSome = false;
  checkInSent = false;
  setTenantTerminology({});
  pendingMemory = {};
  // Signed out but the organization is remembered: its sign-in screens keep the newest branding we know (the
  // bootstrap's), which then is the pre-sign-in source until the next discover / sign-in.
  const lastBranding = forgetOrg ? null : get().bootstrap?.tenant.branding ?? null;
  if (lastBranding) void kv.setJSON(KEYS.discoverBranding, lastBranding).catch(() => undefined);
  lastHeartbeatAt = null;
  set({
    session: 'signedOut',
    bootstrap: null,
    me: null,
    counts: EMPTY_COUNTS,
    moduleNotice: null,
    ...(lastBranding ? { discoverBranding: lastBranding } : {}),
    lastSyncAt: null,
    droppedDrafts: 0,
  closedObsolete: 0,
    needsProfileConfirm: false,
    profileConfirmQueued: false,
    biometric: { ...get().biometric, enabled: false },
    biometricOfferPending: false,
    lockGone: false,
    locked: false,
    covered: false,
    disclosureDeferred: false,
    disclosureQueued: false,
    disclosureTextUpdated: false,
    routeSharing: null,
    trackingConfig: null,
    tracker: IDLE_TRACKER,
    consentQueued: false,
    consentStale: false,
    notificationsUnread: 0,
    pushNav: null,
    pushToast: null,
    clockOffsetMs: null,
    fileCounts: { pending: 0, failed: 0, missing: 0, held: 0 },
    ...(forgetOrg ? { orgCode: null, loginMethods: ['OTP'] as LoginMethod[], passwordPolicy: null, discoverBranding: null, country: null } : {}),
  });
}

/**
 * `unknownSince`: the first RESULT_UNKNOWN answer (phone clock). With a correction request, after
 * RESULT_UNKNOWN_ASK_AFTER_MS it is no longer sent by itself (a repeat after the server forgot the key would add a second
 * request): "Could not be confirmed yet" in the Sync centre, and the person decides (third review of 12f7f38, 9).
 */
type QueuedProfileConfirm = ProfileConfirmInput & { idempotencyKey?: string; unknownSince?: number | null };
const profileAwaitsDecision = (q: QueuedProfileConfirm | null, now: number) =>
  !!q?.correction && q.unknownSince != null && now - q.unknownSince >= RESULT_UNKNOWN_ASK_AFTER_MS;

async function ensureDeviceId(): Promise<string> {
  if (deviceId) return deviceId;
  deviceId = (await kv.getItem(KEYS.deviceId)) ?? uuid();
  await kv.setItem(KEYS.deviceId, deviceId);
  return deviceId;
}

async function completeSignIn(tokens: Tokens) {
  newSessionEpoch(); // new tokens = new logical sign-in
  registerKey = uuid();
  // a sign-in before this one that never finished (register / profile failed) left its session open on the server
  const unfinished = await secure.get(KEYS.refreshToken).catch(() => null);
  if (unfinished && unfinished !== tokens.refreshToken) await tellServerSessionEnded(unfinished);
  await storeTokens(tokens.accessToken, tokens.refreshToken);
  await actions.finishSignIn();
}

async function dropTokens(serverLogout: boolean) {
  // PHASE9 §2: this phone stops receiving pushes for the user (best effort; the server also drops tokens of ended sessions).
  if (serverLogout) {
    const reg = await kv.getJSON<StoredPushToken>(KEYS.pushTokenRegistration).catch(() => null);
    if (reg) void rawApi.deletePushToken(reg.id).catch(() => undefined);
    await kv.removeItem(KEYS.pushTokenRegistration).catch(() => undefined);
  }
  if (serverLogout) await tellServerSessionEnded(await secure.get(KEYS.refreshToken));
  accessToken = null;
  await secure.remove(KEYS.accessToken);
  await secure.remove(KEYS.refreshToken);
}

/** Read before a sign-out clears anything; a storage that does not answer never holds the sign-out up. */
async function openDayAtSignOut(): Promise<string | null> {
  if (get().session !== 'signedIn') return null;
  const today = orgToday();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((r) => (timer = setTimeout(() => r(false), 1000)));
  const open = await Promise.race([actions.dayOpen().catch(() => false), late]);
  clearTimeout(timer);
  return open ? today : null;
}
async function rememberOpenDay(date: string | null): Promise<void> {
  if (!date) return;
  set({ dayLeftOpen: date });
  await kv.setItem(KEYS.dayLeftOpen, date).catch(() => undefined);
}

let ending: Promise<void> | null = null;
let endingNotice: AuthNotice | null = null;

/** SESSION_EXPIRED is the generic fallback: it never replaces a more specific reason (account state, revoked …). */
function preferNotice(current: AuthNotice | null, next: AuthNotice | null): AuthNotice | null {
  if (!next) return current;
  if (!current) return next;
  if (next.code === 'SESSION_EXPIRED' && current.code !== 'SESSION_EXPIRED') return current;
  return next;
}

/**
 * Session ended by the server or by the lock fallback: sign out, keep encrypted unsynced work.
 * Single-flight: concurrent calls (refresh + interceptor + sync) join the first one; the most specific notice wins.
 */
function endSession(notice: AuthNotice | null): Promise<void> {
  if (revoking) return revoking; // the device revocation already ends the session with its own notice
  if (ending) {
    endingNotice = preferNotice(endingNotice, notice);
    return ending;
  }
  endingNotice = notice;
  ending = (async () => {
    accessToken = null;
    newSessionEpoch();
    engine.pause();
    // Review H4: nobody is signed in any more — no position may be recorded until the next sign-in.
    await stopTrackerInTurn('LOGGED_OUT');
    const openDay = await openDayAtSignOut();
    await engine.whenIdle(SYNC_STOP_TIMEOUT_MS);
    // The state screen tells the user their unsynced work stays on the phone (encrypted) for the next sign-in.
    const unsynced = unsyncedTotal(get().counts);
    if (unsynced > 0 && endingNotice) endingNotice = { ...endingNotice, details: { ...(endingNotice.details ?? {}), unsynced } };
    // Phase 11: the lock screen's "sign in again" (no notice) and a lost channel / mobile access leave the session open on
    // the server (it only refuses the calls): it is told. SESSION_EXPIRED is its own word that the session is over.
    if (endingNotice?.code !== 'SESSION_EXPIRED') await tellServerSessionEnded(await secure.get(KEYS.refreshToken).catch(() => null));
    await clearLocalData(false, { destroyDatabase, clearDatabase: wipeDatabase, removeSecure: secure.remove, removeKv: removeStored }, SESSION_KEYS);
    await forgetKeptReads();
    resetSessionState(false);
    await rememberOpenDay(openDay);
    const final = preferNotice(get().authNotice, endingNotice);
    if (final && final !== get().authNotice) actions.showAuthNotice(final);
  })().finally(() => {
    ending = null;
    endingNotice = null;
  });
  return ending;
}

/**
 * Re-fetch tenant bootstrap after a config change. Best effort: offline / errors keep the stored copy.
 * Review L13: runs as an engine exclusive section — never beside a push / pull in flight (it may forget datasets) nor
 * beside another refresh; a sync requested meanwhile starts right after it.
 */
function refreshBootstrap(): Promise<boolean> {
  return engine.exclusive(refreshBootstrapNow);
}

async function refreshBootstrapNow(): Promise<boolean> {
  const epoch = sessionEpoch;
  const asked = ++trackingConfigAsked;
  const askedAt = Date.now();
  try {
    const fetched = withValidHierarchy(await api.bootstrap(), Date.now());
    if (get().session !== 'signedIn' || epoch !== sessionEpoch) return false;
    // PHASE4: the role lost the mobile channel (the server also revokes the session; this covers a cached token).
    // Review M5: the mobile access permission is needed for every /mobile/* route, like the channel itself.
    if (!mobileAccessAllowed(fetched)) {
      void endSession(
        mobileChannelAllowed(fetched) ? mobileAccessNotice() : { code: 'CHANNEL_NOT_ALLOWED', details: { allowedChannels: fetched.channels } },
      );
      return false;
    }
    const boot = withLocalDisclosure(fetched, get().disclosureQueued);
    const prev = get().bootstrap;
    // Review M4: datasets the role may no longer read are forgotten now (rows with unsynced work stay).
    for (const ds of [...Object.keys(SYNC_PULL_PERMISSIONS), ...PHASE9_PULL_DATASETS] as PullDataset[]) {
      if (canPullDataset(prev, ds) && !canPullDataset(boot, ds)) await engine.forgetDataset(ds).catch(() => undefined);
    }
    const before = prev?.modules;
    if (epoch !== sessionEpoch) return false; // the session ended while the rows were forgotten
    await sessionVault.setJSON(KEYS.bootstrap, boot);
    await kv.setItem(KEYS.bootstrapFetchedAt, String(Date.now()));
    if (typeof boot.authzVersion === 'number') await kv.setItem(KEYS.authzVersion, String(boot.authzVersion));
    const lost = lostModules(before, boot.modules);
    const gained = gainedModules(before, boot.modules);
    const active = isSubscriptionActive(boot);
    const reactivated = active && !isSubscriptionActive(prev);
    // Subscription not active: Home explains it (M-M3), so no per-module notice. Otherwise lost modules join the
    // notice that is still showing (it stays until dismissed, M-M2).
    const keep = (get().moduleNotice?.keys ?? []).filter((k) => Array.isArray(boot.modules) && !boot.modules.includes(k));
    const keys = active ? [...new Set([...keep, ...lost])] : [];
    set({ bootstrap: boot, moduleNotice: keys.length ? { keys } : null });
    // §5.1 "also in bootstrap": a fresher tracking config than ours (module off → none). P11-M129: asked for before the
    // one in force, it is not fresher.
    const tracking = asked < trackingConfigApplied ? null : trackingOf(boot);
    if (tracking) trackingConfigApplied = asked;
    await applyTrackingConfig(isModuleEnabled(boot.modules, 'gps_tracking') ? (tracking ? { ...tracking, askedAt } : get().trackingConfig) : null);
    // A module or the subscription came back: ops held for it (MODULE_NOT_ENABLED / SUBSCRIPTION_EXPIRED) are sent
    // now with their original operationId (the engine releases them at the start of the run).
    // Permissions granted back / disclosure accepted elsewhere: ops refused with FORBIDDEN go again (same operationId).
    const released = await releaseForbiddenOps();
    if ((gained.length || reactivated || released) && get().online) void actions.syncNow();
    return true;
  } catch {
    return false; // keep the stored bootstrap; the next heartbeat retries
  }
}

/**
 * A pull answered 403 MODULE_NOT_ENABLED: the server switched the module off before our bootstrap knew.
 * Hide it now (no session end; the next bootstrap refresh is authoritative) and tell the user once.
 */
async function markModuleDisabled(key: string, epoch: number) {
  const boot = get().bootstrap;
  if (!boot || get().session !== 'signedIn' || epoch !== sessionEpoch) return;
  const modules = Array.isArray(boot.modules) ? boot.modules : null;
  if (modules && !modules.includes(key)) return;
  // Unknown module set (older cached bootstrap): only the notice; nothing to remove from.
  if (modules) {
    const next = { ...boot, modules: modules.filter((m) => m !== key) };
    set({ bootstrap: next });
    await sessionVault.setJSON(KEYS.bootstrap, next);
  }
  // Our bootstrap was stale: make the next heartbeat re-fetch it even if the server version looks known.
  await kv.removeItem(KEYS.tenantConfigVersion);
  if (!isSubscriptionActive(get().bootstrap)) return;
  const keys = get().moduleNotice?.keys ?? [];
  if (!keys.includes(key)) set({ moduleNotice: { keys: [...keys, key] } });
}

/**
 * The server answered SUBSCRIPTION_EXPIRED (push result or pull 403) while our bootstrap still said active.
 * Mark it inactive locally (modules [] like the server's bootstrap would) so held ops are not re-sent on every run
 * and Home explains it; the next bootstrap refresh (forced by dropping the known config version) is authoritative.
 */
async function markSubscriptionInactive(epoch: number) {
  const boot = get().bootstrap;
  if (!boot || get().session !== 'signedIn' || epoch !== sessionEpoch) return;
  if (!isSubscriptionActive(boot) && Array.isArray(boot.modules) && boot.modules.length === 0) return;
  const next = { ...boot, tenant: { ...boot.tenant, subscriptionActive: false }, modules: [] };
  set({ bootstrap: next, moduleNotice: null });
  await sessionVault.setJSON(KEYS.bootstrap, next);
  await kv.removeItem(KEYS.tenantConfigVersion);
}

/** RESULT_UNKNOWN: reads the server's state; an error while reading counts as "not there" (the entry stays queued). */
async function serverHas(read: () => Promise<boolean>): Promise<boolean> {
  try {
    return await read();
  } catch {
    return false;
  }
}
/** Was exactly this consent (disclosure version + policy) accepted on the server? */
function consentAcceptedOnServer(config: TrackingConfig | null, body: TrackingConsentRequest): boolean {
  const c = config?.consent;
  return !!c?.accepted && c.disclosureVersion === body.disclosureVersion && c.policyHash === body.policyHash;
}
/**
 * Round 5 (7): after the person removed a queued confirmation, /auth/me decides once it can be read: not confirmed on
 * the server → the confirmation screen comes again (nothing is taken as done). Kept for the next refresh otherwise.
 */
async function recheckProfileAfterRemoval(): Promise<void> {
  if ((await kv.getItem(KEYS.profileRecheck).catch(() => null)) !== '1') return;
  if (!get().online || get().session !== 'signedIn') return;
  const mark = sessionMark();
  try {
    const me = withValidHierarchy(await api.me(), Date.now());
    if (!mark.live()) return; // round 6 (5)
    await sessionVault.setJSON(KEYS.me, me);
    if (!me.user.profileConfirmedAt) await kv.setItem(KEYS.needsProfileConfirm, '1');
    await kv.removeItem(KEYS.profileRecheck);
    set({ me, ...(me.user.profileConfirmedAt ? {} : { needsProfileConfirm: true }) });
  } catch {
    // not readable now: the next refresh tries again
  }
}

/**
 * Third review of 12f7f38 (7): does the server's profile show exactly this confirmation — confirmed, with the name and
 * e-mail that were sent? A correction request in it is never taken as done from the profile (it stays queued).
 */
function profileOnServerMatches(me: Me, body: ProfileConfirmInput): boolean {
  if (!me.user.profileConfirmedAt || body.correction) return false;
  const same = (a: string | null | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();
  if (body.name !== undefined && (me.user.name ?? '').trim() !== body.name.trim()) return false;
  if (body.email !== undefined && !same(me.user.email, body.email)) return false;
  return true;
}
/** A confirmation saved earlier (ALREADY_SAVED / found saved): the profile as the server has it now. */
async function applyProfileFromServer(input: ProfileConfirmInput) {
  const mark = sessionMark();
  try {
    const me = withValidHierarchy(await api.me(), Date.now());
    if (!mark.live()) return;
    await applyProfileConfirmed(input, { profileConfirmedAt: me.user.profileConfirmedAt ?? new Date().toISOString(), correctionRequest: me.employeeProfile?.correctionRequest ?? null } as ProfileConfirmResult);
    await sessionVault.setJSON(KEYS.me, me);
    set({ me });
  } catch {
    if (!mark.live()) return;
    // the server could not be read now: done on the phone; /auth/me brings the rest with the next refresh
    await applyProfileConfirmed(input, { profileConfirmedAt: new Date().toISOString(), correctionRequest: null } as ProfileConfirmResult);
  }
}

async function applyProfileConfirmed(input: ProfileConfirmInput, result: ProfileConfirmResult) {
  // Name / e-mail change the stored profile; a correction request is for the admin (§11.2: the server answers with the
  // OPEN request, kept on the cached /auth/me profile until the next /auth/me refresh).
  const body = { ...(input.name ? { name: input.name } : {}), ...(input.email ? { email: input.email } : {}) };
  await kv.setItem(KEYS.needsProfileConfirm, '0');
  const me = get().me;
  const boot = get().bootstrap;
  const profile = me?.employeeProfile ? { ...me.employeeProfile, correctionRequest: result.correctionRequest ?? me.employeeProfile.correctionRequest } : me?.employeeProfile;
  const nextMe = me
    ? { ...me, user: { ...me.user, ...body, profileConfirmedAt: me.user.profileConfirmedAt ?? result.profileConfirmedAt }, ...(profile !== undefined ? { employeeProfile: profile } : {}) }
    : null;
  const nextBoot = boot && body.name ? { ...boot, user: { ...boot.user, name: body.name } } : boot;
  if (nextMe) await sessionVault.setJSON(KEYS.me, nextMe);
  if (nextBoot) await sessionVault.setJSON(KEYS.bootstrap, nextBoot);
  set({ needsProfileConfirm: false, profileConfirmQueued: false, me: nextMe, bootstrap: nextBoot });
}

/**
 * Version of the location-disclosure text (en/hi/mr `disclosure.*`). Bump it whenever that text changes. Sent only
 * when the bootstrap does not name the platform's current version (older server / older cached bootstrap).
 */
export const LOCATION_DISCLOSURE_TEXT_VERSION = '2026-12-v1';

/** The version to send when accepting: the server's `locationDisclosure.currentVersion`, else the app's own. */
export function disclosureTextVersion(boot: Pick<Bootstrap, 'locationDisclosure'> | null | undefined): string {
  return boot?.locationDisclosure?.currentVersion || LOCATION_DISCLOSURE_TEXT_VERSION;
}

/** 400 VALIDATION_FAILED on `textVersion`: the platform's current disclosure version is another one. */
function isDisclosureVersionRefused(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_FAILED') return false;
  // details are always [{ path, … }] (PHASE6_CONTRACT §11.8.5).
  const d = e.details as unknown;
  return Array.isArray(d) && d.some((i) => (i as { path?: unknown })?.path === 'textVersion');
}
/** A file waiting for a change of its record that waits for the person (Sync → Files). */
export type FileHeldBy = { entity: string; entityId: string; kind: 'REFUSED' | 'CONFLICT' | 'FIXABLE'; name: string | null };
/**
 * Review of dc7fe09 (MUST): an older server (after a rollback) refuses `deviceAcceptedAt` with VALIDATION_FAILED — not
 * a refusal of the text version (that one asks again).
 */
function deviceMomentRefused(e: unknown, body: object): boolean {
  return e instanceof ApiError && e.code === 'VALIDATION_FAILED' && 'deviceAcceptedAt' in body && !isDisclosureVersionRefused(e);
}
function withoutDeviceMoment<T extends { deviceAcceptedAt?: string }>(body: T): Omit<T, 'deviceAcceptedAt'> {
  const { deviceAcceptedAt: _gone, ...plain } = body;
  void _gone;
  return plain;
}
type QueuedDisclosure = { accepted: true; textVersion: string; deviceAcceptedAt?: string; idempotencyKey: string };

/** A disclosure accepted on this phone but not sent yet still counts as accepted locally. */
function withLocalDisclosure(boot: Bootstrap, queued: boolean): Bootstrap {
  return queued && boot.mustAcceptLocationDisclosure ? { ...boot, mustAcceptLocationDisclosure: false } : boot;
}

async function applyDisclosureAccepted(queued: boolean) {
  const boot = get().bootstrap;
  const next = boot ? { ...boot, mustAcceptLocationDisclosure: false } : boot;
  if (next) await sessionVault.setJSON(KEYS.bootstrap, next);
  set({ bootstrap: next, disclosureQueued: queued, disclosureDeferred: false, disclosureTextUpdated: false });
  if (await releaseForbiddenOps()) await afterLocalWrite();
}

/**
 * Review M11: attendance days whose "Start field work" the server has accepted (its op is SYNCED). A visit op refused
 * FIELD_WORK_NOT_STARTED is then sent again as the SAME operation (same id and recorded time); PHASE10 §11.8: the
 * server accepts it (flagged) once field work has started at all.
 */
function fieldWorkConfirmedDays(ops: readonly OutboxOperation[]): Set<string> {
  return new Set(ops.filter((o) => o.entity === 'attendance' && o.op === 'ACTION' && o.action === START_FIELD_WORK && o.status === 'SYNCED').map((o) => o.entityId));
}

/** Re-queue ops refused with FORBIDDEN that the current bootstrap now allows. Returns how many. */
async function releaseForbiddenOps(): Promise<number> {
  try {
    const all = await engine.listOperations();
    const ops = releasableForbiddenOps(all, get().bootstrap, { fieldWorkConfirmedOn: fieldWorkConfirmedDays(all) });
    for (const op of ops) await engine.retry(op.operationId);
    return ops.length;
  } catch {
    return 0; // DB not ready / being wiped: the next refresh tries again
  }
}

/**
 * Defense in depth for field actions (the screens already hide / redirect): a role without the permission, or a user
 * who has not accepted the location disclosure, cannot write field work into the outbox.
 */
function assertFieldAction(cap: Capability) {
  const boot = get().bootstrap;
  if (!can(boot, cap)) throw new ApiError('FORBIDDEN', 'Your role does not allow this action', false, { capability: cap });
  if (needsLocationDisclosure(boot)) throw new ApiError('FORBIDDEN', 'Location disclosure not accepted', false, { reason: LOCATION_DISCLOSURE_REASON });
}

/** Android channel names as the user reads them (language + the organization's word for approval). */
const channelNames = () => ({ urgent: i18n.t('push.channel.urgent'), default: i18n.t('push.channel.default') });

async function loadTerminology() {
  try {
    const before = channelNames().urgent;
    setTenantTerminology(await repos.terminology.all());
    // P10-I18N6: the organization renamed a term used in a channel name → rename the channel too.
    if (get().session === 'signedIn' && channelNames().urgent !== before) await native().push.ensureChannels(channelNames()).catch(() => undefined);
  } catch {
    /* DB not ready yet */
  }
}

export function isOnline(connected: boolean | null, reachable: boolean | null, devOffline: boolean) {
  if (devOffline) return false;
  return connected !== false && reachable !== false;
}

export { i18n };


// ---------------------------------------------------------------------------------------------------------------
// PHASE9 helpers
// ---------------------------------------------------------------------------------------------------------------

/** Restore the Phase 9 session state after a cold start (all local: works offline). */
async function restoreFieldworkState() {
  const [config, queued] = await Promise.all([
    sessionVault.getJSON<TrackingConfig>(KEYS.trackingConfig).catch(() => null),
    readQueued<TrackingConsentRequest>(KEYS.pendingTrackingConsent, get().me?.user.id).catch(() => null),
  ]);
  const route = await sessionVault.getJSON<RouteSharing>(KEYS.routeSharing).catch(() => null);
  set({ consentQueued: !!queued, trackingConfig: config ? withLocalConsent(config, queued) : null, routeSharing: config ? route : null });
}

/** Phase 11: when the tracking configuration was last asked for (behind the screen: again after 15 minutes). */
let trackingConfigReadAt = 0;
/** How often the server's answer arrived (a read that failed does not count). */
let trackingConfigReads = 0;
/** P11-M129: every reading has a number; `Applied` is the number of the one in force. Never reset: they only grow. */
let trackingConfigAsked = 0;
let trackingConfigApplied = 0;
/** The difference between an upload's answer and the stored configuration that was already looked up. */
let trackingDifference: string | null = null;
const TRACKING_CONFIG_AGAIN_MS = 15 * 60_000;
/** When the server's "not checked in" last led to reading the day behind the screen (0: not since recording began). */
let dayReadAt = 0;
/** The day could not be read: tried again with an upload after this time. */
const DAY_READ_RETRY_MS = 2 * 60_000;
/**
 * Review of 44b442b (S1): behind the screen nothing is pulled, so a day the server closed (automatic check-out, web,
 * correction) shows only in the upload's answer. One complete sync brings the day, then tracking is decided again. A
 * check-in the server does not know yet gives the same answer: that sync sends it, the day stays open on the phone, and
 * recording goes on (its points wait on the phone, core/tracking/holds.ts).
 */
async function readDayBehindScreen(): Promise<void> {
  // a run under way may only send (it would be joined, and nothing read): the next upload asks again
  if (inFront() || !get().tracker.running || engine.isRunning() || Date.now() - dayReadAt < TRACKING_CONFIG_AGAIN_MS) return;
  dayReadAt = Date.now();
  const report = await actions.runSync(false, false).catch(() => null);
  if (!report || report.error || report.skipped) dayReadAt = Date.now() - TRACKING_CONFIG_AGAIN_MS + DAY_READ_RETRY_MS;
  await actions.syncTracking().catch(() => undefined);
}

/**
 * Phase 11 (Android 13+): the notice of the running recording stays hidden while notifications are not allowed, and
 * allowing them does not bring it back. The recording is started again in place, which posts the notice; Android takes
 * that only while the app is in front, so it also waits for the return from the permission question or the settings.
 */
let noticeDue = false;
function showTrackingNotice() {
  if (!noticeDue || !inFront()) return;
  noticeDue = false;
  if (!get().tracker.running) return;
  trackerKey = null;
  void actions.syncTracking().catch(() => undefined);
}
function watchNotificationPermission(): () => void {
  let before: boolean | null = null;
  return usePermissions.subscribe((s) => {
    const row = s.rows.notifications;
    if (!row) return;
    const now = isUsable(row.status.state);
    if (before === false && now) {
      noticeDue = true;
      setTimeout(showTrackingNotice, NOTICE_AFTER_MS);
    }
    before = now;
  });
}
/** The app is in front again a moment after the answer to the permission question. */
const NOTICE_AFTER_MS = 700;

/**
 * The server refused positions (no valid consent, tracking switched off) and the policy that says so could not be read.
 * Recording ends at once, as when the app is closed (headless.ts endRecording), and the stored policy says so. What was
 * recorded stays on the phone. Only the server's own refusal leads here: a lost connection says nothing about consent.
 * `known` = the policy the refusal was compared with: another one that came meanwhile is newer and stays.
 * `askedAt` = when the refused upload began: a consent the server took since then answers this refusal, which was already
 * on its way (review of 791043d).
 */
async function noteTrackingOff(off: SwitchedOff, refusal: unknown, known: TrackingConfig | null, askedAt: number): Promise<void> {
  const epoch = sessionEpoch;
  if (off === 'CONSENT_REQUIRED') {
    // storage that cannot be read: as with the closed app, recording is decided when it can
    const asked = (refusal as { details?: unknown } | null)?.details;
    // the waiting one first: it is remembered as accepted before it leaves the queue (flushTrackingConsent)
    const answers = await readQueued<TrackingConsentRequest>(KEYS.pendingTrackingConsent, get().me?.user.id)
      .then(async (q) => {
        if (waitingConsentAnswers(q, asked)) return true;
        const last = await kv.getJSON<AcceptedConsent>(KEYS.lastTrackingConsent);
        return !!last && last.acceptedAt >= askedAt && waitingConsentAnswers(last, asked);
      })
      .catch(() => true);
    if (answers) return;
  }
  if (!known || get().trackingConfig !== known || get().session !== 'signedIn' || epoch !== sessionEpoch) return;
  const next = switchedOffConfig(known, off);
  set({ trackingConfig: next });
  await sessionVault.setJSON(KEYS.trackingConfig, next).catch(() => undefined);
  await actions.syncTracking().catch(() => undefined);
}

/** Store the tracking config (session vault) with an offline acceptance still applied while it is current. */
async function applyTrackingConfig(config: TrackingConfig | null) {
  const epoch = sessionEpoch;
  if (!config) {
    set({ trackingConfig: null });
    await applyRouteSharing(null);
    await sessionVault.setJSON(KEYS.trackingConfig, null).catch(() => undefined);
    await stopTrackerInTurn('NO_CONFIG');
    void takeBackRecordingNotice('DAY_OVER'); // this person is not recorded (any more)
    return;
  }
  const queued = await readQueued<TrackingConsentRequest>(KEYS.pendingTrackingConsent, get().me?.user.id).catch(() => null);
  if (epoch !== sessionEpoch) return; // the session ended meanwhile: nothing of it is kept
  // An offline acceptance of an older pair is no acceptance of the new one: it is dropped and the screen asks again.
  if (queued && !queuedConsentStillCurrent(queued, config)) {
    await removeQueued(KEYS.pendingTrackingConsent);
    set({ consentQueued: false, consentStale: true, disclosureDeferred: false });
  }
  const next = withLocalConsent(config, queuedConsentStillCurrent(queued, config) ? queued : null);
  await sessionVault.setJSON(KEYS.trackingConfig, next).catch(() => undefined);
  set({ trackingConfig: next });
  // Android report 1 K8: uploads follow the server's interval (Live: every minute), also from the background task
  await gpsBuffer().setUploadEvery(next.uploadEveryMinutes).catch(() => undefined);
  // PHASE10 §2.2: a policy / consent change starts or stops the background tracker.
  if (get().session === 'signedIn') void actions.syncTracking().catch(() => undefined);
}

/** Store the answer; a no that still waits on this phone wins over what the server says. */
async function applyRouteSharing(s: RouteSharing | null) {
  const no = s && (await queuedNo(get().me?.user.id).catch(() => null));
  const next = s && no ? { ...s, accepted: false, at: no.answeredAt ?? s.at } : s;
  set({ routeSharing: next });
  await sessionVault.setJSON(KEYS.routeSharing, next).catch(() => undefined);
}

async function rememberConsent(body: TrackingConsentRequest) {
  await kv.setJSON(KEYS.lastTrackingConsent, { ...body, acceptedAt: Date.now() } satisfies AcceptedConsent);
}

/** A Phase 9 op + its local copy in ONE transaction (nothing half-written), then the usual after-write sync. */
/**
 * Review M10 (§10.3 order attendance → visit → task → expense_claim): the records an op refers to — `customerId` /
 * `visitId` (also on expense items), a task's own visit / customer, the attendance day of a visit transition or of a
 * correction. Returns the newest CREATE among them that is not on the server yet: the op is pushed after the record
 * exists (a later edit of that record does not hold it back, so a refused edit never blocks other records).
 */
const START_FIELD_WORK = 'start_field_work';
const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function crossDependency(op: NewOperation): Promise<string | null> {
  const p = (op.payload ?? {}) as Record<string, unknown>;
  const refs = new Set<string>();
  const candidates: OutboxOperation[] = [];
  const add = (v: unknown) => {
    if (typeof v === 'string' && v && v !== op.entityId) refs.add(v);
  };
  // Review M3: every id-shaped value anywhere in the payload — customerId / visitId, expense items, a form's
  // context.customerId / recordId, entity-lookup values inside a record's data. Ids made on this phone are UUIDs.
  // Values under an "…Id" key (customerId, visitId, recordId) are references whatever their shape.
  const walk = (v: unknown, depth: number, key = '') => {
    if (depth > 8) return;
    if (typeof v === 'string') {
      if (UUID_LIKE.test(v) || /Id$/.test(key)) add(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1, key));
    else if (v && typeof v === 'object') Object.entries(v as Record<string, unknown>).forEach(([k, x]) => walk(x, depth + 1, k));
  };
  add(p.customerId);
  add(p.visitId);
  walk(p, 0);
  if (op.entity === 'task') {
    const task = (await repos.fieldRecords.get('task', op.entityId))?.record as Record<string, unknown> | undefined;
    add(task?.visitId);
    add(task?.customerId);
  }
  // Code review H1 #1: only when the organization asks for attendance before visits (a visit that needs none never
  // waits for — nor is refused with — a check-in the server did not take).
  if (op.entity === 'visit' && get().bootstrap?.policy?.visit?.requireAttendance !== false) {
    const w = (await actions.workingDay()).day;
    // Round 8 T1: the working day may now be the phone's own row (its check-out still here) while the server took the
    // day by a correction — a visit then waits for nothing refused for good on it (as before the rule: the server's row)
    const wCreate = w ? (await engine.unsyncedOpsFor(w.id)).find((o) => o.op === 'CREATE') : undefined;
    const serverHasIt = !!w && !!wCreate && refusedForGood(wCreate) && (await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, w.date)).some((d) => d.date === w.date);
    const dayId = serverHasIt ? undefined : w?.id;
    add(dayId);
    // Review M11: a visit waits for today's "Start field work" that has not reached the server yet (never in the
    // same batch: the engine sends a child only after its parent is SYNCED).
    const start = dayId ? (await engine.unsyncedOpsFor(dayId)).filter((o) => o.op === 'ACTION' && o.action === START_FIELD_WORK).at(-1) : undefined;
    if (start) candidates.push(start);
  }
  // A correction waits for its day's check-in still on its way — never for one refused for good: that is what it fixes
  // (code review H1 re-check: else the correction the Sync card asks for was refused DEPENDENCY_REFUSED on it).
  if (op.entity === 'attendance_correction' && typeof p.date === 'string') {
    const dayId = (await repos.attendance.forDate(p.date, get().bootstrap?.user.id ?? null))?.id;
    const dayCreate = dayId ? (await engine.unsyncedOpsFor(dayId)).find((o) => o.op === 'CREATE') : undefined;
    if (dayCreate && !refusedForGood(dayCreate)) candidates.push(dayCreate);
  }
  let newest: OutboxOperation | null = null;
  for (const c of candidates) if (!newest || c.seq > newest.seq) newest = c;
  for (const id of refs) {
    const create = (await engine.unsyncedOpsFor(id)).find((o) => o.op === 'CREATE');
    if (create && (!newest || create.seq > newest.seq)) newest = create;
  }
  return newest?.operationId ?? null;
}

/**
 * dependsOn of a new op: its own record's unsynced CREATE first (the record must exist), else the newest unsynced
 * CREATE of a record it refers to, else (`ownPrevious`) its own record's previous unsynced op.
 */
/**
 * Phase 11: a customer's CREATE the server refused (not a suspected duplicate: that one has its own answer), with the
 * customer's later field edits still on the phone (folded into the CREATE when it goes again); null when there is none.
 */
async function refusedCustomerCreate(id: string): Promise<{ create: OutboxOperation; edits: OutboxOperation[] } | null> {
  const unsent = await engine.unsyncedOpsFor(id);
  const create = unsent.find((o) => o.entity === 'customer' && o.op === 'CREATE' && o.status === 'FAILED' && o.lastErrorCode !== DUPLICATE_SUSPECTED);
  if (!create) return null;
  return { create, edits: unsent.filter((o) => o.entity === 'customer' && o.op === 'UPDATE' && o.seq > create.seq) };
}
async function dependencyOf(op: NewOperation, ownPrevious = true): Promise<string | null> {
  const own = await engine.unsyncedOpsFor(op.entityId);
  const create = own.find((o) => o.op === 'CREATE');
  if (create) return create.operationId;
  return (await crossDependency(op)) ?? (ownPrevious ? own[own.length - 1]?.operationId ?? null : null);
}


// ---------- PHASE10 N.11: cached online reads ----------
export type CachedRead<T> = { data: T; fetchedAt: number };
const FIELD_READ_PREFIX = 'field.read.v1:';
/** Kept copies of a key family (`daySummary:` …): only the newest few stay (per-day / per-month keys never pile up). */
const FIELD_READ_KEEP = 6;

/**
 * Online: fetch, keep the copy (encrypted session vault, wiped on logout), return it. Offline / failed: the kept copy
 * with the error. Not allowed: FORBIDDEN (the screen shows its permission state; nothing is fetched).
 */
/** PHASE10 §4: the phone sends at most 50 requests per bulk decision (server limit 100). */
export const BULK_APPROVAL_MAX = 50;
/** Row operation ids of one bulk attempt: derived from the batch key so a retry sends the same ids (UUID-shaped). */
export function bulkOperationId(key: string, index: number): string {
  const n = parseInt(key.slice(-4), 16);
  const tail = ((Number.isFinite(n) ? n : 0) + index + 1).toString(16).padStart(4, '0').slice(-4);
  return `${key.slice(0, -4)}${tail}`;
}
// PHASE10 §11.3 route gates (any of; the server filters every block again by permission, module and scope).
const TEAM_LIVE_KEYS = ['gps.live.view', 'att.record.view', 'visit.record.view'] as const;
const MEMBER_DAY_KEYS = ['att.record.view', 'visit.record.view', 'task.record.view', 'exception.record.view'] as const;
const EXCEPTION_VIEW_KEYS = ['exception.record.view', 'exception.record.action'] as const;
const REPLAN_VIEW_KEYS = ['replan.record.manage', 'exception.record.view'] as const;
const TEAM_TASK_KEYS = ['task.record.view', 'task.record.create', 'task.record.close', 'task.record.execute'] as const;
function teamAllowed(keys: readonly string[]): boolean {
  return hasAnyPermission(get().bootstrap, keys);
}
async function online<T>(run: () => Promise<T>): Promise<T> {
  if (!get().online) throw new ApiError('NETWORK_ERROR', 'Offline', true);
  return run();
}
async function pendingTechnical(visitId: string, action: string): Promise<boolean> {
  return (await engine.listOperations()).some((o) => o.entity === 'visit' && o.entityId === visitId && o.action === action && (o.status === 'NOT_SYNCED' || o.status === 'QUEUED' || o.status === 'SYNCING'));
}

/**
 * Simulator H9 — definitions used offline are fetched after a successful sync: the published entities (with their
 * schemas, kept like the Records screen keeps them) and every published form the bootstrap lists that is missing or
 * older on the phone. At most once per PREFETCH_EVERY_MS unless the configuration version changed.
 */
export const PREFETCH_EVERY_MS = 30 * 60_000;
let lastPrefetch: { at: number; config: number | null; user: string | null } | null = null;
export function resetDefinitionPrefetch() {
  lastPrefetch = null;
}
async function prefetchDefinitions(now = Date.now()) {
  const boot = get().bootstrap;
  if (!boot || !get().online || get().session !== 'signedIn') return;
  const config = boot.tenant?.configVersion ?? null;
  const user = boot.user?.id ?? null;
  if (lastPrefetch && lastPrefetch.config === config && lastPrefetch.user === user && now - lastPrefetch.at < PREFETCH_EVERY_MS) return;
  lastPrefetch = { at: now, config, user };
  if (canUseRecords(boot)) await actions.entities();
  for (const f of boot.forms ?? []) {
    const stored = await repos.forms.get(f.key).catch(() => null);
    if (!stored || stored.version < f.version) await actions.formFor(f.key).catch(() => null);
  }
  // Sim run 2 M3: the claim's extra fields are stored with the definitions (sign-in / sync), not on first opening a
  // claim — a claim started offline before that had no field and was refused at sync.
  if (canSubmitExpenses(boot)) await actions.customFieldsFor('claim').catch(() => null);
}

async function cachedRead<T>(key: string, allowed: boolean, fetch: () => Promise<T>, parse: (raw: unknown) => T | null): Promise<{ cached: CachedRead<T> | null; error?: unknown }> {
  const storeKey = FIELD_READ_PREFIX + key;
  const keptRaw = await sessionVault.getJSON<{ data: unknown; fetchedAt: number }>(storeKey).catch(() => null);
  const keptData = keptRaw ? parse(keptRaw.data) : null;
  const kept = keptRaw && keptData != null ? { data: keptData, fetchedAt: keptRaw.fetchedAt } : null;
  if (!allowed) return { cached: null, error: new ApiError('FORBIDDEN', 'Missing permission', false) };
  if (!get().online) return { cached: kept, error: new ApiError('NETWORK_ERROR', 'Offline', true) };
  // Review LOW 6: an answer that arrives after logout / a user switch is never written into the new session's vault.
  const epoch = sessionEpoch;
  try {
    const data = await fetch();
    if (epoch !== sessionEpoch || get().session !== 'signedIn') return { cached: null, error: new StaleSessionError() };
    const fresh = { data, fetchedAt: Date.now() };
    await sessionVault.setJSON(storeKey, fresh).catch(() => undefined);
    await rememberReadKey(key).catch(() => undefined);
    // the session ended while it was being written: the end of the session may already have removed the others
    if (epoch !== sessionEpoch) {
      await forgetRead(key).catch(() => undefined);
      return { cached: null, error: new StaleSessionError() };
    }
    return { cached: fresh };
  } catch (e) {
    if (!isNoAccess(e)) return { cached: kept, error: e };
    // Review 2 no. 10: the server says this is not mine to see (any more) — the copy on the phone goes as well.
    if (epoch === sessionEpoch) await forgetRead(key).catch(() => undefined);
    return { cached: null, error: e };
  }
}
/** The currency of the expense policy kept on the phone (for that date, else the latest kept), or null. */
async function storedExpenseCurrency(date: string): Promise<string | null> {
  const of = async (key: string) => {
    const raw = await sessionVault.getJSON<{ data: unknown }>(FIELD_READ_PREFIX + key).catch(() => null);
    const p = raw ? parseExpensePolicy(raw.data) : null;
    return p && typeof p.currency === 'string' && p.currency ? p.currency : null;
  };
  const exact = await of(`expensePolicy:${date}`);
  if (exact) return exact;
  for (const key of (await sessionVault.getJSON<string[]>(`${FIELD_READ_PREFIX}index:expensePolicy:`).catch(() => null)) ?? []) {
    const c = await of(key);
    if (c) return c;
  }
  return null;
}
/** Kept maps of other people or of the whole team (kept before P3 review should 2) leave the phone. */
async function forgetOthersMaps() {
  const list = (await sessionVault.getJSON<string[]>(`${FIELD_READ_PREFIX}index:layerMap:`).catch(() => null)) ?? [];
  for (const key of list) if (key.split(':')[2] !== 'me') await forgetRead(key);
}
/** A kept own map of the same day and rights that holds every asked layer, cut to them (offline only). */
async function keptMapWith(prefix: string, layers: readonly MapLayer[]): Promise<CachedRead<LayerMapAnswer> | null> {
  const list = (await sessionVault.getJSON<string[]>(`${FIELD_READ_PREFIX}index:layerMap:`).catch(() => null)) ?? [];
  for (const key of list) {
    if (!key.startsWith(prefix)) continue;
    const held = key.slice(prefix.length).split(',');
    if (!layers.every((l) => held.includes(l))) continue;
    const raw = await sessionVault.getJSON<{ data: unknown; fetchedAt: number }>(FIELD_READ_PREFIX + key).catch(() => null);
    const data = raw ? parseLayerMap(raw.data) : null;
    if (!raw || !data) continue;
    return { data: cutLayers(data, layers), fetchedAt: raw.fetchedAt };
  }
  return null;
}
/**
 * Answers kept under a name of their own, not under FIELD_READ_PREFIX: the inbox (with what a notice says about a
 * target or a person), the bootstrap (names of states, rights), the profile and the settings of the recording. The end
 * of a session removes them with the session's other values, but that removal is silent when the storage refuses it —
 * so they are in the noted one as well.
 */
const KEPT_ANSWERS: readonly string[] = [KEYS.notificationsCache, KEYS.bootstrap, KEYS.me, KEYS.trackingConfig, KEYS.routeSharing];
/** How long the end of a session waits for the storage; what is left is removed before the next sign-in. */
const FORGET_READS_TIMEOUT_MS = 2_000;
/**
 * §10, coordinator's decision 2026-12-30: at every end of a session (sign-out, expired, "sign in again", revoked) the
 * kept copies of answers go. They are only copies: changes, files, drafts, positions and answers of the person that
 * wait are stored elsewhere and stay. Never throws and never holds the end of the session up: noted first, the note
 * goes only once the copies are really gone. P11-M142: the background's pause after PERSON_MISMATCH was about this
 * session and ends with it (the hold in memory ends with the session number); the points and their batch stay.
 */
async function forgetKeptReads(): Promise<void> {
  resetDefinitionPrefetch(); // the definitions among them are read again with the next sign-in
  await kv.setItem(KEYS.readsToForget, '1').catch(() => undefined);
  const sweep = sessionVault.removeStartingWith([FIELD_READ_PREFIX, TARGETS_CACHE_KEY], KEPT_ANSWERS).then(() => kv.removeItem(KEYS.readsToForget));
  await settledWithin(Promise.allSettled([sweep, gpsBuffer().askPersonAgain()]), FORGET_READS_TIMEOUT_MS);
}
/** …again while nobody is signed in: at the app start without a session and before a sign-in brings its data. */
async function finishForgettingReads(): Promise<void> {
  if (await kv.getItem(KEYS.readsToForget).catch(() => null)) await forgetKeptReads();
}
async function forgetRead(key: string) {
  await sessionVault.remove(FIELD_READ_PREFIX + key);
  const indexKey = `${FIELD_READ_PREFIX}index:${key.slice(0, key.indexOf(':') + 1)}`;
  const list = key.includes(':') ? await sessionVault.getJSON<string[]>(indexKey) : null;
  if (list?.includes(key)) await sessionVault.setJSON(indexKey, list.filter((k) => k !== key));
}
async function rememberReadKey(key: string) {
  const family = key.includes(':') ? key.slice(0, key.indexOf(':') + 1) : null;
  if (!family) return;
  const indexKey = `${FIELD_READ_PREFIX}index:${family}`;
  const list = ((await sessionVault.getJSON<string[]>(indexKey).catch(() => null)) ?? []).filter((k) => k !== key);
  list.unshift(key);
  for (const old of list.splice(FIELD_READ_KEEP)) await sessionVault.remove(FIELD_READ_PREFIX + old);
  await sessionVault.setJSON(indexKey, list);
}

/** `GET /files/purposes` kept for a day (the server enforces it again on presign). */
const PURPOSES_KEY = `${FIELD_READ_PREFIX}filePurposes`;
async function cachedPurposes(): Promise<CachedRead<PurposeRule[]> | null> {
  const kept = await sessionVault.getJSON<{ data: unknown; fetchedAt: number }>(PURPOSES_KEY).catch(() => null);
  return kept ? { data: parseFilePurposes(kept.data), fetchedAt: kept.fetchedAt } : null;
}
async function refreshPurposes(kept: CachedRead<PurposeRule[]> | null) {
  if (kept && Date.now() - kept.fetchedAt < 86_400_000) return;
  const epoch = sessionEpoch;
  try {
    const data = await api.filePurposes();
    if (epoch === sessionEpoch) await sessionVault.setJSON(PURPOSES_KEY, { data, fetchedAt: Date.now() });
  } catch {
    // offline / older server: the server checks on presign anyway
  }
}

/**
 * Review M9: the local copy, the op and the file references it names are written in ONE transaction (a crash never
 * leaves an op naming a file the phone does not know, nor an orphan reference). Files wait for this op's record.
 */
async function queueFieldOp(f: FieldOp, files: readonly NewFileRef[] = [], before?: () => Promise<void>) {
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    // Code review 3 B1: what the new op replaces goes in the same transaction (all or nothing).
    if (before) await before();
    if (f.local) {
      // The local copy keeps the server version it was based on (null until the server has the record).
      const prev = await repos.fieldRecords.get(f.local.entity, f.local.id);
      await repos.fieldRecords.put({ ...f.local, record: { ...(prev?.record ?? {}), ...f.local.record }, version: prev?.version ?? null });
    }
    await engine.enqueue({ ...f.op, dependsOn: await dependencyOf(f.op) });
    for (const file of files) await fileQueue.add({ ...file, ownerEntityId: file.ownerEntityId ?? f.op.entityId });
  });
  await afterLocalWrite();
  if (files.length) await refreshCounts();
}

/**
 * Make a plan call and keep the server's answer on the phone, like a change of the `plans` pull. Review 2 no. 21: an answer
 * that comes after logout / a user switch is never written into the next session's database, and the button does not
 * wait for a whole sync.
 */
async function keepPlanAnswer(call: () => Promise<{ plan: Plan; record: Record<string, unknown> }>): Promise<Plan> {
  const epoch = sessionEpoch;
  const live = () => epoch === sessionEpoch && get().session === 'signedIn';
  const { plan: res, record } = await call();
  /** The server wins: only a copy older than the answer is replaced. */
  const keep = async () => {
    if (!live()) throw new StaleSessionError();
    const local = (await repos.plans.overlapping(res.periodStart, res.periodEnd)).find((p) => p.id === res.id);
    if (!live()) throw new StaleSessionError();
    if (local && (local.version ?? 0) >= (res.version ?? 0)) return;
    await repos.applier.applyChanges('plans', [{ entity: 'plan', id: res.id, version: res.version ?? 0, deleted: false, record }]);
    set((s) => ({ dataVersion: s.dataVersion + 1 }));
  };
  await keep();
  // A sync already in flight may have pulled the plan before the call and write that older copy now: look again after it.
  void actions.syncNow(true).then(keep).catch(() => undefined);
  return res;
}
function assertOwnPlan(): void {
  if (!canPlanOwnDay(useApp.getState().bootstrap)) throw new ApiError('FORBIDDEN', 'Your role cannot plan its own days', false, { permission: PLAN_OWN_PERMISSIONS[0] });
  if (!useApp.getState().online) throw new ApiError('NETWORK_ERROR', 'Planning needs a connection', true);
}

// ---- PHASE10 N.10 helpers ----
/** Local entity of form drafts (never synced, never pulled; wiped with the database). */
const DRAFT_ENTITY = VISIT_FORM_DRAFT_ENTITY;
/** Draft key of a form context: `record:<entityKey>:<id|new>` / `form:<formKey>:<context|new>`. */
export function draftKey(kind: 'record' | 'form' | 'expense' | 'visit' | 'leave' | 'plan', key: string, id: string): string {
  return `${kind}:${key}:${id}`;
}
/** Review 2 #13: the visit purpose form's draft names the form; null = the key builds before that used (no form key). */
export function visitFormDraftKey(visitId: string, formKey: string | null): string {
  return formKey === null ? draftKey('visit', 'form', visitId) : draftKey('visit', 'form', `${visitId}:${formKey}`);
}
/** Only the captured files still referenced by the values are queued (a removed photo is not uploaded). */
/**
 * Sim run 2 C1: purpose-form files an older build uploaded with the visit as parent were refused (VALIDATION_FAILED,
 * parent MISMATCH). They go again without a parent, still waiting for the visit's completion. Returns how many.
 */
async function releaseRefusedFormFiles(): Promise<number> {
  const store = new SqliteFileRefStore(syncDb);
  let n = 0;
  for (const f of await store.listAll()) {
    if (f.status !== 'FAILED' || f.purpose !== 'FORM_FILE' || f.parentType !== 'visit' || !f.parentId || f.lastError !== 'VALIDATION_FAILED') continue;
    await store.update(f.id, { parentType: null, parentId: null, ownerEntityId: f.ownerEntityId ?? f.parentId, status: 'PENDING_UPLOAD', attempts: 0, lastError: null, nextAttemptAt: 0 });
    n += 1;
  }
  if (n) await refreshCounts();
  return n;
}
/** Sim run 2 C1: visit purpose-form files — no parent on upload, owned (waited for) by the visit's completion. */
export function formFilesOfVisit(files: readonly NewFileRef[], visitId: string): NewFileRef[] {
  return files.map((f) => ({ ...f, parentType: null, parentId: null, ownerEntityId: visitId }));
}
function filesFor(files: readonly NewFileRef[], values: Record<string, unknown>, parentType: string, parentId: string): NewFileRef[] {
  const used = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') used.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
  };
  walk(values);
  return files.filter((f) => used.has(f.id)).map((f) => ({ ...f, purpose: f.purpose, parentType: f.parentType ?? parentType, parentId: f.parentId ?? parentId }));
}

// ---- PHASE10 §2.2 tracker plumbing ----
let trackerKey: string | null = null;
let windowTimer: ReturnType<typeof setTimeout> | null = null;
let windowTimerEpoch = 0;
let bgUnsub: (() => void)[] | null = null;
let bgSource: unknown = null;
// Review H5: one GPS buffer shared with the headless task sink (core/tracking/sink.ts).
configureTrackingSink({ uuid });
function gpsStore(): SampleStore {
  return trackingStore();
}
function gpsBuffer(): GpsBuffer {
  return trackingBuffer();
}
/** Tests: swap the sample store (memory). */
export function setGpsStoreForTests(store: SampleStore | null) {
  configureTrackingSink({ store });
}

/**
 * Code review H1 #7: the working day read again inside the transaction that writes to it. A check-in re-keyed after
 * DUPLICATE (engine.rekeyRecord) moves the phone's row to a new id; the action is written on the day as it is NOW.
 * Still checked in and not checked out, or the action is refused as before.
 */
async function dayInTransaction(before: Attendance): Promise<WithSync<Attendance>> {
  const { day } = await actions.workingDay();
  if (!day?.checkInAt) throw new ApiError('INVALID_TRANSITION', 'Not checked in', false, { reason: 'NOT_CHECKED_IN' });
  if (day.checkOutAt) throw new ApiError('INVALID_TRANSITION', 'Already checked out', false, { reason: 'ALREADY_CHECKED_OUT', date: day.date });
  if (day.date !== before.date) throw new ApiError('CONFLICT', 'The day changed', true, { reason: 'DAY_CHANGED', date: before.date });
  return day;
}
let breakChain: Promise<unknown> = Promise.resolve();
function serialBreak<T>(fn: () => Promise<T>): Promise<T> {
  const run = breakChain.then(fn, fn);
  breakChain = run.catch(() => undefined);
  return run;
}
async function recordBreak(kind: 'start' | 'end', loc: Coords | null) {
  assertFieldAction('attendance.mark');
  if (!trackBreaks(get().bootstrap)) throw new ApiError('INVALID_TRANSITION', 'Breaks are not tracked', false, { reason: 'BREAKS_OFF' });
  const { day: first } = await actions.workingDay();
  if (!first?.checkInAt) throw new ApiError('INVALID_TRANSITION', 'Not checked in', false, { reason: 'NOT_CHECKED_IN' });
  if (first.checkOutAt) throw new ApiError('INVALID_TRANSITION', 'Already checked out', false, { reason: 'ALREADY_CHECKED_OUT', date: first.date });
  // Simulator round 3 T1: where the break starts / ends is on the route too.
  await recordTrackingPoint(loc);
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    // Code review H1 #7: the day is read here, after the position wait (its check-in may have a new id by now).
    const a = await dayInTransaction(first);
    const ops = await engine.listOperations();
    const st = breakState(await repos.attendance.extras(a.id), ops, { id: a.id, checkOutAt: a.checkOutAt });
    if (kind === 'start' && st.onBreakSince) throw new ApiError('INVALID_TRANSITION', 'Already on a break', false, { reason: 'ALREADY_ON_BREAK' });
    if (kind === 'end' && !st.onBreakSince) throw new ApiError('INVALID_TRANSITION', 'Not on a break', false, { reason: 'NOT_ON_BREAK' });
    // Waits for the day's last unsent break action (an end refused with its start), else the check-in; never on a
    // change already refused for good (it would hold this one forever).
    const unsent = ops.filter((o) => o.entityId === a.id && o.status !== 'SYNCED' && (o.op === 'CREATE' || isBreakOp(o)) && !(o.status === 'FAILED' && isFinalRefusal(o)));
    const dep = unsent.sort((x, y) => x.seq - y.seq).at(-1);
    const payload = loc ? { lat: loc.lat, lng: loc.lng, ...positionEvidence(loc) } : {};
    await engine.enqueue({ entity: 'attendance', entityId: a.id, op: 'ACTION', action: kind === 'start' ? BREAK_START : BREAK_END, payload, baseVersion: a.version, dependsOn: dep?.operationId ?? null });
  });
  await afterLocalWrite();
}
/** Review 2 #20: removes drafts of visits / plans that closed (see core/fieldwork/deadDrafts.ts); returns how many. */
async function pruneDeadDrafts(): Promise<number> {
  let plans: Plan[] | null = null;
  let n = 0;
  for (const d of await repos.fieldRecords.list(DRAFT_ENTITY)) {
    const owner = draftOwner(d.id);
    if (!owner) continue;
    let dead = false;
    if (owner.kind === 'visit') {
      const v = await repos.visits.get(owner.id);
      const phase = v ? visitPhase(get().bootstrap, { ...visitServerFacts(await repos.visits.extras(v.id)), ...v }) : 'open';
      dead = (phase === 'done' || phase === 'closed') && !(await engine.unsyncedOpsFor(owner.id)).length;
    } else {
      plans ??= await repos.plans.overlapping('0000-01-01', '9999-12-31');
      const p = plans.find((x) => x.id === owner.id);
      dead = !!p && ownPlanClosedForGood(p, todayStr());
    }
    if (!dead) continue;
    await actions.discardDraft(d.id);
    n += 1;
  }
  if (n) set((s) => ({ droppedDrafts: s.droppedDrafts + n }));
  return n;
}
/**
 * Review 2 #12: a completion that will not be sent (removed after a refusal, or the server's copy kept) gives its form
 * answers back to the form's draft, so the person can fix them and complete again. Values that name a file removed
 * with it are left out; a draft already there (edited since) is never overwritten.
 */
async function keepFormAnswers(op: Pick<OutboxOperation, 'entity' | 'entityId' | 'payload'>, removedFiles: ReadonlySet<string>) {
  const form = (op.payload as { form?: { formKey?: unknown; values?: unknown } }).form;
  if (op.entity !== 'visit' || !form || typeof form.formKey !== 'string' || !form.values || typeof form.values !== 'object') return;
  const key = visitFormDraftKey(op.entityId, form.formKey);
  if (await actions.loadDraft(key).catch(() => null)) return;
  const names = (v: unknown): boolean => (typeof v === 'string' ? removedFiles.has(v) : Array.isArray(v) ? v.some(names) : false);
  const values = Object.fromEntries(Object.entries(form.values as Record<string, unknown>).filter(([, v]) => !names(v)));
  if (Object.keys(values).length) await actions.saveDraft(key, values, []).catch(() => undefined);
}
/** Review 2 #5: a completion that asked for a follow-up was replaced by the server's copy / removed: no request left. */
async function forgetFollowUp(op: Pick<OutboxOperation, 'entity' | 'entityId' | 'payload'>) {
  if (op.entity !== 'visit' || !(op.payload as { followUp?: unknown }).followUp) return;
  const ex = await syncRepos.visits.extras(op.entityId).catch(() => null);
  if (!ex || ex[FOLLOW_UP_REQUESTED_KEY] === undefined) return;
  const { [FOLLOW_UP_REQUESTED_KEY]: _gone, ...rest } = ex;
  void _gone;
  await syncRepos.visits.setExtras(op.entityId, rest);
}
/**
 * Review 2 #2: a check-in an older build made wait for an earlier check-out that can never be sent (refused for good,
 * removed, or a day the server already closed) goes on its own; a DEPENDENCY_REFUSED one is queued again.
 */
/**
 * Security audit 3 A2: a check-out the server refused as earlier than an event it recorded for the day leaves the day
 * open on the server: the phone's copy opens again (check-out time and position cleared) so the person checks out again.
 * The refused change stays visible until then. Returns how many days opened again.
 */
async function reopenEarlyCheckOuts(): Promise<number> {
  const early = (await engine.listOperations()).filter((o) => earlyCheckOut(o));
  if (!early.length) return 0;
  const db = await getDb();
  let n = 0;
  for (const o of early) {
    const r = await db.runAsync('UPDATE attendance SET check_out_at = NULL, check_out_lat = NULL, check_out_lng = NULL WHERE id = ? AND check_out_at IS NOT NULL', [o.entityId]);
    n += Number((r as { changes?: number } | undefined)?.changes ?? 0);
  }
  return n;
}
/** Code review H1 #1: does the server check attendance for this visit op (policy, and a state of work)? */
function visitNeedsAttendance(op: Pick<OutboxOperation, 'entity' | 'entityId' | 'payload'>): boolean {
  const boot = get().bootstrap;
  if (!boot || boot.policy?.visit?.requireAttendance === false) return false;
  const wf = visitWorkflowOf(boot, waitingVisits.get(op.entityId)) ?? boot.workflows.visit;
  return needsDayCheckIn(op, (status) => stateOf(wf, status)?.category === 'IN_PROGRESS');
}
/**
 * Code review re-check P1: my days the server has a check-in for (accepted, or pulled), read before each sync run and
 * when the Sync card asks — the waits of visit actions use them (a visit its day covers never waits).
 */
let serverDays: ServerDay[] = [];
/** P11-M103: the workflow version of each visit with something to send, read together with the days. */
let waitingVisits: ReadonlyMap<string, { workflowVersion: number | null }> = new Map();
async function loadServerDays(): Promise<void> {
  const zone = orgTimeZone(get().bootstrap, get().me);
  const all = await engine.listOperations();
  const since = all.reduce((m, o) => (o.status !== 'SYNCED' && o.clientTime < m ? o.clientTime : m), new Date().toISOString());
  const ids = [...new Set(all.filter((o) => o.entity === 'visit' && o.status !== 'SYNCED').map((o) => o.entityId))];
  waitingVisits = new Map(await Promise.all(ids.map(async (id) => [id, { workflowVersion: visitServerFacts(await repos.visits.extras(id)).workflowVersion }] as const)));
  serverDays = await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, orgDayOf(zone, new Date(Date.parse(since) - 86_400_000)));
}
/**
 * P11-M103: one of my open or running visits is in a workflow version this phone does not have (closed ones are never
 * among the server's older versions; `statusCategory` says what they are).
 */
async function visitVersionMissing(): Promise<boolean> {
  const boot = get().bootstrap;
  if (typeof boot?.workflowVersions?.visit !== 'number') return false;
  const rows = await (await getDb()).getAllAsync<{ v: number }>(
    `SELECT DISTINCT json_extract(data, '$.workflowVersion') AS v FROM visits
     WHERE (user_id IS NULL OR user_id = ?) AND json_valid(data) AND json_extract(data, '$.statusCategory') IN ('OPEN', 'IN_PROGRESS')`,
    [boot.user.id],
  );
  return rows.some((r) => visitWorkflowMissing(boot, { workflowVersion: r.v }));
}
function visitWaitsFor(op: OutboxOperation, all: readonly OutboxOperation[]): string | null {
  return visitNeedsAttendance(op) ? checkInWaitedFor(op, all, serverDays) : null;
}
/**
 * Code review H1 #1 / re-check P4: visit ops refused ATTENDANCE_REQUIRED / DAY_CHECKED_OUT (or held by an older build
 * on a check-in refused for good) go again, with what followed them, once a day on the server covers them — or once
 * the organization no longer requires attendance — once per day (check-in and check-out) / rule change. Returns how many.
 */
async function requeueAfterDayCheckIn(): Promise<number> {
  const all = await engine.listOperations();
  if (!all.some((o) => o.status === 'FAILED' && o.entity === 'visit' && (attendanceRefused(o) || o.lastErrorCode === DEPENDENCY_REFUSED))) return 0;
  const since = all.reduce((m, o) => (o.status === 'FAILED' && o.clientTime < m ? o.clientTime : m), '9999');
  const days = await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, orgDayOf(orgTimeZone(get().bootstrap, get().me), new Date(Date.parse(since) - 86_400_000)));
  const plan = requeueAfterCheckIn(all, days, get().bootstrap?.policy?.visit?.requireAttendance !== false);
  if (!plan.length) return 0;
  const n = await engine.requeue(plan);
  if (n) await refreshCounts();
  return n;
}
const refusedForGood = (o: OutboxOperation) => o.status === 'FAILED' && isFinalRefusal(o);
/**
 * What the Sync card says of changes that wait for a day's correction (`actions.correctionWaits`): `waits` per op;
 * `settled`: operation ids of refused check-ins the server's day replaces (removable with that day's own changes);
 * `applied`: those own changes (op id → date); `corrected`: dates with an approved request with times;
 * `keepsCheckOut`: refused check-ins the server has a day for without their check-out (no Remove; a new request).
 */
/** `earlier` (review of f1b789d): check-in op id → the server's earlier check-out and the phone's, for that day. */
/**
 * `othersWait` (second review of 7eb7d14..db2af86, 6): more than that day's own changes wait on the check-in (a visit
 * step): the times are said, but "keep the server's" is not offered (it would remove them) until those are decided.
 */
export type EarlierCheckOut = { serverOut: string; phoneOut: string; othersWait?: true };
export type CorrectionWaits = {
  waits: Record<string, { date: string; kind: 'GOES' | 'DAY' }>; settled: string[]; applied: Record<string, string>; corrected: string[]; keepsCheckOut: string[];
  earlier: Record<string, EarlierCheckOut>;
};
/**
 * Simulator round 6 L6: what still waits (through dependsOn) on a refused check-in is only that day's own changes
 * (check-out, breaks) — no visit step, record or claim, which would be removed with it.
 */
function onlyDayChangesWaitOn(checkIn: OutboxOperation, ops: readonly OutboxOperation[]): boolean {
  const ids = new Set([checkIn.operationId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const o of ops) {
      if (o.dependsOn && ids.has(o.dependsOn) && !ids.has(o.operationId) && o.status !== 'SYNCED' && o.status !== 'SYNCING') {
        if (o.entity !== 'attendance' || o.entityId !== checkIn.entityId) return false;
        ids.add(o.operationId);
        grew = true;
      }
    }
  }
  return true;
}
/**
 * The removal of a change that cannot be sent, with what waits on it and the files they carried. `checkInMayGo`: the
 * caller checked that this refused check-in may go (its day settled, or the server's earlier check-out kept, confirmed).
 */
async function removeUnsendable(operationId: string, checkInMayGo: boolean): Promise<OutboxOperation | null> {
  const log = (o: OutboxOperation) => syncRepos.opLog.add('DISCARDED_UNSENDABLE', o, { userId: get().bootstrap?.user.id ?? null, lastErrorCode: o.lastErrorCode ?? null, details: o.lastErrorDetails ?? null });
  // Simulator re-test (1): the changes that wait on this one (a completion after a refused check-in) go with it.
  const dependents = await engine.dependentsOf(operationId);
  // Simulator round 6 L6: a check-in whose day a correction settled (the server has its times) may go too.
  const op = await engine.discard(operationId, (o) => (canDiscard(o) && !leftScopeIssue(o)) || (checkInMayGo && o.entity === 'attendance' && o.op === 'CREATE' && refusedForGood(o)), log);
  if (op) {
    const removed = [op];
    for (const d of dependents) {
      const gone = await engine.discard(d.operationId, () => true, log);
      if (gone) removed.push(gone);
    }
    // …and the photos / files those changes carried (never uploaded; nothing would send them now).
    const orphaned = new Set<string>();
    for (const r of removed) if (!(await engine.unsyncedOpsFor(r.entityId)).length) orphaned.add(r.entityId);
    const store = new SqliteFileRefStore(syncDb);
    const files = filesOfRemovedOps(await store.listAll(), removed.map((r) => r.payload), orphaned);
    for (const f of files) await store.remove(f.id);
    if (files.length) wipeEvidenceFiles(nativeFs, files.map((f) => resolveUri(f.localUri)), { folders: false });
    for (const r of removed) await forgetFollowUp(r);
    for (const r of removed) await keepFormAnswers(r, new Set(files.map((f) => f.id)));
    for (const r of removed) await syncRepos.applier.forgetRecord?.(r.entity, r.entityId);
    for (const ds of new Set(removed.map((r) => DISCARD_REFETCH[r.entity]))) if (ds) await engine.refetchDataset(ds);
  }
  await afterLocalWrite();
  if (op) void actions.syncNow();
  return op;
}
/** Simulator round 6 L6: a refused check-in whose day the server now has (its correction was applied). */
async function settledCheckIn(o: OutboxOperation | undefined, ops: readonly OutboxOperation[]): Promise<boolean> {
  if (!o || o.entity !== 'attendance' || o.op !== 'CREATE' || !refusedForGood(o) || typeof o.payload.date !== 'string') return false;
  const days = await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, o.payload.date).catch(() => []);
  return settledCheckIns(ops, days).has(o.operationId);
}
/**
 * Review of f098e13 (blocker): a refused check-in the server has a day for, with its check-out still on this phone and
 * not on the server's day — removing it would remove the only copy of that check-out time.
 */
async function keepsCheckOut(o: OutboxOperation | undefined, ops: readonly OutboxOperation[]): Promise<boolean> {
  if (!o || o.entity !== 'attendance' || o.op !== 'CREATE' || typeof o.payload.date !== 'string' || !unsentCheckOutOf(o, ops)) return false;
  const days = await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, o.payload.date).catch(() => []);
  return days.some((d) => d.date === o.payload.date) && !settledCheckIns(ops, days).has(o.operationId);
}
/**
 * Code review H1 re-check: a correction request an earlier build made wait for its day's check-in, refused
 * DEPENDENCY_REFUSED when that check-in was refused for good — it goes now, on its own (the correction fixes that day).
 */
async function releaseCorrectionsHeldOnCheckIn(): Promise<number> {
  const all = await engine.listOperations();
  const byId = new Map(all.map((o) => [o.operationId, o]));
  let n = 0;
  for (const o of all) {
    if (o.entity !== 'attendance_correction' || o.status !== 'FAILED' || o.lastErrorCode !== DEPENDENCY_REFUSED || !o.dependsOn) continue;
    const dep = byId.get(o.dependsOn);
    if (!dep || dep.entity !== 'attendance' || dep.op !== 'CREATE' || !refusedForGood(dep)) continue;
    await outboxStore.update(o.operationId, { dependsOn: null, status: 'QUEUED', lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, nextAttemptAt: 0, updatedAt: Date.now() });
    n++;
  }
  return n;
}
async function releaseStuckCheckIns(): Promise<number> {
  const all = await engine.listOperations();
  const byId = new Map(all.map((o) => [o.operationId, o]));
  const stuck = stuckCheckIns(all, (id) => byId.get(id));
  for (const o of stuck) {
    await outboxStore.update(o.operationId, o.status === 'FAILED'
      ? { dependsOn: null, status: 'QUEUED', lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, nextAttemptAt: 0, updatedAt: Date.now() }
      : { dependsOn: null, updatedAt: Date.now() });
  }
  return stuck.length;
}
/** A copy without one key (the person's id is the server's, never sent). */
function omitKey<T extends object, K extends keyof T>(o: T, k: K): Omit<T, K> {
  const c = { ...o };
  delete c[k];
  return c;
}
export { trackBreaks } from './fieldwork/breaks';
export function startFieldWorkStep(boot: Bootstrap | null | undefined): boolean {
  return (boot?.policy?.attendance as { startFieldWorkStep?: unknown } | undefined)?.startFieldWorkStep === true;
}
/**
 * Code review H1 #6 / re-check P2, P6: the days whose points stay on the phone (core/tracking/holds.ts) — from the
 * outbox, the server's days (a correction approved arrives as the day), my correction requests and the server's
 * retention (tracking config `rawRetentionDays`). Rebuilt only when one of them changed (a cheap fingerprint of the
 * attendance ops, the attendance days and the corrections), not for every delivery of points.
 */
let holdsKey: string | null = null;
async function holdInputsKey(): Promise<string | null> {
  const d = await getDb();
  const r = await d.getFirstAsync<{ k: string | null }>(
    `SELECT (SELECT IFNULL(group_concat(operation_id || ':' || status || ':' || IFNULL(last_error_code, '') || ':' || updated_at, ','), '') FROM outbox WHERE entity IN ('attendance', 'attendance_correction'))
       || '|' || (SELECT COUNT(*) || ':' || IFNULL(SUM(updated_at), 0) || ':' || IFNULL(SUM(IFNULL(version, 0)), 0) FROM attendance)
       || '|' || (SELECT COUNT(*) FROM attendance WHERE data LIKE '%CLOCK_SKEW%')
       || '|' || (SELECT COUNT(*) || ':' || IFNULL(SUM(updated_at), 0) FROM field_records WHERE entity = 'attendance_correction') AS k`,
  );
  return r?.k ? `${r.k}|${get().trackingConfig?.rawRetentionDays ?? ''}|${get().bootstrap?.user.id ?? ''}|${todayStr()}|${String(correctionWindowDays())}|${canRequestCorrection(get().bootstrap)}` : null;
}
let offDutyNow: SampleRange[] = [];
/**
 * Phase 11 B3 (round 9): the server's day has an earlier check-out than this phone's, and the card asks the person to
 * choose. The points between the two times are held while the choice is open: an approved later time sends them (the
 * day is then settled and the hold ends), keeping the server's time deletes them (keepServerCheckOut).
 */
function checkOutChoiceHolds(ops: readonly OutboxOperation[], days: readonly { date: string; checkOutAt: string | null }[]): HeldDay[] {
  const days_ = get().trackingConfig?.rawRetentionDays;
  const keepMs = (typeof days_ === 'number' && days_ > 0 ? days_ : DEFAULT_RETENTION_DAYS) * 86_400_000;
  return ops.flatMap((ci) => {
    const e = earlierCheckOutOf(ci, ops, days);
    const from = e ? Date.parse(e.serverOut) : NaN;
    const until = e ? Date.parse(e.phoneOut) : NaN;
    if (!e || !(until > from) || !(from + keepMs > Date.now())) return [];
    return [{ date: String(ci.payload.date), from: new Date(from).toISOString(), until: new Date(until).toISOString(), reason: 'CORRECTION' as const, expiresAt: from + keepMs }];
  });
}
async function reconcileTrackingHold(): Promise<void> {
  const key = await holdInputsKey().catch(() => null);
  // round 8 T1: points recorded since in an off-duty time go too (the ranges change only with the inputs)
  if (key !== null && key === holdsKey) return void (await gpsBuffer().setOffDuty(offDutyNow));
  const [ops, rows] = await Promise.all([engine.listOperations(), repos.fieldRecords.list('attendance_correction').catch(() => [])]);
  const checkInDates = ops.filter((o) => o.entity === 'attendance' && o.op === 'CREATE' && o.status !== 'SYNCED').map((o) => String(o.payload.date ?? '')).filter(Boolean).sort();
  const days = checkInDates.length ? await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, checkInDates[0]!) : [];
  const holds = trackingHolds(ops, correctionStatesOf(ops, rows), new Set(days.map((d) => d.date)), get().trackingConfig?.rawRetentionDays ?? null, Date.now(), correctionOpenOn());
  await gpsBuffer().setHolds([...holds, ...checkOutChoiceHolds(ops, days)]);
  // Round 8 T1: after a check-out still on the phone the person is not at work — those points are deleted, never sent
  // Second review of 7eb7d14..db2af86 (4): a check-out the server took with CLOCK_SKEW (it used its own time)
  const skewed = await skewedCheckOuts(ops);
  const outs = ops.filter((o) => isUnsentCheckOut(o) || skewed.has(o.operationId)).map(checkOutAt).filter(Boolean).sort();
  // (the UTC date of a check-out is never after the organization's date of it)
  const later = outs.length ? await repos.attendance.serverCheckIns(get().bootstrap?.user.id ?? null, outs[0]!.slice(0, 10)).catch(() => []) : [];
  offDutyNow = offDutyRanges(ops, later.map((d) => ({ id: d.id, date: d.date, checkInAt: d.checkInAt })), skewed);
  await gpsBuffer().setOffDuty(offDutyNow);
  holdsKey = key;
}
/**
 * Second review of 7eb7d14..db2af86 (4): check-outs of this phone the server accepted with the flag CLOCK_SKEW (the
 * phone's clock was off; the server used its own time). Read from the day's record as the server last sent it.
 */
async function skewedCheckOuts(ops: readonly OutboxOperation[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const o of ops) {
    if (!(o.entity === 'attendance' && o.op !== 'CREATE' && o.payload.checkOut === true && o.status === 'SYNCED' && o.resolution == null && !earlyCheckOut(o))) continue;
    const extras = await repos.attendance.extras(o.entityId).catch(() => null);
    if (flagsOf(extras).includes('CLOCK_SKEW')) out.add(o.operationId);
  }
  return out;
}
/** Round 8 T1: the person's own check-out, on this phone and not discarded (waiting, held or refused). */
function isUnsentCheckOut(o: OutboxOperation): boolean {
  // review of 47f1fda: an early check-out (BEFORE_LAST_EVENT) leaves the day open — same meaning as CLOSED_ON_PHONE_SQL
  return o.entity === 'attendance' && o.op !== 'CREATE' && o.payload.checkOut === true && o.status !== 'SYNCED' && !earlyCheckOut(o);
}
/**
 * Round 8 T1: from each such check-out until the next check-in after it (this phone's or the server's), if any. A
 * check-out the person removed is SYNCED/DISCARDED and makes no range (the day is open again).
 * Phase 11 (phone clock behind): never the check-out's own day (its row, or the server's row of that date: one day per
 * date), and a check-in of this phone only when it was made after the check-out (queue order) — so a check-out time
 * before its own check-in still ends the work.
 */
export function offDutyRanges(
  ops: readonly OutboxOperation[],
  serverCheckIns: readonly (string | { id: string; date?: string; checkInAt: string })[],
  /** Second review (4): accepted check-outs the server flagged CLOCK_SKEW (operation ids) — see skewedCheckOuts. */
  acceptedSkewed: ReadonlySet<string> = new Set(),
): SampleRange[] {
  const iso = (t: string) => new Date(Date.parse(t)).toISOString();
  const phoneIns = ops.filter((o) => o.entity === 'attendance' && o.op === 'CREATE' && o.resolution !== 'DISCARDED' && typeof o.payload.checkInAt === 'string');
  const serverIns = serverCheckIns.map((x) => (typeof x === 'string' ? { id: null, date: undefined, checkInAt: x } : x));
  return ops.filter((o) => isUnsentCheckOut(o) || acceptedSkewed.has(o.operationId)).flatMap((o) => {
    const at = Date.parse(checkOutAt(o));
    if (!Number.isFinite(at)) return [];
    // a check-in made on this phone after the check-out ends the range whatever its clock time (then none is off duty)
    const ownDate = phoneIns.find((c) => c.entityId === o.entityId)?.payload.date;
    const phoneNext = phoneIns.filter((c) => c.entityId !== o.entityId && c.seq > o.seq).sort((x, y) => x.seq - y.seq)[0];
    const phoneAt = phoneNext ? iso(String(phoneNext.payload.checkInAt)) : null;
    const serverAt = serverIns.filter((d) => d.id !== o.entityId && !(ownDate && d.date === ownDate) && Date.parse(d.checkInAt) > at).map((d) => iso(d.checkInAt)).sort()[0] ?? null;
    const next = [phoneAt, serverAt].filter((x): x is string => x !== null).sort()[0] ?? null;
    // Third review of 12f7f38 (3): a server check-in of a later day than this check-out's own day, but not later than its
    // time (one of the two clocks was off) — where the next day began is unknown, so nothing here is sure.
    const laterDayEarlier = !!ownDate && serverIns.some((d) => d.id !== o.entityId && typeof d.date === 'string' && d.date > ownDate && Date.parse(d.checkInAt) <= at);
    const afterId = o.localChange?.lastPointId;
    // Review of 7eb7d14 (3): …and at that check-in's newest point (its clock may have been ahead: its time alone would
    // take the new day's points with it)
    const untilId = phoneNext?.localChange?.lastPointId;
    // Review of 7eb7d14 (3, 4): deleted only when both ends are sure — the start by the check-out's newest point, the end
    // open or by the next check-in's newest point. A server check-in time (another clock) or an older build's op is a
    // guess: those points are held, never deleted, and go up once the check-out is sent (the server decides).
    const sure = !laterDayEarlier && typeof afterId === 'number' && (next === null || (next === phoneAt && typeof untilId === 'number'));
    // Second review (4): after a check-out the server accepted with CLOCK_SKEW only the points that are sure on both
    // sides go — stored after the check-out (point id) AND recorded after it on the same phone clock (time), up to this
    // phone's next check-in by its newest point. Anything less sure is not held for ever: it is sent as before and the
    // server, which knows its own check-out time, decides.
    if (o.status === 'SYNCED' && !sure) return [];
    return [{
      from: new Date(at).toISOString(),
      until: next,
      ...(typeof afterId === 'number' ? { afterId } : {}),
      ...(typeof untilId === 'number' ? { untilId } : {}),
      ...(sure ? {} : { keep: true }),
    }];
  });
}
/** Simulator round 6 R1: the organization's correction window (policy attendance.correctionWindowDays). */
function correctionWindowDays(): unknown {
  return (get().bootstrap?.policy?.attendance as { correctionWindowDays?: unknown } | undefined)?.correctionWindowDays;
}
/** Whether a new correction may still be asked for a date (today, in the organization's days). */
function correctionOpenOn(): (date: string) => boolean {
  // Review of f098e13 (2): a person without the right to ask for corrections has no request to wait for
  if (!canRequestCorrection(get().bootstrap)) return () => false;
  const today = todayStr();
  const days = correctionWindowDays();
  return (date) => correctionAllowed(date, today, days);
}
/**
 * Review of f098e13 (2): my correction requests as the hold rule reads them — a request of this phone that can never be
 * sent (refused for good before the server stored it) is no request on its way.
 */
function correctionStatesOf(ops: readonly OutboxOperation[], rows: readonly { id: string; record: Record<string, unknown> }[]): CorrectionState[] {
  const dead = new Set(ops.filter((o) => o.entity === 'attendance_correction' && o.op === 'CREATE' && refusedForGood(o)).map((o) => o.entityId));
  return rows.flatMap((r) => {
    const c = correctionState(r.record);
    return c.status === null && dead.has(r.id) ? [] : [c];
  });
}
/**
 * Review of f098e13 (blocker): the refused check-ins whose day the server now has AND that nothing of the person's
 * would be lost with: no check-out of it waits on this phone, or the server's day has a check-out at least as late
 * (one minute for the seconds a request without them cuts). A day given its check-in only (a request made while still
 * at work) keeps the check-out card, which asks for a new request with both times. With two check-ins of one date the
 * later one's check-out must be covered too. Only that day's own changes may wait on it (never a visit step).
 */
function settledCheckIns(ops: readonly OutboxOperation[], days: readonly { date: string; checkOutAt: string | null }[]): Set<string> {
  const out = new Set<string>();
  const refused = ops.filter((o) => o.entity === 'attendance' && o.op === 'CREATE' && refusedForGood(o) && typeof o.payload.date === 'string');
  for (const ci of refused) {
    const theirs = days.filter((d) => d.date === ci.payload.date);
    if (!theirs.length || !onlyDayChangesWaitOn(ci, ops)) continue;
    const checkOut = unsentCheckOutOf(ci, ops);
    if (!checkOut) {
      out.add(ci.operationId);
      continue;
    }
    const outAt = Date.parse(checkOutAt(checkOut));
    if (theirs.some((d) => d.checkOutAt && Number.isFinite(outAt) && Date.parse(d.checkOutAt) >= outAt - 60_000)) out.add(ci.operationId);
  }
  return out;
}
/**
 * Review of f1b789d: the server's day has a check-out, but an earlier one (by more than a minute) than this phone's
 * unsent check-out — not settled, not "no check-out": the person chooses (a correction, or keep the server's). Only for
 * a refused check-in that only its day's own changes wait on (never a visit step). The server's latest check-out counts.
 */
function earlierCheckOutOf(ci: OutboxOperation, ops: readonly OutboxOperation[], days: readonly { date: string; checkOutAt: string | null }[]): EarlierCheckOut | null {
  if (ci.entity !== 'attendance' || ci.op !== 'CREATE' || !refusedForGood(ci) || typeof ci.payload.date !== 'string') return null;
  if (settledCheckIns(ops, days).has(ci.operationId)) return null;
  const checkOut = unsentCheckOutOf(ci, ops);
  const outs = days.filter((d) => d.date === ci.payload.date && d.checkOutAt).map((d) => d.checkOutAt!).sort((a, b) => Date.parse(a) - Date.parse(b));
  if (!checkOut || !outs.length) return null;
  // Second review (6): with a visit step also waiting, the card still says the server has a check-out (never "without
  // this check-out"), flagged so that nothing is offered that would remove the visit step
  return { serverOut: outs.at(-1)!, phoneOut: checkOutAt(checkOut), ...(onlyDayChangesWaitOn(ci, ops) ? {} : { othersWait: true as const }) };
}
/** The check-out of a day still on this phone (null: none). */
function unsentCheckOutOf(checkIn: OutboxOperation, ops: readonly OutboxOperation[]): OutboxOperation | null {
  return ops.find((o) => o.entity === 'attendance' && o.entityId === checkIn.entityId && o.op !== 'CREATE' && o.payload.checkOut === true && o.status !== 'SYNCED') ?? null;
}
function checkOutAt(o: OutboxOperation): string {
  const at = o.localChange?.checkOutAt;
  return typeof at === 'string' && at ? at : o.clientTime;
}
/** Code review re-check P2: the server's rows of my corrections, kept with the phone's own (not over unsent work). */
async function storeCorrections(rows: readonly CorrectionRow[]): Promise<void> {
  const pending = new Set((await engine.listOperations()).filter((o) => o.entity === 'attendance_correction' && o.status !== 'SYNCED').map((o) => o.entityId));
  for (const r of rows) {
    if (pending.has(r.id)) continue;
    await repos.fieldRecords.put({ entity: 'attendance_correction', id: r.id, dataset: LOCAL_CORRECTIONS, version: r.version ?? null, record: r as unknown as Record<string, unknown> });
  }
}
/**
 * Code review re-check P2: while a day's points are held for a correction, its decision is read with the sync (at most
 * every 30 minutes) — so a rejection or cancellation releases them although the corrections screen is never opened.
 */
let correctionsReadAt = 0;
const CORRECTIONS_READ_EVERY_MS = 30 * 60_000;
async function refreshCorrectionsForHolds(): Promise<void> {
  if (Date.now() - correctionsReadAt < CORRECTIONS_READ_EVERY_MS) return;
  await reconcileTrackingHold().catch(() => undefined);
  if (!(await gpsBuffer().holds()).some((h) => h.reason === 'CORRECTION')) return;
  correctionsReadAt = Date.now();
  await actions.myCorrections();
}
async function refreshGpsCounts() {
  await reconcileTrackingHold().catch(() => undefined);
  const c = await gpsBuffer().counts().catch(() => null);
  if (c) {
    set((x) => ({
      tracker: {
        ...x.tracker, waiting: c.waiting, held: c.held, heldForCorrection: c.heldForCorrection, lastSentAt: c.lastSentAt, lastAcceptedAt: c.lastAcceptedAt, lastResult: c.lastResult,
        droppedPending: c.droppedPending, droppedTotal: c.droppedTotal, uploadError: c.waiting ? c.lastError : null,
      },
    }));
  }
}
/**
 * Simulator round 3 T1: a point of the route taken now (check-out, break, stop of tracking), stored like an OS delivery
 * — only while tracking runs and inside its window (`persistSamples`). Without a position given, the phone's last known
 * one (≤ 2 min old) is used, never a new fix that would keep the person waiting.
 */
let lastEndPointAt = 0;
/**
 * Phase 11: recording was switched on — the system first hands over a position from before (not kept), and in periodic
 * mode the next one comes an interval later (20 minutes): one new position is asked for now.
 */
async function recordStartPoint(): Promise<void> {
  const fix = await native().location.current({ ask: false, fresh: true, timeoutMs: 20_000 }).catch(() => null);
  if (!fix || !get().tracker.running) return;
  await persistSamples([{ t: fix.capturedAt, lat: fix.lat, lng: fix.lng, acc: fix.accuracyM ?? null, speed: null, heading: null, isMock: !!fix.isMock, battery: null, provider: native().background.provider }], Date.now(), true).catch(() => undefined);
}
async function recordTrackingPoint(loc: Coords | null | undefined): Promise<void> {
  try {
    if (!get().tracker.running) return;
    const fix: Coords | null = loc ?? (await native().location.current({ ask: false, fresh: false, maxAgeMs: 120_000, timeoutMs: 3000 }).then((f) => (f ? withFixTime({ lat: f.lat, lng: f.lng, accuracyM: f.accuracyM, isMock: f.isMock }, f.capturedAt) : null), () => null));
    if (!fix) return;
    // Phase 11: the time the position was taken — one from before recording was switched on is not kept (persistSamples)
    const sample: BackgroundSample = { t: fixTimeOf(fix) ?? new Date().toISOString(), lat: fix.lat, lng: fix.lng, acc: fix.accuracyM ?? null, speed: null, heading: null, isMock: !!fix.isMock, battery: null, provider: native().background.provider };
    const r = await persistSamples([sample]);
    if (r.stored) lastEndPointAt = Date.now();
  } catch {
    // a point less on the map; never blocks the check-out or the break
  }
}
/** The attendance day as the tracking rule takes it; `shiftEnd` only when its check-in was made after midnight (P11-M130). */
function trackDayOf(a: Attendance, started: unknown): NonNullable<TrackDay> {
  const { bootstrap: boot, me } = get();
  const zone = orgTimeZone(boot, me);
  const morning = addDays(a.date, 1);
  const late = !!a.checkInAt && zonedParts(a.checkInAt, zone)?.date === morning;
  const shiftEnd = late ? (shiftFromYesterday(parseOrgSettings(boot?.orgSettings), parseOrgCalendar(boot?.calendar), morning, zone)?.until ?? null) : null;
  return { date: a.date, shiftEnd, unsent: a.version == null, checkInAt: a.checkInAt, checkOutAt: a.checkOutAt, fieldWorkStartedAt: typeof started === 'string' ? started : null };
}
/** The server refused this day's check-in because the same night already has one on another date (ALREADY_CHECKED_IN). */
async function refusedForAnotherDay(a: Pick<Attendance, 'id' | 'date'>): Promise<boolean> {
  return (await engine.listOperations()).some((o) => {
    const named = (o.lastErrorDetails as { date?: unknown } | null | undefined)?.date;
    return o.entity === 'attendance' && o.op === 'CREATE' && o.entityId === a.id && checkInOnServer(o) && typeof named === 'string' && named !== a.date;
  });
}
/**
 * The tracking decision itself (was the body of syncTracking): only inside a turn. `turn` stops being current when a
 * later decision had to go on without waiting for this one (a native call hung): from then on it starts nothing.
 */
async function decideTracking(epoch: number, turn: number): Promise<void> {
  listenToBackground();
  const s = get();
  if (sessionEnding) return stopTracker('LOGGED_OUT', turn);
  if (s.session !== 'signedIn' || !isModuleEnabled(s.bootstrap?.modules, 'gps_tracking')) {
    await stopTracker('NO_CONFIG', turn);
    if (s.session !== 'unknown') void takeBackRecordingNotice('DAY_OVER');
    return;
  }
  // P10-S1: the open day, even when it began before midnight (tracking does not stop at 00:00).
  const read = await actions.workingDay().then((w) => w.day, () => undefined);
  const a = read ?? null;
  const started = a ? ((await repos.attendance.extras(a.id).catch(() => ({}))) as Record<string, unknown>).fieldWorkStartedAt : null;
  const track = a ? trackDayOf(a, started) : null;
  const rule = { startFieldWorkStep: startFieldWorkStep(s.bootstrap), now: new Date(), timeZone: orgTimeZone(s.bootstrap, s.me) };
  const decision = trackingDecision(s.trackingConfig, track, rule);
  if (!trackingTurnCurrent(turn)) return;
  if (epoch === windowTimerEpoch) scheduleWindowCheck(s.trackingConfig, orgTimeZone(s.bootstrap, s.me));
  if (!decision.run) {
    await stopTracker(decision.reason, turn);
    const begins = recordingBegins(s.trackingConfig, track, { ...rule, now: new Date() });
    if (begins && trackingTurnCurrent(turn)) await waitForHours({ ...begins, title: i18n.t('tracking.title'), body: i18n.t('tracking.reopen') });
    void takeBackRecordingNotice(nothingToRecord(read, decision.reason) ? 'DAY_OVER' : 'ALLOWED');
    return;
  }
  const bg = native().background;
  if (bg.unavailable) return stopTracker(bg.unavailable, turn);
  const cfg = backgroundConfigFor(s.trackingConfig!, decision.mode, { title: i18n.t('tracking.notifyTitle'), body: i18n.t('tracking.notifyBody') });
  try {
    const st = await bg.status();
    if (!trackingTurnCurrent(turn)) return;
    // Review M6 / M14: the window this run may record in, and the "paused" texts in the person's language, are kept
    // for the OS task (it may run without the app).
    // Simulator round 5 L5: points recorded before the day's work began (the OS's cached fix) are not kept.
    const begun = startFieldWorkStep(s.bootstrap) && typeof started === 'string' ? started : (a?.checkInAt ?? null);
    // Review 3bcfab4 #2: on the phone's clock, never later for the same person and day.
    const from = await decideWindowStart(s.bootstrap?.user.id ?? null, a?.date ?? null, begun ? Date.parse(begun) : null, get().clockOffsetMs);
    if (!trackingTurnCurrent(turn)) return;
    const end = recordingUntil(s.trackingConfig, track, { ...rule, now: new Date() });
    const { opened } = await openTrackingWindow({ until: end.until, overAtEnd: end.over, userId: s.bootstrap?.user.id ?? null, from, clockOffsetMs: get().clockOffsetMs, everyMs: plannedIntervalMs(cfg, Platform.OS) });
    await savePausedText({ title: i18n.t('tracking.title'), body: i18n.t('tracking.reason.PERMISSION') });
    await saveReopenText({ title: i18n.t('tracking.title'), body: i18n.t('tracking.reopen') }, {
      waitMs: handledWaitMs(cfg.intervalSec), off: { title: i18n.t('perm.trackingPaused'), body: i18n.t('perm.trackingPausedBody') }, permission: i18n.t('tracking.reason.PERMISSION'),
      service: { title: i18n.t('tracking.notRecording'), body: i18n.t('tracking.tapToOpen') },
    });
    await saveOffText(i18n.t('tracking.title'), { CONSENT_REQUIRED: i18n.t('tracking.consentAgain'), MODE_DISABLED: i18n.t('tracking.reason.MODE_DISABLED') });
    if (!trackingTurnCurrent(turn)) return;
    if (!st.running || trackerKey !== JSON.stringify(cfg)) await bg.start(cfg);
    // the start itself hung and a later decision went on meanwhile (maybe a stop): decided again from what is true now
    if (!trackingTurnCurrent(turn)) return void actions.syncTracking().catch(() => undefined);
    trackerKey = JSON.stringify(cfg);
    set((x) => ({ tracker: { ...x.tracker, running: true, reason: null, error: null, provider: bg.provider } }));
    void waitForHours(null);
    void takeBackRecordingNotice('RUNS');
    if (opened) {
      dayReadAt = 0;
      void recordStartPoint();
    }
  } catch (e) {
    // e.g. background permission not granted: foreground-only; the Permission centre / Home explain it.
    // Simulator low: a start that failed for another reason (a restart after a language switch racing the running
    // service) is not "Location is off" — the permission decides, and a tracker still running stays on.
    const fg = await bg.status().then(
      async (st) => ({ st, perm: await native().permissions.status('location').catch(() => null) }),
      () => ({ st: { running: false, unknown: true as const }, perm: null }),
    );
    if (!trackingTurnCurrent(turn)) return;
    const allowed = !!fg.perm && isUsable(fg.perm.state);
    const error = (e as Error)?.message ?? 'START_FAILED';
    if (!allowed || !(fg.st.running || fg.st.unknown)) await saveTrackingWindow({ active: false, until: null, userId: get().bootstrap?.user.id ?? null });
    if (allowed) {
      trackerKey = fg.st.running ? trackerKey : null;
      set((x) => ({ tracker: { ...x.tracker, running: fg.st.running, reason: null, error } }));
      // Android refuses to begin behind the screen: nobody sees Home, so the person is asked to open the app
      if (!fg.st.running && !fg.st.unknown && !inFront()) void noticeStandsStill().catch(() => undefined);
    } else set((x) => ({ tracker: { ...x.tracker, running: false, reason: 'PERMISSION', error } }));
  }
  await refreshGpsCounts();
}
/**
 * Is there nothing (more) to record now: the day is over or not begun, or it is outside the hours? Then a notice that
 * recording stands still is out of date. A missing consent or a policy that switched it off stays the reason also after
 * the check-out, so the day itself is asked. A day that could not be read (undefined) says nothing.
 */
function nothingToRecord(day: { checkInAt?: string | null; checkOutAt?: string | null } | null | undefined, reason: string): boolean {
  if (day === undefined) return false;
  return !day?.checkInAt || !!day.checkOutAt || reason === 'NOT_CHECKED_IN' || reason === 'OUTSIDE_HOURS' || reason === 'NOT_TRACKING_DAY' || reason === 'FIELD_WORK_NOT_STARTED';
}
// ---------- tracking decisions, one after the other (review of e9cbf7b, race R1) ----------
const TRACKING_TURN_WAIT_MS = 5_000;
let trackingTurnWaitMs = TRACKING_TURN_WAIT_MS;
/** Tests: a shorter bound for a native call that hangs (null = the default). */
export function setTrackingTurnWaitForTests(ms: number | null) {
  trackingTurnWaitMs = ms ?? TRACKING_TURN_WAIT_MS;
}
let trackingTail: Promise<void> = Promise.resolve();
let trackingTurnNo = 0;
/**
 * Review of 502eebe (2): set by a stop for sign-out (sign-out, device revoked, session end) — while the sync and the
 * wipe still run the session is still "signed in", and no decision may start the tracker. Cleared when the session
 * state is reset and at the next sign-in.
 */
let sessionEnding = false;
/** true when `p` settled (either way) within `ms`. */
/** How long the targets wait for their colour limits once they are there. */
const KPI_LIMITS_WAIT_MS = 2_000;
const readLimits = (v: unknown): KpiLimits[] | null => (v ? parseKpiLimits({ items: v }) : null);
function readKeptTargets(c: CachedTargets | null | undefined): CachedTargets | null {
  const data = c ? parseMyTargets(c.data) : null;
  return c && data ? { data, fetchedAt: c.fetchedAt, limits: readLimits(c.limits) } : null;
}
function settledWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    const done = () => {
      clearTimeout(t);
      resolve(true);
    };
    p.then(done, done);
  });
}
/**
 * One tracking decision (start, restart with new options, stop) at a time, in call order. A turn waits for the one
 * before at most the bound; a later turn then makes the earlier one outdated (it starts nothing any more).
 * Never called from inside a turn (it would wait for itself): syncTracking's own stops call stopTracker directly.
 */
function inTrackingTurn<T>(fn: (turn: number) => Promise<T>): Promise<T> {
  const before = trackingTail;
  const run = settledWithin(before, trackingTurnWaitMs).then(() => fn(++trackingTurnNo));
  trackingTail = run.then(() => undefined, () => undefined);
  return run;
}
const trackingTurnCurrent = (turn: number) => turn === trackingTurnNo;
/**
 * Android test 1fd44bb: consent or policy ended a recording while the app is behind the screen. Nobody sees Home, so the
 * person is told, as when the app is closed (headless.ts). Closes the window; the reason only for the one who closed it
 * while it was still open, so it is told once, however many stops run (also one whose native module hangs).
 */
async function closedOpenWindow(reason: string): Promise<SwitchedOff | null> {
  if ((reason !== 'CONSENT_REQUIRED' && reason !== 'MODE_DISABLED') || inFront()) return null;
  const w = await loadTrackingWindow().catch(() => null);
  if (!w?.active || (w.until !== null && Date.now() >= w.until)) return null;
  return (await closeTrackingWindow(w).catch(() => false)) ? reason : null;
}
/** Recording ends without the native module (it hangs): the window closes, so no point is kept from here on. */
async function trackingOffWithoutNative(reason: string) {
  trackingTurnNo += 1; // what still hangs starts nothing any more
  trackerKey = null;
  const ended = await closedOpenWindow(reason);
  await saveTrackingWindow({ active: false, until: null, userId: reason === 'LOGGED_OUT' ? null : (get().bootstrap?.user.id ?? null) }).catch(() => undefined);
  set((x) => ({ tracker: { ...x.tracker, running: false, reason, error: null } }));
  if (ended) void noticeSwitchedOff(ended).catch(() => undefined);
  if (reason === 'LOGGED_OUT') void takeBackRecordingNotice('SIGNED_OUT');
  // Review of 502eebe (3): this stop may return late, after a later decision started the tracker again — then that
  // later state is decided again (a stop that ended a newer start is undone; after sign-out it stays off).
  const mine = trackingTurnNo;
  void stopUpdates(() => trackingTurnNo === mine).then(() => {
    if (trackingTurnNo !== mine) void actions.syncTracking().catch(() => undefined);
  });
}
/** A decision hung past the bound: if recording should be off now, it ends without waiting for the native module. */
async function trackingTurnTimedOut() {
  const s = get();
  if (s.session !== 'signedIn' || !isModuleEnabled(s.bootstrap?.modules, 'gps_tracking')) return trackingOffWithoutNative('NO_CONFIG');
  const read = await actions.workingDay().then((w) => w.day, () => undefined);
  const a = read ?? null;
  const started = a ? ((await repos.attendance.extras(a.id).catch(() => ({}))) as Record<string, unknown>).fieldWorkStartedAt : null;
  const decision = trackingDecision(s.trackingConfig, a ? trackDayOf(a, started) : null, {
    startFieldWorkStep: startFieldWorkStep(s.bootstrap),
    now: new Date(),
    timeZone: orgTimeZone(s.bootstrap, s.me),
  });
  if (decision.run) return;
  await trackingOffWithoutNative(decision.reason);
  if (nothingToRecord(read, decision.reason)) void takeBackRecordingNotice('DAY_OVER');
}
/**
 * Stops from outside a decision (sign-out, device revoked, session end, policy gone, permission lost): in the same
 * queue, so no decision under way can start the tracker again afterwards; never holds the caller up for good.
 */
async function stopTrackerInTurn(reason: string, waitMs = trackingTurnWaitMs * 2) {
  if (reason === 'LOGGED_OUT') sessionEnding = true;
  if (reason === 'LOGGED_OUT') endWindowTimer(); // also a decision still under way sets no timer again
  const done = inTrackingTurn((turn) => stopTracker(reason, turn));
  if (await settledWithin(done, Math.min(waitMs, trackingTurnWaitMs * 2))) return;
  await trackingOffWithoutNative(reason);
}
async function stopTracker(reason: string, turn: number) {
  await waitForHours(null); // checked out, signed out …: set again below the decision if the hours are still to come
  if (reason === 'LOGGED_OUT') endWindowTimer();
  // Phase 11: signed out → the window closes first (nothing is kept even if the stop below fails), and the updates are
  // stopped whatever the system says about them.
  if (reason === 'LOGGED_OUT') {
    await saveTrackingWindow({ active: false, until: null, userId: null });
    void takeBackRecordingNotice('SIGNED_OUT');
  }
  const running = await native().background.status().then((s) => s.running || !!s.unknown, () => true);
  // T1: the last position before the OS drops what it still holds (unless check-out / a break just took one).
  // Not without a valid consent or a policy that allows it: then nothing new is recorded, not even a last position.
  const mayRecord = reason !== 'LOGGED_OUT' && reason !== 'CONSENT_REQUIRED' && reason !== 'MODE_DISABLED';
  if (running && mayRecord && Date.now() - lastEndPointAt > 60_000) await recordTrackingPoint(null);
  if (running || reason === 'LOGGED_OUT') await stopUpdates(() => trackingTurnCurrent(turn));
  if (!trackingTurnCurrent(turn)) return void actions.syncTracking().catch(() => undefined);
  trackerKey = null;
  // Review M6: a late OS delivery (JS was paused) is not stored and stops the OS updates (core/tracking/sink.ts).
  // P10-S8: the person stays named (not after sign-out): points recorded before can still go from the background.
  const ended = await closedOpenWindow(reason);
  await saveTrackingWindow({ active: false, until: null, userId: reason === 'LOGGED_OUT' ? null : (get().bootstrap?.user.id ?? null) });
  set((x) => ({ tracker: { ...x.tracker, running: false, reason, error: null } }));
  if (ended) await noticeSwitchedOff(ended).catch(() => undefined);
  // Simulator round 3 T2: tracking ended — what waits goes now, in batches until none is left (later if offline).
  if (reason !== 'LOGGED_OUT') {
    await gpsBuffer().requestFlush().catch(() => undefined);
    void actions.uploadGps().catch(() => undefined);
  }
}
function clearWindowTimer() {
  if (windowTimer) clearTimeout(windowTimer);
  windowTimer = null;
}
/** Sign-out / dispose: also a syncTracking() still under way must not set the timer again. */
function endWindowTimer() {
  windowTimerEpoch += 1;
  clearWindowTimer();
}
/** Re-decide at the next window edge (start / end of tracking hours) while the app is alive. */
function scheduleWindowCheck(config: TrackingConfig | null, zone: string) {
  clearWindowTimer();
  const at = nextWindowEdge(config, new Date(), zone);
  if (at === null) return;
  windowTimer = setTimeout(() => void actions.syncTracking(), Math.min(at - Date.now() + 1000, 2 ** 31 - 1));
}
/** One subscription to the OS task / mock samples: they go to the buffer; an error (permission revoked) stops tracking. */
function listenToBackground() {
  const bg = native().background;
  if (bgUnsub && bgSource === bg) return;
  bgUnsub?.forEach((u) => u());
  bgSource = bg;
  bgUnsub = [
    bg.onSamples(async (samples) => {
      const r = await persistDelivery(samples).catch(() => null);
      if (!r) await loadTrackingWindow().then((w) => gpsBuffer().add(splitByWindow(samples, w).inside)).catch(() => undefined);
      // Simulator round 4: a temporary error (no fix yet) ends with the next positions.
      if (samples.length && get().tracker.error) set((x) => ({ tracker: { ...x.tracker, error: null } }));
      if (r?.idle) return; // P11-M106: not due — nothing written, nothing to send
      await gpsBuffer().countDropped(takeOverflowed()).catch(() => undefined);
      // Phase 11: the numbers are for the screens; behind the screen onResume reads them
      if (inFront()) await refreshGpsCounts();
      // Review M6: the window ended while JS timers were paused — re-decide now (stops and says why).
      if (r?.windowEnded) void actions.syncTracking();
      // P10-S8: every delivery checks the 15 minutes as well as the 200 points (a phone in a pocket with one point per
      // 15 minutes reaches 200 only after two days); uploadGps checks due() and the pause after a failure.
      void actions.uploadGps().catch(() => undefined);
    }),
    bg.onError((code) => {
      // Review M13: only a missing permission stops tracking; a temporary error ("location unknown") is only noted.
      void handleLocationError().then((stopped) => {
        if (stopped) {
          set((x) => ({ tracker: { ...x.tracker, running: false, reason: 'PERMISSION', error: code } }));
          void stopTrackerInTurn('PERMISSION');
        } else set((x) => ({ tracker: { ...x.tracker, error: code } }));
      });
    }),
  ];
  // Samples the OS handed over before this subscription (kept in memory because the DB was not available) are counted.
  void gpsBuffer().countDropped(takeOverflowed()).catch(() => undefined);
}
