import { visitWorkflowOf } from '../workflow/visitWorkflow';
import type { BeatplanApi, NavItem } from './contracts';
import { ApiError } from './types';
import { demoBeats, demoPlans, demoBootstrap, demoCalendar, demoClaimCustomFields, demoCustomerCustomFields, demoCustomers, demoHierarchyFor, demoMasters, demoOrgSettings, demoTerminology, demoVisits, mockScopesByPermission } from './mockData';
import { duplicateRules, findDuplicates, type DuplicateCandidate, type DuplicateRow } from '../customers/duplicates';
import { createMockAuth, MOCK_CONFIG_VERSION_KEY, mockAuthzVersion, mockDisclosureVersion, mockDeactivatedCustomers, mockDisabledModules, mockOutOfScopeCustomers, mockSubscriptionActive, mockTenantConfigVersion } from './mockAuth';
import { DATASET_MODULE, ENTITY_MODULE, isModuleEnabled } from '../modules';
import { entityRecordSchema, parseEntityRecords, parsePublishedEntities, recordWorkflowSchema } from '../records/reads';
import { holdsKey, LOCATION_DISCLOSURE_REASON, phase9GateSet, PHASE9_PULL_GATE, pushPermissionsFor, SYNC_PULL_PERMISSIONS, VISIT_UNPLANNED_PERMISSION } from '../authz';
import type { PlatformVersionPolicy } from '../version/versionPolicy';
import { isBeatAssignedOn, parseBeat } from '../beats';
import type { PullChange, PushRequestItem, PushResult } from '../sync/types';
import { canTransition, initialState, needsComment, needsGps, stateOf, transitionFor } from '../workflow/workflow';
import { createMockApprovals } from './mockApprovals';
import { MASTER_LIST, remarkRequired } from '../masterLists';
import { classDefaultFrequency } from '../customers/record';
import { weekOf } from '../calendar';
import { orgDayOf } from '../orgTime';
import { createMockPlanning, MOCK_WEEK_PLAN_GONE_KEY } from './mockPlanning';
import { createMockFieldwork, mockFieldWorkflows } from './mockFieldwork';
import { createMockMine } from './mockMine';
import { createMockTeam } from './mockTeam';
import { createMockInsights } from './mockInsights';
import { createMockCalendar } from './mockCalendar';
import type { MineApi } from '../mine/api';
import type { TeamApi } from '../team/api';
import { parseAttendanceHistory } from '../fieldwork/reads';
import { isFieldDataset, isFieldEntity } from '../fieldwork/records';

/**
 * In-process mock of beatplan_back, used when EXPO_PUBLIC_API_MODE=mock (default in development).
 * It implements the SAME contract as the real server, including idempotency by operationId,
 * optimistic-lock conflicts and workflow validation, so the offline sync UX can be exercised
 * without a backend. State is persisted so "kill app → reopen → sync" behaves like a real server.
 *
 * Dev triggers (mock only): visit notes containing "#conflict" simulate another user's edit;
 * "#reject" simulates a server validation rejection.
 * Customers (PHASE7 §4): a CREATE / UPDATE that looks like an existing active customer (exact phone / tax ID / code, or
 * a similar name within 200 m) is refused with DUPLICATE_SUSPECTED { candidates } unless it carries `duplicateOverride`. Auth/device states: see mockAuth.ts (MOCK_SCENARIOS).
 */
/** A file id as the phone makes them (crypto UUID). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const WORK_FORM_PURPOSES = new Set(['visit', 'task', 'claim']);
export type KeyValue = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void> };

/** `_outOfScope`: a customer moved out of the caller's scope (dev tools) — tombstoned on the delta pull. */
type Rec = Record<string, unknown> & { id: string; version: number; _seq: number; _deleted?: boolean; _outOfScope?: boolean; _changedByOther?: boolean; _lastEvent?: { at: string; kind: string } };
/**
 * Dev tools / tests: attendance day ids a manager corrects before the next push (version + 1, changed by someone else)
 * — since backend 9fc50cf the only way an own check-out / break / field-work start meets a CONFLICT.
 */
export const MOCK_MANAGER_CORRECTION_KEY = 'mock-manager-correction-v1';
/**
 * Dev tools / tests: the mock server forgets its attendance days (and correction requests) at the next call (a fresh day). Since simulator round 4
 * it refuses a second check-in on a date (as the server always did), so tests that check in again start clean.
 */
export const MOCK_RESET_ATTENDANCE_KEY = 'mock-reset-attendance-v1';
/**
 * Dev tools / tests: a manager decides correction requests before the next call — JSON `[{ id, status }]`. Mirrors
 * attendance-corrections.service `apply`: an approval with times puts them on the person's live day of that date (same
 * row, version + 1) or creates it (source CORRECTION); without times the day is marked present (no times).
 */
export const MOCK_DECIDE_CORRECTION_KEY = 'mock-decide-correction-v1';
type ServerState = {
  seq: number;
  records: Record<'customer' | 'visit' | 'attendance', Record<string, Rec>>;
  processed: Record<string, PushResult>;
  /** §11.12 SEC9-L7: who sent each processed operation id (another user's id → REJECTED DUPLICATE). */
  processedBy?: Record<string, string>;
  seededFor?: string;
};

/**
 * The organization's calendar day of an ISO time, as the server reads it (Tenant.timezone). Phase 11: it was the
 * DEVICE's day, so on a phone (or a test run) in another zone every check-in near midnight there was refused.
 */
const localDay = (iso: string) => orgDayOf(demoOrgSettings.timezone, new Date(iso));
/** §11.12: attendance rows the server closed itself (day close / calendar / approved leave): changed only by a correction. */
const SERVER_CLOSED_SOURCES = ['JOB', 'CALENDAR', 'LEAVE'];

export type MockPolicyOverride = Partial<Pick<PlatformVersionPolicy, 'minimumSupportedBuild' | 'latestBuild' | 'maintenanceMode' | 'blockedBuilds'>>;

/** v2 (Phase 7): demo customers carry the PHASE7 §4 fields. */
const STATE_KEY = 'mock-server-state-v2';

/** Pull datasets → permissions (any of): the generated server gates (PHASE4_CONTRACT §11); masters / terminology none. */
const PULL_PERMISSIONS = SYNC_PULL_PERMISSIONS;
export const MOCK_POLICY_KEY = 'mock-version-policy-v1';

/** Mock server copy of PATCH /me/preferences (null = organization default). */
let mockLanguage: string | null = null;

/**
 * §13.B0 as the server answers it (default range 1900 to 2199): a date / date-time / month whose year is outside —
 * `{ path, message }`; a form answer (`customData.<key>`) — the engine's MIN / MAX with `{ kind, limit }`.
 */
const MOCK_YEARS = { min: 1900, max: 2199 };
export function mockYearIssues(payload: unknown, path = ''): Record<string, unknown>[] {
  if (typeof payload === 'string') {
    const m = /^(\d{4})-\d{2}(-\d{2}(T.*)?)?$/.exec(payload);
    if (!m) return [];
    const y = Number(m[1]);
    if (y >= MOCK_YEARS.min && y <= MOCK_YEARS.max) return [];
    if (/(^|\.)customData\./.test(path)) {
      const low = y < MOCK_YEARS.min;
      const kind = m[3] ? 'datetime' : 'date';
      const day = low ? `${MOCK_YEARS.min}-01-01` : `${MOCK_YEARS.max}-12-31`;
      return [{ path, code: low ? 'MIN' : 'MAX', params: { kind, limit: kind === 'date' ? day : `${day}T${low ? '00:00:00' : '23:59:59'}Z` } }];
    }
    return [{ path, message: `Expected a year from ${MOCK_YEARS.min} to ${MOCK_YEARS.max}` }];
  }
  if (!payload || typeof payload !== 'object') return [];
  return Object.entries(payload as Record<string, unknown>).flatMap(([k, v]) => mockYearIssues(v, path ? `${path}.${k}` : k));
}

