/**
 * "My plan" for the week on the Today tab (PHASE8 §3), read-only and offline: each day of the organization's week with
 * its plan in sequence — the published daily plan when there is one, else the weekly plan's items for that day
 * (marked "not published yet"). Every item shows its source badge and history. Holidays / weekly offs from the
 * calendar. "Request a change" opens the change request (online, permission + policy).
 */
import { useMemo } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday } from '../core/app';
import { canRequestPlanChange } from '../core/authz';
import { dayInfo, localizedName, parseCalendar, parseOrgSettings, weekOf } from '../core/calendar';
import { MASTER_LIST } from '../core/masterLists';
import { sourceBadge, weekPlan, type DayPlan, type PlanItem } from '../core/plans';
import { label } from '../core/workflow/workflow';
import { formatClock, formatDay } from '../i18n';
import { Button, Card, Empty, ErrorView, Loading, Pill, Row } from './components';
import { useMasters } from './customers';
import { useLocalQuery } from './hooks';
import { Icon } from './icons';
import { PLAN_LISTS, PlanHistoryLine, PlanSourceBadge, usePlanHistoryText } from './plans';
import { font, radius, spacing, useTheme } from './theme';

/** Item states worth a pill on the week (PLANNED = the default, moved-away states are not on the day). */
const STATE_TONE: Partial<Record<PlanItem['state'], 'success' | 'danger' | 'warning'>> = { EXECUTED: 'success', MISSED: 'danger', PENDING: 'warning' };

type Row_ = { kind: 'day'; key: string; date: string; plan: DayPlan } | { kind: 'item'; key: string; item: PlanItem; onPhone: boolean };

