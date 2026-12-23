import { useMemo, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../../core/app';
import { hasAnyPermission } from '../../../../core/authz';
import { exceptionActionIssues, type ExceptionDetail, type ExceptionOption } from '../../../../core/team/reads';
import { label as labelOf } from '../../../../core/workflow/workflow';
import { formatDateTime } from '../../../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../../ui/components';
import { AsOfNotice, useCachedRead } from '../../../../ui/fieldwork';
import { formatDateValue, Sheet } from '../../../../ui/forms/pickers';
import { useErrorText } from '../../../../ui/hooks';
import { DateButton, goBackOr, PersonPicker, TeamGate, useOpKey } from '../../../../ui/team';
import { spacing, useTheme } from '../../../../ui/theme';
import { useMasters } from '../../../../ui/customers';
import { MASTER_LIST } from '../../../../core/masterLists';

/**
 * Exception detail (PHASE10 §4 screen 39): facts, carry-forward chain and action history; actions the server offers
 * (RESCHEDULE / REASSIGN / CARRY_FORWARD / CANCEL / ESCALATE …) with what each needs (date, person in scope with
 * capacity, reason). Online only; a CONFLICT reloads the server copy (server wins).
 */
export default function ExceptionRoute() {
  return (
    <TeamGate navKey="team-exceptions">
      <ExceptionScreen />
    </TeamGate>
  );
}

function ExceptionScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const canAct = useApp((s) => hasAnyPermission(s.bootstrap, ['exception.record.action']));
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const view = useCachedRead(() => actions.teamException(id), [id]);
  const [choice, setChoice] = useState<ExceptionOption | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Simulator low (raw LEAVE / CARRY_FORWARD): the organization's reason label, else the phone's word, else the code.
  const reasons = useMasters(useMemo(() => [MASTER_LIST.missedReason], []));
  const reasonLabel = (code: string) => {
    const org = reasons.labelOf(MASTER_LIST.missedReason, code);
    return org && org !== code ? org : t(`teamExceptions.reasonCode.${code}`, { defaultValue: code });
  };
  const header = <ScreenHeader title={t('teamExceptions.detail')} onBack={() => goBackOr()} backTestID="exception-back" />;
  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={3} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data && (view.error as { code?: string } | null)?.code === 'NOT_FOUND') body = <Empty icon="lock" message={t('team.notAvailable')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else {
    const x = view.data;
    body = (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }} refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}>
        <AsOfNotice testID="exception-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <Card testID="exception-facts">
          <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <Body style={{ fontWeight: '700' }}>{t(`teamExceptions.kind.${x.kind}`, { defaultValue: x.kind })}</Body>
            <Pill testID="exception-status" label={t(`teamExceptions.status.${x.status}`, { defaultValue: x.status })} tone={x.status === 'OPEN' ? 'warning' : 'neutral'} />
          </Row>
          <Body>{[x.userName, x.customerName].filter(Boolean).join(' · ')}</Body>
          <Body muted>{formatDateValue(x.date, i18n.language)}</Body>
          {x.reasonCode ? <Body muted>{t('teamExceptions.reason', { reason: reasonLabel(x.reasonCode) })}</Body> : null}
          {x.remark ? <Body muted>{x.remark}</Body> : null}
          {x.ownerName ? <Body muted>{t('teamExceptions.owner', { name: x.ownerName })}</Body> : null}
        </Card>
        {done ? <Body testID="exception-done" style={{ color: theme.success }}>{done}</Body> : null}
        {x.status === 'OPEN' && canAct && x.availableActions.length ? (
          <View style={{ gap: spacing.sm }} testID="exception-actions">
            <SectionLabel text={t('teamExceptions.actions')} />
            {!online ? <Body muted testID="exception-offline">{t('team.onlineOnly')}</Body> : null}
            <Row style={{ flexWrap: 'wrap' }}>
              {x.availableActions.map((o) => (
                <Button key={o.action} testID={`exception-action-${o.action}`} variant={o.action === 'CANCEL' ? 'danger' : 'secondary'} title={labelOf(o.labels, i18n.language, o.action)} disabled={!online} onPress={() => setChoice(o)} />
              ))}
            </Row>
          </View>
        ) : null}
        {x.chain.length ? (
          <View style={{ gap: spacing.sm }} testID="exception-chain">
            <SectionLabel text={t('teamExceptions.chain')} />
            {x.chain.map((c) => (
              <Card key={c.id}>
                <Body>{t('teamExceptions.chainLine', { from: formatDateValue(c.originalDate, i18n.language), to: formatDateValue(c.newDate, i18n.language), who: c.newUserName ?? '' })}</Body>
                <Body muted>{c.decision}</Body>
              </Card>
            ))}
          </View>
        ) : null}
        <SectionLabel text={t('teamExceptions.history')} />
        {!x.actions.length ? <Body muted>{t('teamExceptions.noHistory')}</Body> : null}
        {x.actions.map((a) => (
          <Card key={a.id || a.at}>
            <Body style={{ fontWeight: '700' }}>{labelOf(x.availableActions.find((o) => o.action === a.action)?.labels, i18n.language, t(`teamExceptions.action.${a.action}`, { defaultValue: a.action }))}</Body>
            <Body muted>{[a.actorName, formatDateTime(a.at, i18n.language)].filter(Boolean).join(' · ')}</Body>
            {a.newDate ? <Body muted>{formatDateValue(a.newDate, i18n.language)}</Body> : null}
            {a.reason ? <Body muted>{a.reason}</Body> : null}
          </Card>
        ))}
      </ScrollView>
    );
  }
  return (
    <Screen testID="exception-screen" header={header} scroll={false} padded={false}>
      {body}
      {choice && view.data ? (
        <ActionSheet
          x={view.data}
          option={choice}
          onClose={() => setChoice(null)}
          onDone={(label) => {
            setChoice(null);
            setDone(t('teamExceptions.doneMsg', { action: label }));
            void view.reload();
          }}
          onConflict={() => void view.reload()}
        />
      ) : null}
    </Screen>
  );
}

