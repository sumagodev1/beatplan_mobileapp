import type { Bootstrap, Branding, DataScope, EffectivePolicy, HierarchyPosition, HierarchySummary, Labels, Navigation, ScopesByPermission } from './contracts';
import { AUTHZ_SEED } from './authzSeed.generated';
import { seedMobileNavigation } from '../navigationSeed';
import type { BootstrapCalendar, BootstrapOrgSettings } from '../calendar';
import type { MeEmployeeProfile } from '../employeeProfile';
import type { PlanItemOriginWire, PlanItemWire, WorkPlanDetailWire } from '../plans';

/**
 * Demo tenant data for the built-in mock server (EXPO_PUBLIC_API_MODE=mock).
 * This is SEED DATA, equivalent to what beatplan_back seeds — screens never hard-code these values.
 */
export const DEMO_ORG = 'DEMO';
export const DEMO_MOBILE = '9876543210';
export const DEMO_OTP = '123456';
export const DEMO_PASSWORD = 'Demo@1234';

/**
 * Role permission seeds — the backend system roles, generated from beatplan_back/docs/authz-seed.json (`systemRoles`,
 * PHASE4_CONTRACT §11). Field Employee = Mobile only (MOBILE keys only); Manager = Web + Mobile; Organization Admin =
 * calculated Web + Mobile (fix round 2) but without portal.mobile.access, so every /mobile/* route answers 403 FORBIDDEN
 * { permission } and the phone shows "mobile app not available" (review M5).
 */
const systemRolePermissions = (key: string): string[] => {
  const role = AUTHZ_SEED.systemRoles.find((r) => r.key === key);
  if (!role) throw new Error(`authz seed has no system role ${key}: run npm run gen:api`);
  return [...role.permissionKeys];
};
export const FIELD_EMPLOYEE_PERMISSIONS = systemRolePermissions('FIELD_EMPLOYEE');
/**
 * PHASE10 §11.2: the demo tenant grants its field role the Asset entity and standalone forms (an Org Admin choice in
 * the studio, like the backend asset-entity e2e) — the seeded system role itself has none.
 * §11.9.1: plan.own.create = the DEMO role SELF_PLANNER of the field user.
 */
export const DEMO_FIELD_GRANTS = ['entity.asset.view', 'entity.asset.create', 'entity.asset.update', 'form.submission.create', 'plan.own.create'] as const;
export const MANAGER_PERMISSIONS = systemRolePermissions('MANAGER');
export const ORG_ADMIN_PERMISSIONS = systemRolePermissions('ORG_ADMIN');

/** Seed users — same as the backend DEMO seed (prisma/seed-demo.ts: field, manager, admin; reporting field → manager → admin). */
export type DemoUser = {
  id: string; name: string; mobile: string; email: string | null; employeeCode: string;
  channels: ('WEB' | 'MOBILE')[]; roles: { key: string; name: string; dataScope: DataScope; scopeMaxDepth: number | null }[];
  permissions: string[]; dataScope: DataScope;
};
/**
 * Mock of the server's scopesByPermission (CR-006): every effective permission at the user's scope. The demo users hold
 * one role each, so per-permission scope = the role's scope (the server computes the real per-permission union).
 */
export function mockScopesByPermission(permissions: readonly string[], dataScope: DataScope, maxDepth: number | null = null): ScopesByPermission {
  return Object.fromEntries(permissions.map((k) => [k, { dataScope, maxDepth }]));
}

