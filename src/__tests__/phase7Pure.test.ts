/**
 * PHASE7_CONTRACT §1/§4/§5 pure modules: duplicate pre-check (exact phone / tax ID / code, fuzzy name within 200 m —
 * exit criterion 2 on the phone side), customer wire mapping, org calendar and assigned beats.
 */
import {
  candidatesFromDetails, DEFAULT_DUPLICATE_RULES, distanceM, duplicateRules, findDuplicates, nameSimilarity, normalizePhone, normalizeTaxId,
  type DuplicateRow,
} from '../core/customers/duplicates';
import { createPayload, customerFromServer, emptyCustomer, isActiveCustomer, updatePayload, verificationTone } from '../core/customers/record';
import { addDays, dayInfo, parseCalendar, parseOrgSettings, upcomingHolidays, weekdayOf, weekOf, weekOfMonth } from '../core/calendar';
import { beatsForDay, beatsForWeek, isBeatAssignedOn, parseBeat } from '../core/beats';
import { parseEmployeeProfile } from '../core/employeeProfile';
import { demoBeats, demoCalendar, demoCustomers, demoOrgSettings } from '../core/api/mockData';

/** A point `m` metres north of (lat, lng). */
const north = (lat: number, lng: number, m: number) => ({ lat: lat + m / 111_195, lng });
const BASE = { lat: 19.9975, lng: 73.7898 };
const rows: DuplicateRow[] = [
  { id: 'a', name: 'Shree Ganesh Kirana', phone: '+91 98220 10000', taxId: '27aabcs1234f1z5', code: 'out-0001', ...BASE },
  { id: 'b', name: 'Om Sai Stores', phone: null, code: 'OUT-0002', lat: null, lng: null },
  { id: 'gone', name: 'Shree Ganesh Kirana', phone: '9822010000', status: 'INACTIVE', ...BASE },
];

describe('duplicate pre-check', () => {
  it('normalizes phone, tax ID and code', () => {
    expect(normalizePhone('+91 98220-10000')).toBe('9822010000');
    expect(normalizePhone('12')).toBeNull();
    expect(normalizeTaxId(' 27-aabcs 1234f1z5 ')).toBe('27AABCS1234F1Z5');
  });
  it('exact phone / tax ID / code match regardless of format; inactive and the record itself are skipped', () => {
    expect(findDuplicates({ name: 'Other', phone: '09822010000' }, rows)).toEqual([expect.objectContaining({ id: 'a', matchedOn: ['phone'], score: 1 })]);
    expect(findDuplicates({ name: 'Other', taxId: '27AABCS1234F1Z5' }, rows)[0]).toMatchObject({ id: 'a', matchedOn: ['taxId'] });
    expect(findDuplicates({ name: 'Other', code: ' OUT-0002 ' }, rows)[0]).toMatchObject({ id: 'b', matchedOn: ['code'] });
    expect(findDuplicates({ id: 'a', name: 'Shree Ganesh Kirana', phone: '9822010000', ...BASE }, rows)).toEqual([]);
  });
  it('fuzzy name within 200 m: 199 m matches, 201 m does not', () => {
    const near = findDuplicates({ name: 'Shri Ganesh Kirana', ...north(BASE.lat, BASE.lng, 199) }, rows);
    expect(near).toEqual([expect.objectContaining({ id: 'a', matchedOn: ['name'] })]);
    expect(near[0]!.distanceM).toBeLessThanOrEqual(200);
    expect(findDuplicates({ name: 'Shri Ganesh Kirana', ...north(BASE.lat, BASE.lng, 201) }, rows)).toEqual([]);
    // No point on either side → no fuzzy match.
    expect(findDuplicates({ name: 'Om Sai Stores', ...BASE }, rows)).toEqual([]);
  });
  it('the name threshold and radius come from the policy (defaults otherwise)', () => {
    expect(duplicateRules(undefined)).toEqual(DEFAULT_DUPLICATE_RULES);
    expect(duplicateRules({ duplicateRadiusM: 500, duplicateNameThreshold: 0.95, fuzzyNameMatch: false })).toEqual({ radiusM: 500, nameThreshold: 0.95, fuzzyName: false });
    expect(duplicateRules({ duplicateRadiusM: -3 }).radiusM).toBe(200);
    const probe = { name: 'Shri Ganesh Kirana', ...north(BASE.lat, BASE.lng, 50) };
    expect(findDuplicates(probe, rows, { ...DEFAULT_DUPLICATE_RULES, fuzzyName: false })).toEqual([]);
    expect(findDuplicates(probe, rows, { ...DEFAULT_DUPLICATE_RULES, nameThreshold: 0.99 })).toEqual([]);
  });
  it('similarity and distance helpers', () => {
    expect(nameSimilarity('Laxmi Traders', 'laxmi  traders!')).toBe(1);
    expect(nameSimilarity('Laxmi Traders', 'Patil Provision')).toBeLessThan(0.3);
    expect(nameSimilarity('लक्ष्मी ट्रेडर्स', 'लक्ष्मी ट्रेडर्स')).toBe(1);
    expect(Math.round(distanceM(BASE, north(BASE.lat, BASE.lng, 1000)))).toBe(1000);
  });
  it('exact matches sort before fuzzy ones', () => {
    const r: DuplicateRow[] = [
      { id: 'fuzzy', name: 'Laxmi Traders', ...BASE },
      { id: 'exact', name: 'Something else', phone: '9000000001', lat: null, lng: null },
    ];
    expect(findDuplicates({ name: 'Laxmi Trader', phone: '9000000001', ...BASE }, r).map((c) => c.id)).toEqual(['exact', 'fuzzy']);
  });
  it('reads server candidates defensively', () => {
    expect(candidatesFromDetails({ candidates: [{ id: 'x', name: 'N', code: null, distanceM: 12, score: 0.9, matchedOn: ['name', 'bogus'] }, { name: 'no id' }] }))
      .toEqual([{ id: 'x', name: 'N', code: null, distanceM: 12, score: 0.9, matchedOn: ['name'] }]);
    expect(candidatesFromDetails(null)).toEqual([]);
    expect(candidatesFromDetails({ candidates: 'nope' })).toEqual([]);
  });
});

