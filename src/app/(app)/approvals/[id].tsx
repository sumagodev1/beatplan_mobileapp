import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../../core/app';
import { isCode } from '../../../core/codes';
import { cancelText, SYSTEM_CANCEL_REASONS } from '../../../core/ownPlan';
import { canActOnApprovals, canViewApprovals } from '../../../core/authz';
import {
  APPROVAL_ACTIONS, approvalDisplay, approvalErrorReason, approvalTitle, canTake, conflictStatus, decisionFailure, delegatedFrom, isPending, REASON_MAX, REASON_REQUIRED,
  type ApprovalAction, type ApprovalCan, type ApprovalDetail, type ApprovalOtherAction, type ApprovalSummary, type PendingDecision, type PlanStop,
} from '../../../core/approvals';
import { masterOptions, migrate } from '../../../core/forms/engine';
import { ApiError } from '../../../core/api/types';
import { validationIssues } from '../../../core/api/errorText';
import type { FormSchema, MasterOption } from '../../../core/forms/types';
import { formatClock, formatCount, formatDate, formatDateTime, formatTime } from '../../../i18n';
import { orgDayOf, orgTimeZone } from '../../../core/orgTime';
import { MASTER_LIST } from '../../../core/masterLists';
import { useMasters } from '../../../ui/customers';
import { codeWords } from '../../../core/workflow/workflow';
import { planApprovalPeriod, planApprovalRows, type PlanApprovalLine } from '../../../core/plans';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../ui/components';
import { FormRenderer, masterKeysOf } from '../../../ui/forms/FormRenderer';
import { recordSummary } from '../../../ui/forms/recordSummary';
import { errorText as formErrorText } from '../../../ui/forms/formText';
import { leaveFigure, leavePartInWords, readLeaveParts } from '../../../ui/leaveParts';
import { useErrorText } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing, useTheme } from '../../../ui/theme';
import { Sheet } from '../../../ui/forms/pickers';
import { PersonPicker, useOpKey, useReasonLabel } from '../../../ui/team';
import { approvalStatusLabel, approvalTransitionText, approverReasonText, historyActionLabel, roleLabelFrom, useApprovalText, useLegacyApprovalNotes } from '../../../ui/approvals';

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
/** Outcome of the last decision attempt on this screen. */
type Outcome =
  | { kind: 'done'; action: ApprovalAction; status: string }
  | { kind: 'stale'; status: string | null }
  | { kind: 'refused'; error: unknown }
  | { kind: 'retry'; error: unknown };

/**
 * Approval request (PHASE6_CONTRACT §11.6): record (rendered with the form schema the server sends), steps with why
 * each approver was chosen, history. Approve / reject / return are ONLINE-ONLY (F.7): offline the buttons are disabled
 * with a message; the request stays readable from the phone's cache.
 */