export const demoUsers: DemoUser[] = [
  { id: 'u-1', name: 'Rahul Patil', mobile: DEMO_MOBILE, email: null, employeeCode: 'EMP-0001', channels: ['MOBILE'], roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field Employee', dataScope: 'OWN', scopeMaxDepth: null }], permissions: [...FIELD_EMPLOYEE_PERMISSIONS, ...DEMO_FIELD_GRANTS], dataScope: 'OWN' },
  { id: 'u-2', name: 'Sneha Kulkarni', mobile: '9876543211', email: null, employeeCode: 'EMP-0001-M', channels: ['WEB', 'MOBILE'], roles: [{ key: 'MANAGER', name: 'Manager', dataScope: 'REPORTING_SUBTREE', scopeMaxDepth: null }], permissions: MANAGER_PERMISSIONS, dataScope: 'REPORTING_SUBTREE' },
  { id: 'u-3', name: 'Org Admin', mobile: '9876543212', email: 'admin@demo.local', employeeCode: 'EMP-0001-A', channels: ['WEB', 'MOBILE'], roles: [{ key: 'ORG_ADMIN', name: 'Organization Admin', dataScope: 'ORG', scopeMaxDepth: null }], permissions: ORG_ADMIN_PERMISSIONS, dataScope: 'ORG' },
];

/**
 * Navigation seed (PHASE4_CONTRACT §8, platform tables navigation_items / navigation_surfaces): MOBILE_TAB +
 * MOBILE_DRAWER, generated from the backend seed. The server filters by permission + enabled module before sending.
 */
export const demoNavigation: Navigation = seedMobileNavigation();

/** Effective policy seed (PHASE4_CONTRACT §6; section / field names as the web policy editor). */
export const demoEffectivePolicy: EffectivePolicy = {
  gps: { mode: 'CHECKIN_ONLY', workWindowOnly: true },
  // trackBreaks on in the demo so breaks can be tried (server default: off).
  attendance: { offlineAllowed: true, selfieRequired: false, geofenceRequired: false, trackBreaks: true },
  visit: { radiusM: 200, allowUnplanned: true, requireAttendance: true, minDurationMin: 2, shortDurationAction: 'FLAG', photoRequired: false, signatureRequired: false, evidenceMissingAction: 'BLOCK' },
  beat: { approvalRequired: true, allowAdhoc: true },
  device: { maxDevicesPerUser: 1, bindingRequired: true, biometricUnlock: true },
  customer: { onboardingNeedsVerification: true, fuzzyNameMatch: true, duplicateRadiusM: 200, duplicateNameThreshold: 0.8 },
  notification: { dailyDigestEmail: false },
  // PHASE8 §11.0 `planning` section (seed defaults of the user-level fields).
  planning: { maxVisitsPerDay: 20, allowDuplicateVisits: false, reapproveOnEdit: true, employeeCreatesWeeklyPlan: false, fieldCanProposeChanges: true },
};

/** Tenant policy seed (tenant data, not app logic). */
export const demoTenantPolicy = {
  loginMethods: ['OTP', 'PASSWORD'] as ('OTP' | 'PASSWORD')[],
  otpResendAfterSeconds: 30,
  otpExpiresInSeconds: 300,
  lockoutAttempts: 5,
  lockoutSeconds: 15 * 60,
  deviceMaxPerUser: 1,
  passwordPolicy: { minLength: 8, upper: true, lower: true, digit: true, special: false },
};

/** Tenant branding seed (PHASE3_CONTRACT §5). logoUrl null → the app shows its own brand mark. */
export const demoBranding: Branding = { primaryColor: '#0F5C57', secondaryColor: '#1FB59A', logoUrl: null, appName: null };
export const DEMO_COUNTRY = 'IN';
/**
 * Module keys the demo organization's plan enables. Phase 9: the backend GROWTH plan modules (Starter + GPS, targets,
 * tasks, expenses, approvals) so the field-execution plumbing (tracking consent, tasks / expenses / leave datasets) is
 * exercised in mock mode (DECISIONS 2026-12-21 "Mock demo org on the Growth modules").
 */
export const DEMO_MODULES = ['beat_planning', 'visits', 'attendance', 'customers', 'notifications', 'reports', 'gps_tracking', 'targets', 'tasks', 'expenses', 'approvals', 'dynamic_entities'] as const;

/**
 * Hierarchy seed (PHASE5_CONTRACT §7) — mirrors beatplan_back prisma/seed-hierarchy.ts (DEMO_TREES): reporting tree
 * Country → Zone → Region → Area → Team (field employee in Nashik Team 1, manager on Nashik Area, admin at the top) and
 * territory tree Country → State → City (manager on Maharashtra, field employee on Nashik City, admin not placed).
 * Level labels, node codes and node names are tenant data; ids are UUID-shaped like the server's.
 */
const LEVEL: Record<'country' | 'zone' | 'region' | 'area' | 'team' | 'state' | 'city', Labels> = {
  country: { en: 'Country', hi: 'देश', mr: 'देश' },
  zone: { en: 'Zone', hi: 'ज़ोन', mr: 'विभाग' },
  region: { en: 'Region', hi: 'मंडल', mr: 'प्रदेश' },
  area: { en: 'Area', hi: 'एरिया', mr: 'परिसर' },
  team: { en: 'Team', hi: 'टीम', mr: 'संघ' },
  state: { en: 'State', hi: 'राज्य', mr: 'राज्य' },
  city: { en: 'City', hi: 'शहर', mr: 'शहर' },
};
type DemoNode = { id: string; code: string; name: string; level: keyof typeof LEVEL };
/** Deterministic UUID-shaped demo node id (tree 1 = reporting, 2 = territory). */
const nodeId = (tree: 1 | 2, n: number) => `5e1d0000-0000-4000-8${tree}00-${String(n).padStart(12, '0')}`;
const reportingPath: DemoNode[] = [
  { id: nodeId(1, 1), code: 'IN', name: 'India', level: 'country' },
  { id: nodeId(1, 2), code: 'WZ', name: 'West Zone', level: 'zone' },
  { id: nodeId(1, 3), code: 'MH', name: 'Maharashtra', level: 'region' },
  { id: nodeId(1, 4), code: 'NSK-A', name: 'Nashik Area', level: 'area' },
  { id: nodeId(1, 5), code: 'NSK-T1', name: 'Nashik Team 1', level: 'team' },
];
const territoryPath: DemoNode[] = [
  { id: nodeId(2, 1), code: 'IN', name: 'India', level: 'country' },
  { id: nodeId(2, 2), code: 'MH', name: 'Maharashtra', level: 'state' },
  { id: nodeId(2, 3), code: 'NSK', name: 'Nashik City', level: 'city' },
];
/** Position at `path[depth]`; the breadcrumb runs from the top of the tree down to the node itself. */
function demoPosition(path: DemoNode[], depth: number): HierarchyPosition {
  const nodes = path.slice(0, depth + 1);
  const node = nodes[nodes.length - 1]!;
  return {
    nodeId: node.id,
    nodeName: node.name,
    nodeCode: node.code,
    levelLabel: LEVEL[node.level],
    breadcrumb: nodes.map((n) => ({ id: n.id, name: n.name, levelLabel: LEVEL[n.level] })),
  };
}
/** Demo user id → hierarchy summary (unknown user = not placed). */
export const demoHierarchy: Record<string, HierarchySummary> = {
  'u-1': { reporting: demoPosition(reportingPath, 4), territory: demoPosition(territoryPath, 2) },
  'u-2': { reporting: demoPosition(reportingPath, 3), territory: demoPosition(territoryPath, 1) },
  'u-3': { reporting: demoPosition(reportingPath, 0), territory: null },
};
export const demoHierarchyFor = (userId: string): HierarchySummary => demoHierarchy[userId] ?? { reporting: null, territory: null };

export const demoBootstrap: Bootstrap = {
  // 13.B7a-2: the current server takes client ids and the phone's consent moments (an older one sends none)
  capabilities: ['CLIENT_IDS', 'DEVICE_CONSENT_TIME', 'UNSENT_COUNTS', 'FOR_USER_ID'], // FOR_USER_ID: no real server has it yet (P11-C82)
  user: { id: 'u-1', name: 'Rahul Patil', mobile: DEMO_MOBILE, employeeCode: 'EMP-0001' },
  tenant: {
    id: 't-demo',
    name: 'Sumago Demo FMCG',
    code: DEMO_ORG,
    timezone: 'Asia/Kolkata',
    branding: demoBranding,
    configVersion: 1,
    subscriptionActive: true,
  },
  modules: [...DEMO_MODULES],
  permissions: [...FIELD_EMPLOYEE_PERMISSIONS, ...DEMO_FIELD_GRANTS],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 200 },
  channels: ['MOBILE'],
  dataScope: 'OWN',
  scopesByPermission: mockScopesByPermission([...FIELD_EMPLOYEE_PERMISSIONS, ...DEMO_FIELD_GRANTS], 'OWN'),
  roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field Employee' }],
  authzVersion: 1,
  policy: demoEffectivePolicy,
  mustAcceptLocationDisclosure: false,
  locationDisclosure: { currentVersion: AUTHZ_SEED.locationDisclosure.currentVersion },
  navigation: demoNavigation,
  // PHASE10 §11.2: published standalone forms (demo: mockEntities.ts MOCK_SURVEY_FORM).
  forms: [{ key: 'site_survey', version: 1, purpose: 'custom', updatedAt: '2026-12-01T00:00:00.000Z' }, { key: 'visit_order', version: 1, purpose: 'visit', updatedAt: '2026-12-01T00:00:00.000Z' }],
  hierarchy: { reporting: demoPosition(reportingPath, 4), territory: demoPosition(territoryPath, 2) },
  workflows: {
    visit: {
      // Seeded default visit workflow v2 (PHASE7 §11.7.4 — beatplan_back prisma/seed-catalogue.ts VISIT_WORKFLOW).
      states: [
        { code: 'PLANNED', category: 'OPEN', labels: { en: 'Planned', hi: 'नियोजित', mr: 'नियोजित' } },
        { code: 'UNPLANNED', category: 'OPEN', labels: { en: 'Unplanned', hi: 'अनियोजित', mr: 'अनियोजित' } },
        { code: 'RESCHEDULE_REQUESTED', category: 'OPEN', labels: { en: 'Reschedule requested', hi: 'पुनर्निर्धारण का अनुरोध', mr: 'वेळ बदलण्याची विनंती' } },
        { code: 'IN_PROGRESS', category: 'IN_PROGRESS', labels: { en: 'In progress', hi: 'जारी', mr: 'सुरू आहे' } },
        { code: 'COMPLETED', category: 'DONE', labels: { en: 'Completed', hi: 'पूर्ण', mr: 'पूर्ण' } },
        { code: 'MISSED', category: 'CANCELLED', labels: { en: 'Missed', hi: 'छूट गई', mr: 'चुकलेली' } },
        { code: 'CANCELLED', category: 'CANCELLED', labels: { en: 'Cancelled', hi: 'रद्द', mr: 'रद्द' } },
      ],
      transitions: [
        { from: 'PLANNED', to: 'IN_PROGRESS', action: 'check_in' },
        { from: 'UNPLANNED', to: 'IN_PROGRESS', action: 'check_in' },
        { from: 'RESCHEDULE_REQUESTED', to: 'IN_PROGRESS', action: 'check_in' },
        { from: 'IN_PROGRESS', to: 'COMPLETED', action: 'complete' },
        { from: 'PLANNED', to: 'MISSED', action: 'mark_missed' },
        {
          from: 'PLANNED', to: 'RESCHEDULE_REQUESTED', action: 'request_reschedule', reasonRequired: true,
          labels: { en: 'Request reschedule', hi: 'पुनर्निर्धारण का अनुरोध करें', mr: 'वेळ बदलण्याची विनंती करा' },
        },
        { from: 'PLANNED', to: 'CANCELLED', action: 'cancel', reasonRequired: true, labels: { en: 'Cancel', hi: 'रद्द करें', mr: 'रद्द करा' } },
        { from: 'RESCHEDULE_REQUESTED', to: 'CANCELLED', action: 'cancel', reasonRequired: true, labels: { en: 'Cancel', hi: 'रद्द करें', mr: 'रद्द करा' } },
      ],
    },
  },
  // backend 115cb33 BootstrapVisitRules (same values as policy visit.*; SURVEY needs a photo)
  visitRules: {
    minDurationMin: 2, shortDurationAction: 'FLAG', photoRequired: false, signatureRequired: false, evidenceMissingAction: 'BLOCK',
    purposes: [
      // P10-B1: the order form is offered (optional) on ORDER visits — the first demo visit
      { code: 'ORDER', photoMin: null, signatureRequired: null, formRequired: false, formKey: 'visit_order', outcomeRequired: false, minDurationMin: null },
      { code: 'COLLECTION', photoMin: null, signatureRequired: null, formRequired: false, formKey: null, outcomeRequired: false, minDurationMin: null },
      { code: 'SURVEY', photoMin: 1, signatureRequired: null, formRequired: false, formKey: null, outcomeRequired: false, minDurationMin: null },
    ],
  },
};

