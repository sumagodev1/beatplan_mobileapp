/**
 * UI review M12 / L12: one formatter for dates, times and distances that follows the organization's localisation
 * (bootstrap.orgSettings dateFormat / timeFormat / distanceUnit), with translated units (en / hi / mr) and the tax-ID
 * label from terminology.
 */
import i18n, { formatClock, formatDate, formatDateTime, formatDay, formatDistance, formatTime, getOrgFormat, setOrgFormat, setTenantTerminology } from '../i18n';
import { DEFAULT_ORG_FORMAT, distanceParts, formatDate as fd, formatDay as fday, orgFormatOf } from '../core/orgFormat';

const at = (h: number, m: number) => new Date(2026, 11, 16, h, m); // local wall clock

afterEach(async () => {
  setOrgFormat(null);
  setTenantTerminology({});
  await i18n.changeLanguage('en');
});

describe('orgFormatOf', () => {
  it('reads the wire values; anything unknown falls back to the server defaults', () => {
    expect(orgFormatOf(null)).toEqual(DEFAULT_ORG_FORMAT);
    expect(orgFormatOf({ dateFormat: 'MM/DD/YYYY', timeFormat: 'hh:mm A', distanceUnit: 'MI' })).toEqual({ dateFormat: 'MM/DD/YYYY', hour12: true, distanceUnit: 'MI', weekStart: 1, timeZone: null });
    expect(orgFormatOf({ dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' })).toMatchObject({ dateFormat: 'YYYY-MM-DD', hour12: false, distanceUnit: 'KM' });
    expect(orgFormatOf({ dateFormat: 'DD/DD/YYYY', timeFormat: '' }).dateFormat).toBe('DD/MM/YYYY');
    expect(orgFormatOf({ dateFormat: '<script>', timeFormat: null }).dateFormat).toBe('DD/MM/YYYY');
  });
  it('simulator low: the week starts where the organization says (ISO number or day code; unknown → Monday)', () => {
    expect(orgFormatOf({ weekStart: 7 }).weekStart).toBe(7);
    expect(orgFormatOf({ weekStart: 'sat' }).weekStart).toBe(6);
    expect(orgFormatOf({ weekStart: 9 }).weekStart).toBe(1);
  });
});

describe('dates follow the organization format', () => {
  const day = '2026-12-16';
  it.each([
    ['DD/MM/YYYY', '16/12/2026'],
    ['MM/DD/YYYY', '12/16/2026'],
    ['YYYY-MM-DD', '2026-12-16'],
    ['DD-MM-YYYY', '16-12-2026'],
    ['DD MMM YYYY', '16 Dec 2026'],
  ])('%s → %s', (f, want) => {
    setOrgFormat({ dateFormat: f });
    expect(formatDate(day, 'en')).toBe(want);
  });
  it('a calendar date never shifts with the device zone', () => {
    expect(fd('2026-01-01', 'en-IN', DEFAULT_ORG_FORMAT)).toBe('01/01/2026');
  });
  it('day labels keep month names, ordered by the format', () => {
    expect(fday(day, 'en-IN', orgFormatOf({ dateFormat: 'DD/MM/YYYY' }))).toBe('Wed, 16 Dec');
    expect(fday(day, 'en-IN', orgFormatOf({ dateFormat: 'MM/DD/YYYY' }))).toBe('Wed, Dec 16');
    expect(fday(day, 'en-IN', orgFormatOf({ dateFormat: 'MM/DD/YYYY' }), true)).toBe('Wed, Dec 16, 2026');
    setOrgFormat(null);
    expect(formatDay(day, 'en')).toBe('Wed, 16 Dec');
  });
  it('PHASE10 N.2: Latin digits in every language (no Devanagari / Latin mix); month names from the language', () => {
    expect(formatDate(day, 'mr')).toBe('16/12/2026');
    expect(formatDate(day, 'hi')).toBe('16/12/2026');
    expect(formatDay(day, 'mr')).toMatch(/डिसें/);
  });
  it('PHASE10 N.2: AM / PM words in Hindi and Marathi (never a single letter)', () => {
    setOrgFormat({ timeFormat: 'hh:mm A' });
    expect(formatClock('09:05', 'hi')).toBe('09:05 पूर्वाह्न');
    expect(formatClock('21:05', 'hi')).toBe('09:05 अपराह्न');
    expect(formatClock('12:00', 'mr')).toBe('12:00 म.नं.');
    expect(formatClock('00:30', 'mr')).toBe('12:30 म.पू.');
    expect(formatClock('21:05', 'en')).toMatch(/^09:05 (PM|pm)$/);
    setOrgFormat(null);
    expect(formatClock('21:05', 'hi')).toBe('21:05');
  });
  it('empty / invalid values print nothing (never "Invalid Date")', () => {
    expect(formatDate(null, 'en')).toBe('');
    expect(formatDate('nope', 'en')).toBe('');
    expect(formatDateTime(undefined, 'en')).toBe('');
    expect(formatTime('', 'en')).toBe('');
  });
});

describe('12 / 24-hour clock', () => {
  it('24 h by default; 12 h when the organization picks hh:mm A', () => {
    expect(formatTime(at(14, 5), 'en')).toBe('14:05');
    expect(formatTime(at(0, 5), 'en')).toBe('00:05');
    expect(formatClock('18:30', 'en')).toBe('18:30');
    setOrgFormat({ timeFormat: 'hh:mm A' });
    expect(getOrgFormat().hour12).toBe(true);
    expect(formatTime(at(14, 5), 'en')).toMatch(/^02:05 pm$/i);
    expect(formatClock('09:30', 'en')).toMatch(/^09:30 am$/i);
    expect(formatClock('bad', 'en')).toBe('bad');
  });
  it('date + time together', () => {
    setOrgFormat({ dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' });
    expect(formatDateTime(at(9, 0).toISOString(), 'en')).toBe('2026-12-16, 09:00');
  });
});

describe('distances (L12): org unit + translated unit words', () => {
  it('km / m by default, mi / ft for a miles organization', () => {
    expect(distanceParts(40, { distanceUnit: 'KM' })).toEqual({ unit: 'm', value: 40, decimals: 0 });
    expect(formatDistance(40, 'en')).toBe('40 m');
    expect(formatDistance(1234, 'en')).toBe('1.2 km');
    setOrgFormat({ distanceUnit: 'MI' });
    expect(formatDistance(40, 'en')).toBe('131 ft');
    expect(formatDistance(3218.688, 'en')).toBe('2.0 mi');
    expect(formatDistance(40, 'en', 'KM')).toBe('40 m');
    expect(formatDistance(null, 'en')).toBe('');
  });
  it('Hindi and Marathi unit words', () => {
    expect(formatDistance(1500, 'hi')).toBe('1.5 किमी');
    expect(formatDistance(40, 'hi')).toBe('40 मी');
    expect(formatDistance(1500, 'mr')).toBe('1.5 किमी');
    setOrgFormat({ distanceUnit: 'MI' });
    expect(formatDistance(3218.688, 'mr')).toBe('2.0 मैल');
  });
});

describe('tax-ID label (L12): neutral, organization-configurable through terminology', () => {
  it('"Tax ID" by default in every language, the organization term when set', async () => {
    expect(i18n.t('customers.taxId')).toBe('Tax ID');
    expect(i18n.t('customers.dup.match.taxId')).toBe('Same Tax ID');
    await i18n.changeLanguage('hi');
    expect(i18n.t('customers.taxId')).toBe('टैक्स आईडी');
    await i18n.changeLanguage('mr');
    expect(i18n.t('customers.taxId')).toBe('कर क्रमांक');
    await i18n.changeLanguage('en');
    setTenantTerminology({ tax_id: { en: 'GSTIN', hi: 'जीएसटीआईएन' } });
    expect(i18n.t('customers.taxId')).toBe('GSTIN');
    expect(i18n.t('customers.dup.match.taxId')).toBe('Same GSTIN');
  });
});
