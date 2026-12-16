import { useState, type ReactNode } from 'react';
import { Linking } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../../core/app';
import { getLocation } from '../../../core/location';
import { formatTime } from '../../../i18n';
import { actionLabel, availableActions, label, needsComment, stateOf, transitionFor } from '../../../core/workflow/workflow';
import { validate, visitCompleteSchema, visitMissedSchema, type FieldErrors } from '../../../validation/schemas';
import { Body, Button, Card, Choice, CtaBar, ErrorView, FeatureChip, HeaderButton, LinkText, Loading, Pill, Row, Screen, ScreenHeader, SectionTitle, SyncBadge, TextField } from '../../../ui/components';
import { spacing } from '../../../ui/theme';
import { useErrorText, useFieldError, useLocalQuery } from '../../../ui/hooks';
import { InlineError } from '../../../ui/authComponents';
import { ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate, useCan, useFieldAction } from '../../../ui/permissionGate';
import { MASTER_LIST } from '../../../core/masterLists';

/**
 * Visit execution. Available actions come from the tenant's visit workflow, not from code. Check-in, complete and
 * mark-missed have their own forms; any other transition of the workflow (seed v2: cancel, request reschedule) is a
 * button named by the transition's labels, asking for a comment when the transition needs one (PHASE7 §11.7.4).
 */
/** Needs the `visits` module (PHASE3_CONTRACT §4). */
export default function VisitScreenRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="visits">
      <PermissionGate capability="visits.view" title={t('visit.title')}>
        <VisitScreen />
      </PermissionGate>
    </ModuleGate>
  );
}

