import { useMemo } from 'react';
import { router } from 'expo-router';
import { FlatList, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../core/app';
import { parseOrgSettings } from '../../../core/calendar';
import { canSubmitExpenses, canViewExpenses } from '../../../core/authz';
import { expenseClaimSchema, parseWith, type ExpenseClaimRecord } from '../../../core/fieldwork/contract';
import type { LocalSyncInfo } from '../../../core/fieldwork/views';
import { formatDate, formatMoney } from '../../../i18n';
import { Body, Card, CtaBar, Empty, ErrorView, IconChip, Loading, Pill, Row, Screen, ScreenHeader } from '../../../ui/components';
import { RecordSyncState, StatusPill } from '../../../ui/fieldwork';
import { useLocalQuery } from '../../../ui/hooks';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing } from '../../../ui/theme';

/**
 * My expense claims (PHASE10 §1.2 #23): pulled `expenses` records + drafts made on this phone, newest period first,
 * with total, status and violations. "New claim" opens the editor; everything works offline.
 */
export default function ExpensesRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewExpenses(s.bootstrap));
  return (
    <ModuleGate module="expenses">
      <AllowedGate allowed={allowed} title={t('expenses.title')}>
        <Claims />
      </AllowedGate>
    </ModuleGate>
  );
}

function Claims() {
  const { t, i18n } = useTranslation();
  const canWrite = useApp((s) => canSubmitExpenses(s.bootstrap));
  // Simulator round 6 L3: a claim without its own currency yet shows the organization's (what the server gives it).
  const orgCurrency = useApp((s) => parseOrgSettings(s.bootstrap?.orgSettings)?.currency ?? null);
  const { data, loading, error, reload } = useLocalQuery(() => actions.fieldRecordsWithSync('expense_claim'), []);
  const claims = useMemo(
    () =>
      (data ?? [])
        .map(({ row, sync }) => ({ c: parseWith(expenseClaimSchema, row.record), sync }))
        .filter((x): x is { c: ExpenseClaimRecord; sync: LocalSyncInfo | null } => !!x.c)
        .sort((a, b) => (a.c.periodTo < b.c.periodTo ? 1 : -1)),
    [data],
  );

  let body;
  if (loading && !data) body = <Loading variant="list" />;
  else if (error && !data) body = <ErrorView message={t('errors.UNKNOWN')} onRetry={reload} />;
  // Simulator round 5 L7: at the largest text (offline banner shown) the empty state scrolls instead of overlapping it.
  else if (!claims.length) body = <ScrollView contentContainerStyle={{ flexGrow: 1 }}><Empty icon="receipt" message={t('expenses.empty')} /></ScrollView>;
  else {
    body = (
      <FlatList
        testID="expenses-list"
        data={claims}
        keyExtractor={(x) => x.c.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        renderItem={({ item: { c, sync } }) => (
          <Card testID={`claim-${c.id}`} onPress={() => router.push({ pathname: '/(app)/expenses/[id]', params: { id: c.id } })} accessibilityLabel={c.title ?? c.number ?? t('expenses.claim')}>
            <Row>
              <IconChip name="receipt" size={40} />
              <View style={{ flex: 1, gap: spacing.xs }}>
                <Body>{c.title || c.number || t('expenses.untitled')}</Body>
                <Body muted>{t('expenses.period', { from: formatDate(c.periodFrom, i18n.language), to: formatDate(c.periodTo, i18n.language) })}</Body>
              </View>
              <Body testID={`claim-${c.id}-total`}>{formatMoney(c.totalAmount, c.currency ?? orgCurrency, i18n.language)}</Body>
            </Row>
            <Row style={{ flexWrap: 'wrap' }}>
              {c.status ? <StatusPill code={c.status} labels={c.statusLabels} category={c.statusCategory} testID={`claim-${c.id}-status`} /> : null}
              <Pill label={t('expenses.items', { count: c.itemCount })} />
              {c.violationCount ? <Pill tone="warning" icon="warning" label={t('expenses.violations', { count: c.violationCount })} /> : null}
            </Row>
            <RecordSyncState sync={sync} actionLabel={(a) => t(`expenses.action.${a}`, { defaultValue: a })} testID={`claim-${c.id}-sync`} />
          </Card>
        )}
      />
    );
  }

  return (
    <Screen
      testID="expenses-screen"
      scroll={false}
      padded={false}
      header={<ScreenHeader title={t('expenses.title')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="expenses-back" />}
      footer={canWrite ? <CtaBar testID="expenses-new" icon="add" title={t('expenses.new')} onPress={() => router.push({ pathname: '/(app)/expenses/[id]', params: { id: 'new' } })} /> : undefined}
    >
      {body}
    </Screen>
  );
}
