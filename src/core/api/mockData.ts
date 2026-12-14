import type { Bootstrap, Branding } from './contracts';

/**
 * Demo tenant data for the built-in mock server (EXPO_PUBLIC_API_MODE=mock).
 * This is SEED DATA, equivalent to what beatplan_back seeds — screens never hard-code these values.
 */
export const DEMO_ORG = 'DEMO';
export const DEMO_MOBILE = '9876543210';
export const DEMO_OTP = '123456';
export const DEMO_PASSWORD = 'Demo@1234';

/** Seed users — same as the backend DEMO seed (PHASE2_CONTRACT §3). */
export type DemoUser = {
  id: string; name: string; mobile: string; email: string; employeeCode: string;
  channels: ('WEB' | 'MOBILE')[]; roles: { key: string; name: string }[];
};
export const demoUsers: DemoUser[] = [
  { id: 'u-1', name: 'Rahul Patil', mobile: DEMO_MOBILE, email: 'rahul.patil@demo.local', employeeCode: 'EMP-0001', channels: ['MOBILE'], roles: [{ key: 'FIELD_EMPLOYEE', name: 'Field employee' }] },
  { id: 'u-2', name: 'Sneha Kulkarni', mobile: '9876543211', email: 'sneha.kulkarni@demo.local', employeeCode: 'EMP-0002', channels: ['WEB', 'MOBILE'], roles: [{ key: 'MANAGER', name: 'Manager' }] },
  { id: 'u-3', name: 'Demo Admin', mobile: '9876543212', email: 'admin@demo.local', employeeCode: 'EMP-0003', channels: ['WEB'], roles: [{ key: 'ORG_ADMIN', name: 'Organization admin' }] },
];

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
  permissions: ['attendance.self.mark', 'visit.self.execute', 'customer.self.create', 'sync.self.use'],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 200 },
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