export function createMockApi(deps: {
  kv: KeyValue;
  platform: 'android' | 'ios' | 'web';
  buildNumber: number;
  isOnline: () => boolean;
  today: () => string;
  latencyMs?: number;
  now?: () => number;
}): BeatplanApi {
  let state: ServerState | null = null;
  const wait = () => new Promise((r) => setTimeout(r, deps.latencyMs ?? 250));
  const online = () => {
    if (!deps.isOnline()) throw new ApiError('NETWORK_ERROR', 'Network unavailable', true);
  };
  const auth = createMockAuth({ kv: deps.kv, now: deps.now ?? Date.now, online, wait });
  const { guardSession: _guardSession, guardMobileRoute, currentUser, locationDisclosureAccepted, ...authApi } = auth;
  void _guardSession;
  /** Modules the organization has on (decision (a): none while the subscription is not active). */
  const enabledModules = async (): Promise<readonly string[]> => {
    if (!(await mockSubscriptionActive(deps.kv))) return [];
    const disabled = await mockDisabledModules(deps.kv);
    return demoBootstrap.modules.filter((m) => !disabled.includes(m));
  };
  /** P11-C82 (server not released yet): work of somebody else is refused whole, before anything else. Only compared. */
  const samePerson = async (forUserId: string | undefined) => {
    if (forUserId !== undefined && forUserId !== (await currentUser()).id) throw new ApiError('PERSON_MISMATCH', 'This work belongs to another person', false, undefined, 409);
  };
  const approvals = createMockApprovals({ kv: deps.kv, now: deps.now ?? Date.now, user: currentUser, modules: enabledModules });
  const planning = createMockPlanning({
    kv: deps.kv, now: deps.now ?? Date.now, today: deps.today, user: currentUser, modules: enabledModules,
    visits: async () => Object.values((await load()).records.visit).filter((v) => !v._deleted),
    policy: async () => demoBootstrap.policy as Record<string, unknown>,
    notify: (templateKey, eventCode, day, link) => field.notify(templateKey, eventCode, day, link),
  });

  // PHASE9: tracking consent, notifications, push tokens, files and the Phase 9 datasets / entities.
  const field = createMockFieldwork({
    kv: deps.kv, now: deps.now ?? Date.now, today: deps.today, user: currentUser, modules: enabledModules,
    disclosureVersion: () => mockDisclosureVersion(deps.kv),
    acceptPhase4Disclosure: async (textVersion) => {
      await authApi.acceptLocationDisclosure({ accepted: true, textVersion });
    },
    gpsPolicy: () => (demoBootstrap.policy.gps ?? {}) as Record<string, unknown>,
    // Mirrors attendance.service (sim run 2 C2): a finished selfie upload is stored on the day and raises its version.
    fileReady: async (parent) => {
      // Backend 9fc50cf (§11.10 C2): a finished upload no longer raises the day's version; only its change moves
      // (the pull still brings the flags).
      if (parent.type !== 'attendance_day') return;
      const s = await load();
      const day = s.records.attendance[parent.id];
      if (!day || day._deleted) return;
      put('attendance', { ...day });
      await save();
    },
  });

  // PHASE10 §11.3: manager mirrors (team live, member day, exceptions, replanning, team tasks, bulk / delegations).
  const team = createMockTeam({
    kv: deps.kv, now: deps.now ?? Date.now, today: deps.today, modules: enabledModules,
    user: async () => { const u = await currentUser(); return { id: u.id, name: u.name, permissions: [...u.permissions] }; },
    visits: async () => Object.values((await load()).records.visit).filter((v) => !v._deleted),
    attendance: async () => Object.values((await load()).records.attendance).filter((a) => !a._deleted),
    approvalAct: (id, body) => approvals.act(id, body),
  });
  // PHASE11 §8.2a / §8.2b: team figures (values, people, team filter) until B4a / B5.
  const insights = createMockInsights({ now: deps.now ?? Date.now, user: async () => { const u = await currentUser(); return { id: u.id, permissions: [...u.permissions] }; } });
  // PHASE11 P3: calendar and map layers (B9's shapes)
  const calendars = createMockCalendar({ now: deps.now ?? Date.now, modules: enabledModules, user: async () => { const u = await currentUser(); return { id: u.id, name: u.name, permissions: [...u.permissions] }; } });
  // PHASE10 §11.9: customer photos / activity, the assignee's task thread, my form submissions.
  const mine = createMockMine({
    kv: deps.kv, now: deps.now ?? Date.now, modules: enabledModules,
    user: async () => { const u = await currentUser(); return { id: u.id, name: u.name, permissions: [...u.permissions] }; },
    customers: async () => {
      const out = await mockOutOfScopeCustomers(deps.kv);
      return Object.values((await load()).records.customer).filter((c) => !c._deleted && !out.includes(c.id));
    },
    visits: async () => Object.values((await load()).records.visit).filter((v) => !v._deleted),
    tasks: () => field.ownRecords('task'),
    submissions: () => field.ownRecords('form_submission'),
    formLabels: (key) => field.mockForms().find((f) => f.key === key)?.labels ?? null,
  });
  /** Every manager and own-work route: online, a short wait, mobile channel (§11.3: web sessions → 403). */
  const teamRoutes = Object.fromEntries(
    Object.entries({ ...team, ...mine }).map(([k, fn]) => [k, async (...args: unknown[]) => {
      online();
      await wait();
      await guardMobileRoute();
      return (fn as (...a: unknown[]) => Promise<unknown>)(...args);
    }]),
  ) as unknown as TeamApi & MineApi;

  async function load(): Promise<ServerState> {
    if (!state) {
      const raw = await deps.kv.getItem(STATE_KEY);
      state = raw ? (JSON.parse(raw) as ServerState) : { seq: 0, records: { customer: {}, visit: {}, attendance: {} }, processed: {} };
    }
    await applyDecisions(state);
    if (await deps.kv.getItem(MOCK_RESET_ATTENDANCE_KEY)) {
      state.records.attendance = {};
      await field.forgetCorrections();
      await deps.kv.setItem(MOCK_RESET_ATTENDANCE_KEY, '');
      await save();
    }
    const today = deps.today();
    if (state.seededFor !== today) {
      if (!state.seededFor) for (const c of demoCustomers()) put('customer', { ...c, _seq: 0 });
      for (const v of demoVisits(today)) if (!state.records.visit[v.id]) put('visit', { ...v, _seq: 0 });
      state.seededFor = today;
      await save();
    }
    return state;
  }
  async function applyDecisions(s: ServerState) {
    const raw = await deps.kv.getItem(MOCK_DECIDE_CORRECTION_KEY);
    if (!raw || raw === '[]') return;
    await deps.kv.setItem(MOCK_DECIDE_CORRECTION_KEY, '[]');
    const me = (await currentUser()).id;
    for (const d of JSON.parse(raw) as { id: string; status: 'APPROVED' | 'REJECTED'; comment?: string }[]) {
      const c = await field.decideCorrection(d.id, d.status, d.comment);
      if (!c || d.status !== 'APPROVED') continue;
      const date = String(c.date);
      const live = Object.values(s.records.attendance).find((r) => !r._deleted && r.date === date && (!r.userId || r.userId === me));
      const times = {
        ...(typeof c.requestedCheckInAt === 'string' ? { checkInAt: c.requestedCheckInAt } : {}),
        ...(typeof c.requestedCheckOutAt === 'string' ? { checkOutAt: c.requestedCheckOutAt } : {}),
      };
      const at = new Date(deps.now?.() ?? Date.now()).toISOString();
      if (live) put('attendance', { ...live, ...times, version: Number(live.version) + 1, _changedByOther: true, updatedAt: at });
      else put('attendance', { id: `corr-${d.id}`, date, userId: me, checkInAt: null, checkOutAt: null, ...times, source: 'CORRECTION', statusCode: 'PRESENT', statusCodes: ['PRESENT'], version: 1, updatedAt: at, _seq: 0 });
    }
    await save();
  }
  function put(entity: keyof ServerState['records'], rec: Rec) {
    state!.seq += 1;
    state!.records[entity][rec.id] = { ...(entity === 'visit' ? versioned(rec) : rec), _seq: state!.seq };
  }
  /** PHASE11 §13.B5-4: a visit stays on its workflow version and says what its state means. Without versions in the demo bootstrap the mock answers like an older server. */
  function versioned(rec: Rec): Rec {
    const newest = demoBootstrap.workflowVersions?.visit;
    if (typeof newest !== 'number') return rec;
    const v = { ...rec, workflowVersion: rec.workflowVersion ?? newest };
    return { ...v, statusCategory: stateOf(visitFlow(v), String(rec.status))?.category };
  }
  const visitFlow = (rec: Record<string, unknown>) => visitWorkflowOf(demoBootstrap, rec) ?? demoBootstrap.workflows.visit;
  async function save() {
    await deps.kv.setItem(STATE_KEY, JSON.stringify(state));
  }
  const strip = (r: Rec) => {
    const { _seq, _deleted, _outOfScope, _changedByOther, _lastEvent, ...rest } = r;
    void _outOfScope;
    void _changedByOther;
    void _lastEvent;
    return rest;
  };
  /**
   * Dev tools moved customers in / out of the caller's scope: flag them, bumping their change sequence so the next
   * delta pull sends the tombstone (out) or the record again (back in). Returns true when something changed.
   */
  async function applyScope(s: ServerState): Promise<boolean> {
    const out = new Set(await mockOutOfScopeCustomers(deps.kv));
    let changed = false;
    for (const r of Object.values(s.records.customer)) {
      if (out.has(r.id) !== !!r._outOfScope) {
        put('customer', { ...r, _outOfScope: out.has(r.id) });
        changed = true;
      }
    }
    return changed;
  }
  /**
   * §11.9.5 (dev tools): customers the mock "Org Admin" deactivated. Each newly deactivated customer gets an inactive
   * status (record re-sent) and its OPEN-category visits planned for today or later are cancelled through the
   * workflow `cancel` transition (version + 1, re-sent by the normal visit delta); in-progress / past visits are kept.
   * Activating again does not reopen cancelled visits. Returns true when something changed.
   */
  async function applyDeactivations(s: ServerState): Promise<boolean> {
    const off = new Set(await mockDeactivatedCustomers(deps.kv));
    const today = deps.today();
    let changed = false;
    for (const r of Object.values(s.records.customer)) {
      const inactive = r.status === 'INACTIVE';
      if (off.has(r.id) === inactive) continue;
      put('customer', { ...r, status: off.has(r.id) ? 'INACTIVE' : 'ACTIVE', active: !off.has(r.id), version: Number(r.version ?? 1) + 1 });
      changed = true;
      if (!off.has(r.id)) continue;
      const wf = demoBootstrap.workflows.visit;
      for (const v of Object.values(s.records.visit)) {
        if (v.customerId !== r.id || v._deleted || String(v.plannedDate ?? '') < today) continue;
        if (stateOf(wf, String(v.status))?.category !== 'OPEN') continue;
        const tr = transitionFor(wf, String(v.status), 'cancel');
        if (!tr) continue;
        put('visit', { ...v, status: tr.to, version: Number(v.version ?? 1) + 1 });
      }
    }
    return changed;
  }
  /** §11.9.5: beat records leave out inactive customers (the mock's deactivated list). */
  const liveBeats = (off: ReadonlySet<string>) =>
    demoBeats().map((b) => {
      const touched = b.customerIds.some((id) => off.has(id));
      const customerIds = b.customerIds.filter((id) => !off.has(id));
      return touched
        ? { ...b, customerIds, customers: customerIds.map((customerId, i) => ({ customerId, sequence: b.customers.find((c) => c.customerId === customerId)?.sequence ?? i + 1 })), version: b.version + 1 }
        : b;
    });

  /** The demo plans of today (this week of the organization's week start). */
  const demoPlansNow = () => demoPlans(deps.today(), weekOf(deps.today(), 'MON'));

  /** §11.9.7: a customer for my own plan is assigned to me or on my beat that day; my team's is not (null). */
  const visitCustomer = async (id: string, date: string) => {
    const s = await load();
    const c = s.records.customer[id];
    const me = (await currentUser()).id;
    const mine = !!c && !c._deleted && (c.assignedUserId === me || demoBeats().some((b) => b.customerIds.includes(id) && isBeatAssignedOn(parseBeat(b)!, date)));
    return mine ? { name: String(c.name ?? ''), code: typeof c.code === 'string' ? c.code : null, active: c.active !== false } : null;
  };

  /** §11.8.7 (sync-push M11): own customer, one inside the caller's scope, or one on a beat assigned to the caller. */
  const visitAllowedFor = (s: ServerState, customerId: unknown) => {
    const c = s.records.customer[String(customerId)];
    if (c && !c._deleted && !c._outOfScope) return true;
    return demoBeats().some((b) => b.customerIds.includes(String(customerId)));
  };

  async function applyOp(
    s: ServerState,
    op: PushRequestItem & { entity: keyof ServerState['records'] },
    permissions: readonly string[] = [],
    deviceTime: string | null = null,
  ): Promise<PushResult> {
    const prior = s.processed[op.operationId];
    if (prior) return { ...prior, status: 'DUPLICATE_ALREADY_PROCESSED' };

    // Not a sync entity (approval decisions are online-only, /approvals/requests/:id/actions): the server refuses it
    // as invalid input (never recorded).
    if (!(op.entity in s.records)) {
      return { operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'entity: unknown sync entity' } };
    }
    const table = s.records[op.entity];
    const existing = table[op.entityId];
    const payload = { ...(op.payload as Record<string, unknown>) };
    if (op.entity === 'customer' && existing?._outOfScope && !existing._deleted) {
      return { operationId: op.operationId, status: 'REJECTED', error: { code: 'SCOPE_VIOLATION', message: 'Record is outside your scope' } };
    }
    if (op.entity === 'visit' && op.op === 'CREATE' && !visitAllowedFor(s, payload.customerId)) {
      return { operationId: op.operationId, status: 'REJECTED', error: { code: 'SCOPE_VIOLATION', message: 'Customer is outside your scope' } };
    }

    if (typeof payload.notes === 'string' && payload.notes.includes('#reject')) {
      return { operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'notes: INVALID', details: { issues: [{ path: 'notes', code: 'INVALID' }] } } };
    }
    if (op.entity === 'customer' && (op.op === 'CREATE' || op.op === 'UPDATE') && !payload.duplicateOverride) {
      const base = op.op === 'UPDATE' && existing ? existing : {};
      const probe = { ...base, ...payload, id: op.entityId } as Record<string, unknown>;
      const touches = op.op === 'CREATE' || ['name', 'phone', 'taxId', 'lat', 'lng'].some((k) => k in payload);
      if (touches) {
        const rows: DuplicateRow[] = Object.values(table).filter((r) => !r._deleted).map((r) => ({
          id: r.id, name: String(r.name ?? ''), phone: (r.phone as string) ?? null, taxId: (r.taxId as string) ?? null, code: (r.code as string) ?? null,
          lat: (r.lat as number) ?? null, lng: (r.lng as number) ?? null, status: (r.status as string) ?? null,
          locationAccuracyM: (r.locationAccuracyM as number) ?? null,
        }));
        const candidates = findDuplicates(
          { id: op.entityId, name: String(probe.name ?? ''), phone: probe.phone as string, taxId: probe.taxId as string, code: (probe.code as string) ?? null, lat: probe.lat as number, lng: probe.lng as number, locationAccuracyM: (probe.locationAccuracyM as number) ?? null },
          rows,
          duplicateRules(demoBootstrap.policy.customer),
          demoMasters.filter((m) => m.listKey === MASTER_LIST.customerStatus),
        );
        if (candidates.length) {
          // §11.8.1: a match outside the caller's scope is redacted (only matchedOn), counted in hiddenMatches.
          const redacted = candidates.map((c) => (table[c.id]?._outOfScope ? redactCandidate(c) : c));
          const hiddenMatches = redacted.filter((c) => c.outOfScope).length;
          return { operationId: op.operationId, status: 'REJECTED', error: { code: 'DUPLICATE_SUSPECTED', message: 'Possible duplicate customer', details: { candidates: redacted, hiddenMatches } as Record<string, unknown> } };
        }
      }
    }
    if (op.op === 'CREATE') {
      // Simulator round 4 H1 (mirrors attendance.service checkIn): a check-in with the id of the caller's own live row of
      // that date without a check-in (approved leave, a day closed ABSENT / WEEKLY_OFF / HOLIDAY) is taken in place;
      // any other existing id → DUPLICATE without details.
      // Code review H1 #4 (server): also the id of such a row just removed (leave cancelled / replaced): revived in place.
      const inPlace = op.entity === 'attendance' && !!existing && !existing.checkInAt && existing.source !== 'CORRECTION' && existing.date === payload.date;
      // Code review H1 #5 (server): a day marked present by a correction without times, whichever id was sent.
      const byCorrection = op.entity === 'attendance' && typeof payload.date === 'string'
        ? Object.values(table).find((r) => !r._deleted && r.date === payload.date && r.source === 'CORRECTION' && !r.checkInAt)
        : undefined;
      if (byCorrection) {
        return {
          operationId: op.operationId, status: 'REJECTED',
          error: { code: 'DUPLICATE', message: 'Attendance for this date was marked by a correction. Request a correction with your times instead.', details: { reason: 'MARKED_BY_CORRECTION', date: String(payload.date), dayId: String(byCorrection.id) } },
        };
      }
      if (existing && !inPlace) return { operationId: op.operationId, status: 'REJECTED', error: { code: 'DUPLICATE', message: 'Record already exists' } };
      // §11.12 (mirrors attendance.service H1): the attendance day must be the local day of the recorded check-in, and a
      // past day the server already closed is never replaced — both need an attendance correction.
      if (op.entity === 'attendance' && typeof payload.date === 'string') {
        const recordedAt = typeof payload.checkInAt === 'string' ? payload.checkInAt : new Date(deps.now?.() ?? Date.now()).toISOString();
        const recordedDate = localDay(recordedAt);
        if (recordedDate !== payload.date) {
          return {
            operationId: op.operationId, status: 'REJECTED',
            error: { code: 'VALIDATION_FAILED', message: 'payload.date: does not match the recorded check-in time', details: { reason: 'DATE_MISMATCH', recordedDate, recordedAt, issues: [{ path: 'date', code: 'DATE_MISMATCH' }] } },
          };
        }
        const closed = Object.values(table).find((r) => r.date === payload.date && SERVER_CLOSED_SOURCES.includes(String(r.source)));
        if (closed && payload.date < deps.today()) {
          return {
            operationId: op.operationId, status: 'REJECTED',
            error: { code: 'INVALID_TRANSITION', message: 'This day is already closed. Request an attendance correction instead.', details: { reason: 'DAY_CLOSED', dayId: closed.id, date: payload.date, recordedAt } },
          };
        }
        // Simulator round 4 H1: the day already has a check-in (or a correction) → DUPLICATE ALREADY_CHECKED_IN.
        const meId = (await currentUser()).id;
        const mine = (r: Rec) => !r._deleted && r.id !== op.entityId && r.date === payload.date && (!r.userId || r.userId === meId);
        const marked = Object.values(table).find((r) => mine(r) && (r.checkInAt || r.source === 'CORRECTION'));
        if (marked) {
          return { operationId: op.operationId, status: 'REJECTED', error: { code: 'DUPLICATE', message: 'Attendance already marked for this date', details: { reason: 'ALREADY_CHECKED_IN', date: payload.date, dayId: marked.id } } };
        }
        // …a row of the day without a check-in under another id is replaced (soft-deleted → tombstone), its leave kept.
        // (a removed placeholder revived in place keeps no leave: its leave was cancelled / replaced)
        const holder = inPlace ? (existing!._deleted ? undefined : existing) : Object.values(table).find((r) => mine(r) && !r.checkInAt);
        if (holder?.leaveTypeCode) payload.leaveTypeCode = holder.leaveTypeCode;
        if (holder && !inPlace) put('attendance', { ...holder, version: holder.version + 1, _deleted: true });
        // §11.12 SEC9-L3: an operation pushed without deviceTime cannot be checked against the phone clock → flagged.
        if (!deviceTime) payload.flags = ['NO_DEVICE_TIME'];
      }
      // The server's new attendance day: no break yet.
      if (op.entity === 'attendance') Object.assign(payload, { onBreakSince: null, breakMinutes: 0 });
      // PHASE7 §11.7.4 (mirrors sync-push.service applyVisit): the start state is the first OPEN state, or another OPEN
      // state no transition leads to (UNPLANNED) — that one needs visit.unplanned.create.
      if (op.entity === 'visit') {
        const wf = demoBootstrap.workflows.visit;
        const first = initialState(wf);
        const wanted = typeof payload.status === 'string' && payload.status ? payload.status : null;
        if (wanted && wanted !== first?.code) {
          const st = wf.states.find((x) => x.code === wanted);
          if (!st || st.category !== 'OPEN' || wf.transitions.some((t) => t.to === wanted)) {
            return { operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: `A visit cannot start in ${wanted}` } };
          }
          if (!permissions.includes(VISIT_UNPLANNED_PERMISSION)) {
            return { operationId: op.operationId, status: 'REJECTED', error: { code: 'FORBIDDEN', message: 'You may not add unplanned visits', details: { permission: VISIT_UNPLANNED_PERMISSION } } };
          }
        }
        const rec = {
          id: op.entityId, customerId: payload.customerId, plannedDate: payload.plannedDate, sequence: payload.sequence ?? 0, status: wanted ?? first?.code ?? 'PLANNED',
          outcome: null, notes: payload.notes ?? null, missedReason: null, checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, _seq: 0,
          // Simulator round 5 H3 (visit-execution.service create): the purpose and source are stored with the visit and
          // sent back with it — the completion rules read them (the mock dropped them, so its rules were too soft).
          purposeCode: typeof payload.purposeCode === 'string' && payload.purposeCode ? payload.purposeCode : null,
          source: wanted && wanted !== first?.code ? 'UNPLANNED' : 'PLANNED',
        } as Rec;
        put('visit', rec);
        return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: 1, serverRecord: strip(table[op.entityId]!) };
      }
      const { duplicateOverride: _override, ...raw } = payload;
      void _override;
      const data = op.entity === 'customer' ? customerWrite(raw, op.operationId) : raw;
      // Server-owned customer fields (PHASE7 §4): code, status, verification (policy), assignment, territory.
      const serverFields =
        op.entity === 'customer'
          ? {
              code: `OUT-${String(Object.keys(table).length + 1).padStart(4, '0')}`,
              status: 'ACTIVE',
              verificationStatus: demoBootstrap.policy.customer?.onboardingNeedsVerification ? 'PENDING_VERIFICATION' : 'VERIFIED',
              verificationLabels: demoBootstrap.policy.customer?.onboardingNeedsVerification
                ? { en: 'Pending verification', hi: 'सत्यापन बाकी', mr: 'पडताळणी बाकी' }
                : { en: 'Verified', hi: 'सत्यापित', mr: 'पडताळलेले' },
              verificationCategory: demoBootstrap.policy.customer?.onboardingNeedsVerification ? 'OPEN' : 'DONE',
              source: 'MOBILE',
              assignedUserId: 'u-1',
              territoryNodeId: demoHierarchyFor('u-1').territory?.nodeId ?? null,
              territoryName: demoHierarchyFor('u-1').territory?.nodeName ?? null,
            }
          : {};
      // §11.9.4: create without a visit frequency takes the class default (master metadata, live frequency code only).
      if (op.entity === 'customer' && !data.visitFrequency) {
        const def = classDefaultFrequency(
          demoMasters.filter((m) => m.listKey === MASTER_LIST.customerClass),
          demoMasters.filter((m) => m.listKey === MASTER_LIST.visitFrequency),
          typeof data.customerClass === 'string' ? data.customerClass : null,
        );
        if (def) data.visitFrequency = def;
      }
      const version = inPlace && existing ? existing.version + 1 : 1;
      const rec = { ...data, ...serverFields, id: op.entityId, version, _seq: 0 } as Rec;
      put(op.entity, rec);
      return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: version, serverRecord: strip(table[op.entityId]!) };
    }
    if (!existing || existing._deleted) {
      return { operationId: op.operationId, status: 'REJECTED', error: { code: 'NOT_FOUND', message: 'Record not found' } };
    }
    // PHASE9 / PHASE10 §4: technical visit actions join / leave_joint (no workflow state; the caller's participation).
    if (op.entity === 'visit' && op.op === 'ACTION' && (op.action === 'join' || op.action === 'leave_joint')) {
      const me = await currentUser();
      const reject = (code: string, message: string, details?: Record<string, unknown>) => ({ operationId: op.operationId, status: 'REJECTED' as const, error: { code, message, ...(details ? { details } : {}) } });
      const parts = ((existing.participants as { userId: string; name: string; role: string; leftAt?: string | null }[] | undefined) ?? []).slice();
      const mine = parts.find((x) => x.userId === me.id && !x.leftAt);
      if (op.action === 'join') {
        if (!holdsKey(permissions, 'visit.joint.create')) return reject('FORBIDDEN', 'You may not join visits', { permission: 'visit.joint.create' });
        if (me.id === String(existing.userId ?? 'u-1')) return reject('INVALID_TRANSITION', 'This is your own visit');
        const category = stateOf(visitFlow(existing), String(existing.status))?.category;
        if (!(category === 'IN_PROGRESS' || (category === 'OPEN' && existing.plannedDate === deps.today()))) return reject('INVALID_TRANSITION', 'Only a visit in progress, or open today, can be joined', { reason: 'NOT_JOINABLE' });
        if (mine) return reject('DUPLICATE', 'You already joined this visit');
        parts.push({ userId: me.id, name: me.name, role: 'JOINT', leftAt: null });
      } else {
        if (!mine) return reject('NOT_FOUND', 'You are not on this visit');
        mine.leftAt = new Date().toISOString();
      }
      put('visit', { ...existing, participants: parts, version: existing.version + 1, _seq: 0 });
      const out = table[op.entityId]!;
      return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: out.version, serverRecord: { ...strip(out), role: op.action === 'join' ? 'JOINT' : null } };
    }
    // Simulated concurrent edit by someone else (dev trigger).
    if (typeof payload.notes === 'string' && payload.notes.includes('#conflict') && existing.version === op.baseVersion) {
      put(op.entity, { ...existing, version: existing.version + 1, notes: 'Updated by your manager' });
    }
    const current = table[op.entityId]!;
    // Backend 9fc50cf (§11.10 C2): my own check-out / break / field-work start on my own day is judged by the day's
    // state when nobody else changed it since; a manager's correction (or an automatic check-out) is a real CONFLICT.
    const ownDay = op.entity === 'attendance' && !current._changedByOther;
    if (op.baseVersion !== null && op.baseVersion !== current.version && !ownDay) {
      return { operationId: op.operationId, status: 'CONFLICT', serverVersion: current.version, serverRecord: strip(current), error: { code: 'CONFLICT', message: 'Record changed on server' } };
    }
    // Mirrors the server: an attendance UPDATE is a check-out and must say so; the server stamps the time.
    if (op.entity === 'attendance' && op.op === 'UPDATE') {
      if (payload.checkOut !== true) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'payload.checkOut: must be true' } };
      }
      if (current.checkOutAt) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: 'Already checked out' } };
      }
      // Mirrors the server: the check-out is stamped from the operation's clientTime (the moment the person acted,
      // skew-corrected; the mock has no skew); a check-out during a break ends it and adds its minutes.
      const outAt = new Date(op.clientTime ? Date.parse(op.clientTime) : (deps.now?.() ?? Date.now()));
      // Backend 3c1c93c (audit 3 A2): never before an event already recorded for the day; the day stays open.
      const last = current._lastEvent;
      if (last && outAt.getTime() < Date.parse(last.at)) {
        return {
          operationId: op.operationId, status: 'REJECTED',
          error: { code: 'VALIDATION_FAILED', message: 'The check-out is earlier than an event already recorded for the day', details: { issues: [{ path: 'clientTime', code: 'BEFORE_LAST_EVENT', params: { lastEventAt: last.at, lastEventKind: last.kind, checkOutAt: outAt.toISOString() } }] } },
        };
      }
      const brk = typeof current.onBreakSince === 'string' ? Math.max(0, Math.floor((outAt.getTime() - Date.parse(current.onBreakSince)) / 60_000)) : 0;
      put(op.entity, { ...current, _changedByOther: false, checkOutAt: outAt.toISOString(), checkOutLat: payload.checkOutLat ?? null, checkOutLng: payload.checkOutLng ?? null, onBreakSince: null, breakMinutes: Number(current.breakMinutes ?? 0) + brk, id: current.id, version: current.version + 1, _seq: 0 });
      const out = table[op.entityId]!;
      return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: out.version, serverRecord: strip(out) };
    }
    // PHASE9 §3.3: breaks (only when policy attendance.trackBreaks is on), same refusals as the server.
    if (op.entity === 'attendance' && op.op === 'ACTION' && (op.action === 'break_start' || op.action === 'break_end')) {
      if ((demoBootstrap.policy?.attendance as { trackBreaks?: unknown } | undefined)?.trackBreaks !== true) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'Breaks are not tracked by your organization', details: { issues: [{ path: 'action', code: 'NOT_ALLOWED' }] } } };
      }
      if (!current.checkInAt || current.checkOutAt) return { operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: 'Not checked in' } };
      const start = op.action === 'break_start';
      if (start === (typeof current.onBreakSince === 'string')) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: start ? 'Already on a break' : 'Not on a break' } };
      }
      const at = new Date(deps.now?.() ?? Date.now());
      const add = !start && typeof current.onBreakSince === 'string' ? Math.max(0, Math.floor((at.getTime() - Date.parse(current.onBreakSince)) / 60_000)) : 0;
      put(op.entity, { ...current, _changedByOther: false, _lastEvent: { at: at.toISOString(), kind: start ? 'BREAK_START' : 'BREAK_END' }, onBreakSince: start ? at.toISOString() : null, breakMinutes: Number(current.breakMinutes ?? 0) + add, id: current.id, version: current.version + 1, _seq: 0 });
      const out = table[op.entityId]!;
      return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: out.version, serverRecord: strip(out) };
    }
    // PHASE10 §11.4: start field work on an open day (only when the policy step is on).
    if (op.entity === 'attendance' && op.op === 'ACTION') {
      if (op.action !== 'start_field_work' || (demoBootstrap.policy?.attendance as { startFieldWorkStep?: unknown } | undefined)?.startFieldWorkStep !== true) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'action: not allowed', details: { issues: [{ path: 'action', code: 'NOT_ALLOWED' }] } } };
      }
      if (!current.checkInAt || current.checkOutAt || current.fieldWorkStartedAt) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: 'Field work cannot start now' } };
      }
      const startedAt = new Date(deps.now?.() ?? Date.now()).toISOString();
      put(op.entity, { ...current, _changedByOther: false, _lastEvent: { at: startedAt, kind: 'FIELD_WORK_STARTED' }, fieldWorkStartedAt: startedAt, id: current.id, version: current.version + 1, _seq: 0 });
      const out = table[op.entityId]!;
      return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: out.version, serverRecord: strip(out) };
    }
    if (op.entity === 'visit' && op.op === 'ACTION') {
      const to = String(payload.status ?? '');
      if (!canTransition(visitFlow(current), String(current.status), to, op.action ?? '')) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: `${String(current.status)} → ${to} not allowed` } };
      }
      // PHASE8 §11.4: a missed reason whose master metadata says remarkRequired (seed: OTHER) needs notes / comment.
      if (typeof payload.missedReason === 'string' && payload.missedReason) {
        const reason = demoMasters.find((m) => m.listKey === MASTER_LIST.missedReason && m.code === payload.missedReason);
        const remark = typeof payload.notes === 'string' ? payload.notes : typeof payload.comment === 'string' ? payload.comment : '';
        if (remarkRequired(reason) && !remark.trim()) {
          return {
            operationId: op.operationId, status: 'REJECTED',
            error: { code: 'VALIDATION_FAILED', message: 'Add a remark for this reason', details: { issues: [{ path: 'payload.notes', code: 'REMARK_REQUIRED', params: { reason: payload.missedReason } }] } },
          };
        }
      }
      // PHASE7 §11.7.4 engine rules: transition permissions (any of), gps / comment evidence (reasonRequired).
      const tr = transitionFor(visitFlow(current), String(current.status), op.action ?? '');
      if (tr?.permissions?.length && !tr.permissions.some((k) => permissions.includes(k))) {
        return { operationId: op.operationId, status: 'REJECTED', error: { code: 'FORBIDDEN', message: 'You may not run this action', details: { permission: tr.permissions[0], anyOf: tr.permissions } } };
      }
      // §11.8.7: the position is `lat ?? checkInLat` / `lng ?? checkInLng`.
      const lat = (payload.lat ?? payload.checkInLat) as number | null | undefined;
      const lng = (payload.lng ?? payload.checkInLng) as number | null | undefined;
      const missing: string[] = [];
      if (needsGps(tr) && (lat == null || lng == null)) missing.push('gps');
      if (needsComment(tr) && !(payload.comment ?? payload.notes)) missing.push('comment');
      if (missing.length) return { operationId: op.operationId, status: 'REJECTED', error: { code: 'EVIDENCE_REQUIRED', message: 'Add the required evidence', details: { missing } } };
      // The comment becomes the visit notes when no notes were sent.
      if (typeof payload.comment === 'string' && payload.notes === undefined) payload.notes = payload.comment;
      delete payload.comment;
      // Server time and category rules: entering IN_PROGRESS stores check-in GPS, any other transition with a
      // position stores check-out GPS; DONE stamps completedAt.
      for (const k of ['lat', 'lng', 'checkInLat', 'checkInLng', 'checkInAt', 'completedAt', 'checkOutAt', 'checkOutLat', 'checkOutLng']) delete payload[k];
      const category = stateOf(visitFlow(current), to)?.category;
      const now = new Date().toISOString();
      // Backend 9a47ef3 (visit-execution): attendance first — refused for good (REJECTED, details.permanent).
      if (category === 'IN_PROGRESS' && (demoBootstrap.policy?.visit as Record<string, unknown> | undefined)?.requireAttendance !== false) {
        // The server's rule: a day covering the visit's RECORDED time (review H3), not the time it arrives.
        const at = typeof op.clientTime === 'string' && op.clientTime ? op.clientTime : now;
        const days = Object.values(state!.records.attendance).filter((a) => !a._deleted && typeof a.checkInAt === 'string' && a.checkInAt <= at);
        if (!days.length) {
          return { operationId: op.operationId, status: 'REJECTED', error: { code: 'FORBIDDEN', message: 'Check in to attendance before starting a visit', details: { reason: 'ATTENDANCE_REQUIRED', permanent: true } } };
        }
        if (!days.some((a) => !a.checkOutAt || String(a.checkOutAt) >= at)) {
          return { operationId: op.operationId, status: 'REJECTED', error: { code: 'FORBIDDEN', message: 'The attendance day is already checked out', details: { reason: 'DAY_CHECKED_OUT', permanent: true } } };
        }
      }
      // The recorded time (the server's recordedTime): the phone's time of the action, never in the future.
      const at = typeof op.clientTime === 'string' && op.clientTime && op.clientTime <= now ? op.clientTime : now;
      if (category === 'IN_PROGRESS') Object.assign(payload, { checkInAt: at, checkInLat: lat ?? null, checkInLng: lng ?? null });
      else if (lat != null && lng != null) Object.assign(payload, { checkOutAt: at, checkOutLat: lat, checkOutLng: lng });
      if (category === 'DONE') {
        // Simulator round 5 H3 (mirrors visit-execution + visit-rules missingEvidence): the purpose's rules (else the
        // policy's) — photos / signature (soft: refused under evidenceMissingAction BLOCK), the purpose's required form
        // and an outcome (hard: always refused). Evidence already on the visit counts (the server counts its files).
        const pol = (demoBootstrap.visitRules ?? demoBootstrap.policy?.visit ?? {}) as Record<string, unknown>;
        const purposes = Array.isArray(pol.purposes) ? (pol.purposes as Record<string, unknown>[]) : [];
        const purpose = typeof current.purposeCode === 'string' ? (purposes.find((x) => x.code === current.purposeCode) ?? null) : null;
        const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
        const photos = new Set([...ids(current.photoFileIds), ...ids(payload.photoFileIds)]).size;
        const signed = !!(payload.signatureFileId ?? current.signatureFileId);
        const formSent = !!payload.form || !!current.formSubmissionId;
        const outcomes = ids((payload.outcomes as { code?: unknown }[] | undefined)?.map((o) => o?.code)).length + (payload.outcome || current.outcome ? 1 : 0);
        const photoMin = typeof purpose?.photoMin === 'number' ? purpose.photoMin : pol.photoRequired === true ? 1 : 0;
        const sigNeeded = typeof purpose?.signatureRequired === 'boolean' ? purpose.signatureRequired : pol.signatureRequired === true;
        const ev = tr?.evidence ?? {};
        const soft = [...(photos < Math.max(photoMin, ev.photo ? 1 : 0) ? ['photo'] : []), ...((sigNeeded || ev.signature) && !signed ? ['signature'] : [])];
        const hard = [...((purpose?.formRequired === true || !!ev.form) && !formSent ? ['form'] : []), ...(purpose?.outcomeRequired === true && outcomes === 0 ? ['outcome'] : [])];
        const refuse = [...hard, ...(pol.evidenceMissingAction === 'FLAG' ? [] : soft)];
        if (refuse.length) return { operationId: op.operationId, status: 'REJECTED', error: { code: 'EVIDENCE_REQUIRED', message: 'Add the required evidence', details: { missing: refuse } } };
        if (soft.length) payload.flags = [...new Set([...((current.flags as string[] | undefined) ?? []), 'EVIDENCE_MISSING'])];
        if (payload.form) payload.formSubmissionId = `fs-${op.operationId}`;
        payload.completedAt = at;
        // forms.service submit (visit-execution): the purpose form's file values are attached to the submission.
        const form = payload.form as { values?: unknown } | undefined;
        if (form?.values) {
          const ids: string[] = [];
          const walk = (v: unknown) => (typeof v === 'string' ? (UUID.test(v) && ids.push(v)) : Array.isArray(v) ? v.forEach(walk) : v && typeof v === 'object' ? Object.values(v).forEach(walk) : undefined);
          walk(form.values);
          if (ids.length) await field.attachFiles(ids, 'FORM_FILE', { type: 'form_submission', id: `fs-${op.operationId}` });
        }
        // §11.12 (mirrors visit-execution): shorter than the purpose's / visit.minDurationMin → refused (BLOCK, details
        // for the phone's "lasted X min; minimum Y min") or completed with SHORT_DURATION (FLAG). Measured to the
        // recorded completion time (the op's clientTime), like the server.
        const minDur = typeof purpose?.minDurationMin === 'number' ? purpose.minDurationMin : typeof pol.minDurationMin === 'number' ? pol.minDurationMin : null;
        const lasted = typeof current.checkInAt === 'string' ? Math.max(0, Math.floor((Date.parse(at) - Date.parse(current.checkInAt)) / 60_000)) : null;
        if (minDur !== null && lasted !== null && lasted < minDur) {
          if (pol.shortDurationAction !== 'FLAG') {
            return {
              operationId: op.operationId, status: 'REJECTED',
              error: { code: 'VALIDATION_FAILED', message: `A visit lasts at least ${minDur} minutes`, details: { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minMinutes: minDur, actualMinutes: lasted, minutes: lasted, required: minDur } }] } },
            };
          }
          payload.flags = [...new Set([...((current.flags as string[] | undefined) ?? []), 'SHORT_DURATION'])];
        }
      }
      // PHASE8 §5.1: a transition to a MISSED-category state (CANCELLED category, a missed reason given) makes the
      // server open an exception event for the manager.
      if (category === 'CANCELLED' && typeof payload.missedReason === 'string' && payload.missedReason) {
        await planning.recordMissed({ visitId: op.entityId, customerId: String(current.customerId), date: String(current.plannedDate), reason: payload.missedReason, remark: (payload.notes as string | null) ?? null });
      }
    }
    if (op.op === 'DELETE') {
      put(op.entity, { ...current, version: current.version + 1, _deleted: true });
    } else {
      const { duplicateOverride: _o, customData, ...raw } = payload;
      void _o;
      const rest = op.entity === 'customer' ? customerWrite(raw, op.operationId) : raw;
      // customData merges per key (PHASE6 §2); null clears a key.
      const merged = customData && typeof customData === 'object'
        ? { customData: Object.fromEntries(Object.entries({ ...((current.customData as object) ?? {}), ...(customData as object) }).filter(([, v]) => v !== null)) }
        : {};
      put(op.entity, { ...current, ...rest, ...merged, id: current.id, version: current.version + 1, _seq: 0 });
    }
    const after = table[op.entityId]!;
    return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: after.version, serverRecord: strip(after) };
  }

  const policyBase = (): PlatformVersionPolicy => ({
    platform: deps.platform === 'ios' ? 'ios' : 'android',
    latestBuild: deps.buildNumber,
    minimumSupportedBuild: 1,
    blockedBuilds: [],
    latestVersionName: '1.0.0',
    storeUrl:
      deps.platform === 'ios'
        ? 'https://apps.apple.com/app/id0000000000'
        : 'https://play.google.com/store/apps/details?id=com.sumago.beatplan',
    maintenanceMode: false,
    message: {
      en: 'Scheduled maintenance is in progress. Please try again shortly.',
      hi: 'निर्धारित रखरखाव चल रहा है। कृपया थोड़ी देर बाद प्रयास करें।',
      mr: 'नियोजित देखभाल सुरू आहे. कृपया थोड्या वेळाने पुन्हा प्रयत्न करा.',
    },
    configurationVersion: 1,
  });

  return {
    ...teamRoutes,
    async appConfig() {
      online();
      await wait();
      const raw = await deps.kv.getItem(MOCK_POLICY_KEY);
      const override = raw ? (JSON.parse(raw) as MockPolicyOverride) : {};
      const configurationVersion = Number((await deps.kv.getItem(MOCK_CONFIG_VERSION_KEY)) ?? 1) || 1;
      const p = { ...policyBase(), configurationVersion, ...override };
      p.latestBuild = Math.max(p.latestBuild, p.minimumSupportedBuild);
      // A newer build in the mock "store" gets a newer marketing version so messages make sense.
      if (p.latestBuild > deps.buildNumber) p.latestVersionName = '1.1.0';
      return p;
    },
    ...authApi,
    async acceptLocationDisclosure(input) {
      online();
      await samePerson(input.forUserId);
      return authApi.acceptLocationDisclosure(input);
    },
    async confirmProfile(input) {
      online();
      await samePerson(input.forUserId);
      return authApi.confirmProfile(input);
    },
    async bootstrap() {
      online();
      await wait();
      await guardMobileRoute();
      const u = await currentUser();
      const disabled = await mockDisabledModules(deps.kv);
      const subscriptionActive = await mockSubscriptionActive(deps.kv);
      // Decision (a): no module while the subscription is not active.
      const modules = subscriptionActive ? demoBootstrap.modules.filter((m) => !disabled.includes(m)) : [];
      // PHASE4_CONTRACT §8: the server sends only the items the caller may see (permission any-of + enabled module).
      const visible = (items: NavItem[]) =>
        items.filter((i) => (!i.permissionKeys?.length || i.permissionKeys.some((k) => holdsKey(u.permissions, k))) && isModuleEnabled(modules, i.moduleKey));
      // PHASE9 §10.1 / §5.1: bootstrap `team` and `tracking` (not in the generated Bootstrap type until §11 lands).
      const extras = await field.bootstrapExtras(u.id);
      const boot = {
        ...demoBootstrap,
        tenant: { ...demoBootstrap.tenant, configVersion: await mockTenantConfigVersion(deps.kv), subscriptionActive },
        modules,
        user: { id: u.id, name: u.name, mobile: u.mobile, employeeCode: u.employeeCode },
        permissions: [...u.permissions],
        channels: [...u.channels],
        dataScope: u.dataScope,
        scopesByPermission: mockScopesByPermission(u.permissions, u.dataScope),
        roles: u.roles.map(({ key, name }) => ({ key, name })),
        authzVersion: await mockAuthzVersion(deps.kv),
        mustAcceptLocationDisclosure: !(await locationDisclosureAccepted()),
        locationDisclosure: { currentVersion: await mockDisclosureVersion(deps.kv) },
        navigation: { tabs: visible(demoBootstrap.navigation!.tabs), drawer: visible(demoBootstrap.navigation!.drawer) },
        hierarchy: demoHierarchyFor(u.id),
        orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays] },
        calendar: demoCalendar(deps.today()),
        // §11.11: task / expense_claim workflows while those modules are on.
        workflows: { ...demoBootstrap.workflows, ...mockFieldWorkflows(modules) },
      };
      return Object.assign(boot, extras);
    },
    async customFields(target) {
      online();
      await wait();
      if (target === 'claim') return JSON.parse(JSON.stringify(demoClaimCustomFields));
      if (target !== 'customer') return { target, version: 0, schema: { schemaVersion: 1, fields: [] }, publishedAt: null, wired: true };
      return JSON.parse(JSON.stringify(demoCustomerCustomFields));
    },
    async syncPush(operations, meta) {
      await samePerson(meta?.forUserId);
      // deviceTime: the mock stamps server time itself (no skew correction to show); without it attendance is flagged.
      const deviceTime = meta?.deviceTime ?? null;
      online();
      await wait();
      await guardMobileRoute();
      const s = await load();
      await applyScope(s);
      const corrected = JSON.parse((await deps.kv.getItem(MOCK_MANAGER_CORRECTION_KEY)) || '[]') as string[];
      if (corrected.length) {
        for (const id of corrected) {
          const day = s.records.attendance[id];
          if (day && !day._deleted) put('attendance', { ...day, version: day.version + 1, _changedByOther: true, updatedAt: new Date(deps.now?.() ?? Date.now()).toISOString() });
        }
        await deps.kv.setItem(MOCK_MANAGER_CORRECTION_KEY, '[]');
        await save();
      }
      const disabled = await mockDisabledModules(deps.kv);
      const subscriptionActive = await mockSubscriptionActive(deps.kv);
      const user = await currentUser();
      const disclosureAccepted = await locationDisclosureAccepted();
      const results: PushResult[] = [];
      for (const op of operations) {
        // Decision (b): an already-processed operationId returns its original result before any module check.
        const prior = s.processed[op.operationId];
        // §11.12 SEC9-L7: an id another user already used → REJECTED DUPLICATE, nothing of their record revealed.
        const by = s.processedBy?.[op.operationId];
        if (prior && by && by !== user.id) {
          results.push({ operationId: op.operationId, status: 'REJECTED', error: { code: 'DUPLICATE', message: 'Record already exists' } });
          continue;
        }
        if (prior) {
          results.push({ ...prior, status: 'DUPLICATE_ALREADY_PROCESSED' });
          continue;
        }
        // Decision (a): subscription not active → SUBSCRIPTION_EXPIRED; the op is NOT recorded (kept on the phone).
        if (!subscriptionActive) {
          results.push({ operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'SUBSCRIPTION_EXPIRED', message: 'Subscription is not active' } });
          continue;
        }
        // Module switched off: the op is NOT recorded, so the phone keeps it and it succeeds after re-enabling.
        if (disabled.includes(ENTITY_MODULE[op.entity])) {
          results.push({ operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'MODULE_NOT_ENABLED', message: 'Module not enabled' } });
          continue;
        }
        // PHASE4_CONTRACT §7: permission, then the location disclosure (field actions). Not recorded either: the phone
        // keeps the op and sends it again (same operationId) once allowed.
        const needed = pushPermissionsFor(op);
        if (!needed.some((k) => holdsKey(user.permissions, k))) {
          results.push({ operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'FORBIDDEN', message: 'Missing permission', details: { permission: needed[0] } } });
          continue;
        }
        if (!disclosureAccepted) {
          results.push({ operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'FORBIDDEN', message: 'Location disclosure not accepted', details: { reason: LOCATION_DISCLOSURE_REASON } } });
          continue;
        }
        // §13.B0 (beatplan_back d06aa5a): a date outside the years refused before anything else (not recorded either).
        const years = op.op === 'CREATE' || (op.entity === 'customer' && op.op === 'UPDATE') ? mockYearIssues(op.payload) : [];
        const r: PushResult = years.length
          ? { operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'Request validation failed', details: years as never } }
          : isFieldEntity(op.entity)
            ? await field.applyOp(op)
            : op.entity in s.records
              ? await applyOp(s, op as PushRequestItem & { entity: keyof ServerState['records'] }, user.permissions, deviceTime)
              : ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'entity: unknown sync entity' } } as PushResult);
        // Code review H1 re-check (mirrors sync-push.service): only an APPLIED operation is recorded under its id — a
        // refused or conflicting one is judged again when sent again.
        if (r.status === 'ACCEPTED') {
          s.processed[op.operationId] = r;
          (s.processedBy ??= {})[op.operationId] = user.id;
        }
        // Backend 4fcf1a7 (§11.10.x): a visit serverRecord carries its customer's name too (accepted, conflict, duplicate).
        if (op.entity === 'visit' && r.serverRecord) {
          const cust = s.records.customer[String(r.serverRecord.customerId ?? '')];
          r.serverRecord = { ...r.serverRecord, customerName: cust && typeof cust.name === 'string' ? cust.name : null };
        }
        results.push(r);
      }
      await save();
      return { results };
    },
    async publishedForm(key) {
      online();
      await wait();
      // PHASE10: the demo standalone form lives with the mock records.
      const own = field.mockForms().find((f) => f.key === key);
      if (own) return own;
      return approvals.publishedForm(key);
    },
    async workForm(key) {
      // §11.10 H2: purpose forms only (the same published shape); anything else is not offered here.
      online();
      await wait();
      const f = field.mockForms().find((x) => x.key === key) ?? (await approvals.publishedForm(key));
      if (!WORK_FORM_PURPOSES.has(String(f.purpose ?? ''))) throw new ApiError('NOT_FOUND', 'Form withdrawn', false, { reason: 'FORM_WITHDRAWN' } as never);
      return f;
    },
    async approvalCount() {
      online();
      await wait();
      return approvals.count();
    },
    async approvalsInbox({ box, cursor, limit, status }) {
      online();
      await wait();
      return approvals.inbox({ box, cursor, limit, status: status === undefined ? 'PENDING' : (status ?? undefined) });
    },
    async approvalRequest(id) {
      online();
      await wait();
      return approvals.request(id);
    },
    async approvalAction(id, body) {
      online();
      await wait();
      return approvals.act(id, body);
    },
    kpiValues: async (body) => {
      online();
      await wait();
      await guardMobileRoute();
      return insights.kpiValues(body);
    },
    kpiBreakdown: async (body) => {
      online();
      await wait();
      await guardMobileRoute();
      return insights.kpiBreakdown(body);
    },
    filterOptions: async (q) => {
      online();
      await wait();
      await guardMobileRoute();
      return q.for === 'KPI' ? insights.filterOptions(q) : calendars.personOptions(q);
    },
    calendar: async (q) => {
      online();
      await wait();
      await guardMobileRoute();
      return calendars.calendar(q);
    },
    layerMap: async (q) => {
      online();
      await wait();
      await guardMobileRoute();
      return calendars.layerMap(q);
    },
    ownKpis: async () => {
      online();
      await wait();
      return insights.ownKpis();
    },
    myTargets: async (periodKind) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.myTargets(periodKind);
    },
    planChangeRequest: async (planId, body, operationId) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.changeRequest(planId, body, operationId, demoPlansNow());
    },
    planTransition: async (planId, body, operationId) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.transition(planId, body, operationId, demoPlansNow(), visitCustomer);
    },
    myDayPlan: async (date) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.myDay(date);
    },
    myPlansOn: async (date) => {
      online();
      await wait();
      await guardMobileRoute();
      const weekGone = JSON.parse((await deps.kv.getItem(MOCK_WEEK_PLAN_GONE_KEY)) || 'null') as { status: string; reason: string | null } | null;
      return planning.plansOn(date, demoPlansNow(), weekGone);
    },
    createDayPlan: async (body, operationId) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.createDay(body, operationId, demoPlansNow(), visitCustomer);
    },
    editDayPlan: async (planId, body, operationId) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.editDay(planId, body, operationId, visitCustomer);
    },
    myIssues: async (box, page) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.myIssues(box, page);
    },
    myWeekSummary: async (date) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.myWeekSummary(date, demoPlansNow());
    },
    issue: async (id) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.issue(id);
    },
    createIssue: async (input) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.createIssue(input);
    },
    commentIssue: async (id, input) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.commentIssue(id, input);
    },
    issueTransition: async (id, input) => {
      online();
      await wait();
      await guardMobileRoute();
      return planning.issueTransition(id, input);
    },
    // ---- PHASE9 ----
    async trackingConfig() {
      online();
      await wait();
      await guardMobileRoute();
      return field.trackingConfig();
    },
    async trackingBatch(body) {
      online();
      await wait();
      await guardMobileRoute();
      await samePerson(body.forUserId);
      return field.trackingBatch(body);
    },
    async trackingConsent(body) {
      online();
      await wait();
      await guardMobileRoute();
      await samePerson(body.forUserId);
      return field.trackingConsent(body);
    },
    // sample data: the organization does not draw routes on roads
    async routeSharing() {
      online();
      await wait();
      return { available: false, textVersion: '2026-12-roads-v1', accepted: null, at: null };
    },
    async answerRouteSharing(body) {
      online();
      await wait();
      await samePerson(body.forUserId);
      return { available: false, textVersion: body.textVersion, accepted: body.accepted, at: new Date().toISOString() };
    },
    async notifications(params) {
      online();
      await wait();
      return field.notifications(params);
    },
    async notificationCount() {
      online();
      return field.notificationCount();
    },
    async notification(id) {
      online();
      await wait();
      return field.notification(id);
    },
    async notificationPreferences() {
      online();
      await wait();
      return field.notificationPreferences();
    },
    async updateNotificationPreferences(body) {
      online();
      await wait();
      return field.updateNotificationPreferences(body);
    },
    async markNotificationsRead(body) {
      online();
      await wait();
      return field.markRead(body);
    },
    async myPreferences() {
      online();
      return { language: mockLanguage };
    },
    async setMyLanguage(language) {
      online();
      mockLanguage = language;
      return { language };
    },
    async registerPushToken(body) {
      online();
      return field.registerPushToken(body);
    },
    async deletePushToken(id) {
      online();
      await field.deletePushToken(id);
    },
    async presignUpload(body) {
      online();
      await wait();
      await samePerson(body.forUserId);
      return field.presignUpload(body);
    },
    async completeFile(id, sha256) {
      online();
      await wait();
      return field.completeFile(id, sha256);
    },
    async getFile(id) {
      online();
      await wait();
      return field.getFile(id);
    },
    // ---- PHASE10 N.11 ----
    async filePurposes() {
      online();
      return field.filePurposes();
    },
    async myLeave() {
      online();
      await wait();
      await guardMobileRoute();
      return field.myLeave();
    },
    async leavePreview(q) {
      online();
      await wait();
      return field.leavePreview(q);
    },
    async expensePolicy(date) {
      online();
      await wait();
      return field.expensePolicy(date);
    },
    async expenseDistance(date) {
      online();
      await wait();
      return field.expenseDistance(date);
    },
    async myCorrections() {
      online();
      await wait();
      await load();
      return field.corrections();
    },
    // ---- PHASE10 N.10 ----
    async publishedEntities() {
      online();
      await wait();
      return parsePublishedEntities(await field.publishedEntities()) ?? [];
    },
    async entityRecords(key, q) {
      online();
      await wait();
      return parseEntityRecords(await field.entityRecords(key, q ?? {}));
    },
    // P11-C49: the demo organization hands nothing over — an empty list (tests set rows through the spy)
    async handoverConflicts() {
      online();
      await wait();
      return [];
    },
    async entityRecord(key, id) {
      online();
      await wait();
      return entityRecordSchema.parse(await field.entityRecord(key, id));
    },
    async recordWorkflow(key, id) {
      online();
      await wait();
      return recordWorkflowSchema.parse(await field.recordWorkflow(key, id));
    },
    async attendanceHistory(month) {
      online();
      await wait();
      const st = await load();
      return parseAttendanceHistory(Object.values(st.records.attendance).filter((a) => !a._deleted && String(a.date ?? '').startsWith(month)).map(({ _seq, _deleted, ...r }) => (void _seq, void _deleted, r)));
    },
    async daySummary(date) {
      online();
      await wait();
      const st = await load();
      const day = Object.values(st.records.attendance).find((a) => !a._deleted && a.date === date);
      const visits = Object.values(st.records.visit).filter((v) => !v._deleted && v.plannedDate === date);
      const status = (v: Record<string, unknown>) => String(v.status ?? '');
      const checkIn = typeof day?.checkInAt === 'string' ? day.checkInAt : null;
      const end = typeof day?.checkOutAt === 'string' ? Date.parse(day.checkOutAt) : (deps.now ?? Date.now)();
      const parts = await field.dayParts(date);
      return {
        date, checkInAt: checkIn, workedMinutes: checkIn ? Math.max(0, Math.round((end - Date.parse(checkIn)) / 60_000)) : null,
        visits: {
          planned: visits.filter((v) => !v.unplanned).length, completed: visits.filter((v) => status(v) === 'COMPLETED').length,
          missed: visits.filter((v) => status(v) === 'MISSED').length, pending: visits.filter((v) => ['PLANNED', 'IN_PROGRESS', 'CHECKED_IN'].includes(status(v))).length,
          unplanned: visits.filter((v) => !!v.unplanned).length, productive: visits.filter((v) => status(v) === 'COMPLETED' && v.productive !== false).length,
          plannedDone: visits.filter((v) => !v.unplanned && status(v) === 'COMPLETED').length, unplannedDone: visits.filter((v) => !!v.unplanned && status(v) === 'COMPLETED').length,
        },
        tasks: parts.tasks, distanceKm: checkIn ? 18.4 : null, openExceptions: 0, draftExpenseAmount: parts.draftExpenseAmount,
      };
    },
    async syncPull(dataset, cursor) {
      online();
      await wait();
      await guardMobileRoute();
      const moduleKey = DATASET_MODULE[dataset];
      if (moduleKey && !(await mockSubscriptionActive(deps.kv))) {
        throw new ApiError('SUBSCRIPTION_EXPIRED', 'Subscription is not active', false, { key: moduleKey }, 403);
      }
      if (moduleKey && (await mockDisabledModules(deps.kv)).includes(moduleKey)) {
        throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key: moduleKey, upgradeHint: true }, 403);
      }
      // PHASE4: reading a dataset needs its view permission (any of) → 403 FORBIDDEN { permission }.
      const viewPerms = PULL_PERMISSIONS[dataset];
      if (viewPerms) {
        const { permissions } = await currentUser();
        if (!viewPerms.some((k) => permissions.includes(k))) {
          throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: viewPerms[0] }, 403);
        }
      }
      if (isFieldDataset(dataset)) {
        // PHASE9 §10.3 gates (contract defaults until the seed has them).
        const gate = phase9GateSet(PHASE9_PULL_GATE[dataset]!);
        const { permissions } = await currentUser();
        if (!gate.some((k) => holdsKey(permissions, k))) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: gate[0] }, 403);
        return field.pull(dataset, cursor);
      }
      const s = await load();
      const scoped = await applyScope(s);
      if ((await applyDeactivations(s)) || scoped) await save();
      if (dataset === 'masters') {
        return cursor === 'm1'
          ? { changes: [], nextCursor: 'm1', hasMore: false, resetRequired: false }
          : { changes: demoMasters.map((m) => ({ entity: 'master', id: `${m.listKey}:${m.code}`, version: 1, deleted: false, record: m })), nextCursor: 'm1', hasMore: false, resetRequired: false };
      }
      if (dataset === 'beats') {
        // §11.9.5: deactivating a customer moves the updated_at of the beats listing it → they come again in the delta.
        const off = [...new Set(await mockDeactivatedCustomers(deps.kv))].sort();
        const next = `b1:${off.join(',')}`;
        if (cursor === next) return { changes: [], nextCursor: next, hasMore: false, resetRequired: false };
        const prevOff = new Set(cursor?.startsWith('b1:') ? cursor.slice(3).split(',').filter(Boolean) : []);
        const offSet = new Set(off);
        const flipped = new Set([...off.filter((id) => !prevOff.has(id)), ...[...prevOff].filter((id) => !offSet.has(id))]);
        const full = !cursor || (cursor !== 'b1' && !cursor.startsWith('b1:'));
        const beats = liveBeats(offSet).filter((b) => full || demoBeats().find((d) => d.id === b.id)!.customerIds.some((id) => flipped.has(id)));
        return { changes: beats.map((b) => ({ entity: 'beat', id: b.id, version: b.version, deleted: false, record: b })), nextCursor: next, hasMore: false, resetRequired: false };
      }
      if (dataset === 'plans') {
        // PHASE8 §3: my weekly + today's daily plan. The cursor names the day it was taken on: a new day sends the new
        // plans and tombstones for the ones no longer sent (yesterday's daily plan, last week's plan).
        // Plans I made on the phone (§11.9.1) come too; the cursor names their version, so a change is sent again.
        const weekGone = JSON.parse((await deps.kv.getItem(MOCK_WEEK_PLAN_GONE_KEY)) || 'null') as { status: string; reason: string | null } | null;
        const current = [...demoPlansNow().filter((p) => !(weekGone && p.kind === 'WEEK')), ...(await planning.ownPlans())];
        const next = `p1:${deps.today()}:${current.map((p) => (p.ownPlan ? `${p.id}@${p.version}` : p.id)).join(',')}`;
        if (cursor === next) return { changes: [], nextCursor: next, hasMore: false, resetRequired: false };
        const before = cursor?.startsWith('p1:') ? (cursor.split(':')[2]?.split(',').filter(Boolean) ?? []).map((x) => x.split('@')[0]!) : [];
        const ids = new Set(current.map((p) => p.id));
        const gone: PullChange[] = [];
        for (const id of before.filter((x) => !ids.has(x))) {
          const week = weekGone ? demoPlansNow().find((p) => p.id === id && p.kind === 'WEEK') : null;
          const cancellation = week ? { ...weekGone!, kind: week.kind, date: week.periodStart, weekPlanId: null } : await planning.cancellationOf(id, demoPlansNow());
          gone.push({ entity: 'plan', id, version: 0, deleted: true, ...(cancellation ? { cancellation } : {}) });
        }
        const changes: PullChange[] = [...gone, ...current.map((p) => ({ entity: 'plan', id: p.id, version: p.version, deleted: false, record: p as unknown as Record<string, unknown> }))];
        return { changes, nextCursor: next, hasMore: false, resetRequired: false };
      }
      if (dataset === 'terminology') {
        return cursor === 't1'
          ? { changes: [], nextCursor: 't1', hasMore: false, resetRequired: false }
          : { changes: demoTerminology.map((t) => ({ entity: 'term', id: t.key, version: 1, deleted: false, record: t })), nextCursor: 't1', hasMore: false, resetRequired: false };
      }
      const entity = dataset === 'customers' ? 'customer' : dataset === 'visits' ? 'visit' : 'attendance';
      // Mirrors visit-execution enrich (backend 9fc50cf, §11.10 H1): active participants on every visit; `role` OWNER
      // for the viewer's own, JOINT only when the viewer is an active joint participant, otherwise no role at all.
      const viewer = (await currentUser()).id;
      const visitView = (r: Record<string, unknown>, me: string) => {
        const { role: _old, ...rest } = r;
        void _old;
        const active = Array.isArray(r.participants) ? (r.participants as { userId?: unknown; role?: unknown; leftAt?: unknown }[]).filter((p) => !p.leftAt) : r.userId ? [{ userId: r.userId, name: null, role: 'PRIMARY' }] : [];
        const role = r.userId === me ? 'OWNER' : active.some((p) => p.userId === me && p.role === 'JOINT') ? 'JOINT' : null;
        // Backend 4fcf1a7 (§11.10.x): every visit carries its customer's name (null when the customer is gone).
        const cust = s.records.customer[String(r.customerId ?? '')];
        // Backend b089465: the name stays for a soft-deleted customer; null only when no customer row exists.
        const customerName = cust && typeof cust.name === 'string' ? cust.name : null;
        return { ...rest, customerName, participants: active, ...(role ? { role } : {}) };
      };
      const since = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
      if (cursor && !/^\d+$/.test(cursor)) return { changes: [], nextCursor: '0', hasMore: false, resetRequired: true };
      const rows = Object.values(s.records[entity]).filter((r) => r._seq > since).sort((a, b) => a._seq - b._seq);
      const page = rows.slice(0, 200);
      // §11.8.7: a customer that left the caller's scope since the cursor comes as a tombstone (no record); on a full
      // pull (no cursor) it is simply not sent.
      const gone = (r: Rec) => !!r._deleted || !!r._outOfScope;
      const changes: PullChange[] = page
        .filter((r) => since > 0 || !r._outOfScope)
        .map((r) => ({ entity, id: r.id, version: r.version, deleted: gone(r), record: gone(r) ? undefined : entity === 'visit' ? visitView(strip(r), viewer) : strip(r) }));
      const last = page.length ? page[page.length - 1]!._seq : since;
      return { changes, nextCursor: String(last), hasMore: rows.length > page.length, resetRequired: false };
    },
  };
}