/** Master lists added by Phase 7 (PHASE7_CONTRACT §0, seed A2.1): seed data, never read by screens directly. */
const L = (en: string, hi: string, mr: string) => ({ en, hi, mr });
export const demoMasters: { listKey: string; code: string; sort: number; labels: Labels; metadata?: Record<string, unknown> }[] = [
  // Phase 9 / PHASE10 §1.2 lists (codes and metadata as prisma/seed-masters.ts)
  { listKey: 'task_category', code: 'COLLECTION_FOLLOW_UP', sort: 1, labels: L('Collection follow-up', 'वसूली फ़ॉलो-अप', 'वसुली पाठपुरावा'), metadata: { evidence: { photo: false, gps: true } } },
  { listKey: 'task_category', code: 'MERCHANDISING', sort: 3, labels: L('Merchandising', 'मर्चेंडाइज़िंग', 'मर्चेंडायझिंग'), metadata: { evidence: { photo: true, gps: true } } },
  { listKey: 'task_category', code: 'STOCK_CHECKING', sort: 6, labels: L('Stock checking', 'स्टॉक जाँच', 'साठा तपासणी'), metadata: { evidence: { photo: true, gps: true } } },
  { listKey: 'leave_type', code: 'CASUAL', sort: 1, labels: L('Casual', 'आकस्मिक', 'नैमित्तिक'), metadata: { halfDayAllowed: true, paid: true } },
  { listKey: 'leave_type', code: 'SICK', sort: 2, labels: L('Sick', 'बीमारी', 'आजारपण'), metadata: { halfDayAllowed: true, paid: true, documentAfterDays: 2 } },
  { listKey: 'expense_type', code: 'TA_DA', sort: 1, labels: L('TA / DA', 'टीए / डीए', 'टीए / डीए'), metadata: { distanceBased: true, receiptRequired: false } },
  { listKey: 'expense_type', code: 'CLIENT_MEALS', sort: 4, labels: L('Client meals', 'ग्राहक भोजन', 'ग्राहक भोजन'), metadata: { distanceBased: false, receiptRequired: true } },
  { listKey: 'expense_type', code: 'LODGING', sort: 3, labels: L('Lodging', 'ठहरना', 'निवास'), metadata: { distanceBased: false, receiptRequired: true } },
  { listKey: 'expense_type', code: 'MISC', sort: 5, labels: L('Miscellaneous', 'विविध', 'इतर'), metadata: { distanceBased: false, receiptRequired: false } },
  { listKey: 'work_type', code: 'FIELD', sort: 1, labels: L('Field work', 'फ़ील्ड कार्य', 'फील्ड काम') },
  { listKey: 'work_type', code: 'OFFICE', sort: 2, labels: L('Office', 'ऑफ़िस', 'ऑफिस') },
  { listKey: 'attendance_correction_reason', code: 'FORGOT_CHECK_IN', sort: 1, labels: L('Forgot to check in', 'चेक-इन करना भूल गए', 'चेक-इन करायला विसरलो') },
  { listKey: 'attendance_correction_reason', code: 'FORGOT_CHECK_OUT', sort: 2, labels: L('Forgot to check out', 'चेक-आउट करना भूल गए', 'चेक-आउट करायला विसरलो') },
  { listKey: 'attendance_correction_reason', code: 'NO_NETWORK', sort: 4, labels: L('No network', 'नेटवर्क नहीं', 'नेटवर्क नाही') },
  { listKey: 'attendance_correction_reason', code: 'OTHER', sort: 7, labels: L('Other', 'अन्य', 'इतर'), metadata: { remarkRequired: true } },
  { listKey: 'customer_type', code: 'RETAILER', sort: 1, labels: L('Retailer', 'खुदरा विक्रेता', 'किरकोळ विक्रेता') },
  { listKey: 'customer_type', code: 'WHOLESALER', sort: 2, labels: L('Wholesaler', 'थोक विक्रेता', 'घाऊक विक्रेता') },
  { listKey: 'customer_type', code: 'DISTRIBUTOR', sort: 3, labels: L('Distributor', 'वितरक', 'वितरक') },
  { listKey: 'customer_class', code: 'A', sort: 1, labels: L('Class A', 'श्रेणी A', 'वर्ग A'), metadata: { visitFrequency: 'WEEKLY' } },
  { listKey: 'customer_class', code: 'B', sort: 2, labels: L('Class B', 'श्रेणी B', 'वर्ग B'), metadata: { visitFrequency: 'FORTNIGHTLY' } },
  { listKey: 'customer_class', code: 'C', sort: 3, labels: L('Class C', 'श्रेणी C', 'वर्ग C'), metadata: { visitFrequency: 'MONTHLY' } },
  { listKey: 'priority', code: 'HIGH', sort: 1, labels: L('High', 'उच्च', 'उच्च') },
  { listKey: 'priority', code: 'MEDIUM', sort: 2, labels: L('Medium', 'मध्यम', 'मध्यम') },
  { listKey: 'priority', code: 'LOW', sort: 3, labels: L('Low', 'निम्न', 'कमी') },
  // metadata.active: counts as an active customer (PHASE7 §11.5; seed prisma/seed-masters.ts).
  { listKey: 'customer_status', code: 'ACTIVE', sort: 1, labels: L('Active', 'सक्रिय', 'सक्रिय'), metadata: { active: true } },
  { listKey: 'customer_status', code: 'INACTIVE', sort: 2, labels: L('Inactive', 'निष्क्रिय', 'निष्क्रिय'), metadata: { active: false } },
  { listKey: 'customer_status', code: 'CLOSED', sort: 3, labels: L('Closed / shut down', 'बंद', 'बंद'), metadata: { active: false } },
  { listKey: 'visit_frequency', code: 'WEEKLY', sort: 1, labels: L('Weekly', 'साप्ताहिक', 'साप्ताहिक') },
  { listKey: 'visit_frequency', code: 'FORTNIGHTLY', sort: 2, labels: L('Fortnightly', 'पाक्षिक', 'पाक्षिक') },
  { listKey: 'visit_frequency', code: 'MONTHLY', sort: 3, labels: L('Monthly', 'मासिक', 'मासिक') },
  { listKey: 'visit_frequency', code: 'CUSTOM', sort: 9, labels: L('Every few days', 'हर कुछ दिनों में', 'दर काही दिवसांनी'), metadata: { custom: true } },
  { listKey: 'duplicate_override_reason', code: 'DIFFERENT_BRANCH', sort: 1, labels: L('Different branch of the same business', 'उसी व्यवसाय की दूसरी शाखा', 'त्याच व्यवसायाची दुसरी शाखा') },
  { listKey: 'duplicate_override_reason', code: 'SHARED_PHONE', sort: 2, labels: L('Phone number is shared', 'फ़ोन नंबर साझा है', 'फोन नंबर सामायिक आहे') },
  { listKey: 'duplicate_override_reason', code: 'NEW_OWNER', sort: 3, labels: L('New owner at the same place', 'उसी जगह नया मालिक', 'त्याच ठिकाणी नवीन मालक') },
  { listKey: 'duplicate_override_reason', code: 'OTHER', sort: 9, labels: L('Other', 'अन्य', 'इतर') },
  { listKey: 'department', code: 'SALES', sort: 1, labels: L('Sales', 'बिक्री', 'विक्री') },
  { listKey: 'designation', code: 'SO', sort: 1, labels: L('Sales Officer', 'सेल्स ऑफ़िसर', 'सेल्स ऑफिसर') },
  { listKey: 'designation', code: 'ASM', sort: 2, labels: L('Area Sales Manager', 'एरिया सेल्स मैनेजर', 'एरिया सेल्स मॅनेजर') },
  { listKey: 'grade', code: 'G3', sort: 3, labels: L('Grade 3', 'ग्रेड 3', 'ग्रेड 3') },
  { listKey: 'employment_type', code: 'PERMANENT', sort: 1, labels: L('Permanent', 'स्थायी', 'कायम') },

  { listKey: 'customer_category', code: 'A', sort: 1, labels: { en: 'Category A (key)', hi: 'श्रेणी A (मुख्य)', mr: 'श्रेणी A (मुख्य)' } },
  { listKey: 'customer_category', code: 'B', sort: 2, labels: { en: 'Category B', hi: 'श्रेणी B', mr: 'श्रेणी B' } },
  { listKey: 'customer_category', code: 'C', sort: 3, labels: { en: 'Category C', hi: 'श्रेणी C', mr: 'श्रेणी C' } },
  { listKey: 'visit_outcome', code: 'ORDER', sort: 1, labels: { en: 'Order taken', hi: 'ऑर्डर मिला', mr: 'ऑर्डर मिळाली' } },
  { listKey: 'visit_outcome', code: 'COLLECTION', sort: 2, labels: { en: 'Payment collected', hi: 'भुगतान प्राप्त', mr: 'पेमेंट मिळाले' } },
  { listKey: 'visit_outcome', code: 'NO_ORDER', sort: 3, labels: { en: 'No order', hi: 'कोई ऑर्डर नहीं', mr: 'ऑर्डर नाही' } },
  { listKey: 'visit_outcome', code: 'OTHER', sort: 9, labels: { en: 'Other', hi: 'अन्य', mr: 'इतर' } },
  // Mirrors prisma/seed-masters.ts (PHASE8 §11.0: the remark rule is metadata `remarkRequired`, seed OTHER).
  { listKey: 'missed_reason', code: 'SHOP_CLOSED', sort: 1, labels: L('Shop closed', 'दुकान बंद', 'दुकान बंद') },
  { listKey: 'missed_reason', code: 'OWNER_ABSENT', sort: 2, labels: L('Customer unavailable', 'ग्राहक उपलब्ध नहीं', 'ग्राहक उपलब्ध नाही') },
  { listKey: 'missed_reason', code: 'CUSTOMER_REFUSED', sort: 3, labels: L('Customer refused', 'ग्राहक ने मना किया', 'ग्राहकाने नकार दिला') },
  { listKey: 'missed_reason', code: 'EMPLOYEE_ISSUE', sort: 4, labels: L('Employee issue', 'कर्मचारी की समस्या', 'कर्मचाऱ्याची अडचण') },
  { listKey: 'missed_reason', code: 'VEHICLE_ISSUE', sort: 5, labels: L('Vehicle issue', 'वाहन की समस्या', 'वाहनाची अडचण') },
  { listKey: 'missed_reason', code: 'ROUTE_ISSUE', sort: 6, labels: L('Route issue', 'रास्ते की समस्या', 'मार्गाची अडचण') },
  { listKey: 'missed_reason', code: 'MANAGER_INSTRUCTION', sort: 7, labels: L('Manager instruction', 'मैनेजर का निर्देश', 'व्यवस्थापकाची सूचना') },
  { listKey: 'missed_reason', code: 'EMERGENCY', sort: 8, labels: L('Emergency', 'आपातकाल', 'आणीबाणी') },
  { listKey: 'missed_reason', code: 'TIME_SHORTAGE', sort: 10, labels: L('Not enough time', 'समय कम', 'वेळ अपुरी') },
  { listKey: 'missed_reason', code: 'OTHER', sort: 99, labels: L('Other', 'अन्य', 'इतर'), metadata: { remarkRequired: true } },
  { listKey: 'visit_purpose', code: 'ORDER', sort: 1, labels: L('Order', 'ऑर्डर', 'ऑर्डर') },
  { listKey: 'visit_purpose', code: 'COLLECTION', sort: 2, labels: L('Collection', 'वसूली', 'वसुली') },
  { listKey: 'visit_purpose', code: 'SURVEY', sort: 3, labels: L('Survey', 'सर्वेक्षण', 'सर्वेक्षण') },
  { listKey: 'visit_purpose', code: 'SERVICE', sort: 4, labels: L('Service', 'सेवा', 'सेवा') },
  { listKey: 'visit_purpose', code: 'MERCHANDISING', sort: 5, labels: L('Merchandising', 'मर्चेंडाइज़िंग', 'मर्चेंडायझिंग') },
  { listKey: 'visit_purpose', code: 'COMPLAINT', sort: 6, labels: L('Complaint', 'शिकायत', 'तक्रार') },
  { listKey: 'visit_purpose', code: 'RELATIONSHIP', sort: 7, labels: L('Relationship / discussion', 'संबंध / चर्चा', 'संबंध / चर्चा') },
  { listKey: 'visit_purpose', code: 'NEW_CUSTOMER', sort: 8, labels: L('New customer onboarding', 'नया ग्राहक जोड़ना', 'नवीन ग्राहक जोडणे') },
  // PHASE8 §11.3 target types (seed `target_type`; metadata unit / aggregation / kpiKey).
  { listKey: 'target_type', code: 'SALES', sort: 1, labels: L('Sales', 'बिक्री', 'विक्री'), metadata: { unit: 'CURRENCY', aggregation: 'SUM', kpiKey: 'sales_value' } },
  { listKey: 'target_type', code: 'VISIT', sort: 2, labels: L('Visit', 'विज़िट', 'भेट'), metadata: { unit: 'COUNT', aggregation: 'SUM', kpiKey: 'completed_visits' } },
  { listKey: 'target_type', code: 'COLLECTION', sort: 3, labels: L('Collection', 'वसूली', 'वसुली'), metadata: { unit: 'CURRENCY', aggregation: 'SUM', kpiKey: 'collection_value' } },
  { listKey: 'target_type', code: 'NEW_CUSTOMER', sort: 4, labels: L('New customer', 'नया ग्राहक', 'नवीन ग्राहक'), metadata: { unit: 'COUNT', aggregation: 'SUM', kpiKey: 'new_customers' } },
  { listKey: 'target_type', code: 'COVERAGE', sort: 5, labels: L('Coverage', 'कवरेज', 'व्याप्ती'), metadata: { unit: 'PERCENT', aggregation: 'AVG', kpiKey: 'coverage_pct' } },
  { listKey: 'target_type', code: 'ACTIVITY', sort: 6, labels: L('Activity', 'गतिविधि', 'उपक्रम'), metadata: { unit: 'COUNT', aggregation: 'SUM', kpiKey: 'activities_done' } },
  // PHASE8 §11.5 issue types (seed `issue_type`).
  { listKey: 'issue_type', code: 'VISIT_PROBLEM', sort: 1, labels: L('Visit problem', 'विज़िट समस्या', 'भेटीतील अडचण') },
  { listKey: 'issue_type', code: 'CUSTOMER_ISSUE', sort: 2, labels: L('Customer issue', 'ग्राहक समस्या', 'ग्राहक अडचण') },
  { listKey: 'issue_type', code: 'ROUTE_ISSUE', sort: 3, labels: L('Route issue', 'रास्ते की समस्या', 'मार्गाची अडचण') },
  { listKey: 'issue_type', code: 'STOCK_ISSUE', sort: 4, labels: L('Stock issue', 'स्टॉक समस्या', 'साठ्याची अडचण') },
  { listKey: 'issue_type', code: 'INSTRUCTION', sort: 5, labels: L('Instruction', 'निर्देश', 'सूचना') },
  { listKey: 'issue_type', code: 'ESCALATION', sort: 6, labels: L('Escalation', 'आगे भेजना', 'वरिष्ठांकडे पाठवणे') },
];

