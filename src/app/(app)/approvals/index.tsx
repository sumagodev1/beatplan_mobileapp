import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../../core/app';
import { canViewApprovals } from '../../../core/authz';
import { approvalDisplay, approvalTitle, delegatedFrom, isPending, type InboxBox } from '../../../core/approvals';
import { formatDateTime } from '../../../i18n';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader } from '../../../ui/components';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing } from '../../../ui/theme';
import { approvalStatusLabel, approvalTransitionText, useApprovalText, useLegacyApprovalNotes } from '../../../ui/approvals';

/**
 * Approvals inbox (PHASE6_CONTRACT §11.6; BUILD_GUIDE MG-09 "Approvals"): requests waiting for me (`box=mine`) and the
 * ones I decide as a delegate (`box=delegated`). Readable offline from the phone's cache; deciding needs a connection
 * (F.7). Needs module `approvals` and the `approval.inbox.view` any-of set.
 */
export default function ApprovalsRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewApprovals(s.bootstrap));
  return (
    <ModuleGate module="approvals">
      <AllowedGate allowed={allowed} title={t('approvals.title')}>
        <ApprovalsInbox />
      </AllowedGate>
    </ModuleGate>
  );
}

function ApprovalsInbox() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const [box, setBox] = useState<InboxBox>('mine');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [fetchedOnce, setFetchedOnce] = useState(false);
  const { data, loading, error, reload } = useLocalQuery(() => repos.approvals.list(), []);
  const legacy = useLegacyApprovalNotes();
  const text = useApprovalText();

  const fetchInbox = useCallback(
    () =>
      actions.refreshApprovals().then((r) => {
        setRefreshError(r.ok ? null : r.error);
        setFetchedOnce(true);
      }),
    [],
  );
  const refresh = useCallback(async () => {
    setRefreshing(true);
    await fetchInbox();
    setRefreshing(false);
  }, [fetchInbox]);
  // Online (on open / after reconnect): fetch the server inbox into the phone's cache.
  useEffect(() => {
    if (online) void fetchInbox();
  }, [online, fetchInbox]);

  // Only what still waits (a request just decided here stays cached for its detail until the next refresh).
  const all = (data ?? []).filter(isPending);
  const shown = all.filter((a) => a.box === box);
  const counts = { mine: all.filter((a) => a.box === 'mine').length, delegated: all.filter((a) => a.box === 'delegated').length };
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));
  const header = (
    <ScreenHeader title={t('approvals.title')} subtitle={t('approvals.subtitle', { count: counts.mine + counts.delegated })} onBack={goBack} backTestID="approvals-back">
      <Choice
        label={t('approvals.boxLabel')}
        hideLabel
        testIDPrefix="approvals-box"
        value={box}
        onChange={(v) => setBox(v as InboxBox)}
        options={[
          { value: 'mine', label: t('approvals.boxMine', { count: counts.mine }) },
          { value: 'delegated', label: t('approvals.boxDelegated', { count: counts.delegated }) },
        ]}
      />
    </ScreenHeader>
  );

  let body;
  if (loading) body = <Loading variant="list" />;
  else if (error) body = <ErrorView message={t('common.loadFailed')} onRetry={reload} />;
  else if (!all.length && !online) body = <Empty icon="offline" message={t('approvals.offlineEmpty')} />;
  else if (!all.length && refreshError) body = <ErrorView message={errorText(refreshError)} onRetry={() => void refresh()} />;
  else if (!all.length && online && !fetchedOnce) body = <Loading variant="list" />;
  else
    body = (
      <FlatList
        testID="approvals-list"
        data={shown}
        keyExtractor={(a) => a.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} enabled={online} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            {legacy.notes.length ? (
              <Card testID="approvals-legacy-notes">
                <Body style={{ fontWeight: '700' }}>{t('approvals.legacy.title', { count: legacy.notes.length })}</Body>
                <Body>{t('approvals.legacy.body')}</Body>
                {legacy.notes.map((n) => (
                  <Body key={`${n.requestId}-${n.decidedAt}`} muted>
                    {t('approvals.legacy.item', { action: t(`approvals.action.${n.action}`, { defaultValue: n.action }), title: n.title ?? n.requestId.slice(0, 8), when: formatDateTime(n.decidedAt, i18n.language) })}
                  </Body>
                ))}
                <Button testID="approvals-legacy-dismiss" title={t('approvals.legacy.dismiss')} variant="secondary" onPress={() => void legacy.dismiss()} />
              </Card>
            ) : null}
            {!online ? <Body testID="approvals-offline" muted>{t('approvals.offlineReadOnly')}</Body> : null}
            {refreshError && all.length && online ? <Body testID="approvals-stale" muted>{errorText(refreshError)}</Body> : null}
          </View>
        }
        ListEmptyComponent={<Empty icon="approvals" message={box === 'mine' ? t('approvals.emptyMine') : t('approvals.emptyDelegated')} />}
        renderItem={({ item }) => {
          const from = delegatedFrom(item);
          return (
            <Card
              testID={`approval-${item.id}`}
              onPress={() => router.push({ pathname: '/(app)/approvals/[id]', params: { id: item.id } })}
              accessibilityLabel={`${text.title(item, approvalTitle(item, i18n.language))}, ${approvalTransitionText(t, approvalDisplay(item, i18n.language))}, ${item.requester.name}`}
              accessibilityHint={t('approvals.openHint')}
            >
              <Row>
                <Pill label={approvalStatusLabel(t, item.status)} tone="warning" />
                {item.step.overdue ? <Pill testID={`approval-${item.id}-overdue`} label={t('approvals.overdue')} tone="danger" /> : null}
                {from ? <Pill icon="person" label={t('approvals.delegatedFrom', { name: from.name })} tone="info" /> : null}
              </Row>
              <Body style={{ fontWeight: '700' }}>{text.title(item, approvalTitle(item, i18n.language))}</Body>
              {text.facts(item) ? <Body testID={`approval-${item.id}-facts`}>{text.facts(item)}</Body> : null}
              {item.amount ? <Body testID={`approval-${item.id}-amount`} style={{ fontWeight: '700' }}>{text.amount(item.amount)}</Body> : null}
              <Body testID={`approval-${item.id}-what`} muted>{approvalTransitionText(t, approvalDisplay(item, i18n.language))}</Body>
              <Body muted>{t('approvals.requestedBy', { name: item.requester.name || t('common.notAvailable'), when: formatDateTime(item.createdAt, i18n.language) })}</Body>
              {item.step.count > 1 ? <Body muted>{t('approvals.step', { n: item.step.index + 1, total: item.step.count })}</Body> : null}
              {item.step.dueAt ? <Body muted>{t('approvals.due', { when: formatDateTime(item.step.dueAt, i18n.language) })}</Body> : null}
            </Card>
          );
        }}
      />
    );

  return (
    <Screen testID="approvals-screen" header={header} scroll={false} padded={false}>
      {body}
    </Screen>
  );
}
