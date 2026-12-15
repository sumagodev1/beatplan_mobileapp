/**
 * PHASE5_CONTRACT §9: the signed-in user's position in the hierarchy (Profile). Reads only the `hierarchy` summary
 * stored with the bootstrap (works offline); no tree download. Level labels and node names are tenant data; the
 * words "Position" / "Territory" follow tenant terminology ({{position}} / {{territory}}).
 */
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { HierarchyPosition, HierarchySummary, Labels } from '../core/api/contracts';
import { formatDateTime } from '../i18n';
import { parseHierarchySummary } from '../core/hierarchy';
import { Body, Card, Divider, ListRow, SectionLabel } from './components';
import { font } from './theme';

/** A level label from the server: already resolved (string) or { en, hi, mr } (current language → English → any). */
export function levelText(label: string | Labels | null | undefined, lang: string): string {
  if (!label) return '';
  if (typeof label === 'string') return label;
  return label[lang as keyof Labels] || label.en || Object.values(label).find(Boolean) || '';
}

/** Names from the top of the tree down to the node itself (the server's breadcrumb may or may not end with it). */
export function positionPath(pos: HierarchyPosition): string[] {
  const crumbs = Array.isArray(pos.breadcrumb) ? pos.breadcrumb : [];
  const names = crumbs.map((c) => c.name);
  return crumbs[crumbs.length - 1]?.id === pos.nodeId ? names : [...names, pos.nodeName];
}

const SEPARATOR = ' › ';

function PositionRow({ pos, kind }: { pos: HierarchyPosition; kind: 'reporting' | 'territory' }) {
  const { t, i18n } = useTranslation();
  const level = levelText(pos.levelLabel, i18n.language);
  const path = positionPath(pos);
  return (
    <View style={{ gap: 4 }}>
      <ListRow
        testID={`position-${kind}`}
        icon={kind === 'reporting' ? 'building' : 'location'}
        title={pos.nodeName}
        value={t(`hierarchy.${kind}`, { level })}
      />
      {path.length > 1 ? (
        // Screen readers get one label with commas; the visual "›" separators are never read aloud.
        <Body muted testID={`position-${kind}-path`} accessibilityLabel={t('hierarchy.path', { path: path.join(', ') })}>
          {t('hierarchy.path', { path: path.join(SEPARATOR) })}
        </Body>
      ) : null}
    </View>
  );
}

/**
 * Nothing for a server / cached bootstrap without the summary (before Phase 5) or with a malformed one (review L14:
 * validated again here, never crashes). `asOf` is when the summary was fetched from the server (epoch ms, stored with
 * it): the summary is cached data, so the card says how fresh it is.
 */
export function PositionCard({ hierarchy, asOf }: { hierarchy: HierarchySummary | null | undefined; asOf?: number | null }) {
  const { t, i18n } = useTranslation();
  const summary = parseHierarchySummary(hierarchy);
  if (!summary) return null;
  const { reporting, territory } = summary;
  return (
    <Card testID="position-card">
      <SectionLabel text={t('hierarchy.title')} testID="position-card-title" />
      {reporting ? (
        <PositionRow pos={reporting} kind="reporting" />
      ) : (
        <View testID="position-not-placed" style={{ gap: 4 }}>
          <ListRow icon="info" title={t('hierarchy.notPlaced')} />
          <Body muted>{t('hierarchy.notPlacedHint')}</Body>
        </View>
      )}
      {territory ? (
        <>
          <Divider />
          <PositionRow pos={territory} kind="territory" />
        </>
      ) : null}
      {asOf ? (
        <Body muted testID="position-as-of" style={{ fontSize: font.xs, lineHeight: font.xs * 1.5 }}>
          {t('hierarchy.asOf', { time: formatDateTime(asOf, i18n.language) })}
        </Body>
      ) : null}
    </Card>
  );
}
