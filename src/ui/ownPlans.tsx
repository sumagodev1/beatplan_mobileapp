/** PHASE10 §11.9.1 — my own daily plans on "My plan": write one, and the ones I made with their state. */
import { router } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { repos, useApp, useOrgToday } from '../core/app';
import { canPlanOwnDay } from '../core/authz';
import { addDays } from '../core/calendar';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { DROPPED_KEEP_DAYS, DROPPED_OWN_PLAN, ownDayPlans, ownPlanPassed, passedNotes } from '../core/ownPlan';
import { isLiveItem } from '../core/plans';
import { label } from '../core/workflow/workflow';
import { formatDay } from '../i18n';
import { Body, Button, Card, Pill, Row, SectionLabel } from './components';
import { useLocalQuery } from './hooks';
import { spacing } from './theme';

const AHEAD_DAYS = 120;

export function OwnDayPlans() {
  const { t, i18n } = useTranslation();
  const today = useOrgToday();
  const allowed = useApp((s) => canPlanOwnDay(s.bootstrap));
  const { data } = useLocalQuery(async () => {
    if (!allowed) return null;
    const since = addDays(today, -DROPPED_KEEP_DAYS);
    const all = await repos.plans.overlapping(since, addDays(today, AHEAD_DAYS));
    const zone = orgTimeZone(useApp.getState().bootstrap);
    // Not approved in time: still here (the server has not cancelled it yet) or already removed by the sync.
    const passed = [
      ...all.filter((p) => ownPlanPassed(p, today)).map((p) => ({ id: p.id, date: p.periodStart })),
      ...passedNotes(await repos.fieldRecords.list(DROPPED_OWN_PLAN), since, (at) => orgDayOf(zone, new Date(at))),
    ];
    return { plans: ownDayPlans(all, today), passed };
  }, [today, allowed]);
  if (!allowed) return null;
  return (
    <View testID="own-day-plans" style={{ gap: spacing.sm }}>
      <Button testID="own-day-plan-new" variant="secondary" icon="add" title={t('fieldScreens.plan.title')} onPress={() => router.push('/(app)/day-plan')} />
      {data?.plans.length || data?.passed.length ? <SectionLabel text={t('fieldScreens.plan.mine')} /> : null}
      {data?.passed.map((p) => (
        <Card key={p.id} testID={`own-day-plan-passed-${p.id}`}>
          <Body style={{ fontWeight: '700' }}>{formatDay(p.date, i18n.language)}</Body>
          <Body muted>{t('fieldScreens.plan.dayPassed')}</Body>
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
