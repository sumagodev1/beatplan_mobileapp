/**
 * Plan item pieces shared by Today, the week plan and the visit screen (PHASE8 §3): the source badge (carried
 * forward / pending / reassigned) and the history line ("Carried from Tue, 12 Dec · Shop closed"). Reason labels come
 * from the record when the server resolved them, else from the offline `missed_reason` master.
 */
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { historyOf, sourceBadge, type PlanItem } from '../core/plans';
import { label } from '../core/workflow/workflow';
import { MASTER_LIST } from '../core/masterLists';
import { formatDay } from '../i18n';
import { Pill } from './components';
import { Icon } from './icons';
import { font, spacing, useTheme } from './theme';

export const PLAN_LISTS = [MASTER_LIST.missedReason, MASTER_LIST.visitPurpose, MASTER_LIST.priority] as const;
type LabelOf = (list: string, code: string | null | undefined) => string | null;

export function PlanSourceBadge({ item, testID }: { item: Pick<PlanItem, 'source'>; testID?: string }) {
  const { t } = useTranslation();
  const b = sourceBadge(item);
  if (!b) return null;
  return <Pill testID={testID} tone={b.tone} icon="history" label={t(b.key)} />;
}

/** The history sentence of an item (null when the item has no earlier life). */
export function usePlanHistoryText(labelOf: LabelOf) {
  const { t, i18n } = useTranslation();
  return (item: Pick<PlanItem, 'source' | 'origin'>): string | null => {
    const h = historyOf(item);
    if (!h) return null;
    const reason = h.reasonLabels && Object.keys(h.reasonLabels).length ? label(h.reasonLabels, i18n.language, h.reasonCode ?? '') : h.reasonCode ? labelOf(MASTER_LIST.missedReason, h.reasonCode) : null;
    const parts = [t(h.key, { day: formatDay(h.date, i18n.language), person: h.person ?? '' })];
    if (reason) parts.push(reason);
    if (h.remark) parts.push(h.remark);
    if (h.count > 1 && item.source === 'CARRY_FORWARD') parts.push(t('plan.history.times', { count: h.count }));
    return parts.join(' · ');
  };
}

export function PlanHistoryLine({ text, testID }: { text: string | null; testID?: string }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <View testID={testID} style={{ flexDirection: 'row', gap: spacing.xs, alignItems: 'flex-start' }}>
      <Icon name="history" size={13} color={theme.textMuted} />
      <Text style={{ flex: 1, color: theme.textMuted, fontSize: font.sm }}>{text}</Text>
    </View>
  );
}