function ActionSheet({ x, option, onClose, onDone, onConflict }: { x: ExceptionDetail; option: ExceptionOption; onClose: () => void; onDone: (label: string) => void; onConflict: () => void }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const today = useOrgToday();
  const [date, setDate] = useState<string | null>(null);
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [key, renew] = useOpKey();
  const title = labelOf(option.labels, i18n.language, option.action);
  async function send() {
    const miss = exceptionActionIssues(option, { date, userId: person?.id ?? null, reason });
    setMissing(miss);
    if (miss.length) return;
    setBusy(true);
    setError(null);
    try {
      await actions.exceptionAction(x.id, { version: x.version, action: option.action, ...(date ? { date } : {}), ...(person ? { userId: person.id } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) }, key);
      renew();
      onDone(title);
    } catch (e) {
      setError(e);
      if ((e as { code?: string }).code === 'CONFLICT') {
        renew();
        onConflict();
      }
    } finally {
      setBusy(false);
    }
  }
  const need = t('common.required');
  return (
    <Sheet visible title={title} onClose={onClose} testID="exception-sheet" footer={<Button testID="exception-sheet-send" icon="check" title={title} loading={busy} onPress={() => void send()} style={{ flexGrow: 1 }} />}>
      {option.dateRequired || option.action === 'RESCHEDULE' ? <DateButton testID="exception-sheet-date" label={t('teamExceptions.newDate')} value={date} onChange={setDate} today={today} min={today} error={missing.includes('date') ? need : null} /> : null}
      {option.userRequired ? (
        <>
          <Button testID="exception-sheet-person" variant="secondary" icon="person" title={person ? person.name : t('teamExceptions.pickPerson')} onPress={() => setPicking(true)} />
          {missing.includes('userId') ? <Body testID="exception-sheet-person-error" style={{ color: theme.danger }}>{need}</Body> : null}
          <PersonPicker visible={picking} title={t('teamExceptions.pickPerson')} exclude={[x.userId]} testID="exception-sheet-people" onClose={() => setPicking(false)} onPick={(p) => { setPerson({ id: p.userId, name: p.name }); setPicking(false); }} />
        </>
      ) : null}
      <TextField testID="exception-sheet-reason" label={option.reasonRequired ? t('teamExceptions.reasonRequired') : t('teamExceptions.reasonOptional')} value={reason} onChangeText={setReason} maxLength={500} error={missing.includes('reason') ? need : null} />
      {error ? <Body testID="exception-sheet-error" style={{ color: theme.danger }}>{(error as { code?: string }).code === 'CONFLICT' ? t('teamExceptions.conflict') : errorText(error)}</Body> : null}
    </Sheet>
  );
}
