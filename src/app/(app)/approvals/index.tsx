import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import { Alert, FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, BULK_APPROVAL_MAX, repos, useApp } from '../../../core/app';
import { canActOnApprovals, canViewApprovals, hasAnyPermission } from '../../../core/authz';
import { approvalDisplay, approvalTitle, delegatedFrom, isPending, REASON_MAX, type ApprovalBox, type ApprovalSummary } from '../../../core/approvals';
import { formatDateTime } from '../../../i18n';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, TextField } from '../../../ui/components';
import { AsOfNotice, useCachedRead } from '../../../ui/fieldwork';
import { Sheet } from '../../../ui/forms/pickers';
import { useOpKey } from '../../../ui/team';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing, useTheme } from '../../../ui/theme';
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
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const canBulk = useApp((s) => canActOnApprovals(s.bootstrap) && hasAnyPermission(s.bootstrap, ['approval.request.bulk_act']));
  const canDelegate = useApp((s) => hasAnyPermission(s.bootstrap, ['approval.delegation.manage']));
  const [box, setBox] = useState<ApprovalBox>('mine');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [fetchedOnce, setFetchedOnce] = useState(false);
  const { data, loading, error, reload } = useLocalQuery(() => repos.approvals.list(), []);
  const other = useCachedRead(() => (box === 'requested' || box === 'decided' ? actions.approvalsBox(box) : Promise.resolve({ cached: null })), [box]);
  const legacy = useLegacyApprovalNotes();
  const text = useApprovalText();
  // PHASE10 §4 bulk: select rows of one entity type (≤ 50), approve or reject them together (online).
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ApprovalSummary[]>([]);
  const [rejecting, setRejecting] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ ok: number; failed: number } | null>(null);
  const [bulkError, setBulkError] = useState<unknown>(null);
  const [bulkKey, renewBulkKey] = useOpKey();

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
  const waitingBox = box === 'mine' || box === 'delegated';
  const shown: ApprovalSummary[] = waitingBox ? all.filter((a) => a.box === box) : (other.data ?? []);
  const counts = { mine: all.filter((a) => a.box === 'mine').length, delegated: all.filter((a) => a.box === 'delegated').length };
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));
  const kind = selected[0]?.entityKey ?? null;
  const toggle = (item: ApprovalSummary) =>
    setSelected((cur) => (cur.some((x) => x.id === item.id) ? cur.filter((x) => x.id !== item.id) : cur.length >= BULK_APPROVAL_MAX ? cur : [...cur, item]));
  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };
  async function decideAll(action: 'APPROVE' | 'REJECT', comment: string) {
    setBulkBusy(true);
    setBulkError(null);
    try {
      const res = await actions.bulkDecide(selected, action, comment, bulkKey);
      renewBulkKey();
      setBulkResult({ ok: res.results.filter((r) => r.ok).length, failed: res.results.filter((r) => !r.ok).length });
      setRejecting(false);
      stopSelecting();
    } catch (e) {
      setBulkError(e);
    } finally {
      setBulkBusy(false);
    }
  }
  const header = (
    <ScreenHeader
      title={t('approvals.title')}
      subtitle={t('approvals.subtitle', { count: counts.mine + counts.delegated })}
      onBack={goBack}
      backTestID="approvals-back"
      right={canDelegate ? <Button testID="approvals-delegations" variant="ghost" icon="person" title={t('approvals.delegations.short')} onPress={() => router.push('/(app)/approvals/delegations')} /> : undefined}
    >
      <Choice
        label={t('approvals.boxLabel')}
        hideLabel
        testIDPrefix="approvals-box"
        value={box}
        onChange={(v) => {
          setBox(v as ApprovalBox);
          stopSelecting();
        }}
        options={[
          { value: 'mine', label: t('approvals.boxMine', { count: counts.mine }) },
          { value: 'delegated', label: t('approvals.boxDelegated', { count: counts.delegated }) },
          { value: 'requested', label: t('approvals.boxRequested') },
          { value: 'decided', label: t('approvals.boxDecided') },
        ]}
      />
      {waitingBox && canBulk && shown.length > 1 ? (
        <Button testID="approvals-select" variant="ghost" icon={selecting ? 'close' : 'checkboxOn'} title={selecting ? t('approvals.bulk.stop') : t('approvals.bulk.select')} onPress={() => (selecting ? stopSelecting() : setSelecting(true))} />
      ) : null}
    </ScreenHeader>
  );

  let body;
  if (!waitingBox) {
    if (other.loading && !other.data) body = <Loading variant="list" />;
    else if (!other.data && !online) body = <Empty icon="offline" message={t('approvals.offlineEmpty')} />;
    else if (!other.data) body = <ErrorView message={errorText(other.error)} onRetry={() => void other.reload()} />;
  } else if (loading) body = <Loading variant="list" />;
  else if (error) body = <ErrorView message={t('common.loadFailed')} onRetry={reload} />;
  else if (!all.length && !online) body = <Empty icon="offline" message={t('approvals.offlineEmpty')} />;
  else if (!all.length && refreshError) body = <ErrorView message={errorText(refreshError)} onRetry={() => void refresh()} />;
  else if (!all.length && online && !fetchedOnce) body = <Loading variant="list" />;
  body ??= (
      <FlatList
        testID="approvals-list"
        data={shown}
        keyExtractor={(a) => a.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={waitingBox ? refreshing : other.loading} onRefresh={() => void (waitingBox ? refresh() : other.reload())} enabled={online} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            {legacy.notes.length ? (
              <Card testID="approvals-legacy-notes">
                <Body style={{ fontWeight: '700' }}>{t('approvals.legacy.title', { count: legacy.notes.length })}</Body>
                <Body>{t('approvals.legacy.body')}</Body>
                {legacy.notes.map((n) => (
                  <Body key={`${n.requestId}-${n.decidedAt}`} muted>
                    {t('approvals.legacy.item', { action: t(`approvals.action.${n.action}`, { defaultValue: t('common.unknownCode') }), title: n.title ?? n.requestId.slice(0, 8), when: formatDateTime(n.decidedAt, i18n.language) })}
                  </Body>
                ))}
                <Button testID="approvals-legacy-dismiss" title={t('approvals.legacy.dismiss')} variant="secondary" onPress={() => void legacy.dismiss()} />
              </Card>
            ) : null}
            {!online ? <Body testID="approvals-offline" muted>{t('approvals.offlineReadOnly')}</Body> : null}
            {waitingBox && refreshError && all.length && online ? <Body testID="approvals-stale" muted>{errorText(refreshError)}</Body> : null}
            {!waitingBox ? <AsOfNotice testID="approvals-as-of" fetchedAt={other.fetchedAt} error={other.error} /> : null}
            {selecting ? <Body testID="approvals-bulk-hint" muted>{t('approvals.bulk.hint', { max: BULK_APPROVAL_MAX })}</Body> : null}
            {bulkResult ? <Body testID="approvals-bulk-result">{t('approvals.bulk.result', { ok: bulkResult.ok, failed: bulkResult.failed })}</Body> : null}
          </View>
        }
        ListEmptyComponent={<Empty icon="approvals" message={t(`approvals.empty.${box}`)} />}
        renderItem={({ item }) => {
          const from = delegatedFrom(item);
          const isSel = selected.some((x) => x.id === item.id);
          const otherKind = selecting && !!kind && item.entityKey !== kind;
          const heading = text.title(item, approvalTitle(item, i18n.language));
          const facts = text.facts(item, heading);
          return (
            <Card
              testID={`approval-${item.id}`}
              selected={selecting ? isSel : undefined}
              onPress={selecting ? (otherKind ? undefined : () => toggle(item)) : () => router.push({ pathname: '/(app)/approvals/[id]', params: { id: item.id } })}
              accessibilityLabel={`${heading}, ${approvalTransitionText(t, approvalDisplay(item, i18n.language))}, ${item.requester.name}`}
              accessibilityHint={selecting ? t('approvals.bulk.toggleHint') : t('approvals.openHint')}
            >
              <Row>
                <Pill label={approvalStatusLabel(t, item.status)} tone={item.status === 'PENDING' ? 'warning' : item.status === 'APPROVED' ? 'success' : 'neutral'} />
                {item.step.overdue && item.status === 'PENDING' ? <Pill testID={`approval-${item.id}-overdue`} label={t('approvals.overdue')} tone="danger" /> : null}
                {from ? <Pill icon="person" label={t('approvals.delegatedFrom', { name: from.name })} tone="info" /> : null}
                {selecting && isSel ? <Pill testID={`approval-${item.id}-selected`} icon="check" label={t('approvals.bulk.selected')} tone="primary" /> : null}
              </Row>
              <Body style={{ fontWeight: '700' }}>{heading}</Body>
              {facts ? <Body testID={`approval-${item.id}-facts`}>{facts}</Body> : null}
              {item.amount ? <Body testID={`approval-${item.id}-amount`} style={{ fontWeight: '700' }}>{text.amount(item.amount)}</Body> : null}
              <Body testID={`approval-${item.id}-what`} muted>{approvalTransitionText(t, approvalDisplay(item, i18n.language))}</Body>
              <Body muted>{t('approvals.requestedBy', { name: item.requester.name || t('common.notAvailable'), when: formatDateTime(item.createdAt, i18n.language) })}</Body>
              {item.step.count > 1 ? <Body muted>{t('approvals.step', { n: item.step.index + 1, total: item.step.count })}</Body> : null}
              {item.step.dueAt && item.status === 'PENDING' ? <Body muted>{t('approvals.due', { when: formatDateTime(item.step.dueAt, i18n.language) })}</Body> : null}
              {otherKind ? <Body muted>{t('approvals.bulk.otherKind')}</Body> : null}
            </Card>
          );
        }}
      />
    );

  const footer = selecting ? (
    <View style={{ flexDirection: 'row', gap: spacing.sm, padding: spacing.lg, borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.surface }}>
      <Button testID="approvals-bulk-approve" icon="check" title={t('approvals.bulk.approve', { count: selected.length })} disabled={!online || !selected.length} loading={bulkBusy && !rejecting} onPress={() =>
          // Sim run 2 L3: approving several at once is asked once, with the count.
          Alert.alert(t('approvals.bulk.confirmTitle', { count: selected.length }), t('approvals.bulk.confirmBody', { count: selected.length }), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('approvals.bulk.approve', { count: selected.length }), onPress: () => void decideAll('APPROVE', '') },
          ])
        } style={{ flex: 1 }} />
      <Button testID="approvals-bulk-reject" variant="danger" title={t('approvals.bulk.reject', { count: selected.length })} disabled={!online || !selected.length} onPress={() => setRejecting(true)} style={{ flex: 1 }} />
    </View>
  ) : null;
  return (
    <Screen testID="approvals-screen" header={header} scroll={false} padded={false} footer={footer}>
      {body}
      {bulkError && !rejecting ? <Body testID="approvals-bulk-error" style={{ color: theme.danger, padding: spacing.lg }}>{errorText(bulkError)}</Body> : null}
      {rejecting ? <RejectSheet count={selected.length} busy={bulkBusy} error={bulkError} onClose={() => setRejecting(false)} onSend={(c) => void decideAll('REJECT', c)} /> : null}
    </Screen>
  );
}

function RejectSheet({ count, busy, error, onClose, onSend }: { count: number; busy: boolean; error: unknown; onClose: () => void; onSend: (comment: string) => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  return (
    <Sheet
      visible
      title={t('approvals.bulk.reject', { count })}
      onClose={onClose}
      testID="approvals-reject-sheet"
      footer={<Button testID="approvals-reject-send" variant="danger" title={t('approvals.bulk.reject', { count })} loading={busy} onPress={() => (reason.trim() ? onSend(reason) : setMissing(true))} style={{ flexGrow: 1 }} />}
    >
      <TextField testID="approvals-reject-reason" label={t('approvals.reason')} value={reason} onChangeText={setReason} multiline maxLength={REASON_MAX} error={missing ? t('approvals.reasonRequired') : null} />
      {error ? <Body testID="approvals-reject-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
    </Sheet>
  );
}
