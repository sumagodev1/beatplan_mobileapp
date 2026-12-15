import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../../core/app';
import { canViewApprovals } from '../../../core/authz';
import { approvalTitle, type InboxBox } from '../../../core/approvals';
import { formatDateTime } from '../../../i18n';
import { Body, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SyncBadge } from '../../../ui/components';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing } from '../../../ui/theme';
import { amountText, approvalStatusLabel, useLocalDecisions } from '../../../ui/approvals';


/**
 * Approvals inbox (PHASE6_CONTRACT §8; BUILD_GUIDE MG-09 "Approvals"): requests waiting for me and requests delegated
 * to me. Opens offline from the phone's cache; a pull refreshes it online. Needs module `approvals` and the
 * `approval.inbox.view` any-of set.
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
  const decisions = useLocalDecisions();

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

  const all = data ?? [];
  const shown = all.filter((a) => a.box === box);
  const counts = { mine: all.filter((a) => a.box === 'mine').length, delegated: all.filter((a) => a.box === 'delegated').length };
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));
  const header = (
    <ScreenHeader title={t('approvals.title')} subtitle={t('approvals.subtitle', { count: counts.mine + counts.delegated })} onBack={goBack} backTestID="approvals-back">
      <Choice
        label=""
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
          refreshError && all.length ? (
            <Body testID="approvals-stale" muted>{online ? errorText(refreshError) : t('approvals.offlineCached')}</Body>
          ) : undefined
        }
        ListEmptyComponent={<Empty icon="approvals" message={box === 'mine' ? t('approvals.emptyMine') : t('approvals.emptyDelegated')} />}
        renderItem={({ item }) => {
          const local = decisions.get(item.id);
          return (
            <Card
              testID={`approval-${item.id}`}
              onPress={() => router.push({ pathname: '/(app)/approvals/[id]', params: { id: item.id } })}
              accessibilityLabel={`${approvalTitle(item, i18n.language)}, ${item.requester?.name ?? ''}`}
              accessibilityHint={t('approvals.openHint')}
            >
              <Row>
                <Pill label={approvalStatusLabel(t, item.status)} tone={item.status === 'PENDING' ? 'warning' : 'neutral'} />
                {item.delegated ? <Pill icon="person" label={t('approvals.delegatedFrom', { name: item.delegatedFrom?.name ?? '' })} tone="info" /> : null}
                {local ? (
                  <View style={{ flex: 1, alignItems: 'flex-end' }}>
                    <SyncBadge status={local.status} />
                  </View>
                ) : null}
              </Row>
              <Body style={{ fontWeight: '700' }}>{approvalTitle(item, i18n.language)}</Body>
              {item.amount != null ? <Body>{amountText(item.amount, item.currency, i18n.language)}</Body> : null}
              <Body muted>
                {t('approvals.requestedBy', { name: item.requester?.name ?? t('common.notAvailable'), when: formatDateTime(item.requestedAt, i18n.language) })}
              </Body>
              {item.dueAt ? <Body muted>{t('approvals.due', { when: formatDateTime(item.dueAt, i18n.language) })}</Body> : null}
              {local ? <Body testID={`approval-${item.id}-local`} muted>{t(`approvals.local.${local.action ?? 'APPROVE'}`)}</Body> : null}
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
