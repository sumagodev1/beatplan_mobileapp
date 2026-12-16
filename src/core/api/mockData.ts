import type { Bootstrap, Branding, DataScope, EffectivePolicy, HierarchyPosition, HierarchySummary, Labels, Navigation, ScopesByPermission } from './contracts';
import { AUTHZ_SEED } from './authzSeed.generated';
import { seedMobileNavigation } from '../navigationSeed';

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
  { id: 'u-1', name: 'Rahul Patil', mobile: DEMO_MOBILE, email: null, employeeCode: 'EMP-0001', channels: ['MOBILE'], roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field Employee', dataScope: 'OWN', scopeMaxDepth: null }], permissions: FIELD_EMPLOYEE_PERMISSIONS, dataScope: 'OWN' },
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
  attendance: { offlineAllowed: true, selfieRequired: false, geofenceRequired: false },
  visit: { radiusM: 200, allowUnplanned: true },
  beat: { approvalRequired: true, allowAdhoc: true },
  device: { maxDevicesPerUser: 1, bindingRequired: true, biometricUnlock: true },
  customer: { onboardingNeedsVerification: true, fuzzyNameMatch: true },
  notification: { dailyDigestEmail: false },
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
/** Module keys the demo organization's plan enables (backend STARTER plan modules). */
export const DEMO_MODULES = ['beat_planning', 'visits', 'attendance', 'customers', 'notifications', 'reports', 'approvals'] as const;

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
  permissions: [...FIELD_EMPLOYEE_PERMISSIONS],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 200 },
  channels: ['MOBILE'],
  dataScope: 'OWN',
  scopesByPermission: mockScopesByPermission(FIELD_EMPLOYEE_PERMISSIONS, 'OWN'),
  roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field Employee' }],
  authzVersion: 1,
  policy: demoEffectivePolicy,
  mustAcceptLocationDisclosure: false,
  locationDisclosure: { currentVersion: AUTHZ_SEED.locationDisclosure.currentVersion },
  navigation: demoNavigation,
  hierarchy: { reporting: demoPosition(reportingPath, 4), territory: demoPosition(territoryPath, 2) },
  workflows: {
    visit: {
      states: [
        { code: 'PLANNED', category: 'OPEN', labels: { en: 'Planned', hi: 'नियोजित', mr: 'नियोजित' } },
        { code: 'IN_PROGRESS', category: 'IN_PROGRESS', labels: { en: 'In progress', hi: 'जारी', mr: 'सुरू आहे' } },
        { code: 'COMPLETED', category: 'DONE', labels: { en: 'Completed', hi: 'पूर्ण', mr: 'पूर्ण' } },
        { code: 'MISSED', category: 'CANCELLED', labels: { en: 'Missed', hi: 'छूट गई', mr: 'चुकलेली' } },
      ],
      transitions: [
        { from: 'PLANNED', to: 'IN_PROGRESS', action: 'check_in' },
        { from: 'IN_PROGRESS', to: 'COMPLETED', action: 'complete' },
        { from: 'PLANNED', to: 'MISSED', action: 'mark_missed' },
      ],
    },
  },
};

export const demoMasters = [
  { listKey: 'customer_category', code: 'A', sort: 1, labels: { en: 'Category A (key)', hi: 'श्रेणी A (मुख्य)', mr: 'श्रेणी A (मुख्य)' } },
  { listKey: 'customer_category', code: 'B', sort: 2, labels: { en: 'Category B', hi: 'श्रेणी B', mr: 'श्रेणी B' } },
  { listKey: 'customer_category', code: 'C', sort: 3, labels: { en: 'Category C', hi: 'श्रेणी C', mr: 'श्रेणी C' } },
  { listKey: 'visit_outcome', code: 'ORDER', sort: 1, labels: { en: 'Order taken', hi: 'ऑर्डर मिला', mr: 'ऑर्डर मिळाली' } },
  { listKey: 'visit_outcome', code: 'COLLECTION', sort: 2, labels: { en: 'Payment collected', hi: 'भुगतान प्राप्त', mr: 'पेमेंट मिळाले' } },
  { listKey: 'visit_outcome', code: 'NO_ORDER', sort: 3, labels: { en: 'No order', hi: 'कोई ऑर्डर नहीं', mr: 'ऑर्डर नाही' } },
  { listKey: 'visit_outcome', code: 'OTHER', sort: 9, labels: { en: 'Other', hi: 'अन्य', mr: 'इतर' } },
  { listKey: 'missed_reason', code: 'SHOP_CLOSED', sort: 1, labels: { en: 'Shop closed', hi: 'दुकान बंद', mr: 'दुकान बंद' } },
  { listKey: 'missed_reason', code: 'OWNER_ABSENT', sort: 2, labels: { en: 'Owner not available', hi: 'मालिक उपलब्ध नहीं', mr: 'मालक उपलब्ध नाहीत' } },
  { listKey: 'missed_reason', code: 'TIME_SHORTAGE', sort: 3, labels: { en: 'Not enough time', hi: 'समय कम', mr: 'वेळ अपुरी' } },
  { listKey: 'missed_reason', code: 'OTHER', sort: 9, labels: { en: 'Other', hi: 'अन्य', mr: 'इतर' } },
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
  }));
}

export function demoVisits(today: string) {
  return names.slice(0, 5).map((_, i) => ({
    id: `v-${today}-${i + 1}`,
    customerId: `c-${i + 1}`,
    plannedDate: today,
    sequence: i + 1,
    status: 'PLANNED',
    outcome: null,
    notes: null,
    missedReason: null,
    checkInAt: null,
    checkInLat: null,
    checkInLng: null,
    completedAt: null,
    version: 1,
  }));
}
