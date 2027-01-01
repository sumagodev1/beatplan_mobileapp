/**
 * PHASE9_CONTRACT wire shapes the phone uses in Phase 9 (§1 files, §2 notifications, §3 attendance, §4 leave, §5
 * tracking, §6 visits, §7 tasks, §8 expenses, §10.1 team). Written from the contract text while the backend modules are
 * being built; each one is aligned with `docs/openapi.json` once its §11 entry lands (`npm run gen:api`, drift test).
 *
 * Readers never trust a payload: every parser below is runtime-validated (zod) and tolerant of extra fields (server
 * additions are kept where records are stored). Nothing here is a business rule: statuses, types, reasons and labels
 * are tenant data that arrive with the records.
 */
import { z } from 'zod';

const labels = z.record(z.string(), z.string()).catch({});
const isoOrNull = z.string().nullable().catch(null);
const numOrNull = z.number().nullable().catch(null);
const strOrNull = z.string().nullable().catch(null);

// ---------------------------------------------------------------------------------------------------------------
// What still waits for the backend (§11). The drift test ratchets on it: once the server spec has an entry, the test
// fails until it is removed from here and the shapes are aligned with the generated types.
// ---------------------------------------------------------------------------------------------------------------

export const PHASE9_PENDING = {
  /** Pull datasets the phone knows that docs/openapi.json does not list yet (sync pull `dataset` enum). */
  datasets: [] as readonly string[],
  /** Sync push entities the phone knows that the spec's SyncOperation.entity enum does not list yet. */
  entities: [] as readonly string[],
  /** Mobile routes the phone calls that the spec does not have yet. */
  paths: [] as readonly string[],
  /** Error codes the phone handles that the spec does not list yet. */
  errorCodes: [] as readonly string[],
  /** BootstrapResponse fields the phone reads that the spec does not have yet. */
  bootstrapFields: [] as readonly string[],
  /** SyncPushRequest fields the phone sends that the spec does not show yet. */
  pushRequestFields: [] as readonly string[],
} as const;

// ---------------------------------------------------------------------------------------------------------------
// §5.1 Tracking config + consent
// ---------------------------------------------------------------------------------------------------------------

export const TRACKING_INACTIVE_REASONS = ['NOT_CHECKED_IN', 'OUTSIDE_HOURS', 'NOT_TRACKING_DAY', 'MODE_DISABLED', 'CONSENT_REQUIRED'] as const;
/** §11.5 technical enums (generated TrackingConfig): what the phone may label; unknown values show their code. */
export const TRACKING_MODES = ['DISABLED', 'CHECKIN_ONLY', 'PERIODIC', 'LIVE', 'GEOFENCE'] as const;
export const TRACKING_DAYS = ['WORK_DAYS', 'ALL_DAYS', 'MON_FRI', 'MON_SAT'] as const;

/** §11.5 `TrackingConsentState`. `disclosureVersion` null = any disclosure version is fine (only the policy counts). */
export const trackingConsentSchema = z.object({
  required: z.boolean(),
  disclosureVersion: z.string().min(1).nullable(),
  policyHash: z.string().min(1),
  accepted: z.boolean(),
  acceptedAt: isoOrNull,
  /** 13.B7a-2: the phone's moment of the acceptance as the server kept it (absent on older servers). */
  deviceAcceptedAt: isoOrNull.optional().catch(null),
});
export type TrackingConsent = z.infer<typeof trackingConsentSchema>;

