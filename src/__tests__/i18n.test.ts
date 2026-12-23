import { isCode } from '../core/codes';
import { fileReasonKey } from '../core/fieldwork/files';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import i18n, { initI18n, pickInitialLanguage, setTenantTerminology, TERM_KEYS } from '../i18n';

type Tree = { [k: string]: string | Tree };
function flatten(t: Tree, prefix = ''): Record<string, string> {
  return Object.entries(t).reduce<Record<string, string>>((acc, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    return typeof v === 'string' ? { ...acc, [key]: v } : { ...acc, ...flatten(v, key) };
  }, {});
}
const vars = (s: string) => [...s.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();
/** Tenant terminology variables are injected globally; a translation may phrase around them (e.g. "all work done"). */
const TERMS = new Set<string>(TERM_KEYS);
/** "No visits" is "कोई {{visit}} नहीं": singular and plural of the same term may differ between languages. */
const one = (v: string) => v.replace(/s$/, '');
const nonTermVars = (s: string) => vars(s).filter((v) => !TERMS.has(v!));
const EN = flatten(en as Tree);

describe.each([
  ['hi', flatten(hi as Tree)],
  ['mr', flatten(mr as Tree)],
])('%s translation', (lang, dict) => {
  it('has exactly the same keys as English', () => {
    expect(Object.keys(dict).sort()).toEqual(Object.keys(EN).sort());
  });
  it('has no empty strings', () => {
    expect(Object.entries(dict).filter(([, v]) => !v.trim())).toEqual([]);
  });
  it('keeps the same {{variables}} in every string', () => {
    const bad = Object.keys(EN).filter((k) => JSON.stringify(nonTermVars(EN[k]!)) !== JSON.stringify(nonTermVars(dict[k] ?? '')));
    expect(bad).toEqual([]);
  });
  it('uses no terminology variable the English string does not use', () => {
    const bad = Object.keys(dict).filter((k) => vars(dict[k]!).some((x) => TERMS.has(x!) && !vars(EN[k] ?? '').some((e) => one(e!) === one(x!))));
    expect(bad).toEqual([]);
  });
  it('is actually translated (Devanagari present in most strings)', () => {
    const translated = Object.values(dict).filter((v) => /[ऀ-ॿ]/.test(v)).length;
    expect(translated / Object.keys(dict).length).toBeGreaterThan(0.85);
    void lang;
  });
});

describe('language selection', () => {
  it('stored choice wins, then device, then English', () => {
    expect(pickInitialLanguage('mr', ['hi'])).toBe('mr');
    expect(pickInitialLanguage(null, ['fr', 'hi'])).toBe('hi');
    expect(pickInitialLanguage('xx', ['fr'])).toBe('en');
  });
});

describe('tenant terminology', () => {
  it('injects tenant terms into every language', async () => {
    initI18n('en');
    expect(i18n.t('customers.add')).toBe('Add Customer');
    setTenantTerminology({ customer: { en: 'Outlet', hi: 'आउटलेट', mr: 'आउटलेट' } });
    expect(i18n.t('customers.add')).toBe('Add Outlet');
    await i18n.changeLanguage('mr');
    expect(i18n.t('customers.add')).toBe('आउटलेट जोडा');
    await i18n.changeLanguage('hi');
    expect(i18n.t('customers.add')).toBe('आउटलेट जोड़ें');
    setTenantTerminology({});
    expect(i18n.t('customers.add')).toBe('ग्राहक जोड़ें');
  });
  it('injects the visit term and lets the tenant override it (empty labels never win)', async () => {
    await i18n.changeLanguage('en');
    setTenantTerminology({});
    expect(i18n.t('visit.complete')).toBe('Complete Visit');
    setTenantTerminology({ visit: { en: 'Call', hi: '', mr: 'कॉल' }, visits: { en: 'Calls' } });
    expect(i18n.t('visit.complete')).toBe('Complete Call');
    expect(i18n.t('beat.empty')).toBe('No Calls planned for today.');
    await i18n.changeLanguage('hi');
    expect(i18n.t('visit.complete')).toBe('Call पूर्ण करें');
    await i18n.changeLanguage('mr');
    expect(i18n.t('visit.complete')).toBe('कॉल पूर्ण करा');
    setTenantTerminology({});
    await i18n.changeLanguage('en');
  });
});

describe('P10-I18N: words the user sees', () => {
  // The organization renames these nouns ("Outlet", "Doctor"): a sentence must use {{customer}}, {{visit}} … instead.
  it('English texts have no hard-coded business noun', () => {
    const noun = /\b(customer|outlet|shop|visit|beat|task|claim|leave type|leave request|team|territory|territories)s?\b/i;
    const bad = Object.entries(EN).filter(([k, v]) => !k.startsWith('term.') && noun.test(v.replace(/{{\w+}}/g, ''))).map(([k]) => k);
    expect(bad).toEqual([]);
  });
  it('digits are Latin in every language', () => {
    for (const d of [hi, mr]) expect(Object.entries(flatten(d as Tree)).filter(([, v]) => /[०-९]/.test(v))).toEqual([]);
  });
  it('isCode: technical codes only, never typed text', () => {
    for (const c of ['NO_CHECK_IN', 'VISIT_COMPLETED_AFTER_MOVE', 'CUSTOMER_CLOSED']) expect(isCode(c)).toBe(true);
    for (const c of ['Shop was closed', 'GST', 'URGENT', '10-12', '', null, 5]) expect(isCode(c)).toBe(false);
  });
  it('a refused file says why in words; an unknown code gets the general text', () => {
    const exists = (k: string) => k in EN;
    expect(fileReasonKey('QUARANTINED', exists)).toBe('files.reason.QUARANTINED');
    expect(fileReasonKey('STORAGE_LIMIT_EXCEEDED', exists)).toBe('errors.STORAGE_LIMIT_EXCEEDED');
    expect(fileReasonKey('SOMETHING_NEW', exists)).toBe('errors.UNKNOWN');
  });
});
