/** Tenant branding on the sign-in screens and in the theme (PHASE3_CONTRACT §5). */
import { dialCodeFor, formatMobile, setPhoneCountry, stripDialCode } from '../config/phone';

const mockState: { bootstrap: unknown; discoverBranding: unknown } = { bootstrap: null, discoverBranding: null };
jest.mock('../core/app', () => ({ useApp: (sel: (s: unknown) => unknown) => sel(mockState) }));
// eslint-disable-next-line import/first
import { activeBranding, brandMarkContent, LOGO_PLATE, usableLogoUrl } from '../ui/branding';
// eslint-disable-next-line import/first
import { buildTheme, contrastRatio, DEFAULT_BRAND, useBranding } from '../ui/theme';

const discovered = { primaryColor: '#2457D6', secondaryColor: '#E11D48', logoUrl: 'https://cdn.example.com/acme.png', appName: 'Acme Field' };

describe('brand row on sign-in screens', () => {
  const P = { productName: 'Beatplan' };
  it('no branding → built-in mark and product name', () => {
    expect(brandMarkContent({}, P)).toEqual({ logo: null, name: 'Beatplan' });
  });
  it('discover branding → organization logo and app name', () => {
    expect(brandMarkContent(discovered, P)).toEqual({ logo: discovered.logoUrl, name: 'Acme Field' });
  });
  it('a logo that failed to load falls back to the mark (name stays)', () => {
    expect(brandMarkContent(discovered, { ...P, failedUrl: discovered.logoUrl })).toEqual({ logo: null, name: 'Acme Field' });
  });
  it('org-code screen (neutral) never shows tenant logo or name', () => {
    expect(brandMarkContent(discovered, { ...P, neutral: true })).toEqual({ logo: null, name: 'Beatplan' });
  });
  it('blank app name → product name', () => {
    expect(brandMarkContent({ appName: '  ' }, P).name).toBe('Beatplan');
  });
  it('only https logo URLs are used', () => {
    expect(usableLogoUrl('http://x.example/logo.png')).toBeNull();
    expect(usableLogoUrl('javascript:alert(1)')).toBeNull();
    expect(usableLogoUrl(null)).toBeNull();
    expect(usableLogoUrl(' https://x.example/l.png ')).toBe('https://x.example/l.png');
  });
});

describe('active branding (useBranding)', () => {
  afterEach(() => {
    mockState.bootstrap = null;
    mockState.discoverBranding = null;
  });
  it('discover branding before sign-in, bootstrap branding after', () => {
    mockState.discoverBranding = discovered;
    expect(useBranding()).toEqual({ primary: '#2457D6', secondary: '#E11D48', logoUrl: discovered.logoUrl, appName: 'Acme Field' });
    mockState.bootstrap = { tenant: { branding: { primaryColor: '#0F5C57', secondaryColor: null, logoUrl: null, appName: null } } };
    expect(useBranding()).toEqual({ primary: '#0F5C57', secondary: null, logoUrl: null, appName: null });
  });
  it('one source for every field: a bootstrap never borrows discover fields (primary colour included)', () => {
    mockState.discoverBranding = discovered;
    mockState.bootstrap = { tenant: { branding: { primaryColor: null, secondaryColor: null, logoUrl: null, appName: null } } };
    expect(useBranding()).toEqual({ primary: null, secondary: null, logoUrl: null, appName: null });
    expect(activeBranding({ bootstrap: null, discoverBranding: discovered as never })).toEqual(discovered);
    expect(activeBranding({ bootstrap: { tenant: {} }, discoverBranding: discovered as never })).toBeNull();
  });
  it('logo plate is white (both themes)', () => {
    expect(LOGO_PLATE).toBe('#FFFFFF');
  });
    it('nothing known → default theme', () => {
    expect(useBranding().primary).toBeNull();
  });
});

describe('theme from branding', () => {
  it('primary colour override and default fallback', () => {
    expect(buildTheme('light', discovered.primaryColor).primary).toBe('#2457D6');
    expect(buildTheme('light', 'nope').primary).toBe(DEFAULT_BRAND);
  });
  it('secondary colour becomes the accent (kept visible on the surface); invalid → default accent', () => {
    const t = buildTheme('light', discovered.primaryColor, discovered.secondaryColor);
    expect(contrastRatio(t.accent, t.surface)).toBeGreaterThanOrEqual(3);
    expect(buildTheme('light', null, 'xyz').accent).toBe(buildTheme('light', null).accent);
  });
});

describe('dial code from the organization country', () => {
  afterEach(() => setPhoneCountry(null));
  it('maps known countries and defaults to +91', () => {
    expect(dialCodeFor('IN')).toBe('+91');
    expect(dialCodeFor('np')).toBe('+977');
    expect(dialCodeFor('ZZ')).toBe('+91');
    expect(dialCodeFor(undefined)).toBe('+91');
  });
  it('display and stripping follow the current country', () => {
    setPhoneCountry('AE');
    expect(formatMobile('501234567')).toBe('+971 501234567');
    expect(stripDialCode('9719876543210')).toBe('9876543210');
    setPhoneCountry(null);
    expect(stripDialCode('919876543210')).toBe('9876543210');
  });
});
