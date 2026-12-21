import { useState } from 'react';
import { router } from 'expo-router';
import { RefreshControl, ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useApp, useOrgToday } from '../../core/app';
import { canViewTargets } from '../../core/authz';
import type { TargetPeriodKind } from '../../core/targets';
import { formatDate, formatDateTime } from '../../i18n';
import { Body, Choice, Empty, ErrorView, Loading, Screen, ScreenHeader } from '../../ui/components';
import { useErrorText } from '../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../ui/moduleGate';
import { AllowedGate } from '../../ui/permissionGate';
import { TargetRowCard, useMyTargets } from '../../ui/targets';
import { spacing, useTheme } from '../../ui/theme';

/**
 * My targets (PHASE8 §3/§4), read-only: Target / Planned / Actual / Gap / Achievement per target type for the current
 * month or week. Fetched online; offline the copy kept on the phone is shown with its "as of" time. Needs module
 * `targets` and the target view permission.
 */
export default function TargetsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewTargets(s.bootstrap));
  return (
    <ModuleGate module="targets">
      <AllowedGate allowed={allowed} title={t('targets.title')}>
        <Targets />
      </AllowedGate>
    </ModuleGate>
  );
}

function Targets() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const [kind, setKind] = useState<TargetPeriodKind>('MONTH');
  const { cached, error, loading, reload } = useMyTargets(kind);
  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const data = cached?.data ?? null;
  const today = useOrgToday();
  // A kept copy of a period that already ended (offline at a month / week change) is labelled, never shown as current.
  const stale = !!data && (data.periodEnd < today || data.periodStart > today);

  let body;
  if (loading && !data) body = <Loading variant="list" />;
  else if (!data && !online) body = <Empty icon="offline" message={t('targets.offlineEmpty')} />;
  else if (!data && error) body = <ErrorView message={errorText(error)} onRetry={() => void reload()} />;
  else if (!data || !data.items.length) body = <Empty icon="target" message={t('targets.empty')} />;
  else {
    body = (
      <>
        <Body muted testID="targets-period">{t('targets.period', { from: formatDate(data.periodStart, i18n.language), to: formatDate(data.periodEnd, i18n.language) })}</Body>
        {stale ? <InfoNotice testID="targets-stale" title={t('targets.stale')} /> : null}
        {data.items.map((r) => <TargetRowCard key={r.typeCode} row={r} testID={`target-row-${r.typeCode}`} />)}
        {(!online || error) && cached ? (
          <InfoNotice testID="targets-as-of" title={t('targets.asOf', { time: formatDateTime(cached.fetchedAt, i18n.language) })} />
        ) : null}
        <Body muted>{t('targets.readOnly')}</Body>
      </>
    );
  }

  return (
    <Screen testID="targets-screen" scroll={false} padded={false} header={<ScreenHeader title={t('targets.title')} onBack={goBack} backTestID="targets-back" />}>
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={loading && !!data} onRefresh={() => void reload()} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        <Choice
          hideLabel
          label={t('targets.periodKind')}
          testIDPrefix="targets-kind"
          value={kind}
          onChange={(v) => setKind(v as TargetPeriodKind)}
          options={[
            { value: 'MONTH', label: t('targets.month') },
            { value: 'WEEK', label: t('targets.week') },
          ]}
        />
        {body}
      </ScrollView>
    </Screen>
  );
}