export const trackingConfigSchema = z.object({
  mode: z.string(),
  periodicMinutes: numOrNull,
  liveSeconds: numOrNull,
  accuracyThresholdM: numOrNull,
  /** §11.5: a code (WORK_DAYS | ALL_DAYS | MON_FRI | MON_SAT; WORK_DAYS = the employee's calendar). */
  trackingDays: strOrNull,
  trackingStart: strOrNull,
  trackingEnd: strOrNull,
  workWindowOnly: z.boolean().catch(true),
  mockLocationAction: strOrNull,
  active: z.boolean().catch(false),
  inactiveReason: strOrNull,
  /**
   * P11-B182: the date that decided at `serverTime` (a shift counts as one day), whether it is a tracking day, and when
   * that attendance day closes by itself. Missing: a server that judges every position by its own calendar date.
   */
  decidedBy: z.object({ date: z.string(), trackingDay: z.boolean(), until: isoOrNull }).nullish().catch(undefined),
  consent: trackingConsentSchema,
  uploadEveryMinutes: numOrNull,
  batchMaxSamples: z.number().catch(500),
  serverTime: isoOrNull,
  /** Code review H1 #6: points older than this many days are dropped by the server (`dropped.tooOld`); default 90. */
  rawRetentionDays: z.number().nullish().catch(null),
});
/** `askedAt` (ms) is the phone's own: its clock when it asked for these settings. */
export type TrackingConfig = z.infer<typeof trackingConfigSchema> & { askedAt?: number };

/** A config this build can read, or null (malformed / missing — the Phase 4 disclosure flow then applies). */
export function parseTrackingConfig(raw: unknown): TrackingConfig | null {
  const r = trackingConfigSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** POST /mobile/tracking/consent body (400 STALE_VERSION when either value is not the current one). */
export type TrackingConsentRequest = { disclosureVersion: string; policyHash: string; /** 13.B7a-2 */ deviceAcceptedAt?: string; /** P11-C82: only to a server with FOR_USER_ID */ forUserId?: string };

// ---------------------------------------------------------------------------------------------------------------
// §2 Notifications (own inbox) + push tokens
// ---------------------------------------------------------------------------------------------------------------

export const notificationItemSchema = z.object({
  id: z.string().min(1),
  eventCode: z.string().catch(''),
  eventLabels: labels.nullable().catch(null),
  templateKey: z.string().catch(''),
  title: z.string().catch(''),
  body: z.string().catch(''),
  /** Backend 9a47ef3 §11.14: title / body in every organization language ({} on older rows) — see notificationText. */
  titleLabels: labels,
  bodyLabels: labels,
  link: z.object({ route: z.string(), params: z.record(z.string(), z.unknown()).catch({}) }).nullable().catch(null),
  urgent: z.boolean().catch(false),
  mandatory: z.boolean().catch(false),
  readAt: isoOrNull,
  createdAt: z.string().catch(''),
});
export type NotificationItem = z.infer<typeof notificationItemSchema>;
export type NotificationPage = { items: NotificationItem[]; nextCursor: string | null };
export type NotificationStatusFilter = 'unread' | 'all';

/** PHASE9 §2 / PHASE10 §11.5 settings: my channel choices per event. IN_APP and mandatory PUSH / EMAIL are locked. */
export const NOTIFY_CHANNELS = ['IN_APP', 'PUSH', 'EMAIL', 'SMS', 'WHATSAPP'] as const;
const prefChannel = z.object({ channel: z.string(), available: z.boolean().catch(false), enabled: z.boolean().catch(false), locked: z.boolean().catch(true) });
const prefEvent = z.object({ eventCode: z.string(), labels: labels.catch({}), mandatory: z.boolean().catch(false), channels: z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = prefChannel.safeParse(x); return r.success ? [r.data] : []; })) });
export const notificationPreferencesSchema = z.object({
  version: z.number().int().catch(1),
  quietHours: z.object({ start: z.string().nullable().catch(null), end: z.string().nullable().catch(null), editable: z.boolean().catch(false) }).catch({ start: null, end: null, editable: false }),
  events: z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = prefEvent.safeParse(x); return r.success ? [r.data] : []; })),
});
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;
export type NotificationPreferencesUpdate = { version: number; events: { eventCode: string; channel: string; enabled: boolean }[] };

