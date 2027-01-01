/**
 * My targets pieces (PHASE8 §3/§4): one row per target type with Target / Planned / Actual / Gap / Achievement and a
 * progress bar, plus the hook that loads them (online, else the copy kept on the phone with its "as of" time).
 */
import { Spoken } from './spoken';
import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { parseOrgSettings } from '../core/calendar';
import { barPercent, formatAchievement, formatTargetValue, mostAllowed, progressOf, rowTone, shownFigures, type CachedTargets, type KpiLimits, type MyTargetRow, type TargetPeriodKind } from '../core/targets';
import { MASTER_LIST } from '../core/masterLists';
import { label } from '../core/workflow/workflow';
import { LOCALE_TAG, isSupported } from '../i18n';
import { Card, Pill, Row } from './components';
import { useMasters } from './customers';
import { useCachedRead } from './fieldwork';
import { useLocalQuery } from './hooks';
import { font, radius, spacing, useTheme } from './theme';

/**
 * Like every kept read: an answer the person no longer waits for never replaces the newer one (`useCachedRead`). Until the
 * first answer (a busy server is asked twice) the copy on the phone is shown: `waiting`.
 */
export function useMyTargets(kind: TargetPeriodKind) {
  const q = useCachedRead(() => actions.myTargets(kind), [kind]);
  const cached: CachedTargets | null = q.data && q.fetchedAt !== null ? { data: q.data, fetchedAt: q.fetchedAt, limits: q.cached?.limits ?? null } : null;
  const kept = useLocalQuery(() => actions.cachedTargets(kind), [kind]);
  const waiting = !cached && q.loading && kept.data?.data.periodKind === kind ? kept.data : null;
  return { cached, waiting, error: q.error, loading: q.loading, reload: q.reload };
}

/** The four figures of a target as they are read together, and its achievement. */
export function useTargetFormat() {
  const { t, i18n } = useTranslation();
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const currency = useMemo(() => parseOrgSettings(rawSettings)?.currency ?? null, [rawSettings]);
  const tag = LOCALE_TAG[isSupported(i18n.language) ? i18n.language : 'en'];
  return {
    figures: (row: MyTargetRow) => {
      const s = shownFigures(row, row.unit);
      // as on the team figures: what is left is less than half a minute, and is said as that
      const underMinute = row.unit === 'DURATION' && row.gap !== null && row.gap > 0 && row.gap < 0.5;
      const text = (v: number | null) => formatTargetValue(v, row.unit, tag, currency, (k, o) => t(k, o), s.decimals);
      return { target: text(s.target), planned: text(s.planned), actual: text(s.actual), gap: underMinute ? t('insights.unit.underMinute') : text(s.gap) };
    },
    achievement: (pct: number | null) => formatAchievement(pct, tag),
  };
}

/** Name of a target type: the server's labels, else the offline `target_type` master, else the code. */
export function useTargetName() {
  const { i18n } = useTranslation();
  const masters = useMasters([MASTER_LIST.targetType]);
  return (row: Pick<MyTargetRow, 'typeCode' | 'typeLabels'>) =>
    row.typeLabels && Object.keys(row.typeLabels).length ? label(row.typeLabels, i18n.language, row.typeCode) : (masters.labelOf(MASTER_LIST.targetType, row.typeCode) ?? row.typeCode);
}

export function TargetRowCard({ row, limits, testID }: { row: MyTargetRow; limits?: readonly KpiLimits[] | null; testID?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const fmt = useTargetFormat();
  const name = useTargetName()(row);
  const tone = rowTone(row, limits);
  // said in words, not by the colour alone
  const most = mostAllowed(row, limits) ? t('targets.mostAllowed') : null;
  const fill = progressOf(row.achievementPct);
  const barColor = tone === 'success' ? theme.success : tone === 'warning' ? theme.warning : tone === 'danger' ? theme.danger : theme.textMuted;
  const shown = fmt.figures(row);
  const cells: [string, string][] = [
    [t('targets.target'), shown.target],
    [t('targets.planned'), shown.planned],
    [t('targets.actual'), shown.actual],
    [t('targets.gap'), shown.gap],
  ];
  const pct = fmt.achievement(row.achievementPct);
  return (
    <Card testID={testID}>
      <Spoken testID={testID ? `${testID}-spoken` : undefined} label={[name, ...cells.map(([k, v]) => `${k} ${v}`), `${t('targets.achievement')} ${pct}`, row.partial ? t('insights.targetPartial') : row.hiddenPeople ? t('insights.hiddenPeopleGps') : null, most].filter(Boolean).join(', ')}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={{ flex: 1, color: theme.text, fontSize: font.md, fontWeight: '800' }}>{name}</Text>
        <Pill tone={tone === 'neutral' ? 'neutral' : tone} label={pct} testID={testID ? `${testID}-pct` : undefined} />
      </Row>
      <View
        testID={testID ? `${testID}-bar` : undefined}
        accessibilityRole="progressbar"
        accessibilityLabel={`${t('targets.achievement')} ${pct}`}
        accessibilityValue={row.achievementPct !== null ? { min: 0, max: 100, now: barPercent(fill), text: pct } : { text: pct }}
        style={{ height: 8, borderRadius: radius.pill, backgroundColor: theme.neutralBg, overflow: 'hidden' }}
      >
        <View style={{ width: `${barPercent(fill)}%`, height: 8, backgroundColor: barColor }} />
      </View>
      {row.partial ? (
        <Text testID={testID ? `${testID}-partial` : undefined} style={{ color: theme.textMuted, fontSize: font.sm }}>{t('insights.targetPartial')}</Text>
      ) : row.hiddenPeople ? (
        <Text testID={testID ? `${testID}-hidden` : undefined} style={{ color: theme.textMuted, fontSize: font.sm }}>{t('insights.hiddenPeopleGps')}</Text>
      ) : null}
      {most ? <Text testID={testID ? `${testID}-most` : undefined} style={{ color: theme.textMuted, fontSize: font.sm }}>{most}</Text> : null}
      <Row style={{ flexWrap: 'wrap', gap: spacing.md }}>
        {cells.map(([k, v]) => (
          <View key={k} style={{ minWidth: 70, gap: 2 }}>
            <Text style={{ color: theme.textMuted, fontSize: font.xs }}>{k}</Text>
            <Text style={{ color: theme.text, fontSize: font.sm, fontWeight: '700' }}>{v}</Text>
          </View>
        ))}
      </Row>
      </Spoken>
    </Card>
  );
}
