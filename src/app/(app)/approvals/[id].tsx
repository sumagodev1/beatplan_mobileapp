import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Alert, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, todayStr, useApp } from '../../../core/app';
import { canActOnApprovals, canViewApprovals } from '../../../core/authz';
import { APPROVAL_ACTIONS, approvalTitle, canActOn, REASON_MAX, REASON_REQUIRED, type ApprovalAction, type ApprovalDetail, type ApprovalSummary } from '../../../core/approvals';
import { migrate } from '../../../core/forms/engine';
import { ApiError, toErrorCode } from '../../../core/api/types';
import type { FormSchema, MasterOption } from '../../../core/forms/types';
import { isHeldOp, type OutboxOperation } from '../../../core/sync/types';
import { formatDateTime } from '../../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, SyncBadge, TextField } from '../../../ui/components';
import { FormRenderer, masterKeysOf } from '../../../ui/forms/FormRenderer';
import { localize } from '../../../ui/forms/formText';
import { useErrorText } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing } from '../../../ui/theme';
import { amountText, approvalStatusLabel, useLocalDecisions } from '../../../ui/approvals';

export default function ApprovalDetailRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewApprovals(s.bootstrap));
  return (
    <ModuleGate module="approvals">
      <AllowedGate allowed={allowed} title={t('approvals.detailTitle')}>
        <ApprovalDetailScreen />
      </AllowedGate>
    </ModuleGate>
  );
}

type Loaded = { summary: ApprovalSummary | null; detail: ApprovalDetail | null; error: unknown };

