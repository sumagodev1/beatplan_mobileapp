import type { Bootstrap, Branding, DataScope, EffectivePolicy, Navigation } from './contracts';

/**
 * Demo tenant data for the built-in mock server (EXPO_PUBLIC_API_MODE=mock).
 * This is SEED DATA, equivalent to what beatplan_back seeds — screens never hard-code these values.
 */
export const DEMO_ORG = 'DEMO';
export const DEMO_MOBILE = '9876543210';
export const DEMO_OTP = '123456';
export const DEMO_PASSWORD = 'Demo@1234';

/**
 * Role permission seeds — exactly the backend system roles (beatplan_back prisma/seed-rbac.ts templates FIELD_EMPLOYEE,
 * MANAGER, ORG_ADMIN; PHASE4_CONTRACT §11). Field Employee = Mobile only (MOBILE keys only); Manager = TEAM + FIELD +
 * report view (Web + Mobile); Organization Admin = Web only (CHANNEL_NOT_ALLOWED on the phone).
 */
export const FIELD_EMPLOYEE_PERMISSIONS = [
  'portal.mobile.access',
  'att.record.mark',
  'visit.record.create',
  'visit.unplanned.create',
  'customer.field.create',
  'task.record.execute',
  'exp.claim.submit',
];
const TEAM_PERMISSIONS = [
  'portal.manager.access',
  'dashboard.team.view',
  'employee.record.view',
  'customer.record.view',
  'bpl.plan.view',
  'bpl.plan.approve',
  'bpl.plan.reassign',
  'gps.live.view',
  'gps.timeline.view',
  'gps.alert.view',
  'att.record.view',
  'att.correction.approve',
  'leave.request.approve',
  'visit.record.view',
  'visit.joint.create',
  'task.record.view',
  'task.record.create',
  'task.record.close',
  'exp.claim.view',
  'exp.claim.approve',
  'approval.inbox.view',
  'approval.request.act',
  'notify.center.view',
  'hierarchy.node.view',
  'territory.node.view',
];
export const MANAGER_PERMISSIONS = [...TEAM_PERMISSIONS, ...FIELD_EMPLOYEE_PERMISSIONS, 'report.standard.view'];
export const ORG_ADMIN_PERMISSIONS = [
  'portal.org.access',
  'org.profile.view',
  'org.profile.manage',
  'org.policy.manage',
  'org.calendar.manage',
  'org.terminology.manage',
  'config.version.view',
  'config.version.rollback',
  'employee.record.view',
  'employee.record.create',
  'employee.record.edit',
  'employee.record.deactivate',
  'employee.record.import',
  'role.record.view',
  'role.record.manage',
  'device.record.view',
  'device.record.revoke',
  'device.record.wipe',
  'hierarchy.node.view',
  'hierarchy.node.manage',
  'hierarchy.level.manage',
  'hierarchy.assignment.manage',
  'hierarchy.restructure.execute',
  'territory.node.manage',
  'customer.record.verify',
  'customer.record.export',
  'report.standard.view',
  'report.export.run',
  'audit.log.view',
];

/** Seed users — same as the backend DEMO seed (prisma/seed-demo.ts: field, manager, admin; reporting field → manager → admin). */
export type DemoUser = {
  id: string; name: string; mobile: string; email: string | null; employeeCode: string;
  channels: ('WEB' | 'MOBILE')[]; roles: { key: string; name: string }[];
  permissions: string[]; dataScope: DataScope;
};
export const demoUsers: DemoUser[] = [
  { id: 'u-1', name: 'Rahul Patil', mobile: DEMO_MOBILE, email: null, employeeCode: 'EMP-0001', channels: ['MOBILE'], roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field Employee' }], permissions: FIELD_EMPLOYEE_PERMISSIONS, dataScope: 'OWN' },
  { id: 'u-2', name: 'Sneha Kulkarni', mobile: '9876543211', email: null, employeeCode: 'EMP-0001-M', channels: ['WEB', 'MOBILE'], roles: [{ key: 'MANAGER', name: 'Manager' }], permissions: MANAGER_PERMISSIONS, dataScope: 'REPORTING_SUBTREE' },
  { id: 'u-3', name: 'Org Admin', mobile: '9876543212', email: 'admin@demo.local', employeeCode: 'EMP-0001-A', channels: ['WEB'], roles: [{ key: 'ORG_ADMIN', name: 'Organization Admin' }], permissions: ORG_ADMIN_PERMISSIONS, dataScope: 'ORG' },
];

/**
 * Navigation seed (PHASE4_CONTRACT §8, platform table navigation_items, surfaces MOBILE_TAB / MOBILE_DRAWER): the
 * mobile 4 tabs + drawer. The server filters by permission + enabled module before sending.
 */
export const demoNavigation: Navigation = {
  tabs: [
    { key: 'home', route: 'home', icon: 'home', order: 10, permissionKeys: [], moduleKey: null, children: [], labels: { en: 'Home', hi: 'होम', mr: 'मुख्यपृष्ठ' } },
    { key: 'today', route: 'today', icon: 'today', order: 20, permissionKeys: ['visit.record.create', 'visit.record.view'], moduleKey: 'visits', children: [], labels: { en: 'Today', hi: 'आज', mr: 'आज' } },
    { key: 'outlets', route: 'outlets', icon: 'storefront', order: 30, permissionKeys: ['customer.record.view', 'customer.field.create', 'visit.record.create'], moduleKey: 'customers', children: [], labels: { en: 'Outlets', hi: 'आउटलेट', mr: 'आउटलेट' } },
    { key: 'sync', route: 'sync', icon: 'sync', order: 40, permissionKeys: [], moduleKey: null, children: [], labels: { en: 'Sync', hi: 'सिंक', mr: 'सिंक' } },
  ],
  drawer: [
    { key: 'profile', route: 'profile', icon: 'person', order: 10, permissionKeys: [], moduleKey: null, children: [], labels: { en: 'Profile', hi: 'प्रोफ़ाइल', mr: 'प्रोफाइल' } },
    { key: 'attendance', route: 'attendance', icon: 'calendar', order: 20, permissionKeys: ['att.record.mark', 'att.record.view'], moduleKey: 'attendance', children: [], labels: { en: 'Attendance', hi: 'उपस्थिति', mr: 'उपस्थिती' } },
    { key: 'language', route: 'language', icon: 'language', order: 30, permissionKeys: [], moduleKey: null, children: [], labels: { en: 'Language', hi: 'भाषा', mr: 'भाषा' } },
  ],
};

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
export const DEMO_MODULES = ['beat_planning', 'visits', 'attendance', 'customers', 'notifications', 'reports'] as const;

export const demoBootstrap: Bootstrap = {
  user: { id: 'u-1', name: 'Rahul Patil', mobile: DEMO_MOBILE, employeeCode: 'EMP-0001' },
  tenant: {
    id: 't-demo',
    name: 'Sumago Demo FMCG',
    code: DEMO_ORG,
    branding: demoBranding,
    configVersion: 1,
    subscriptionActive: true,
  },
  modules: [...DEMO_MODULES],
  permissions: [...FIELD_EMPLOYEE_PERMISSIONS],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 200 },
  channels: ['MOBILE'],
  dataScope: 'OWN',
  roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field Employee' }],
  authzVersion: 1,
  policy: demoEffectivePolicy,
  mustAcceptLocationDisclosure: false,
  navigation: demoNavigation,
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