describe('customer wire mapping', () => {
  it('a Phase 6 record (no Phase 7 fields) reads as empty Phase 7 fields', () => {
    const c = customerFromServer({ id: 'c1', name: 'Shop', code: null, phone: '9', version: 2 });
    expect(c).toMatchObject({ id: 'c1', name: 'Shop', version: 2, contacts: [], customData: {}, verificationStatus: null, status: null, customerClass: null });
    expect(isActiveCustomer(c)).toBe(true);
  });
  it('reads Phase 7 fields (alternate shapes: class, territory object, addressParts)', () => {
    const c = customerFromServer({ id: 'c', name: 'S', class: 'A', territory: { id: 'n1', name: 'Nashik' }, addressParts: { city: 'Nashik', pincode: '422001' },
      contacts: [{ name: 'Ganesh', phone: '98', isPrimary: true }, { phone: 'no name' }], status: 'INACTIVE', locationAccuracy: 8 });
    expect(c).toMatchObject({ customerClass: 'A', territoryNodeId: 'n1', territoryName: 'Nashik', city: 'Nashik', pincode: '422001', locationAccuracyM: 8 });
    expect(c.contacts).toEqual([{ id: null, name: 'Ganesh', phone: '98', email: null, designation: null, isPrimary: true }]);
    expect(isActiveCustomer(c)).toBe(false);
  });
  it('create payload carries editable fields only (+ the duplicate override); update sends changes only', () => {
    const base = { ...emptyCustomer('x'), name: 'A', category: 'A', code: 'SERVER', verificationStatus: 'VERIFIED', customData: { a: 1, b: 2 } };
    const p = createPayload(base, { reason: 'NEW_OWNER' });
    expect(p).toMatchObject({ name: 'A', category: 'A', duplicateOverride: { reason: 'NEW_OWNER' } });
    expect(p).not.toHaveProperty('code');
    expect(p).not.toHaveProperty('verificationStatus');
    const u = updatePayload(base, { ...base, phone: '9876543210', customData: { a: 1, b: null, c: 3 } });
    expect(u).toEqual({ phone: '9876543210', customData: { b: null, c: 3 } });
    expect(updatePayload(base, base)).toEqual({});
  });
  it('verification tone: category from the server wins, else the seeded codes', () => {
    expect(verificationTone({ verificationStatus: null })).toBeNull();
    expect(verificationTone({ verificationStatus: 'PENDING_VERIFICATION' })).toBe('pending');
    expect(verificationTone({ verificationStatus: 'VERIFIED' })).toBe('verified');
    expect(verificationTone({ verificationStatus: 'REJECTED' })).toBe('rejected');
    expect(verificationTone({ verificationStatus: 'X', verificationCategory: 'DONE' })).toBe('verified');
  });
  it('demo customers parse (mock mirrors the contract)', () => {
    for (const d of demoCustomers()) expect(customerFromServer(d).contacts.length).toBe(1);
  });
});