function ApprovalDetailScreen() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const { id } = useLocalSearchParams<{ id: string }>();
  const online = useApp((s) => s.online);
  const dataVersion = useApp((s) => s.dataVersion);
  const mayAct = useApp((s) => canActOnApprovals(s.bootstrap));
  const roles = useApp((s) => s.bootstrap?.roles);
  const roleLabel = useMemo(() => roleLabelFrom(roles), [roles]);
  const legacy = useLegacyApprovalNotes();
  const approvalText = useApprovalText();
  const legacyNote = legacy.notes.find((n) => n.requestId === id) ?? null;
  const [state, setState] = useState<{ loading: boolean; data: Loaded | null }>({ loading: true, data: null });
  const [form, setForm] = useState<{ schema: FormSchema; masters: Record<string, MasterOption[]> } | null>(null);
  /** The form definition as received, kept when it cannot be rendered: its labels still name the values (MM3). */
  const [rawSchema, setRawSchema] = useState<unknown>(null);
  const [choice, setChoice] = useState<ApprovalAction | null>(null);
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** Large accessibility text: one button per line, so labels never break inside a word (mobile test P6). */
  const { fontScale } = useWindowDimensions();
  const actionButton = fontScale >= STACK_FONT_SCALE ? ACTION_BUTTON_STACKED : ACTION_BUTTON;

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
  // The phone's copy: on open, offline, and after every refresh (a decision answered, a conflict reloaded).
  useEffect(() => {
    if (!id) return;
    let alive = true;
    void repos.approvals.get(id).then((cached) => {
      if (!alive) return;
      if (cached) setState((p) => ({ loading: false, data: { summary: cached.summary, detail: cached.detail, error: p.data?.error ?? null } }));
      else if (!online) setState({ loading: false, data: null });
    });
    return () => {
      alive = false;
    };
  }, [id, dataVersion, online]);

  // The record is rendered with the schema sent with the request (§11.6: always sent unless the record is HIDDEN;
  // `record.formKey` is the ENTITY key, not a form key, so there is no published-form fallback — review L1). Without
  // a schema the values are shown as a readable summary.
  const detailForm = state.data?.detail?.form ?? null;
  useEffect(() => {
    let alive = true;
    if (!detailForm?.schema) return;
    void (async () => {
      let raw: unknown = null;
      try {
        raw = detailForm.schema;
        if (alive) setRawSchema(raw);
        const schema = migrate(raw);
        const masters: Record<string, MasterOption[]> = {};
        // Dependent lists: options carry their parent's code (pull `parentCode` / `parentValueId`).
        for (const key of masterKeysOf(schema)) masters[key] = masterOptions(await repos.masters.list(key, { includeInactive: true }));
        if (alive) setForm({ schema, masters });
      } catch {
        if (alive) {
          setForm(null); // no usable form: a readable summary of the values is shown instead
          setRawSchema(raw);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [detailForm]);

  // Review M2: a decision on this request version sent without an answer locks the action and reason: "Try again"
  // resends exactly that decision (same operationId) until the server answers.
  const reqId = state.data?.summary?.id ?? null;
  const reqVersion = state.data?.summary?.version ?? null;
  const [locked, setLocked] = useState<PendingDecision | null>(null);
  useEffect(() => {
    let alive = true;
    if (!reqId || reqVersion === null) return;
    void actions.pendingApprovalDecision({ id: reqId, version: reqVersion }).then((p) => {
      if (!alive) return;
      setLocked(p);
      if (p) {
        setChoice(p.action);
        setReason(p.comment);
      }
    });
    return () => {
      alive = false;
    };
  }, [reqId, reqVersion, dataVersion, busy]);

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
  const from = delegatedFrom(s);
  const offered = APPROVAL_ACTIONS.filter((a) => canTake(s, d, a));
  const showActions = mayAct && offered.length > 0;

  async function submit(action: ApprovalAction) {
    const text = reason.trim();
    if (REASON_REQUIRED.has(action) && !text) return setReasonErr(t('approvals.reasonRequired'));
    if (text.length > REASON_MAX) return setReasonErr(t('approvals.reasonTooLong', { max: REASON_MAX }));
    if (!online) return setReasonErr(t('approvals.offlineDisabled'));
    setBusy(true);
    setOutcome(null);
    try {
      const res = await actions.decideApproval(s, action, text);
      setOutcome({ kind: 'done', action, status: res.status });
      setChoice(null);
      setReason('');
      setReasonErr(null);
    } catch (e) {
      const failure = decisionFailure(e);
      if (failure === 'RETRY') {
        // No answer: keep the choice and reason — "Try again" sends the same decision (same operationId).
        setOutcome({ kind: 'retry', error: e });
      } else if (failure === 'STALE') {
        setOutcome({ kind: 'stale', status: conflictStatus(e) });
        setChoice(null);
      } else if (e instanceof ApiError && e.code === 'VALIDATION_FAILED') {
        // §11.8.5: details are [{ path, code, params? }] — the reason field's own problem, translated from its code.
        const issue = validationIssues(e).find((i) => i.path === 'comment');
        setReasonErr(
          issue?.code === 'REQUIRED'
            ? t('approvals.reasonRequired')
            : issue?.code === 'MAX'
              ? t('approvals.reasonTooLong', { max: typeof issue.params?.limit === 'number' ? issue.params.limit : REASON_MAX })
              : issue
                ? formErrorText(t, issue)
                : errorText(e),
        );
      } else {
        setOutcome({ kind: 'refused', error: e });
        setChoice(null);
      }
    } finally {
      setBusy(false);
    }
  }

  // Decision controls in the sticky footer (UI review MM1): reachable without scrolling past the record, steps and
  // history, and kept above the keyboard while the reason is typed.
  const footer = showActions ? (
    <View testID="approval-actions" accessibilityLabel={t('approvals.actionsLabel')} style={{ gap: spacing.sm }}>
      {!online ? (
        <Body testID="approval-offline-disabled" style={{ fontWeight: '700' }}>
          {t('approvals.offlineDisabled')}
        </Body>
      ) : null}
      {choice ? (
        <>
          {locked ? (
            <Body testID="approval-pending-locked" muted>
              {t('approvals.pendingLocked')}
            </Body>
          ) : null}
          <TextField
            testID="approval-reason"
            label={REASON_REQUIRED.has(choice) ? `${t('approvals.reason')} *` : t('approvals.commentOptional')}
            value={reason}
            onChangeText={(v) => {
              setReason(v);
              setReasonErr(null);
            }}
            multiline
            editable={!locked}
            maxLength={REASON_MAX}
            error={reasonErr}
            style={{ minHeight: 72, maxHeight: 140 }}
          />
          <View style={ACTION_ROW}>
            {locked ? null : <Button testID="approval-cancel" title={t('common.cancel')} variant="secondary" style={actionButton} onPress={() => setChoice(null)} />}
            <Button
              testID="approval-confirm"
              title={locked ? t('approvals.retrySame') : t(`approvals.confirm.${choice}`)}
              variant={choice === 'REJECT' ? 'danger' : 'primary'}
              style={actionButton}
              loading={busy}
              disabled={!online}
              onPress={() => void submit(choice)}
            />
          </View>
        </>
      ) : (
        <View style={ACTION_ROW}>
          {offered.map((a) => (
            <Button
              key={a}
              testID={`approval-${a.toLowerCase()}`}
              title={t(`approvals.action.${a}`)}
              icon={a === 'APPROVE' ? 'check' : a === 'REJECT' ? 'error' : 'back'}
              variant={a === 'APPROVE' ? 'primary' : a === 'REJECT' ? 'danger' : 'secondary'}
              style={actionButton}
              disabled={!online}
              accessibilityHint={!online ? t('approvals.offlineDisabled') : undefined}
              onPress={() => {
                setChoice(a);
                setReason('');
                setReasonErr(null);
                setOutcome(null);
              }}
            />
          ))}
        </View>
      )}
    </View>
  ) : undefined;
  // §11.10 (B5): a plan / plan change request names its period in the organization's date format (snapshot period).
  const period = planApprovalPeriod(s.entityKey, d?.record?.data);
  const periodText = period
    ? period.from === period.to
      ? formatDate(period.from, i18n.language)
      : t('plan.approval.periodValue', { from: formatDate(period.from, i18n.language), to: formatDate(period.to, i18n.language) })
    : null;
  const title = period && periodText ? [period.owner ?? s.title?.split(' · ')[0] ?? null, periodText].filter(Boolean).join(' · ') : approvalText.title(s, approvalTitle(s, i18n.language));
  const header = <ScreenHeader title={title} subtitle={approvalStatusLabel(t, s.status)} onBack={goBack} backTestID="approval-back" />;
  return (
    <Screen testID="approval-screen" header={header} footer={footer}>
      {legacyNote ? (
        <Card testID="approval-legacy-note">
          <Body>{t('approvals.legacy.one', { action: t(`approvals.action.${legacyNote.action}`, { defaultValue: t('common.unknownCode') }), when: formatDateTime(legacyNote.decidedAt, i18n.language) })}</Body>
        </Card>
      ) : null}
      {outcome ? <OutcomeCard outcome={outcome} /> : null}
      {data.error && online ? <Body testID="approval-stale" muted>{errorText(data.error)}</Body> : null}
      {!online ? <Body testID="approval-offline" muted>{t('approvals.offlineCached')}</Body> : null}

      <Card testID="approval-summary">
        <Row>
          {s.step.overdue && isPending(s) ? <Pill label={t('approvals.overdue')} tone="danger" /> : null}
          {from ? <Pill icon="person" tone="info" label={t('approvals.delegatedFrom', { name: from.name })} /> : null}
        </Row>
        {approvalText.facts(s, title) ? <Body testID="approval-facts" style={{ fontWeight: '700' }}>{approvalText.facts(s, title)}</Body> : null}
        {s.amount ? <Body testID="approval-amount" style={{ fontWeight: '700' }}>{approvalText.amount(s.amount)}</Body> : null}
        <Body testID="approval-what">{approvalTransitionText(t, approvalDisplay(s, i18n.language))}</Body>
        {approvalDisplay(s, i18n.language).rule ? <Body muted testID="approval-rule">{t('approvals.rule', { rule: approvalDisplay(s, i18n.language).rule })}</Body> : null}
        <Body muted>{t('approvals.requestedBy', { name: s.requester.name || t('common.notAvailable'), when: formatDateTime(s.createdAt, i18n.language) })}</Body>
        {isPending(s) && s.step.count ? <Body muted>{t('approvals.step', { n: s.step.index + 1, total: s.step.count })}</Body> : null}
        {isPending(s) && s.step.dueAt ? <Body muted>{t('approvals.due', { when: formatDateTime(s.step.dueAt, i18n.language) })}</Body> : null}
        {d?.comment ? <Body>{t('approvals.requesterComment', { text: d.comment })}</Body> : null}
        {d?.decidedAt ? <Body muted>{t('approvals.decidedAt', { when: formatDateTime(d.decidedAt, i18n.language) })}</Body> : null}
      </Card>

      <SectionLabel text={t('approvals.record')} />
      <Card testID="approval-record">
        {d?.record?.dataSource === 'HIDDEN' ? (
          <Body muted testID="approval-record-hidden">{t('approvals.recordHidden')}</Body>
        ) : d?.record ? (
          <>
            {d.record.dataSource === 'SNAPSHOT' ? (
              <Body muted testID="approval-record-snapshot">{t('approvals.recordSnapshot')}</Body>
            ) : null}
            {d.record.positionsHidden ? <Body muted testID="approval-record-places-hidden">{t('forms.geo.hidden')}</Body> : null}
            {form ? (
            <FormRenderer
              schema={form.schema}
              values={d.record.data}
              masters={form.masters}
              reviewMode
              record={{ entityKey: s.entityKey, recordId: s.recordId, state: d.record.stateKey }}
              testIDPrefix="record"
            />
          ) : planApprovalRows(s.entityKey, d.record.data) ? (
            <>
              <PlanApprovalSummary entityKey={s.entityKey} data={d.record.data} />
              {d.planStops ? <PlanStopsList stops={d.planStops} truncated={d.planStopsTruncated} /> : null}
            </>
          ) : (
            <RecordSummary data={d.record.data} rawSchema={rawSchema} entityKey={s.entityKey} />
            )}
          </>
        ) : (
          <Body muted>{online ? t('common.loading') : t('approvals.recordOffline')}</Body>
        )}
      </Card>

      {d?.steps?.length ? (
        <>
          <SectionLabel text={t('approvals.steps')} />
          <Card testID="approval-steps">
            {d.steps.map((st) => (
              <View key={st.index} style={{ gap: spacing.xs }}>
                <Row>
                  <Body style={{ fontWeight: '700', flex: 1 }}>{t('approvals.stepN', { n: st.index + 1 })}</Body>
                  <Pill label={approvalStatusLabel(t, st.status)} tone={st.status === 'PENDING' ? 'warning' : st.status === 'APPROVED' ? 'success' : 'neutral'} />
                </Row>
                <Body muted>{t(st.mode === 'ALL' ? 'approvals.modeAll' : 'approvals.modeAny')}</Body>
                {st.approvers.map((a) => (
                  <View key={`${a.userId}-${a.delegatedFrom?.id ?? ''}`} testID={`approver-${st.index}-${a.userId}`}>
                    <Body>
                      {a.name} · {approvalStatusLabel(t, a.status)}
                      {a.delegatedFrom ? ` ${t('approvals.onBehalfOf', { name: a.delegatedFrom.name })}` : ''}
                    </Body>
                    {a.reason.code ? <Body muted>{approverReasonText(t, a.reason, roleLabel)}</Body> : null}
                  </View>
                ))}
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
              <View key={h.id || `${h.action}-${h.createdAt}`} style={{ gap: 2 }}>
                <Body style={{ fontWeight: '700' }}>
                  {historyActionLabel(t, h.action)} · {h.actor?.name ?? t('approvals.system')}
                  {h.onBehalfOf ? ` ${t('approvals.onBehalfOf', { name: h.onBehalfOf.name })}` : ''}
                </Body>
                <Body muted>{formatDateTime(h.createdAt, i18n.language)}</Body>
                {h.comment && (h.actor || SYSTEM_CANCEL_REASONS.includes(h.comment) || !isCode(h.comment)) ? <Body>{!h.actor && SYSTEM_CANCEL_REASONS.includes(h.comment) ? t(cancelText(h.comment).key) : t('approvals.comment', { text: h.comment })}</Body> : null}
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {d && (d.can.comment || d.can.delegate || d.can.cancel) ? <OtherActions request={s} can={d.can} onDone={() => void fetchRemote()} /> : null}
      {showActions || outcome?.kind === 'done' ? null : (
        <Body testID="approval-no-action" muted>
          {!mayAct ? t('approvals.cannotAct') : isPending(s) ? t('approvals.notYourTurn') : t('approvals.alreadyDecided', { status: approvalStatusLabel(t, s.status) })}
        </Body>
      )}
    </Screen>
  );
}

/** Footer buttons share a row and wrap onto a second line with large text or long translations. */
const ACTION_ROW = { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } as const;
const ACTION_BUTTON = { flexGrow: 1, flexBasis: 120 } as const;
const ACTION_BUTTON_STACKED = { flexGrow: 1, flexBasis: '100%' } as const;
/** From this text scale two buttons no longer fit side by side on a phone. */
const STACK_FONT_SCALE = 1.4;

/** Record values without their form (MM3): labels where known, values formatted, no raw JSON. */
/** Snapshot keys that only repeat another row (the approval period copies; a leave's `amount` = its days). */
const DUPLICATE_ROWS: Record<string, readonly string[]> = { '*': ['periodStart', 'periodEnd', 'periodLabel', 'userName'], leave_request: ['amount'] };
/** What an approval can carry as a code (snapshots of the server's core records): its list of names, or its texts. */
const CODE_LISTS: Record<string, string> = { reasonCode: MASTER_LIST.attendanceCorrectionReason, workTypeCode: MASTER_LIST.workType, categoryCode: MASTER_LIST.taskCategory, purposeCode: MASTER_LIST.visitPurpose };
const CODE_TEXTS: Record<string, string> = { periodKind: 'approvals.code.periodKind', action: 'approvals.code.action' };
const KIND_TEXTS: Record<string, string> = { attendance_correction: 'approvals.facts.kind', carry_forward: 'teamExceptions.kind' };
const CORE_RECORDS = new Set(['attendance_correction', 'leave_request', 'expense_claim', 'task', 'visit', 'customer_verification', 'target', 'carry_forward', 'plan', 'plan_change']);
/** Typed by people: shown as typed, whatever it looks like. */
const TYPED = new Set(['title', 'description', 'remark', 'note', 'comment', 'number', 'subject', 'customerName', 'assigneeName']);
/** A correction's `requested` says these again. */
const REQUESTED_TWICE = new Set(['requestedCheckInAt', 'requestedCheckOutAt', 'workTypeCode']);
const LEAVE_FIGURES = new Set(['balanceAfter', 'balanceAvailable']);

const SUMMARY_LISTS = [MASTER_LIST.expenseType, MASTER_LIST.targetType, ...Object.values(CODE_LISTS)];
function RecordSummary({ data, rawSchema, entityKey }: { data: Record<string, unknown>; rawSchema: unknown; entityKey: string }) {
  const { t, i18n } = useTranslation();
  const text = useApprovalText();
  const zone = orgTimeZone(useApp((s) => s.bootstrap));
  const dup = new Set([...(DUPLICATE_ROWS['*'] ?? []), ...(DUPLICATE_ROWS[entityKey] ?? [])]);
  const expenseTypes = useMasters(SUMMARY_LISTS);
  const typeLabel = (code: string) => {
    const l = expenseTypes.labelOf(MASTER_LIST.expenseType, code);
    return l && l !== code ? l : codeWords(code);
  };
  const money = (v: number) => (typeof data.currency === 'string' ? text.amount({ value: v, currency: data.currency }) : formatCount(v, i18n.language));
  /**
   * Simulator round 6 L4: the server sends a claim's amounts by type as a list of { typeCode, amount } (expenses.service
   * submit); said entry by entry ("TA / DA: ₹1,200, Lodging: ₹3,000"). Null when an entry is not of that shape.
   */
  const byTypeList = (v: unknown): string | null => {
    if (!Array.isArray(v) || !v.length) return null;
    const parts = v.map((x) => {
      const e = (x ?? {}) as { typeCode?: unknown; amount?: unknown };
      const amount = typeof e.amount === 'number' ? e.amount : typeof e.amount === 'string' && e.amount.trim() !== '' && Number.isFinite(Number(e.amount)) ? Number(e.amount) : null;
      return typeof e.typeCode === 'string' && amount !== null ? `${typeLabel(e.typeCode)}: ${money(amount)}` : null;
    });
    return parts.every((x): x is string => x !== null) ? parts.join(', ') : null;
  };
  const reasonText = useReasonLabel();
  /**
   * P11-M147: a code of the server in words. Only for its own records: in a record of the organization's own form a
   * text like "SN_4471" may be what somebody typed. Without a name here the person is told so, never shown the code.
   */
  const codeText = (k: string, v: string): string | null => {
    if (!CORE_RECORDS.has(entityKey) || TYPED.has(k)) return null;
    const text = (base: string) => (i18n.exists(`${base}.${v}`) ? t(`${base}.${v}`) : null);
    const list = entityKey === 'target' && k === 'typeCode' ? MASTER_LIST.targetType : CODE_LISTS[k];
    if (list) return expenseTypes.nameOf(list, v) ?? t('common.unknownCode');
    if (k === 'kind') return text(KIND_TEXTS[entityKey] ?? '') ?? text('approvals.code.kind') ?? t('common.unknownCode');
    if (CODE_TEXTS[k]) return text(CODE_TEXTS[k]) ?? t('common.unknownCode');
    if (entityKey === 'carry_forward' && k === 'reason') return reasonText(v);
    return isCode(v) ? t('common.unknownCode') : null;
  };
  /** Times and work type of a correction, as recorded and as asked for ("Check-in time: 9:05 · Work type: Office"). */
  const dayText = (v: unknown): string | null => {
    if (entityKey !== 'attendance_correction' || !v || typeof v !== 'object') return null;
    const d = v as { checkInAt?: unknown; checkOutAt?: unknown; workTypeCode?: unknown };
    const time = (x: unknown) => (typeof x !== 'string' ? null : orgDayOf(zone, new Date(x)) === data.date ? formatTime(x, i18n.language) : formatDateTime(x, i18n.language));
    const parts = [
      [t('correction.inTime'), time(d.checkInAt)],
      [t('correction.outTime'), time(d.checkOutAt)],
      [t('correction.workType'), typeof d.workTypeCode === 'string' ? codeText('workTypeCode', d.workTypeCode) : null],
    ].filter(([, x]) => x).map(([name, x]) => `${name}: ${x}`);
    return parts.join(' · ') || t('approvals.code.nothing');
  };
  const hasRequested = !!data.requested && typeof data.requested === 'object';
  const rows = recordSummary(data, rawSchema, i18n.language, t, {
    // PHASE11 13.L1: "days not added yet" only when there are some
    hide: (k) => dup.has(k) || (entityKey === 'attendance_correction' && hasRequested && REQUESTED_TWICE.has(k)) || (entityKey === 'leave_request' && ((k === 'balanceExpected' && data.balanceExpected !== true) || k === 'yearStartMonth')),
    label: (k) => (k === 'typeCode' && entityKey === 'target' ? t('approvals.code.targetType') : i18n.exists(`approvals.field.${k}`) ? t(`approvals.field.${k}`) : null),
    value: (k, v) =>
      k === 'typeCode' && entityKey === 'leave_request' && typeof v === 'string'
        ? text.leaveType(v)
        : entityKey === 'leave_request' && k === 'balanceParts'
          ? (readLeaveParts(v)?.map((p) => leavePartInWords(p, t, i18n.language, false, typeof data.yearStartMonth === 'number' ? data.yearStartMonth : null)).join('\n') ?? null)
        : entityKey === 'leave_request' && k === 'balanceExpected'
          ? t('leave.parts.expected')
        : entityKey === 'leave_request' && LEAVE_FIGURES.has(k) && typeof v === 'number'
          ? leaveFigure(v, t, i18n.language)
        : entityKey === 'expense_claim' && Array.isArray(v)
          ? byTypeList(v)
        : (k === 'totalAmount' || k === 'amount') && typeof v === 'number' && typeof data.currency === 'string'
          ? text.amount({ value: v, currency: data.currency })
        : (k === 'original' || k === 'requested') && dayText(v) !== null
          ? dayText(v)
        : typeof v === 'string'
          ? codeText(k, v)
          : null,
    // Simulator round 5 L6: a claim's amounts by expense type ("TA / DA: ₹1,200, Lodging: ₹3,000").
    entry: (_k, code, v) =>
      entityKey === 'expense_claim' && typeof v === 'number'
        ? `${typeLabel(code)}: ${money(v)}`
        : null,
  });
  return (
    <View testID="approval-record-summary" style={{ gap: spacing.md }}>
      {/* Simulator round 5 L6: said only when the server sent a form this phone could not use (a record without a form
          — a leave, a claim — has nothing missing). */}
      {rawSchema ? <Body muted testID="approval-without-form">{t('approvals.recordWithoutForm')}</Body> : null}
      {rows.map((r) => (
        <View key={r.key} testID={`approval-record-${r.key}`} accessible accessibilityLabel={`${r.label}: ${r.value}`} style={{ gap: 2 }}>
          <Body style={{ fontWeight: '700' }}>{r.label}</Body>
          <Body muted={r.empty}>{r.value}</Body>
        </View>
      ))}
    </View>
  );
}

/**
 * PHASE8 §11.0 core-object approvals: a weekly / monthly plan (`plan`) or a plan change (`plan_change`) has no form; its
 * SNAPSHOT data is shown as person, plan kind, period, stops (per day) and the day changes (customer · from → to), with
 * counts formatted for the language (review M11).
 */
function PlanApprovalSummary({ entityKey, data }: { entityKey: string; data: Record<string, unknown> }) {
  const { t, i18n } = useTranslation();
  const rows = planApprovalRows(entityKey, data) ?? [];
  const n = (v: number) => formatCount(v, i18n.language);
  const day = (d: string | null) => (d ? formatDate(d, i18n.language) : '—');
  const lineText = (l: PlanApprovalLine) => {
    const who = l.customer ?? t('plan.approval.someone');
    if (l.action === 'ADD') return t('plan.approval.line.ADD', { customer: who, day: day(l.to) });
    if (l.action === 'REMOVE') return t('plan.approval.line.REMOVE', { customer: who, day: day(l.from ?? l.to) });
    if (l.action === 'MOVE') return t('plan.approval.line.MOVE', { customer: who, from: day(l.from), to: day(l.to) });
    return t('plan.approval.line.CHANGE', { customer: who, day: day(l.to ?? l.from) });
  };
  return (
    <View testID="approval-plan-summary" style={{ gap: spacing.md }}>
      {rows.map((r) => {
        let lines: string[];
        let more = 0;
        if (r.type === 'kind') lines = [t(`plan.kind.${r.value}`)];
        else if (r.type === 'period') lines = [t('plan.approval.periodValue', { from: formatDate(r.from, i18n.language), to: formatDate(r.to, i18n.language) })];
        else if (r.type === 'count') lines = [n(r.value)];
        else if (r.type === 'text') lines = [r.value];
        else if (r.type === 'days') {
          lines = r.days.map((d) => t('plan.approval.dayLine', { day: day(d.date), count: d.count, n: n(d.count) }));
          more = r.more;
        } else {
          lines = r.lines.map(lineText);
          more = r.more;
        }
        if (more > 0) lines.push(t('plan.approval.more', { count: more, n: n(more) }));
        return (
          <View key={r.key} testID={`approval-plan-${r.key}`} accessible accessibilityLabel={`${t(r.labelKey)}: ${lines.join(', ')}`} style={{ gap: 2 }}>
            <Body style={{ fontWeight: '700' }}>{t(r.labelKey)}</Body>
            {lines.map((l, i) => <Body key={i} muted>{l}</Body>)}
          </View>
        );
      })}
    </View>
  );
}

/**
 * Simulator part 2 N4: the outlets of a plan request (backend f7bdeee `planStops`, by day then sequence, at most 500), so
 * the approver sees where the person will go, not only how many stops: day, sequence, name and code, area / city,
 * purpose and time window.
 */
function PlanStopsList({ stops, truncated }: { stops: readonly PlanStop[]; truncated: boolean }) {
  const { t, i18n } = useTranslation();
  const masters = useMasters(PLAN_STOP_LISTS);
  const days = useMemo(() => {
    const out = new Map<string, PlanStop[]>();
    for (const st of stops) {
      const k = st.date ?? '';
      out.set(k, [...(out.get(k) ?? []), st]);
    }
    return [...out.entries()];
  }, [stops]);
  return (
    <View testID="approval-plan-outlets" style={{ gap: spacing.sm }}>
      <SectionLabel text={t('plan.approval.outlets')} />
      {!stops.length ? <Body muted testID="approval-plan-outlets-none">{t('plan.approval.outletsNone')}</Body> : null}
      {days.map(([date, list]) => (
        <View key={date || 'none'} style={{ gap: spacing.xs }}>
          {date ? <Body style={{ fontWeight: '700' }}>{formatDate(date, i18n.language)}</Body> : null}
          {list.map((st) => {
            const name = [st.customerName ?? t('plan.approval.someone'), st.customerCode ? `(${st.customerCode})` : null].filter(Boolean).join(' ');
            const place = [st.areaName, st.city].filter(Boolean).join(', ');
            const purpose = st.purposeCode ? masters.labelOf(MASTER_LIST.visitPurpose, st.purposeCode) : null;
            const time = st.timeFrom ? [formatClock(st.timeFrom, i18n.language), st.timeTo ? formatClock(st.timeTo, i18n.language) : null].filter(Boolean).join('–') : null;
            const detail = [place, purpose, time].filter(Boolean).join(' · ');
            const seq = st.sequence !== null ? `${formatCount(st.sequence, i18n.language)}. ` : '';
            return (
              <View key={st.itemId} testID={`approval-plan-outlet-${st.itemId}`} accessible accessibilityLabel={[`${seq}${name}`, detail].filter(Boolean).join(', ')}>
                <Body>{`${seq}${name}`}</Body>
                {detail ? <Body muted>{detail}</Body> : null}
              </View>
            );
          })}
        </View>
      ))}
      {truncated ? <Body muted testID="approval-plan-outlets-truncated">{t('plan.approval.outletsTruncated', { n: formatCount(stops.length, i18n.language) })}</Body> : null}
    </View>
  );
}
const PLAN_STOP_LISTS = [MASTER_LIST.visitPurpose];

/** What happened to the decision just sent: applied / request moved on (server wins) / refused / no answer. */
function OutcomeCard({ outcome }: { outcome: Outcome }) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  if (outcome.kind === 'done') {
    return (
      <Card testID="approval-done">
        <Body>{t(`approvals.done.${outcome.action}`, { status: approvalStatusLabel(t, outcome.status) })}</Body>
      </Card>
    );
  }
  if (outcome.kind === 'stale') {
    return (
      <Card testID="approval-conflict">
        <Body style={{ fontWeight: '700' }}>
          {outcome.status ? t('approvals.conflictDecided', { status: approvalStatusLabel(t, outcome.status) }) : t('approvals.conflictChanged')}
        </Body>
        <Body muted>{t('approvals.conflictReloaded')}</Body>
      </Card>
    );
  }
  const reason = approvalErrorReason(outcome.error);
  return (
    <Card testID={outcome.kind === 'retry' ? 'approval-retry-needed' : 'approval-refused'}>
      <Body>{errorText(outcome.error)}</Body>
      {outcome.kind === 'retry' ? <Body muted>{t('approvals.retryHint')}</Body> : null}
      {reason ? <Body testID="approval-refused-reason" muted>{t('sync.errorCode', { code: reason })}</Body> : null}
    </Card>
  );
}

/**
 * PHASE10 §4: comment (participant), delegate this step (pending approver → a person in scope, reason) and cancel
 * (my own pending request). Online only; one idempotency key per attempt (a retry of the same attempt replays).
 */
function OtherActions({ request, can, onDone }: { request: ApprovalSummary; can: ApprovalCan; onDone: () => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((st) => st.online);
  const [which, setWhich] = useState<ApprovalOtherAction | null>(null);
  const [comment, setComment] = useState('');
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);
  const [key, renew] = useOpKey();
  const open = (a: ApprovalOtherAction) => {
    setWhich(a);
    setComment('');
    setPerson(null);
    setMissing(null);
    setError(null);
  };
  async function send() {
    if (!which) return;
    if (which === 'DELEGATE' && !person) return setMissing('person');
    if ((which === 'COMMENT' || which === 'DELEGATE') && !comment.trim()) return setMissing('comment');
    setBusy(true);
    setError(null);
    try {
      await actions.approvalOtherAction(request, which, { comment, ...(person ? { delegateToUserId: person.id } : {}) }, key);
      renew();
      setDone(t(`approvals.other.done.${which}`));
      setWhich(null);
      onDone();
    } catch (e) {
      setError(e);
      if ((e as { code?: string }).code === 'CONFLICT') renew();
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: spacing.sm }} testID="approval-other">
      {done ? <Body testID="approval-other-done" style={{ color: theme.success }}>{done}</Body> : null}
      <View style={ACTION_ROW}>
        {can.comment ? <Button testID="approval-comment" variant="secondary" icon="chat" title={t('approvals.other.COMMENT')} disabled={!online} onPress={() => open('COMMENT')} style={ACTION_BUTTON} /> : null}
        {can.delegate ? <Button testID="approval-delegate" variant="secondary" icon="person" title={t('approvals.other.DELEGATE')} disabled={!online} onPress={() => open('DELEGATE')} style={ACTION_BUTTON} /> : null}
        {can.cancel ? <Button testID="approval-cancel-request" variant="danger" title={t('approvals.other.CANCEL')} disabled={!online} onPress={() => open('CANCEL')} style={ACTION_BUTTON} /> : null}
      </View>
      {which ? (
        <Sheet
          visible
          title={t(`approvals.other.${which}`)}
          onClose={() => setWhich(null)}
          testID="approval-other-sheet"
          footer={<Button testID="approval-other-send" variant={which === 'CANCEL' ? 'danger' : 'primary'} title={t(`approvals.other.send.${which}`)} loading={busy} onPress={() => void send()} style={{ flexGrow: 1 }} />}
        >
          {which === 'CANCEL' ? <Body>{t('approvals.other.cancelBody')}</Body> : null}
          {which === 'DELEGATE' ? (
            <>
              <Button testID="approval-other-person" variant="secondary" icon="person" title={person ? person.name : t('approvals.other.pickPerson')} onPress={() => setPicking(true)} />
              {missing === 'person' ? <Body testID="approval-other-person-error" style={{ color: theme.danger }}>{t('approvals.other.pickPerson')}</Body> : null}
              <PersonPicker visible={picking} title={t('approvals.other.pickPerson')} exclude={[request.requester.id]} testID="approval-other-people" onClose={() => setPicking(false)} onPick={(p) => { setPerson({ id: p.userId, name: p.name }); setPicking(false); }} />
            </>
          ) : null}
          <TextField
            testID="approval-other-comment"
            label={which === 'CANCEL' ? t('approvals.commentOptional') : `${t('approvals.reason')} *`}
            value={comment}
            onChangeText={setComment}
            multiline
            maxLength={REASON_MAX}
            error={missing === 'comment' ? t('approvals.reasonRequired') : null}
          />
          {error ? <Body testID="approval-other-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
        </Sheet>
      ) : null}
    </View>
  );
}