/** A page of the inbox: rows this build cannot read are skipped (one bad row never hides the others). */
export function parseNotificationItems(raw: unknown): NotificationItem[] {
  if (!Array.isArray(raw)) return [];
  const out: NotificationItem[] = [];
  for (const r of raw) {
    const p = notificationItemSchema.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out;
}

export function parseUnreadCount(raw: unknown): number {
  const n = (raw as { unread?: unknown } | null)?.unread;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

export const PUSH_PROVIDERS = ['FCM', 'APNS', 'EXPO', 'MOCK'] as const;
export type PushProvider = (typeof PUSH_PROVIDERS)[number];
export type PushTokenRequest = { provider: PushProvider; token: string };

// ---------------------------------------------------------------------------------------------------------------
// §10.1 Bootstrap team block (+ §5.1 tracking in the bootstrap)
// ---------------------------------------------------------------------------------------------------------------

export const teamBlockSchema = z.object({
  hasTeam: z.boolean(),
  directCount: z.number().int().nonnegative().catch(0),
  subtreeCount: z.number().int().nonnegative().catch(0),
});
export type TeamBlock = z.infer<typeof teamBlockSchema>;

/** `bootstrap.team` (null = older server / older cached bootstrap / malformed). */
export function teamOf(boot: unknown): TeamBlock | null {
  const raw = (boot as { team?: unknown } | null | undefined)?.team;
  const r = teamBlockSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** `bootstrap.tracking` (§5.1 "also in bootstrap"). */
export function trackingOf(boot: unknown): TrackingConfig | null {
  return parseTrackingConfig((boot as { tracking?: unknown } | null | undefined)?.tracking);
}

// ---------------------------------------------------------------------------------------------------------------
// §1 Files
// ---------------------------------------------------------------------------------------------------------------

export const FILE_PURPOSES = [
  'ATTENDANCE_SELFIE', 'VISIT_PHOTO', 'VISIT_SIGNATURE', 'VISIT_DOCUMENT', 'TASK_EVIDENCE', 'EXPENSE_RECEIPT', 'CUSTOMER_PHOTO',
  'FORM_FILE', 'LEAVE_DOCUMENT', 'CORRECTION_EVIDENCE', 'ENTITY_ATTACHMENT',
] as const;
export type FilePurpose = (typeof FILE_PURPOSES)[number];
/** Server file statuses (technical enum, §1). */
export const SERVER_FILE_STATUSES = ['PENDING_UPLOAD', 'READY', 'QUARANTINED', 'REJECTED', 'MISSING', 'DELETED'] as const;
export type ServerFileStatus = (typeof SERVER_FILE_STATUSES)[number];

export type FilePresignUploadRequest = {
  fileId?: string; purpose: FilePurpose; mime: string; sizeBytes: number; sha256: string; fileName?: string;
  parent?: { type: string; id: string }; capturedAt?: string; lat?: number; lng?: number;
  /** P11-C82: the person the file belongs to; only to a server with FOR_USER_ID. */
  forUserId?: string;
};
export const fileUploadTicketSchema = z.object({
  fileId: z.string().min(1),
  method: z.literal('PUT'),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).catch({}),
  expiresAt: z.string().catch(''),
  maxBytes: z.number().catch(0),
  status: z.string().catch('PENDING_UPLOAD'),
});
export type FileUploadTicket = z.infer<typeof fileUploadTicketSchema>;
export const fileMetaSchema = z.object({
  id: z.string().min(1),
  purpose: z.string(),
  status: z.string(),
  flags: z.array(z.string()).catch([]),
  /** The record the file is attached to (FileView.parent); a visit form's files hang under the form submission. */
  parent: z.object({ type: z.string(), id: z.string() }).nullable().optional().catch(null),
});
export type FileMetaLite = z.infer<typeof fileMetaSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Pulled field records (§3.3 attendance extension, §4 leave, §7 tasks, §8 expenses). Only the fields the phone
// reads are typed; the full record is kept as sent.
// ---------------------------------------------------------------------------------------------------------------

/** §11.7 `TaskRecord` (pull `tasks`, push results). Status labels come from the task workflow (no labels on the record). */
export const taskRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().catch(''),
  categoryCode: strOrNull,
  priorityCode: strOrNull,
  dueAt: isoOrNull,
  overdue: z.boolean().catch(false),
  status: z.string().catch(''),
  /** §11.11: the task workflow's labels / category of `status` (null → the code is shown). */
  statusLabels: labels.nullable().catch(null),
  statusCategory: strOrNull,
  customerId: strOrNull,
  visitId: strOrNull,
  evidenceRule: z.object({ photo: z.boolean().catch(false), gps: z.boolean().catch(false), comment: z.boolean().catch(false), minPhotos: z.number().catch(0) }).nullable().catch(null),
  attachmentFileIds: z.array(z.string()).catch([]),
  progressNote: strOrNull,
  lastComment: strOrNull,
  /** §11.13 (backend 9a47ef3): the latest escalation, null when never escalated (stored; the screen is Phase 10). */
  escalation: z
    .object({ level: z.number().nullable().catch(null), escalatedTo: strOrNull, escalatedToName: strOrNull, at: z.string().catch('') })
    .nullable()
    .catch(null),
  version: z.number().catch(0),
});
export type TaskRecord = z.infer<typeof taskRecordSchema>;