export function WeekPlan() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const syncing = useApp((s) => s.syncing);
  const online = useApp((s) => s.online);
  const mayChange = useApp((s) => canRequestPlanChange(s.bootstrap));
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const rawCal = useApp((s) => s.bootstrap?.calendar);
  const settings = useMemo(() => parseOrgSettings(rawSettings), [rawSettings]);
  const cal = useMemo(() => parseCalendar(rawCal), [rawCal]);
  const today = useOrgToday();
  const week = useMemo(() => weekOf(today, settings?.weekStart ?? 'MON'), [today, settings]);
  const masters = useMasters(PLAN_LISTS);
  const historyText = usePlanHistoryText(masters.labelOf);
  const { data, loading, error, reload } = useLocalQuery(async () => {
    const plans = await repos.plans.overlapping(week[0]!, week[6]!);
    const days = weekPlan(plans, week);
    const visitIds = days.flatMap((d) => d.plan?.items.map((i) => i.visitId).filter((v): v is string => !!v) ?? []);
    const onPhone = new Set<string>();
    for (const id of visitIds) if (await repos.visits.get(id)) onPhone.add(id);
    return { days, onPhone, any: plans.length > 0 };
  }, [week.join(',')]);

  const rows: Row_[] = useMemo(() => {
    const out: Row_[] = [];
    for (const d of data?.days ?? []) {
      out.push({ kind: 'day', key: `d:${d.date}`, date: d.date, plan: d.plan });
      for (const item of d.plan?.items ?? []) out.push({ kind: 'item', key: `i:${item.id}`, item, onPhone: !!item.visitId && !!data?.onPhone.has(item.visitId) });
    }
    return out;
  }, [data]);

  if (loading) return <View style={{ padding: spacing.lg }}><Loading variant="list" /></View>;
  if (error) return <ErrorView message={t('common.loadFailed')} onRetry={reload} />;

  const changeButton = mayChange && data?.any ? (
    <View style={{ gap: spacing.xs }}>
      <Button
        testID="plan-change-open"
        variant="secondary"
        icon="edit"
        title={t('plan.change.open')}
        disabled={!online}
        onPress={() => router.push('/(app)/plan-change')}
      />
      {!online ? <Text style={{ color: theme.textMuted, fontSize: font.sm, textAlign: 'center' }}>{t('plan.change.needsOnline')}</Text> : null}
    </View>
  ) : undefined;

  return (
    <FlatList
      testID="week-plan"
      data={data?.any ? rows : []}
      keyExtractor={(r) => r.key}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
      initialNumToRender={14}
      windowSize={7}
      refreshControl={<RefreshControl refreshing={syncing} onRefresh={() => void actions.syncNow(true)} tintColor={theme.primary} colors={[theme.primary]} />}
      ListHeaderComponent={changeButton}
      ListEmptyComponent={<Empty icon="calendar" message={t('plan.emptyWeek')} />}
      ListFooterComponent={data?.any ? <Text style={{ color: theme.textMuted, fontSize: font.sm, textAlign: 'center', marginTop: spacing.md }}>{t('plan.readOnly')}</Text> : undefined}
      renderItem={({ item: r }) => {
        if (r.kind === 'day') {
          const info = dayInfo(r.date, settings, cal);
          const off = info.holiday ? localizedName(info.holiday, i18n.language) : info.weeklyOff ? t('plan.weeklyOff') : null;
          const p = r.plan;
          return (
            <View testID={`plan-day-${r.date}`} accessibilityRole="header" style={{ marginTop: spacing.sm, gap: spacing.xs }}>
              <Row style={{ flexWrap: 'wrap', gap: spacing.sm }}>
                <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{formatDay(r.date, i18n.language)}</Text>
                {r.date === today ? <Pill tone="primary" label={t('plan.today')} /> : null}
                {p ? <Pill tone={p.published ? 'success' : 'neutral'} label={p.published ? t('plan.published') : t('plan.notPublished')} /> : null}
                {p?.plan.status ? <Pill label={label(p.plan.statusLabels ?? undefined, i18n.language, p.plan.status)} /> : null}
              </Row>
              <Text style={{ color: theme.textMuted, fontSize: font.sm }}>
                {[off, p ? t('plan.stops', { count: p.items.length }) : t('plan.noPlanDay')].filter(Boolean).join(' · ')}
              </Text>
            </View>
          );
        }
        const it = r.item;
        const history = historyText(it);
        const badge = sourceBadge(it);
        const purpose = it.purpose ? masters.labelOf(MASTER_LIST.visitPurpose, it.purpose) : null;
        const priority = it.priority ? masters.labelOf(MASTER_LIST.priority, it.priority) : null;
        const window = it.timeFrom ? [formatClock(it.timeFrom, i18n.language), it.timeTo ? formatClock(it.timeTo, i18n.language) : null].filter(Boolean).join('–') : null;
        const a11y = [it.sequence !== null ? t('beat.sequence', { n: it.sequence }) : null, it.customerName ?? it.title ?? '—', badge ? t(badge.key) : null, history].filter(Boolean).join(', ');
        const customerId = it.customerId;
        const open = r.onPhone ? () => router.push(`/(app)/visit/${it.visitId}`) : customerId ? () => router.push({ pathname: '/(app)/customer/[id]', params: { id: customerId } }) : undefined;
        const name = it.customerName ?? it.title ?? (it.itemType === 'ACTIVITY' ? t('plan.activity') : t('beat.customerNotOnPhone'));
        return (
          <Card testID={`plan-item-${it.id}`} onPress={open} accessibilityLabel={a11y}>
            <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
              <View style={{ width: 36, height: 36, borderRadius: radius.md, backgroundColor: theme.primaryBg, alignItems: 'center', justifyContent: 'center' }}>
                {it.sequence !== null ? <Text style={{ color: theme.primaryText, fontWeight: '800', fontSize: font.sm }}>{it.sequence}</Text> : <Icon name="visit" size={16} color={theme.primaryText} />}
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text numberOfLines={2} style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{name}</Text>
                {window ? <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{window}</Text> : null}
              </View>
              {open ? <Icon name="chevronRight" size={16} color={theme.textMuted} /> : null}
            </Row>
            <Row style={{ flexWrap: 'wrap', marginLeft: 48 }}>
              <PlanSourceBadge item={it} testID={`plan-source-${it.id}`} />
              {STATE_TONE[it.state] ? <Pill testID={`plan-state-${it.id}`} tone={STATE_TONE[it.state]} label={t(`plan.state.${it.state}`)} /> : null}
              {purpose ? <Pill label={purpose} /> : null}
              {priority ? <Pill tone="warning" icon="flag" label={priority} /> : null}
            </Row>
            {history ? <View style={{ marginLeft: 48 }}><PlanHistoryLine text={history} testID={`plan-history-${it.id}`} /></View> : null}
          </Card>
        );
      }}
    />
  );
}