/** Tenant terminology overrides (FMCG says "Outlet" instead of "Customer"). */
export const demoTerminology = [
  { key: 'customer', labels: { en: 'Outlet', hi: 'आउटलेट', mr: 'आउटलेट' } },
  { key: 'customers', labels: { en: 'Outlets', hi: 'आउटलेट', mr: 'आउटलेट' } },
  { key: 'beat', labels: { en: 'Route plan', hi: 'रूट प्लान', mr: 'रूट प्लॅन' } },
];

const names = [
  ['Shree Ganesh Kirana', 'Nashik Road'],
  ['Om Sai General Stores', 'College Road'],
  ['Patil Provision', 'Gangapur Road'],
  ['Laxmi Traders', 'Panchavati'],
  ['Mahalaxmi Super Mart', 'Indira Nagar'],
  ['Annapurna Stores', 'Satpur'],
];

const TYPES = ['RETAILER', 'RETAILER', 'WHOLESALER'] as const;
/** Demo customers (PHASE7 §4 fields included). Two are still waiting for verification. */
export function demoCustomers() {
  return names.map(([name, area], i) => ({
    id: `c-${i + 1}`,
    code: `OUT-${String(i + 1).padStart(4, '0')}`,
    name: name!,
    phone: `98220${String(10000 + i * 137).slice(0, 5)}`,
    category: ['A', 'B', 'C'][i % 3]!,
    address: `${area}, Nashik`,
    lat: 19.9975 + i * 0.004,
    lng: 73.7898 + i * 0.003,
    version: 1,
    type: TYPES[i % 3]!,
    customerClass: ['A', 'B', 'C'][i % 3]!,
    priority: ['HIGH', 'MEDIUM', 'LOW'][i % 3]!,
    visitFrequency: i % 2 ? 'FORTNIGHTLY' : 'WEEKLY',
    visitEveryDays: null,
    taxId: i === 0 ? '27AABCS1234F1Z5' : null,
    email: null,
    addressLine2: null,
    city: 'Nashik',
    district: 'Nashik',
    state: 'Maharashtra',
    pinCode: '42200' + (i % 9),
    pincode: '42200' + (i % 9),
    territoryNodeId: territoryPath[2]!.id,
    territoryName: territoryPath[2]!.name,
    assignedUserId: 'u-1',
    status: 'ACTIVE',
    verificationStatus: i >= 4 ? 'PENDING_VERIFICATION' : 'VERIFIED',
    verificationLabels: i >= 4 ? L('Pending verification', 'सत्यापन बाकी', 'पडताळणी बाकी') : L('Verified', 'सत्यापित', 'पडताळलेले'),
    verificationCategory: i >= 4 ? 'OPEN' : 'DONE',
    locationAccuracyM: 12 + i,
    locationCapturedAt: '2026-11-02T10:15:00.000Z',
    parentCustomerId: null,
    contacts: [{ id: `cc-${i + 1}`, name: ['Ganesh Shinde', 'Sai Jadhav', 'Vikas Patil', 'Laxman More', 'Mahesh Pawar', 'Anil Deshmukh'][i]!, phone: `98500${String(20000 + i * 211).slice(0, 5)}`, email: null, designation: 'Owner', isPrimary: true }],
    customData: i === 0 ? { shopSize: 'LARGE', monthlyPotential: 45000 } : {},
  }));
}

