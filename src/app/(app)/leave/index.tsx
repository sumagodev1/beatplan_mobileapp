import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { Alert, RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { canUseLeave } from '../../../core/authz';
import { leaveRequestSchema, parseWith, type LeaveRequestRecord } from '../../../core/fieldwork/contract';
import { canCancelLeave, leaveYearLabel, type LocalSyncInfo } from '../../../core/fieldwork/views';
import { codeWords, hasLabel, label } from '../../../core/workflow/workflow';
import { MASTER_LIST } from '../../../core/masterLists';
import { useMasters } from '../../../ui/customers';
import { formatDecimal, formatDate } from '../../../i18n';
import { Body, Button, Card, CtaBar, Empty, ErrorView, Loading, Row, Screen, ScreenHeader, SectionLabel, StatTile } from '../../../ui/components';
import { AsOfNotice, RecordSyncState, StatusPill, useCachedRead } from '../../../ui/fieldwork';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * PHASE9 §11.4 leave workflow system states (contract-fixed, like sync statuses): the owner cancels a PENDING request
 * any time and an APPROVED one before its first day. Labels come from the record (tenant workflow).
 */
const LEAVE_PENDING = ['PENDING'] as const;
const LEAVE_APPROVED = ['APPROVED'] as const;

/**
 * Leave (PHASE10 §1.2 #24, MB-24): balances per type (`GET /mobile/leave`, last copy kept offline), my requests
 * (pull `leave` + the ones queued on this phone) with cancel, and "Apply". Requests and cancels queue offline.
 */
export default function LeaveRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseLeave(s.bootstrap));
  return (
    <ModuleGate module="attendance">
      <AllowedGate allowed={allowed} title={t('leave.title')}>
        <Leave />
      </AllowedGate>
    </ModuleGate>
  );
}

function Leave() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const today = useOrgToday();
  const online = useApp((s) => s.online);
  const view = useCachedRead(() => actions.myLeave(), []);
  const local = useLocalQuery(() => actions.fieldRecordsWithSync('leave_request'), []);
  const [cancelling, setCancelling] = useState<string | null>(null);

  const requests = useMemo(
    () =>
      (local.data ?? [])
        .map(({ row, sync }) => ({ r: parseWith(leaveRequestSchema, row.record), sync }))
        .filter((x): x is { r: LeaveRequestRecord; sync: LocalSyncInfo | null } => !!x.r)
        .sort((a, b) => (a.r.fromDate < b.r.fromDate ? 1 : -1)),
    [local.data],
  );
  // Simulator round 4 L4: the request's own labels, else the server's list of types, else the phone's leave-type master
  // (a retired type too), else the code as words — never the raw code ("CASUAL").
  const masters = useMasters(useMemo(() => [MASTER_LIST.leaveType], []));
  const typeName = (code: string, labels?: Record<string, string> | null) => {
    if (hasLabel(labels, i18n.language)) return label(labels, i18n.language, code);
    const listed = view.data?.types.find((x) => x.code === code)?.labels;
    if (hasLabel(listed, i18n.language)) return label(listed, i18n.language, code);
    const m = masters.labelOf(MASTER_LIST.leaveType, code);
    return m && m !== code ? m : codeWords(code);
  };

  const cancel = (r: LeaveRequestRecord) =>
    Alert.alert(t('leave.cancelTitle'), t('leave.cancelBody', { from: formatDate(r.fromDate, i18n.language), to: formatDate(r.toDate, i18n.language) }), [
      { text: t('common.no'), style: 'cancel' },
      {
        text: t('leave.cancelConfirm'),
        style: 'destructive',
        onPress: () => {
          setCancelling(r.id);
          void actions.cancelLeave(r.id).finally(() => setCancelling(null));
        },
      },
    ]);

  let balances;
  if (view.loading && !view.data) balances = <Loading variant="dashboard" count={1} />;
  else if (!view.data && !online) balances = <Body muted testID="leave-balances-offline">{t('leave.balancesOffline')}</Body>;
  else if (!view.data && view.error) balances = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else if (!view.data?.balances.length) balances = <Body muted testID="leave-balances-empty">{t('leave.noBalances')}</Body>;
  else {
    balances = (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }} testID="leave-balances">
        {view.data.balances.map((b) => (
          <View key={b.typeCode} style={{ flexBasis: '47%', flexGrow: 1 }}>
            <StatTile testID={`leave-balance-${b.typeCode}`} icon="leave" value={formatDecimal(b.available, i18n.language)} label={t('leave.availableOf', { type: typeName(b.typeCode, b.typeLabels) })} tone={b.available <= 0 ? 'warning' : 'primary'} />
          </View>
        ))}
      </View>
    );
  }

  return (
    <Screen
      testID="leave-screen"
      scroll={false}
      padded={false}
      header={<ScreenHeader title={t('leave.title')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="leave-back" />}
      footer={<CtaBar testID="leave-apply" icon="add" title={t('leave.apply')} subtitle={online ? null : t('leave.applyOffline')} onPress={() => router.push('/(app)/leave/new')} />}
    >
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={view.loading && !!view.data} onRefresh={() => void view.reload()} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        <SectionLabel
          text={t('leave.balances', {
            // review of 6a1e12d (8): "2026–27" when the leave year starts after January, as on the request screen
            year: view.data ? leaveYearLabel(view.data.year, view.data.balances.find((b) => b.yearStartMonth)?.yearStartMonth ?? view.data.policy.yearStartMonth ?? 1) : today.slice(0, 4),
          })}
        />
        {balances}
        <AsOfNotice testID="leave-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <SectionLabel text={t('leave.requests')} />
        {local.loading && !local.data ? (
          <Loading variant="list" count={2} />
        ) : !requests.length ? (
          <Empty icon="leave" message={t('leave.empty')} />
        ) : (
          requests.map(({ r, sync }) => {
            const cancellable = !!r.status && !sync?.status && canCancelLeave(r, today, LEAVE_PENDING, LEAVE_APPROVED);
            return (
              <Card key={r.id} testID={`leave-request-${r.id}`}>
                <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <Body>{typeName(r.typeCode, r.typeLabels)}</Body>
                  {r.status ? <StatusPill code={r.status} labels={r.statusLabels} testID={`leave-request-${r.id}-status`} /> : null}
                </Row>
                <Body muted>
                  {r.fromDate === r.toDate ? formatDate(r.fromDate, i18n.language) : t('leave.range', { from: formatDate(r.fromDate, i18n.language), to: formatDate(r.toDate, i18n.language) })}
                  {r.days ? ` · ${t('leave.days', { count: r.days, n: formatDecimal(r.days, i18n.language) })}` : ''}
                </Body>
                {r.reason ? <Body muted>{r.reason}</Body> : null}
                {r.decisionComment ? (
                  <Body muted testID={`leave-request-${r.id}-decision`}>{r.decidedByName ? t('correction.decision', { name: r.decidedByName, comment: r.decisionComment }) : r.decisionComment}</Body>
                ) : null}
                <RecordSyncState sync={sync} actionLabel={(a) => t(`leave.action.${a}`, { defaultValue: a })} testID={`leave-request-${r.id}-sync`} />
                {cancellable ? (
                  <Button testID={`leave-cancel-${r.id}`} variant="ghost" title={t('leave.cancel')} loading={cancelling === r.id} onPress={() => cancel(r)} />
                ) : null}
              </Card>
            );
          })
        )}
      </ScrollView>
    </Screen>
  );
}