function VisitScreen() {
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const wf = useApp((s) => s.bootstrap?.workflows.visit);
  // PHASE4 §7: check-in / outcome need visit.record.create; without it the visit is view-only. They are field actions
  // (location disclosure first).
  const canExecute = useCan('visit.execute');
  const fieldAction = useFieldAction();
  const errorText = useErrorText();
  const { data, loading, error: loadError, reload } = useLocalQuery(async () => {
    const visit = await repos.visits.get(id);
    const customer = visit ? await repos.customers.get(visit.customerId) : null;
    const [outcomes, reasons] = await Promise.all([repos.masters.list(MASTER_LIST.visitOutcome), repos.masters.list(MASTER_LIST.missedReason)]);
    return { visit, customer, outcomes, reasons };
  }, [id]);

  const [mode, setMode] = useState<'complete' | 'missed' | 'action' | null>(null);
  /** The generic workflow action waiting for its comment (mode 'action'). */
  const [pending, setPending] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fieldError = useFieldError(errors);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)/beat'));
  const bare = (body: ReactNode) => (
    <Screen edges={['top']} testID="visit-screen" scroll={false} padded={false} header={<ScreenHeader title={t('visit.title')} onBack={goBack} backTestID="visit-header-back" />}>
      {body}
    </Screen>
  );
  if (loading) return bare(<Loading />);
  if (loadError) return bare(<ErrorView message={t('common.loadFailed')} onRetry={reload} action={{ title: t('common.back'), onPress: goBack, testID: 'visit-back' }} />);
  const visit = data?.visit;
  if (!visit || !wf) {
    return bare(<ErrorView message={t('visit.notFound')} action={{ title: t('common.back'), onPress: goBack, testID: 'visit-back' }} />);
  }
  const state = stateOf(wf, visit.status);
  const workflowActs = availableActions(wf, visit.status);
  const acts = canExecute ? workflowActs : [];
  const opts = (list: { code: string; labels: Record<string, string | undefined> }[]) => list.map((m) => ({ value: m.code, label: label(m.labels, i18n.language, m.code) }));

  /** Runs a visit action; true on success. Errors stay on screen (InlineError) and nothing navigates. */
  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setMode(null);
      setChoice(null);
      setNotes('');
      return true;
    } catch (e) {
      setErr(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (mode === 'action' && pending) {
      if (!notes.trim()) return setErrors({ notes: { key: 'visit.commentRequired' } });
      setErrors({});
      if (await run(() => actions.runVisitAction(visit!.id, pending, notes))) setPending(null);
      return;
    }
    if (mode === 'complete') {
      const v = validate(visitCompleteSchema, { outcome: choice ?? '', notes });
      if (!v.ok) return setErrors(v.errors);
      setErrors({});
      if (await run(() => actions.completeVisit(visit!.id, v.data.outcome, v.data.notes))) goBack();
    } else if (mode === 'missed') {
      const v = validate(visitMissedSchema, { reason: choice ?? '', notes });
      if (!v.ok) return setErrors(v.errors);
      setErrors({});
      if (await run(() => actions.markVisitMissed(visit!.id, v.data.reason, v.data.notes))) goBack();
    }
  }

  // PHASE7 §11.7.4: other transitions of the workflow (cancel, request reschedule …) named by their own labels.
  const STANDARD = new Set(['check_in', 'complete', 'mark_missed']);
  const otherActs = acts.filter((a) => !STANDARD.has(a));
  const nameOf = (a: string) => actionLabel(wf, a, i18n.language, visit.status) ?? t(`sync.action.${a}`, { defaultValue: label(stateOf(wf, transitionFor(wf, visit.status, a)?.to ?? '')?.labels, i18n.language, a) });
  const startAction = (a: string) =>
    fieldAction(() => {
      if (needsComment(transitionFor(wf, visit.status, a))) {
        setPending(a);
        setNotes('');
        setErrors({});
        setMode('action');
      } else {
        void run(() => actions.runVisitAction(visit.id, a, null));
      }
    });

  const customer = data?.customer;
  const statusLabel = label(state?.labels, i18n.language, visit.status);
  // Primary action goes in the sticky CTA bar; the workflow (tenant data) decides which actions exist.
  const primary = acts.includes('check_in') ? 'check_in' : acts.includes('complete') ? 'complete' : null;
  const time = visit.completedAt ? formatTime(visit.completedAt, i18n.language) : visit.checkInAt ? formatTime(visit.checkInAt, i18n.language) : '—';
  const phone = customer?.phone;

  const footer =
    mode !== null ? (
      <>
        <Button testID="visit-submit" title={t('visit.submit')} loading={busy} onPress={submit} />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => { setMode(null); setPending(null); }} />
      </>
    ) : primary === 'check_in' ? (
      <CtaBar
        testID="visit-check-in"
        icon="location"
        title={t('visit.checkIn')}
        subtitle={customer?.name ?? null}
        loading={busy}
        onPress={() => fieldAction(() => run(async () => actions.checkInVisit(visit.id, await getLocation(false))))}
      />
    ) : primary === 'complete' ? (
      <CtaBar testID="visit-complete" icon="check" title={t('visit.complete')} subtitle={customer?.name ?? null} onPress={() => fieldAction(() => setMode('complete'))} />
    ) : undefined;

  return (
    <Screen
      testID="visit-screen"
      footer={footer}
      header={
        <ScreenHeader
          title={customer?.name ?? '—'}
          subtitle={customer?.address ?? null}
          onBack={goBack}
          backTestID="visit-header-back"
          right={phone ? <HeaderButton testID="visit-call" icon="phone" label={`${t('customers.phone')}: ${phone}`} onPress={() => void Linking.openURL(`tel:${phone}`)} /> : null}
        >
          <Row style={{ flexWrap: 'wrap' }}>
            <Pill label={statusLabel} tone="primary" />
            <SyncBadge status={visit.syncStatus} />
          </Row>
        </ScreenHeader>
      }
    >
      <Row style={{ gap: spacing.sm, alignItems: 'stretch' }}>
        <FeatureChip icon="route" caption={t('visit.stop')} value={visit.sequence != null ? String(visit.sequence) : '—'} />
        <FeatureChip icon="flag" caption={t('visit.status')} value={statusLabel} />
        <FeatureChip icon="clock" caption={t('visit.time')} value={time} />
        <FeatureChip icon="cloudUpload" caption={t('visit.sync')} value={t(`status.${visit.syncStatus}`)} />
      </Row>

      <SectionTitle title={t('visit.overview')} />
      <Card>
        {visit.checkInAt ? <Body muted>{t('visit.checkedInAt', { time: formatTime(visit.checkInAt, i18n.language) })}</Body> : null}
        {visit.completedAt ? <Body muted>{t('visit.completedAt', { time: formatTime(visit.completedAt, i18n.language) })}</Body> : null}
        <Body muted={!visit.notes}>{visit.notes ?? t('visit.noNotes')}</Body>
        {visit.syncStatus !== 'SYNCED' ? <LinkText testID="visit-sync-details" label={t('visit.syncDetails')} onPress={() => router.navigate('/(app)/(tabs)/sync')} /> : null}
      </Card>
      <InlineError testID="visit-error" message={err} />

      {mode === null ? (
        <>
          {acts.includes('check_in') && primary !== 'check_in' ? (
            <Button testID="visit-check-in" title={t('visit.checkIn')} loading={busy} onPress={() => fieldAction(() => run(async () => actions.checkInVisit(visit.id, await getLocation(false))))} />
          ) : null}
          {acts.includes('complete') && primary !== 'complete' ? <Button testID="visit-complete" title={t('visit.complete')} onPress={() => fieldAction(() => setMode('complete'))} /> : null}
          {acts.includes('mark_missed') ? <Button testID="visit-missed" icon="flag" title={t('visit.markMissed')} variant="secondary" onPress={() => fieldAction(() => setMode('missed'))} /> : null}
          {otherActs.map((a) => (
            <Button key={a} testID={`visit-action-${a}`} title={nameOf(a)} variant="secondary" loading={busy && pending === a} onPress={() => startAction(a)} />
          ))}
          {!canExecute && workflowActs.length ? <Body testID="visit-view-only" muted>{t('authz.viewOnly')}</Body> : null}
          {!primary && !acts.includes('mark_missed') && !otherActs.length && (canExecute || !workflowActs.length) ? <Body muted>{t('visit.noActions')}</Body> : null}
        </>
      ) : mode === 'action' && pending ? (
        <Card testID="visit-action-form">
          <Body style={{ fontWeight: '700' }}>{nameOf(pending)}</Body>
          <TextField testID="visit-comment" label={t('visit.comment')} placeholder={t('visit.commentPlaceholder')} value={notes} onChangeText={setNotes} multiline maxLength={2000} error={fieldError('notes')} />
        </Card>
      ) : (
        <Card>
          <Choice
            testIDPrefix={mode === 'complete' ? 'outcome' : 'reason'}
            label={mode === 'complete' ? t('visit.outcome') : t('visit.missedReason')}
            options={opts(mode === 'complete' ? data!.outcomes : data!.reasons)}
            value={choice}
            onChange={setChoice}
            error={fieldError(mode === 'complete' ? 'outcome' : 'reason')}
          />
          <TextField testID="visit-notes" label={t('visit.notes')} placeholder={t('visit.notesPlaceholder')} value={notes} onChangeText={setNotes} multiline maxLength={500} error={fieldError('notes')} />
        </Card>
      )}
    </Screen>
  );
}