/**
 * Assigned beats of the demo field employee: pull dataset `beats` records (PHASE7 §11.6 BeatRecord, every field).
 * One beat has no preferred day, so "today" always shows one.
 */
export function demoBeats() {
  const t = territoryPath[2]!;
  const beat = (id: string, code: string, name: string, preferredDays: string[], frequency: string, priority: string, customerIds: string[], via: 'EMPLOYEE' | 'TEAM') => ({
    id, code, name, labels: { en: name }, territoryNodeId: t.id, territoryName: t.name, preferredDays,
    frequency, frequencyCode: frequency, priority, priorityCode: priority, active: true,
    customers: customerIds.map((customerId, i) => ({ customerId, sequence: i + 1 })), customerIds,
    assignment: { effectiveFrom: '2026-01-01', effectiveTo: null, via }, effectiveFrom: '2026-01-01', effectiveTo: null,
    // PHASE7 §11.8.6: every window (merged, team periods clipped to membership) the caller covers the beat in.
    assignments: [{ effectiveFrom: '2026-01-01', effectiveTo: null, via }], version: 1,
  });
  return [
    beat('b-1', 'BT-NSK-01', 'Nashik Road – College Road', ['MON', 'THU'], 'WEEKLY', 'HIGH', ['c-1', 'c-2', 'c-3'], 'EMPLOYEE'),
    beat('b-2', 'BT-NSK-02', 'Panchavati – Satpur', ['TUE', 'FRI'], 'WEEKLY', 'MEDIUM', ['c-4', 'c-6', 'c-5'], 'TEAM'),
    beat('b-3', 'BT-NSK-03', 'Key outlets round', [], 'FORTNIGHTLY', 'HIGH', ['c-1', 'c-4'], 'EMPLOYEE'),
  ];
}

