import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../../core/app';
import { getLocation } from '../../../core/location';
import { formatTime } from '../../../i18n';
import { availableActions, label, stateOf } from '../../../core/workflow/workflow';
import { validate, visitCompleteSchema, visitMissedSchema, type FieldErrors } from '../../../validation/schemas';
import { Body, Button, Card, Choice, ErrorView, Loading, Pill, Row, Screen, SyncBadge, TextField, Title } from '../../../ui/components';
import { useErrorText, useFieldError, useLocalQuery } from '../../../ui/hooks';

/** Visit execution. Available actions come from the tenant's visit workflow, not from code. */
export default function VisitScreen() {
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const wf = useApp((s) => s.bootstrap?.workflows.visit);
  const errorText = useErrorText();
  const { data, loading } = useLocalQuery(async () => {
    const visit = await repos.visits.get(id);
    const customer = visit ? await repos.customers.get(visit.customerId) : null;
    const [outcomes, reasons] = await Promise.all([repos.masters.list('visit_outcome'), repos.masters.list('missed_reason')]);
    return { visit, customer, outcomes, reasons };
  }, [id]);

  const [mode, setMode] = useState<'complete' | 'missed' | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fieldError = useFieldError(errors);

  if (loading) return <Loading />;
  const visit = data?.visit;
  if (!visit || !wf) return <ErrorView message={t('errors.NOT_FOUND')} />;
  const state = stateOf(wf, visit.status);
  const acts = availableActions(wf, visit.status);
  const opts = (list: { code: string; labels: Record<string, string | undefined> }[]) => list.map((m) => ({ value: m.code, label: label(m.labels, i18n.language, m.code) }));

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setMode(null);
      setChoice(null);
      setNotes('');
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (mode === 'complete') {
      const v = validate(visitCompleteSchema, { outcome: choice ?? '', notes });
      if (!v.ok) return setErrors(v.errors);
      setErrors({});
      await run(() => actions.completeVisit(visit!.id, v.data.outcome, v.data.notes));
      router.back();
    } else if (mode === 'missed') {
      const v = validate(visitMissedSchema, { reason: choice ?? '', notes });
      if (!v.ok) return setErrors(v.errors);
      setErrors({});
      await run(() => actions.markVisitMissed(visit!.id, v.data.reason, v.data.notes));
      router.back();
    }
  }

  return (
    <Screen edges={[]} testID="visit-screen">
      <Title>{data?.customer?.name ?? '—'}</Title>
      <Row>
        <Pill label={label(state?.labels, i18n.language, visit.status)} tone="primary" />
        <SyncBadge status={visit.syncStatus} />
      </Row>
      {data?.customer?.address ? <Body muted>{data.customer.address}</Body> : null}
      {visit.checkInAt ? <Body muted>{t('visit.checkedInAt', { time: formatTime(visit.checkInAt, i18n.language) })}</Body> : null}
      {visit.completedAt ? <Body muted>{t('visit.completedAt', { time: formatTime(visit.completedAt, i18n.language) })}</Body> : null}
      {visit.notes ? <Body>{visit.notes}</Body> : null}
      {err ? <Body style={{ color: 'red' }}>{err}</Body> : null}

      {mode === null ? (
        <>
          {acts.includes('check_in') ? (
            <Button testID="visit-check-in" title={t('visit.checkIn')} loading={busy} onPress={() => run(async () => actions.checkInVisit(visit.id, await getLocation(false)))} />
          ) : null}
          {acts.includes('complete') ? <Button testID="visit-complete" title={t('visit.complete')} onPress={() => setMode('complete')} /> : null}
          {acts.includes('mark_missed') ? <Button testID="visit-missed" title={t('visit.markMissed')} variant="secondary" onPress={() => setMode('missed')} /> : null}
        </>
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
          <Button testID="visit-submit" title={t('visit.submit')} loading={busy} onPress={submit} />
          <Button title={t('common.cancel')} variant="ghost" onPress={() => setMode(null)} />
        </Card>
      )}
    </Screen>
  );
}