export const expenseClaimSchema = z.object({
  id: z.string().min(1),
  number: strOrNull,
  title: strOrNull,
  periodFrom: z.string().catch(''),
  periodTo: z.string().catch(''),
  status: z.string().catch(''),
  statusLabels: labels.nullable().catch(null),
  statusCategory: strOrNull,
  currency: strOrNull,
  totalAmount: z.number().catch(0),
  approvedAmount: numOrNull,
  itemCount: z.number().catch(0),
  violationCount: z.number().catch(0),
  // Simulator round 3: the decision's reason (a rejected or returned claim says why). Asked of the backend; null until sent.
  decidedByName: strOrNull,
  decisionComment: strOrNull,
  version: z.number().catch(0),
});
export type ExpenseClaimRecord = z.infer<typeof expenseClaimSchema>;

export const leaveRequestSchema = z.object({
  id: z.string().min(1),
  typeCode: z.string().catch(''),
  typeLabels: labels.nullable().catch(null),
  fromDate: z.string().catch(''),
  toDate: z.string().catch(''),
  fromHalf: strOrNull,
  toHalf: strOrNull,
  days: z.number().catch(0),
  status: z.string().catch(''),
  statusLabels: labels.nullable().catch(null),
  reason: strOrNull,
  // Simulator round 3: the decision's reason (a rejection says why) — on the list, not only in the notification.
  decidedByName: strOrNull,
  decisionComment: strOrNull,
  version: z.number().catch(0),
});
export type LeaveRequestRecord = z.infer<typeof leaveRequestSchema>;

export const leaveBalanceSchema = z.object({
  typeCode: z.string(),
  year: z.number().catch(0),
  available: z.number().catch(0),
  pending: z.number().catch(0),
  used: z.number().catch(0),
});
export type LeaveBalanceRecord = z.infer<typeof leaveBalanceSchema>;

export const attendanceCorrectionSchema = z.object({
  id: z.string().min(1),
  date: z.string().catch(''),
  kind: z.string().catch(''),
  reasonCode: z.string().catch(''),
  status: z.string().catch(''),
  statusLabels: labels.nullable().catch(null),
  version: z.number().catch(0),
});
export type AttendanceCorrectionRecord = z.infer<typeof attendanceCorrectionSchema>;

/** Generic tolerant parse: the typed view of a stored record, or null when this build cannot read it. */
export function parseWith<T>(schema: z.ZodType<T>, raw: unknown): T | null {
  const r = schema.safeParse(raw);
  return r.success ? r.data : null;
}

/**
 * Record flags of §3.1 / §6.1 the phone explains (evidence pending upload / missing are the two the user can act on).
 * Other flags are shown by their code only on the web; the phone never infers status from them.
 */
export const EVIDENCE_FLAGS = { pending: 'EVIDENCE_PENDING_UPLOAD', missing: 'EVIDENCE_MISSING' } as const;
export function evidenceFlagOf(record: { flags?: unknown } | null | undefined): 'pending' | 'missing' | null {
  const f = Array.isArray(record?.flags) ? (record!.flags as unknown[]) : [];
  if (f.includes(EVIDENCE_FLAGS.missing)) return 'missing';
  if (f.includes(EVIDENCE_FLAGS.pending)) return 'pending';
  return null;
}