/**
 * Org settings + the employee's calendar for the bootstrap (PHASE7 §11.1 wire shapes: ISO weekdays 1–7, shifts with
 * startTime / endTime, weekly offs { weekday, weeks, halfDay }, holidays with typeCode). Holidays: today ± 1 year.
 */
export const demoOrgSettings: BootstrapOrgSettings = {
  timezone: 'Asia/Kolkata', languages: ['en', 'hi', 'mr'], defaultLanguage: 'en', currency: 'INR', dateFormat: 'DD/MM/YYYY',
  timeFormat: 'hh:mm A', distanceUnit: 'KM', weekStart: 1, workingDays: [1, 2, 3, 4, 5, 6], privacyText: {},
};
export function demoCalendar(today: string): BootstrapCalendar {
  const y = Number(today.slice(0, 4));
  const fixed: [string, string, ReturnType<typeof L>, boolean][] = [
    ['01-26', 'Republic Day', L('Republic Day', 'गणतंत्र दिवस', 'प्रजासत्ताक दिन'), false],
    ['05-01', 'Maharashtra Day', L('Maharashtra Day', 'महाराष्ट्र दिवस', 'महाराष्ट्र दिन'), false],
    ['08-15', 'Independence Day', L('Independence Day', 'स्वतंत्रता दिवस', 'स्वातंत्र्य दिन'), false],
    ['10-02', 'Gandhi Jayanti', L('Gandhi Jayanti', 'गांधी जयंती', 'गांधी जयंती'), false],
    ['12-25', 'Christmas', L('Christmas', 'क्रिसमस', 'नाताळ'), true],
  ];
  return {
    id: 'cal-1',
    code: 'MH-FIELD',
    name: 'Maharashtra field calendar',
    labels: L('Maharashtra field calendar', 'महाराष्ट्र फील्ड कैलेंडर', 'महाराष्ट्र फील्ड दिनदर्शिका'),
    shifts: [{ id: 'shift-1', calendarId: 'cal-1', code: 'GEN', name: 'General', labels: L('General', 'सामान्य', 'सामान्य'), startTime: '09:30', endTime: '18:30',
      graceMinutes: 15, breakMinutes: 60, isDefault: true, active: true, version: 1 }],
    weeklyOffs: [{ weekday: 7, weeks: [], halfDay: false }, { weekday: 6, weeks: [2, 4], halfDay: false }],
    holidays: [y - 1, y, y + 1]
      .flatMap((yy) => fixed.map(([md, name, labels, optional]) => ({ id: `hol-${yy}-${md}`, date: `${yy}-${md}`, name, labels, typeCode: optional ? 'OPTIONAL' : 'NATIONAL', optional })))
      .filter((h) => h.date >= `${y - 1}${today.slice(4)}` && h.date <= `${y + 1}${today.slice(4)}`),
  };
}

