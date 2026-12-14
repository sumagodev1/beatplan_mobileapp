import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';
import i18n, { initI18n, pickInitialLanguage, setTenantTerminology } from '../i18n';

type Tree = { [k: string]: string | Tree };
function flatten(t: Tree, prefix = ''): Record<string, string> {
  return Object.entries(t).reduce<Record<string, string>>((acc, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    return typeof v === 'string' ? { ...acc, [key]: v } : { ...acc, ...flatten(v, key) };
  }, {});
}
const vars = (s: string) => [...s.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();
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
    const bad = Object.keys(EN).filter((k) => JSON.stringify(vars(EN[k]!)) !== JSON.stringify(vars(dict[k] ?? '')));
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
});