/** §11.8.1 redacted duplicate candidate: nothing identifying, only what matched. */
function redactCandidate(c: DuplicateCandidate): Record<string, unknown> & { outOfScope: true } {
  return { id: null, name: null, code: null, distanceM: null, score: null, matchedOn: c.matchedOn, outOfScope: true };
}

/**
 * Customer push payload → stored fields, like the server (PHASE7 §11.5): `pinCode` is the field (`pincode` its alias,
 * both sent back), new contacts get an id.
 */
function customerWrite(p: Record<string, unknown>, operationId: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...p };
  if ('pinCode' in p || 'pincode' in p) {
    const pin = (p.pinCode ?? p.pincode ?? null) as string | null;
    out.pinCode = pin;
    out.pincode = pin;
  }
  if (Array.isArray(p.contacts)) {
    out.contacts = (p.contacts as Record<string, unknown>[]).map((c, i) => ({
      id: c.id ?? `ct-${operationId}-${i}`, name: c.name, designation: c.designation ?? null, phone: c.phone ?? null, email: c.email ?? null,
      isPrimary: c.isPrimary === true,
    }));
    const list = out.contacts as { isPrimary: boolean }[];
    if (list.length && !list.some((c) => c.isPrimary)) list[0]!.isPrimary = true;
  }
  return out;
}