/** Employee profile per demo user (PHASE7 §11.2 MeEmployeeProfile) for the first-login confirmation. */
export function demoEmployeeProfileFor(userId: string): MeEmployeeProfile | null {
  const t = territoryPath;
  if (userId === 'u-1') {
    return { departmentCode: 'SALES', designationCode: 'SO', gradeCode: 'G3', employmentTypeCode: 'PERMANENT', joiningDate: '2024-06-03',
      team: { id: 'team-1', name: 'Nashik Team 1' }, territory: { nodeId: t[2]!.id, code: t[2]!.code, name: t[2]!.name },
      manager: { id: 'u-2', name: 'Sneha Kulkarni' }, correctionRequest: null };
  }
  if (userId === 'u-2') {
    return { departmentCode: 'SALES', designationCode: 'ASM', gradeCode: null, employmentTypeCode: 'PERMANENT', joiningDate: '2021-04-01',
      team: null, territory: { nodeId: t[1]!.id, code: t[1]!.code, name: t[1]!.name }, manager: { id: 'u-3', name: 'Org Admin' }, correctionRequest: null };
  }
  return null;
}

/** Published custom fields of customers (PHASE6 §11.3 shape; GET /custom-fields/customer). */
/** P10 §3.3 demo claim custom fields (custom_field_schemas target `claim`): optional, so the demo flows still submit. */
export const demoClaimCustomFields = {
  target: 'claim',
  version: 1,
  publishedAt: '2026-12-01T00:00:00.000Z',
  wired: true,
  schema: {
    schemaVersion: 1,
    fields: [
      { key: 'tripPurpose', type: 'text', labels: L('Trip purpose', 'यात्रा का उद्देश्य', 'प्रवासाचा उद्देश'), maxLength: 200 },
      { key: 'costCentre', type: 'dropdown', labels: L('Cost centre', 'लागत केंद्र', 'खर्च केंद्र'), options: [
        { value: 'SALES', labels: L('Sales', 'बिक्री', 'विक्री') },
        { value: 'SERVICE', labels: L('Service', 'सेवा', 'सेवा') },
      ] },
    ],
  },
};

export const demoCustomerCustomFields = {
  target: 'customer',
  version: 1,
  publishedAt: '2026-12-01T00:00:00.000Z',
  wired: true,
  schema: {
    schemaVersion: 1,
    fields: [
      { key: 'shopSize', type: 'dropdown', labels: L('Shop size', 'दुकान का आकार', 'दुकानाचा आकार'), options: [
        { value: 'SMALL', labels: L('Small', 'छोटा', 'लहान') },
        { value: 'MEDIUM', labels: L('Medium', 'मध्यम', 'मध्यम') },
        { value: 'LARGE', labels: L('Large', 'बड़ा', 'मोठा') },
      ] },
      { key: 'monthlyPotential', type: 'currency', labels: L('Monthly potential', 'मासिक संभावना', 'मासिक क्षमता'), min: 0, ui: { currency: 'INR' } },
      { key: 'coldStorage', type: 'checkbox', labels: L('Has cold storage', 'कोल्ड स्टोरेज है', 'कोल्ड स्टोरेज आहे') },
    ],
  },
};

export function demoVisits(today: string) {
  return names.slice(0, 5).map((_, i) => ({
    id: `v-${today}-${i + 1}`,
    customerId: `c-${i + 1}`,
    plannedDate: today,
    purposeCode: i === 0 ? 'ORDER' : null,
    sequence: i + 1,
    status: 'PLANNED',
    outcome: null,
    notes: null,
    missedReason: null,
    checkInAt: null,
    checkInLat: null,
    checkInLng: null,
    completedAt: null,
    checkOutAt: null,
    checkOutLat: null,
    checkOutLng: null,
    version: 1,
  }));
}

/**
 * Demo plans of the field employee (pull dataset `plans`, PHASE8 §11.7) as the server's `WorkPlanDetail` records:
 * this week's APPROVED weekly plan (items on each day) and today's PUBLISHED daily plan whose items created today's demo
 * visits (`sourceItemId` = the weekly item). Items 2–4 have an earlier life (carried forward after "Shop closed", pending
 * from yesterday, reassigned from a teammate) with their `origin` chain, like the backend DEMO planning seed. Seed data
 * — screens never read it directly.
 */
