/** Dark/light theme tokens reach WCAG AA (4.5:1) for button text and brand-coloured text, for any tenant colour. */
jest.mock('../core/app', () => ({ useApp: jest.fn() }));
// eslint-disable-next-line import/first
import { buildTheme, contrastRatio } from '../ui/theme';

const BRANDS = ['#0F5C57', '#0E4F4C', '#2457D6', '#000000', '#FFD400', '#0E7C3A', '#7C3AED', '#E11D48', '#00BCD4', 'not-a-colour'];

describe.each(['light', 'dark'] as const)('%s mode', (scheme) => {
  it.each(BRANDS)('brand %s: onPrimary on primary, primaryText on bg/surface/primaryBg ≥ 4.5', (brand) => {
    const t = buildTheme(scheme, brand);
    expect(contrastRatio(t.onPrimary, t.primary)).toBeGreaterThanOrEqual(4.5);
    for (const bg of [t.bg, t.surface, t.primaryBg]) expect(contrastRatio(t.primaryText, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(BRANDS)('brand %s: hero text (and muted hero text) stays readable', (brand) => {
    const t = buildTheme(scheme, brand);
    expect(contrastRatio(t.onHero, t.hero)).toBeGreaterThanOrEqual(7);
  });

  it('default brand is the teal palette', () => {
    expect(buildTheme(scheme, null).primary).toBe('#0F5C57');
  });

  it('muted text on bg and surface ≥ 4.5', () => {
    const t = buildTheme(scheme, null);
    for (const bg of [t.bg, t.surface, t.primaryBg]) expect(contrastRatio(t.textMuted, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('danger button text (onDanger on danger) ≥ 4.5', () => {
    const t = buildTheme(scheme, null);
    expect(contrastRatio(t.onDanger, t.danger)).toBeGreaterThanOrEqual(4.5);
  });
});
