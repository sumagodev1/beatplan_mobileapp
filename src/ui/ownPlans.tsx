/** PHASE10 §11.9.1 — my own daily plans on "My plan": write one, and the ones I made with their state. */
import { router } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { repos, useApp, useOrgToday } from '../core/app';
import { canPlanOwnDay, canViewPlans } from '../core/authz';
import { addDays } from '../core/calendar';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { DROPPED_KEEP_DAYS, DROPPED_OWN_PLAN, cancelText, droppedNotes, droppedOf, ownDayPlans, type DroppedPlan } from '../core/ownPlan';
import { isLiveItem } from '../core/plans';
import { label } from '../core/workflow/workflow';
import { formatDay } from '../i18n';
import { Body, Button, Card, Pill, Row, SectionLabel } from './components';
import { useLocalQuery } from './hooks';
import { spacing } from './theme';

const AHEAD_DAYS = 120;

/** Why the plan is gone, and the weekly plan that took its place when the server names one. */
export function DroppedWhy({ plan, testID }: { plan: DroppedPlan; testID: string }) {
  const { t } = useTranslation();
  const mayView = useApp((s) => canViewPlans(s.bootstrap));
  const why = cancelText(plan.reason, plan.status);
  return (
    <>
      <Body>{t(why.key, why.params)}</Body>
      {plan.weekPlanId && mayView ? <Button testID={testID} variant="secondary" icon="calendar" title={t('plan.viewWeek')} onPress={() => router.push('/(app)/plans')} /> : null}
    </>
  );
}

export function OwnDayPlans() {
  const { t, i18n } = useTranslation();
  const today = useOrgToday();
  const allowed = useApp((s) => canPlanOwnDay(s.bootstrap));
  const { data } = useLocalQuery(async () => {
    if (!allowed) return null;
    const since = addDays(today, -DROPPED_KEEP_DAYS);
    const all = await repos.plans.overlapping(since, addDays(today, AHEAD_DAYS));
    const zone = orgTimeZone(useApp.getState().bootstrap);
    // Over: still here (its day passed, the server has not cancelled it yet) or already removed by the sync.
    const dropped = [
      ...all.flatMap((p) => droppedOf(p, today) ?? []),
      ...droppedNotes(await repos.fieldRecords.list(DROPPED_OWN_PLAN), since, (at) => orgDayOf(zone, new Date(at))),
    ];
    return { plans: ownDayPlans(all, today), dropped };
  }, [today, allowed]);
  if (!allowed) return null;
  return (
    <View testID="own-day-plans" style={{ gap: spacing.sm }}>
      <Button testID="own-day-plan-new" variant="secondary" icon="add" title={t('fieldScreens.plan.title')} onPress={() => router.push('/(app)/day-plan')} />
      {data?.plans.length || data?.dropped.length ? <SectionLabel text={t('fieldScreens.plan.mine')} /> : null}
      {data?.dropped.map((p) => (
        <Card key={p.id} testID={`own-day-plan-dropped-${p.id}`}>
          <Body style={{ fontWeight: '700' }}>{formatDay(p.date, i18n.language)}</Body>
          <DroppedWhy plan={p} testID={`own-day-plan-dropped-week-${p.id}`} />
        </Card>
      ))}
      {data?.plans.map((p) => {
        const day = formatDay(p.periodStart, i18n.language);
        const state = label(p.statusLabels ?? undefined, i18n.language, p.status);
        const waiting = p.pendingApproval ? t('plan.upcoming.waiting') : null;
        const stops = t('plan.stops', { count: p.items.filter(isLiveItem).length });
        return (
          <Card key={p.id} testID={`own-day-plan-${p.id}`} accessibilityLabel={[day, state, waiting, stops].filter(Boolean).join(', ')} onPress={() => router.push({ pathname: '/(app)/day-plan', params: { id: p.id } })}>
            <Row style={{ flexWrap: 'wrap' }}>
              <Body style={{ fontWeight: '700' }}>{day}</Body>
              <Pill tone={p.statusCategory === 'CANCELLED' ? 'danger' : p.statusCategory === 'OPEN' ? 'neutral' : 'success'} label={state} />
              {waiting ? <Pill tone="warning" label={waiting} /> : null}
            </Row>
            <Body muted>{stops}</Body>
          </Card>
        );
      })}
    </View>
  );
}