export function demoPlans(today: string, week: readonly string[]): WorkPlanDetailWire[] {
  const addDays = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const dayId = `pl-day-${today}`;
  const weekId = `pl-week-${week[0]}`;
  const prevWeekId = `pl-week-${addDays(week[0]!, -7)}`;
  const move = (action: string, fromDate: string, toDate: string, reasonCode: string | null, remark: string | null, fromUserId = 'u-1', toUserId = 'u-1') =>
    ({ action, fromDate, toDate, fromUserId, toUserId, reasonCode, remark, at: `${toDate}T00:00:00.000Z` });
  const origin = (n: number, date: string, reasonCode: string | null, carryForwardCount: number, moves: PlanItemOriginWire['moves'], userId = 'u-1', userName = 'Rahul Patil'): PlanItemOriginWire =>
    ({ itemId: `pi-orig-${n}`, date, userId, userName, planId: prevWeekId, reasonCode, carryForwardCount, moves });
  const lives: Record<number, { source: PlanItemWire['source']; origin: PlanItemOriginWire | null }> = {
    1: { source: 'GENERATED', origin: null },
    2: { source: 'CARRY_FORWARD', origin: origin(2, addDays(today, -5), 'SHOP_CLOSED', 1, [move('CARRY_FORWARD', addDays(today, -5), today, 'SHOP_CLOSED', null)]) },
    3: { source: 'PENDING', origin: origin(3, addDays(today, -1), null, 0, [move('CARRY_FORWARD', addDays(today, -1), today, null, 'Week closure')]) },
    4: { source: 'REASSIGNED', origin: origin(4, today, null, 0, [move('REASSIGN', today, today, null, 'Absent today', 'u-4', 'u-1')], 'u-4', 'Amit Deshmukh') },
    5: { source: 'MANUAL', origin: null },
  };
  const item = (p: Partial<PlanItemWire> & Pick<PlanItemWire, 'id' | 'planId' | 'date' | 'customerId'>): PlanItemWire => {
    const c = Number(p.customerId!.slice(2));
    return {
      itemType: 'VISIT', userId: 'u-1', userName: 'Rahul Patil', customerCode: `CUST-${String(c).padStart(4, '0')}`, customerName: names[c - 1]![0] ?? null,
      customerLat: null, customerLng: null, beatId: null, beatCode: null, endDate: null, sequence: null, timeFrom: null, timeTo: null, purposeCode: null,
      priorityCode: null, expectedOutcome: null, taskRef: null, targetRef: null, metricCode: null, value: null, title: null, source: 'GENERATED',
      originItemId: null, originIssueId: null, sourceItemId: null, state: 'PLANNED', visitId: null, visitStatus: null, origin: null, version: 1, ...p,
    };
  };
  const weekDayItems = [1, 2, 3, 4, 5].map((n) => item({
    id: `pi-${today}-${n}-w`, planId: weekId, customerId: `c-${n}`, beatId: 'b-3', beatCode: 'NSK-B3', date: today, sequence: n,
    purposeCode: n === 1 ? 'ORDER' : n === 4 ? 'COLLECTION' : null, priorityCode: n <= 2 ? 'HIGH' : null,
    source: lives[n]!.source, originItemId: lives[n]!.origin?.itemId ?? null, origin: lives[n]!.origin,
  }));
  const dayItems = weekDayItems.map((w, k) => ({ ...w, id: `pi-${today}-${k + 1}`, planId: dayId, sourceItemId: w.id, visitId: `v-${today}-${k + 1}`, visitStatus: 'PLANNED' }));
  const otherDays = week
    .filter((d) => d !== today)
    .flatMap((d, k) => [0, 1, 2].map((j) => {
      const c = ((k + j) % 6) + 1;
      const carried = j === 2 && d > today;
      return item({
        id: `pi-${d}-${j + 1}`, planId: weekId, customerId: `c-${c}`, date: d, sequence: j + 1,
        source: carried ? 'CARRY_FORWARD' : 'GENERATED', originItemId: carried ? `pi-orig-cf-${d}` : null,
        origin: carried
          ? { itemId: `pi-orig-cf-${d}`, date: addDays(today, -7), userId: 'u-1', userName: 'Rahul Patil', planId: prevWeekId, reasonCode: 'TIME_SHORTAGE', carryForwardCount: 2,
              moves: [move('CARRY_FORWARD', addDays(today, -7), addDays(today, -1), 'TIME_SHORTAGE', null), move('CARRY_FORWARD', addDays(today, -1), d, 'TIME_SHORTAGE', null)] }
          : null,
      });
    }));
  const base = (p: Pick<WorkPlanDetailWire, 'id' | 'kind' | 'periodId' | 'periodStart' | 'periodEnd' | 'items'> & Partial<WorkPlanDetailWire>): WorkPlanDetailWire => ({
    nodeId: null, nodeName: null, ownerUserId: 'u-1', ownerName: 'Rahul Patil', parentPlanId: null, title: '', status: 'APPROVED',
    statusLabels: { en: 'Approved', hi: 'स्वीकृत', mr: 'मंजूर' }, statusCategory: 'IN_PROGRESS', workflowVersion: 1, locked: true, lockedReason: 'APPROVED',
    itemCount: p.items.length, visitCount: p.items.filter((i) => i.visitId).length, submittedAt: `${week[0]}T03:00:00.000Z`, approvedAt: `${week[0]}T03:30:00.000Z`,
    publishedAt: null, approvalRequestId: null, pendingApproval: false, ownPlan: false, origin: null, canDecide: false, version: 1, createdAt: `${week[0]}T03:00:00.000Z`, updatedAt: `${week[0]}T03:30:00.000Z`,
    notes: null, customData: {}, actions: [], editable: false, changeRequests: [], versions: [],
    // §11.9: the owner's effective planning policy (seed defaults).
    policy: { maxVisitsPerDay: 12, allowDuplicateVisits: false, carryForwardEscalateAfter: 3, reapproveOnEdit: true }, ...p,
  });
  return [
    base({ id: weekId, kind: 'WEEK', periodId: `per-week-${week[0]}`, periodStart: week[0]!, periodEnd: week[week.length - 1]!, version: 3, items: [...otherDays, ...weekDayItems] }),
    base({
      id: dayId, kind: 'DAY', periodId: `per-day-${today}`, periodStart: today, periodEnd: today, parentPlanId: weekId, status: 'IN_PROGRESS',
      statusLabels: { en: 'In progress', hi: 'जारी', mr: 'सुरू आहे' }, submittedAt: null, approvedAt: null, publishedAt: `${today}T03:30:00.000Z`, version: 2, items: dayItems,
    }),
  ];
}
