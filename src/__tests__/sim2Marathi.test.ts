/** Sim run 2 L7: Marathi shows one kind of digits, and "रजेसाठी" (the oblique form), not "रजा साठी". */
import mr from '../i18n/locales/mr.json';
import i18n, { formatDay, formatCount, setTenantTerminology, TERM_KEYS } from '../i18n';
import { latinDigits } from '../core/digits';

afterEach(async () => {
  jest.restoreAllMocks();
  setTenantTerminology({});
  await i18n.changeLanguage('en');
});

test('latinDigits maps Indian-script digits, leaves everything else', () => {
  expect(latinDigits('२३ डिसें · ১২ · 4')).toBe('23 डिसें · 12 · 4');
});

test('a platform Intl that ignores -u-nu-latn still gives Latin digits on dates and numbers', () => {
  const Real = Intl.DateTimeFormat;
  const RealN = Intl.NumberFormat;
  // what the simulator showed: Devanagari digits from the platform for mr
  jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(((tag: string, o?: Intl.DateTimeFormatOptions) => new Real(String(tag).replace('-u-nu-latn', '-u-nu-deva'), o)) as never);
  jest.spyOn(Intl, 'NumberFormat').mockImplementation(((tag: string, o?: Intl.NumberFormatOptions) => new RealN(String(tag).replace('-u-nu-latn', '-u-nu-deva'), o)) as never);
  expect(new Real('mr-IN-u-nu-deva', { day: 'numeric' }).format(new Date(Date.UTC(2026, 11, 23)))).toMatch(/[०-९]/); // the platform's answer
  const day = formatDay('2026-12-23', 'mr');
  expect(day).toMatch(/23/);
  expect(day).not.toMatch(/[०-९]/);
  expect(formatCount(1234, 'mr')).not.toMatch(/[०-९]/);
});

test('रजेसाठी with the default term; the organization\'s own Devanagari term is joined too (simulator part 2)', async () => {
  await i18n.changeLanguage('mr');
  expect(i18n.t('leave.apply')).toBe('रजेसाठी अर्ज करा');
  setTenantTerminology({ leave: { en: 'Time off', mr: 'सुट्टी' } } as never);
  expect(i18n.t('leave.apply')).toBe('सुट्टीसाठी अर्ज करा');
});

describe('P10-I18N9: terms before a postposition', () => {
  const MR = mr as unknown as Tree;
  it('default terms: one inflected word', async () => {
    await i18n.changeLanguage('mr');
    expect([
      i18n.t('plan.upcoming.sent'), i18n.t('visit.joint.title'), i18n.t('files.purpose.TASK_EVIDENCE'), i18n.t('customers.photos'),
      i18n.t('approvals.field.claimNo'), i18n.t('team.empty'), i18n.t('errors.field.LEAVE_STARTED'), i18n.t('attendance.locationRationaleTitle'),
    ]).toEqual([
      'मंजुरीसाठी तुमच्या व्यवस्थापकांकडे पाठवले.', 'तुम्ही या भेटीमध्ये सामील आहात', 'कामाचा पुरावा', 'ग्राहकाचे फोटो',
      'दाव्याचा क्रमांक', 'तुमच्या टीममध्ये अजून कोणी नाही.', 'ही रजा सुरू झाली आहे आणि आता येथे रद्द करता येणार नाही. तुमच्या व्यवस्थापकांशी बोला.', 'हजेरीसाठी लोकेशनचा वापर',
    ]);
  });
  it('renamed terms stay as written: joined in Devanagari, else a space, "यां" for people; also when only the English name was changed', async () => {
    setTenantTerminology({ customer: { en: 'Outlet', mr: 'आउटलेट' }, manager: { en: 'Area head' }, approval: { en: 'Sign-off' }, leave: { en: 'Time off' } });
    await i18n.changeLanguage('mr');
    expect(i18n.t('customers.photos')).toBe('आउटलेटचे फोटो'); // simulator part 2: no stray space after a Devanagari name
    setTenantTerminology({ customer: { en: 'Outlet' } });
    expect(i18n.t('customers.photos')).toBe('Outlet चे फोटो');
    setTenantTerminology({ customer: { en: 'Outlet', mr: 'आउटलेट' }, manager: { en: 'Area head' }, approval: { en: 'Sign-off' }, leave: { en: 'Time off' } });
    expect(i18n.t('plan.upcoming.sent')).toBe('Sign-off साठी तुमच्या Area head यांकडे पाठवले.');
    expect(i18n.t('leave.apply')).toBe('Time off साठी अर्ज करा');
  });
  it('a stored term equal to the default, or ending with it, is inflected', async () => {
    setTenantTerminology({ leave: { en: 'Leave', mr: 'रजा' }, claim: { en: 'Expense claim', hi: 'खर्च दावा', mr: 'खर्च दावा' } });
    await i18n.changeLanguage('mr');
    expect([i18n.t('leave.apply'), i18n.t('approvals.field.claimNo')]).toEqual(['रजेसाठी अर्ज करा', 'खर्च दाव्याचा क्रमांक']);
    await i18n.changeLanguage('hi');
    expect(i18n.t('expenses.customOffline')).toMatch(/^इस खर्च दावे के और फ़ील्ड/);
  });
  it('Hindi: दावा / विज़िट take their oblique form, a renamed term gets no extra space', async () => {
    await i18n.changeLanguage('hi');
    expect(i18n.t('expenses.customOffline')).toMatch(/^इस दावे के और फ़ील्ड/);
    expect(i18n.t('customers.everyDays')).toBe('विज़िटों के बीच कितने दिन?');
    setTenantTerminology({ claim: { en: 'Bill' } });
    expect(i18n.t('expenses.customOffline')).toMatch(/^इस Bill के और फ़ील्ड/);
  });
  it('no Marathi text writes a bare term before a postposition', () => {
    const flat = (o: Tree, p = ''): [string, string][] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[p + k, v] as [string, string]] : flat(v, `${p}${k}.`)));
    const bare = new RegExp(`{{(${TERM_KEYS.join('|')})}} ?(साठी|च्या|चा|ची|चे|पासून|मध्ये|मधील|नंतर|पैकी|सोबत|ला|ना|शी|कडे|वर|जवळ)(?![ऀ-ॿ])`);
    const spaced = /_obl}} /;
    expect(flat(MR).filter(([k, v]) => !k.startsWith('disclosure.') && (bare.test(v) || spaced.test(v))).map(([k]) => k)).toEqual([]);
  });
});
type Tree = { [k: string]: string | Tree };