describe('org calendar', () => {
  const settings = parseOrgSettings(demoOrgSettings)!;
  const cal = parseCalendar(demoCalendar('2026-12-16'))!;
  it('parses the bootstrap copy; garbage / missing → null', () => {
    expect(settings.weekStart).toBe('MON');
    expect(cal.holidays[0]!.date <= cal.holidays[1]!.date).toBe(true);
    expect(parseCalendar(null)).toBeNull();
    expect(parseCalendar({ id: 1 })).toBeNull();
    expect(parseOrgSettings('x')).toBeNull();
    expect(parseOrgSettings({ weekStart: 'sunday', workingDays: 'bad' })).toMatchObject({ weekStart: 'SUN', distanceUnit: 'KM' });
  });
  it('weekday, week of month, org week', () => {
    expect(weekdayOf('2026-12-16')).toBe('WED');
    expect(weekOfMonth('2026-12-12')).toBe(2);
    expect(weekOf('2026-12-16', 'MON')).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
    expect(weekOf('2026-12-16', 'SUN')[0]).toBe('2026-12-13');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('holidays, optional holidays, weekly offs (every week and 2nd / 4th Saturday)', () => {
    expect(dayInfo('2027-01-26', settings, cal)).toMatchObject({ workingDay: false, holiday: expect.objectContaining({ name: 'Republic Day' }) });
    expect(dayInfo('2026-12-25', settings, cal)).toMatchObject({ workingDay: true, holiday: expect.objectContaining({ optional: true }) });
    expect(dayInfo('2026-12-20', settings, cal)).toMatchObject({ weeklyOff: true, workingDay: false }); // Sunday
    expect(dayInfo('2026-12-12', settings, cal).workingDay).toBe(false); // 2nd Saturday
    expect(dayInfo('2026-12-19', settings, cal).workingDay).toBe(true); // 3rd Saturday
    expect(dayInfo('2026-12-16', null, null).workingDay).toBe(true);
    expect(upcomingHolidays(cal, '2026-12-16', 2).map((h) => h.date)).toEqual(['2026-12-25', '2027-01-26']);
  });
});

describe('assigned beats', () => {
  const beats = demoBeats().map((b) => parseBeat(b)!);
  it('parses with customers in sequence; unreadable records → null', () => {
    expect(beats.every(Boolean)).toBe(true);
    expect(beats[1]!.customers.map((c) => c.customerId)).toEqual(['c-4', 'c-6', 'c-5']);
    expect(parseBeat({ id: 'x' })).toBeNull();
    expect(parseBeat({ id: 'x', name: 'N', preferredDays: ['monday', 'XYZ'] })!.preferredDays).toEqual(['MON']);
  });
  it('day: preferred days (none = any day); week: each beat with its days', () => {
    expect(beatsForDay(beats, '2026-12-14').map((b) => b.id)).toEqual(['b-1', 'b-3']); // Monday
    expect(beatsForDay(beats, '2026-12-16').map((b) => b.id)).toEqual(['b-3']); // Wednesday
    const w = beatsForWeek(beats, weekOf('2026-12-16'));
    expect(w.find((x) => x.beat.id === 'b-2')!.days).toEqual(['2026-12-15', '2026-12-18']);
  });
  it('assignment effective dates and inactive beats', () => {
    const b = parseBeat({ id: 'x', name: 'N', assignment: { effectiveFrom: '2026-12-10', effectiveTo: '2026-12-20T00:00:00Z' } })!;
    expect(isBeatAssignedOn(b, '2026-12-09')).toBe(false);
    expect(isBeatAssignedOn(b, '2026-12-20')).toBe(true);
    expect(isBeatAssignedOn(b, '2026-12-21')).toBe(false);
    expect(isBeatAssignedOn({ ...b, active: false }, '2026-12-15')).toBe(false);
  });
});

describe('employee profile', () => {
  it('parses; missing / malformed → null', () => {
    expect(parseEmployeeProfile({ department: 'SALES', team: { id: 't', name: 'T' } })).toMatchObject({ department: 'SALES', team: { id: 't', name: 'T' }, grade: null });
    expect(parseEmployeeProfile(undefined)).toBeNull();
    expect(parseEmployeeProfile({ team: 5 })).toBeNull();
  });
});