function ApprovalDetailScreen() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const { id } = useLocalSearchParams<{ id: string }>();
  const online = useApp((s) => s.online);
  const dataVersion = useApp((s) => s.dataVersion);
  const mayAct = useApp((s) => canActOnApprovals(s.bootstrap));
  const decisions = useLocalDecisions();
  const local = id ? (decisions.get(id) ?? null) : null;
  const [state, setState] = useState<{ loading: boolean; data: Loaded | null }>({ loading: true, data: null });
  const [form, setForm] = useState<{ schema: FormSchema; masters: Record<string, MasterOption[]> } | null>(null);
  const [choice, setChoice] = useState<ApprovalAction | null>(null);
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fetching = useRef(false);
  /** Server copy (online): stored on the phone, then shown from there. */
  const fetchRemote = useCallback(async () => {
    if (!id || fetching.current) return;
    fetching.current = true;
    try {
      const r = await actions.approvalDetail(id);
      const after = await repos.approvals.get(id);
      const summary = after?.summary ?? r.detail ?? null;
      setState({
        loading: false,
        data: summary ? { summary, detail: after?.detail ?? r.detail, error: r.error ?? null } : r.error ? { summary: null, detail: null, error: r.error } : null,
      });
    } finally {
      fetching.current = false;
    }
  }, [id]);
  useEffect(() => {
    if (online) void fetchRemote();
  }, [online, fetchRemote]);
  // The phone's copy: on open, offline, and after every local write / sync (a decision accepted, a conflict resolved).
  useEffect(() => {
    if (!id) return;
    let alive = true;
    void repos.approvals.get(id).then((cached) => {
      if (!alive) return;
      if (cached) setState((p) => ({ loading: false, data: { summary: cached.summary, detail: cached.detail, error: p.data?.error ?? null } }));
      else if (!online) setState({ loading: false, data: null });
      // The server copy changed (decision accepted): fetch the new history once.
      if (online && cached && !cached.detail) void fetchRemote();
    });
    return () => {
      alive = false;
    };
  }, [id, dataVersion, online, fetchRemote]);

  // The record is shown with its published form (stored offline) when the request names one.
  const formKey = state.data?.detail?.record?.formKey ?? null;
  useEffect(() => {
    let alive = true;
    if (!formKey) return;
    void (async () => {
      try {
        const f = await actions.publishedForm(formKey);
        if (!f) return;
        const schema = migrate(f.schema);
        const masters: Record<string, MasterOption[]> = {};
        for (const key of masterKeysOf(schema)) {
          masters[key] = (await repos.masters.list(key)).map((m) => ({ value: m.code, labels: m.labels as Record<string, string>, parent: m.parentCode ?? null }));
        }
        if (alive) setForm({ schema, masters });
      } catch {
        if (alive) setForm(null); // no form: the raw values are shown instead
      }
    })();
    return () => {
      alive = false;
    };
  }, [formKey]);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/approvals'));
  const data = state.data;
  if (state.loading && !data) return <Screen testID="approval-loading" header={<ScreenHeader title={t('approvals.detailTitle')} onBack={goBack} backTestID="approval-back" />}><Loading /></Screen>;
  if (!data || !data.summary) {
    return (
      <Screen testID="approval-missing" header={<ScreenHeader title={t('approvals.detailTitle')} onBack={goBack} backTestID="approval-back" />}>
        {online && data?.error ? <ErrorView message={errorText(data.error)} onRetry={() => void fetchRemote()} /> : <Empty icon="offline" message={t('approvals.notOnPhone')} />}
      </Screen>
    );
  }
  const s = data.summary;
  const d = data.detail;
  const settledLocally = !!local && local.status !== 'FAILED' && local.status !== 'CONFLICT';
  const showActions = mayAct && canActOn(s) && !settledLocally;

  async function submit(action: ApprovalAction) {
    const text = reason.trim();
    if (REASON_REQUIRED.has(action) && !text) return setReasonErr(t('approvals.reasonRequired'));
    if (text.length > REASON_MAX) return setReasonErr(t('approvals.reasonTooLong', { max: REASON_MAX }));
    setBusy(true);
    try {
      await actions.decideApproval(s, action, text);
      setChoice(null);
      setReason('');
      setReasonErr(null);
    } catch (e) {
      setReasonErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const header = (
    <ScreenHeader title={approvalTitle(s, i18n.language)} subtitle={approvalStatusLabel(t, s.status)} onBack={goBack} backTestID="approval-back" />
  );
  return (
    <Screen testID="approval-screen" header={header}>
      {local ? <LocalDecisionCard op={local} /> : null}
      {data.error && online ? <Body testID="approval-stale" muted>{errorText(data.error)}</Body> : null}
      {!online ? <Body testID="approval-offline" muted>{t('approvals.offlineCached')}</Body> : null}

      <Card testID="approval-summary">
        <Row>
          <Pill label={localize(s.entityLabels ?? { en: s.entityKey }, i18n.language) || s.entityKey} tone="primary" />
          {s.transitionLabels ? <Pill label={localize(s.transitionLabels, i18n.language)} /> : null}
          {s.delegated ? <Pill icon="person" tone="info" label={t('approvals.delegatedFrom', { name: s.delegatedFrom?.name ?? '' })} /> : null}
        </Row>
        {s.amount != null ? <Body style={{ fontWeight: '700' }}>{amountText(s.amount, s.currency, i18n.language)}</Body> : null}
        <Body muted>{t('approvals.requestedBy', { name: s.requester?.name ?? t('common.notAvailable'), when: formatDateTime(s.requestedAt, i18n.language) })}</Body>
        {s.stepOrder ? <Body muted>{t('approvals.step', { n: s.stepOrder, total: s.stepCount ?? s.stepOrder })}</Body> : null}
        {s.dueAt ? <Body muted>{t('approvals.due', { when: formatDateTime(s.dueAt, i18n.language) })}</Body> : null}
      </Card>

      <SectionLabel text={t('approvals.record')} />
      <Card testID="approval-record">
        {d?.record ? (
          form ? (
            <FormRenderer schema={form.schema} values={d.record.data} masters={form.masters} readOnly today={todayStr()} testIDPrefix="record" />
          ) : (
            Object.entries(d.record.data).map(([k, v]) => (
              <Body key={k}>
                {k}: {v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)}
              </Body>
            ))
          )
        ) : (
          <Body muted>{online ? t('common.loading') : t('approvals.recordOffline')}</Body>
        )}
      </Card>

      {d?.steps?.length ? (
        <>
          <SectionLabel text={t('approvals.steps')} />
          <Card testID="approval-steps">
            {d.steps.map((st) => (
              <View key={st.order} style={{ gap: spacing.xs }}>
                <Row>
                  <Body style={{ fontWeight: '700', flex: 1 }}>{t('approvals.stepN', { n: st.order })}</Body>
                  <Pill label={approvalStatusLabel(t, st.status)} tone={st.status === 'PENDING' ? 'warning' : st.status === 'APPROVED' ? 'success' : 'neutral'} />
                </Row>
                {st.mode ? <Body muted>{t(st.mode === 'ALL' ? 'approvals.modeAll' : 'approvals.modeAny')}</Body> : null}
                <Body muted>{st.approvers.map((a) => (a.decision ? `${a.name} (${approvalStatusLabel(t, a.decision)})` : a.name)).join(', ')}</Body>
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {d?.history?.length ? (
        <>
          <SectionLabel text={t('approvals.history')} />
          <Card testID="approval-history">
            {d.history.map((h) => (
              <View key={h.id || `${h.action}-${h.at}`} style={{ gap: 2 }}>
                <Body style={{ fontWeight: '700' }}>
                  {t(`approvals.historyAction.${h.action}`, { defaultValue: h.action })} · {h.actor?.name ?? ''}
                  {h.onBehalfOf ? ` ${t('approvals.onBehalfOf', { name: h.onBehalfOf.name })}` : ''}
                </Body>
                <Body muted>{formatDateTime(h.at, i18n.language)}</Body>
                {h.comment ? <Body>{t('approvals.comment', { text: h.comment })}</Body> : null}
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {showActions ? (
        <Card testID="approval-actions">
          {!online ? <Body muted>{t('approvals.willSendLater')}</Body> : null}
          {choice ? (
            <>
              <TextField
                testID="approval-reason"
                label={REASON_REQUIRED.has(choice) ? `${t('approvals.reason')} *` : t('approvals.commentOptional')}
                value={reason}
                onChangeText={(v) => {
                  setReason(v);
                  setReasonErr(null);
                }}
                multiline
                maxLength={REASON_MAX}
                error={reasonErr}
              />
              <Row>
                <Button testID="approval-cancel" title={t('common.cancel')} variant="secondary" style={{ flex: 1 }} onPress={() => setChoice(null)} />
                <Button
                  testID="approval-confirm"
                  title={t(`approvals.confirm.${choice}`)}
                  variant={choice === 'REJECT' ? 'danger' : 'primary'}
                  style={{ flex: 1 }}
                  loading={busy}
                  onPress={() => void submit(choice)}
                />
              </Row>
            </>
          ) : (
            APPROVAL_ACTIONS.map((a) => (
              <Button
                key={a}
                testID={`approval-${a.toLowerCase()}`}
                title={t(`approvals.action.${a}`)}
                icon={a === 'APPROVE' ? 'check' : a === 'REJECT' ? 'error' : 'back'}
                variant={a === 'APPROVE' ? 'primary' : a === 'REJECT' ? 'danger' : 'secondary'}
                onPress={() => {
                  setChoice(a);
                  setReason('');
                  setReasonErr(null);
                }}
              />
            ))
          )}
        </Card>
      ) : !canActOn(s) || !mayAct ? (
        <Body testID="approval-no-action" muted>
          {!mayAct ? t('approvals.cannotAct') : s.status === 'PENDING' ? t('approvals.notYourTurn') : t('approvals.alreadyDecided', { status: approvalStatusLabel(t, s.status) })}
        </Body>
      ) : null}
    </Screen>
  );
}

/** The decision the phone holds for this request: waiting / sending / refused / conflict (server wins). */
function LocalDecisionCard({ op }: { op: OutboxOperation }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const action = (op.action ?? 'APPROVE') as ApprovalAction;
  const server = (op.serverRecord ?? null) as Partial<ApprovalSummary> | null;
  const confirmServer = () =>
    Alert.alert(t('approvals.conflictOkTitle'), t('approvals.conflictOkBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('approvals.conflictOk'), onPress: () => void actions.resolveConflict(op.operationId, 'KEEP_SERVER') },
    ]);
  return (
    <Card testID={`approval-local-${op.status}`}>
      <Row>
        <Pill label={t(`approvals.action.${action}`)} tone="primary" />
        <View style={{ flex: 1, alignItems: 'flex-end' }}>
          <SyncBadge status={op.status} held={isHeldOp(op)} />
        </View>
      </Row>
      {op.status === 'QUEUED' || op.status === 'SYNCING' ? <Body>{t(`approvals.local.${action}`)}</Body> : null}
      {op.status === 'CONFLICT' ? (
        <>
          <Body testID="approval-conflict">
            {server?.status ? t('approvals.conflictDecided', { status: approvalStatusLabel(t, server.status) }) : t('approvals.conflictChanged')}
          </Body>
          <Button testID="approval-conflict-ok" title={t('approvals.conflictOk')} variant="secondary" onPress={confirmServer} />
        </>
      ) : null}
      {op.status === 'FAILED' || (op.status === 'BLOCKED_BY_POLICY' && !isHeldOp(op)) ? (
        <>
          <Body testID="approval-failed">{errorText(new ApiError(toErrorCode(op.lastErrorCode), op.lastErrorMessage ?? '', false, op.lastErrorDetails ?? undefined))}</Body>
          <Body muted>{t('sync.errorCode', { code: op.lastErrorCode ?? 'UNKNOWN' })}</Body>
          <Button testID="approval-retry" title={t('common.retry')} variant="secondary" onPress={() => void actions.retryOp(op.operationId)} />
        </>
      ) : null}
      {isHeldOp(op) ? <Body muted>{t('sync.waitingModule', { module: t('modules.approvals') })}</Body> : null}
    </Card>
  );
}
