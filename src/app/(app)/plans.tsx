import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useApp } from '../../core/app';
import { canViewPlans } from '../../core/authz';
import { Screen, ScreenHeader } from '../../ui/components';
import { goHome, ModuleGate } from '../../ui/moduleGate';
import { AllowedGate } from '../../ui/permissionGate';
import { WeekPlan } from '../../ui/weekPlan';

/**
 * "My plan" (server drawer item `plans`, route `plans`; review M14): the week plan on its own screen — the same view as
 * the Beat tab's "My plan" segment, read-only and offline, with the week in figures and the change request entry.
 * Needs module beat_planning and gate `mobile.plans`.
 */
export default function PlansRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewPlans(s.bootstrap));
  // `week` = a day of the week to open (YYYY-MM-DD); `plan` = id of one of my weekly plans (a notification).
  const { week, plan } = useLocalSearchParams<{ week?: string; plan?: string }>();
  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  return (
    <ModuleGate module="beat_planning">
      <AllowedGate allowed={allowed} title={t('plan.weekTitle')}>
        <Screen testID="plans-screen" scroll={false} padded={false} header={<ScreenHeader title={t('plan.weekTitle')} onBack={goBack} backTestID="plans-back" />}>
          <WeekPlan key={`${week}:${plan}`} at={{ week, plan }} />
        </Screen>
      </AllowedGate>
    </ModuleGate>
  );
}
