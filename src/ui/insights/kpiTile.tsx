/**
 * PHASE11 §10 / §2.2a: one KPI tile — label (from the server, in the person's language and terms), the figure
 * shortened from its exact string, the base ("12 of 19"), the change with an arrow coloured by direction, "Before: …"
 * when there is no change, and "—" with its reason when there is no value. Read out with the unshortened figure.
 */
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { LOCALE_TAG, isSupported, type Language } from '../../i18n';
import type { KpiValue } from '../../core/insights/kpi';
import { baseText, changeOf, fullValue, tileFigure, tileValue, type FigureCtx } from '../../core/insights/tile';
import { font, radius, spacing, useTheme } from '../theme';

export function useFigureCtx(currency: string): FigureCtx {
  const { t, i18n } = useTranslation();
  const lang = (isSupported(i18n.language) ? i18n.language : 'en') as Language;
  return { t: (k, o) => t(k, o), tag: LOCALE_TAG[lang], currency };
}

/**
 * Why a figure has no value. SCOPE wins over everything else and says nothing more (§2.8b); PARTIAL (a node target
 * with people left out) never becomes a number, the phone calculates none from actual and target (P11-C55); a reason
 * the phone does not know yet gives no sentence, only "—" (never "Nothing to count yet", which would be a claim).
 */
export function reasonText(kpi: Pick<KpiValue, 'reason' | 'missingComponents'>, t: (k: string, o?: Record<string, unknown>) => string): string | null {
  if (kpi.reason === 'SCOPE') return t('insights.hiddenOnly');
  if (kpi.reason === 'PARTIAL') return t('insights.targetPartial');
  if (kpi.missingComponents?.length) return t('insights.notAvailable', { names: kpi.missingComponents.map((c) => c.label).join(', ') });
  if (kpi.reason === 'RETENTION') return t('insights.retention');
  if (kpi.reason === 'BUILDING') return t('insights.building');
  if (kpi.reason === 'NO_BASE') return t('insights.noBase');
  return null;
}

/** `web`: may the person sign in on the web (webChannelAllowed)? If not, a comparison shown only there is just not here. */
export function KpiTile({ kpi, currency, web, testID }: { kpi: KpiValue; currency: string; web: boolean; testID?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const ctx = useFigureCtx(currency);
  const id = testID ?? `kpi-${kpi.code}`;
  const figure = kpi.value !== null ? tileValue({ ...kpi, value: kpi.value }, ctx) : '—';
  const reason = kpi.value !== null ? null : reasonText(kpi, t);
  // PARTIAL: actual and target are sent and shown ("30 of 100"), the achievement never (P11-C55)
  const base = kpi.value !== null || kpi.reason === 'PARTIAL' ? baseText(kpi, ctx) : null;
  // §2.8b: people the caller can't see are not in this value (SCOPE and PARTIAL say it in their own words)
  const hiddenNote = kpi.hiddenPeople && kpi.reason !== 'SCOPE' && kpi.reason !== 'PARTIAL' ? t('insights.hiddenPeopleGps') : null;
  const change = kpi.value !== null ? changeOf(kpi, ctx) : null;
  const before = !change && kpi.previous ? t('insights.previous', { value: tileFigure(kpi.previous, kpi.unit, ctx) }) : null;
  const webOnly = kpi.value !== null && !change && !before && kpi.previousReason === 'WEB_ONLY' ? t(web ? 'insights.previousWebOnly' : 'insights.previousNotHere') : null;
  const late = kpi.value !== null && kpi.changedSinceClosure && kpi.current ? t('insights.changedAfterClosure', { value: tileFigure(kpi.current, kpi.unit, ctx) }) : null;
  const levelColor = kpi.level === 'GOOD' ? theme.success : kpi.level === 'WARN' ? theme.warning : kpi.level === 'LOW' ? theme.danger : theme.text;
  const changeColor = !change || change.good === null ? theme.textMuted : change.good ? theme.success : theme.danger;
  const spoken = [kpi.label, kpi.value !== null ? fullValue({ ...kpi, value: kpi.value }, ctx) : reason, base, hiddenNote, change?.text, before, webOnly, late].filter(Boolean).join(', ');
  return (
    <View
      testID={id}
      accessible
      accessibilityLabel={spoken}
      style={{ flexBasis: '47%', flexGrow: 1, minHeight: 44, padding: spacing.md, borderRadius: radius.md, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, gap: 2 }}
    >
      <Text maxFontSizeMultiplier={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{kpi.label}</Text>
      <Text testID={`${id}-value`} maxFontSizeMultiplier={2} style={{ color: kpi.value !== null ? levelColor : theme.textMuted, fontSize: font.xl, fontWeight: '800' }}>{figure}</Text>
      {reason ? <Text testID={`${id}-reason`} maxFontSizeMultiplier={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{reason}</Text> : null}
      {hiddenNote ? <Text testID={`${id}-hidden`} maxFontSizeMultiplier={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{hiddenNote}</Text> : null}
      {base ? <Text testID={`${id}-base`} maxFontSizeMultiplier={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{base}</Text> : null}
      {change ? (
        <Text testID={`${id}-change`} maxFontSizeMultiplier={2} style={{ color: changeColor, fontSize: font.sm, fontWeight: '600' }}>{`${change.up ? '▲' : '▼'} ${change.text}`}</Text>
      ) : before ? (
        <Text testID={`${id}-previous`} maxFontSizeMultiplier={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{before}</Text>
      ) : webOnly ? (
        <Text testID={`${id}-previous-web`} maxFontSizeMultiplier={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{webOnly}</Text>
      ) : null}
      {late ? <Text testID={`${id}-late`} maxFontSizeMultiplier={2} style={{ color: theme.textMuted, fontSize: font.sm }}>{late}</Text> : null}
    </View>
  );
}
