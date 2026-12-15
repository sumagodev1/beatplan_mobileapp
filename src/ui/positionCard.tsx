/**
 * PHASE5_CONTRACT §9: the signed-in user's position in the hierarchy (Profile). Reads only the `hierarchy` summary
 * stored with the bootstrap (works offline); no tree download. Level labels and node names are tenant data; the
 * words "Position" / "Territory" follow tenant terminology ({{position}} / {{territory}}).
 */
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { HierarchyPosition, HierarchySummary, Labels } from '../core/api/contracts';
import { Body, Card, Divider, ListRow } from './components';
import { font, useTheme } from './theme';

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
        <Body muted testID={`position-${kind}-path`}>
          {t('hierarchy.path', { path: path.join(SEPARATOR) })}
        </Body>
      ) : null}
    </View>
  );
}

/** Nothing for a server / cached bootstrap without the summary (before Phase 5). */
export function PositionCard({ hierarchy }: { hierarchy: HierarchySummary | null | undefined }) {
  const { t } = useTranslation();
  const theme = useTheme();
  if (!hierarchy) return null;
  const { reporting, territory } = hierarchy;
  return (
    <Card testID="position-card">
      <Text accessibilityRole="header" style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase' }}>
        {t('hierarchy.title')}
      </Text>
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
    </Card>
  );
}
