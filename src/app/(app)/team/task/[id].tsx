import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../../core/app';
import { hasAnyPermission } from '../../../../core/authz';
import type { TeamTaskDetail } from '../../../../core/team/reads';
import { actionLabel, label as labelOf } from '../../../../core/workflow/workflow';
import { formatDateTime } from '../../../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../../ui/components';
import { AsOfNotice, StatusPill, useCachedRead } from '../../../../ui/fieldwork';
import { Sheet } from '../../../../ui/forms/pickers';
import { useErrorText } from '../../../../ui/hooks';
import { goBackOr, PersonPicker, TeamGate, useOpKey } from '../../../../ui/team';
import { spacing, useTheme } from '../../../../ui/theme';

type Pending = { kind: 'transition'; action: string; label: string; reasonRequired: boolean } | { kind: 'reassign'; to: { id: string; name: string } } | null;

/**
 * Team task detail (PHASE10 §4 screen 40): facts, history and comments; manager actions the server offers
 * (close / return / cancel — reason where the rule says so), reassign to a person in scope (reason), comment.
 * Online only; each decision carries its idempotency key; CONFLICT reloads the server copy.
 */
export default function TeamTaskRoute() {
  return (
    <TeamGate navKey="team-tasks">
      <TeamTask />
    </TeamGate>
  );
}

function TeamTask() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const taskWf = useApp((s) => s.bootstrap?.workflows?.task);
  const online = useApp((s) => s.online);
  const canReassign = useApp((s) => hasAnyPermission(s.bootstrap, ['task.record.create']));
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const view = useCachedRead(() => actions.teamTask(id), [id]);
  const [pending, setPending] = useState<Pending>(null);
  const [picking, setPicking] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [commentKey, renewComment] = useOpKey();

  async function sendComment() {
    if (!comment.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await actions.teamTaskComment(id, comment.trim(), commentKey);
      renewComment();
      setComment('');
      void view.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  // The action's own label (task workflow), else what kind of entry it is — never the raw action / kind.
  const historyText = (h: { kind: string; action: string | null; fromState: string | null }) =>
    (h.kind !== 'COMMENT' && h.action && taskWf ? actionLabel(taskWf, h.action, i18n.language, h.fromState ?? undefined) : null) ??
    t(`teamTasks.kind.${h.kind}`, { defaultValue: t('teamTasks.kind.OTHER') });
  const header = <ScreenHeader title={t('teamTasks.detail')} onBack={() => goBackOr()} backTestID="team-task-back" />;
  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={3} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data && (view.error as { code?: string } | null)?.code === 'NOT_FOUND') body = <Empty icon="lock" message={t('team.notAvailable')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else {
    const x = view.data;
    const closed = x.statusCategory === 'DONE' || x.statusCategory === 'CANCELLED';
    body = (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }} refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}>
        <AsOfNotice testID="team-task-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <Card testID="team-task-facts">
          <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <Body style={{ fontWeight: '700', flexShrink: 1 }}>{x.title}</Body>
            <StatusPill testID="team-task-status" code={x.status} labels={x.statusLabels} category={x.statusCategory} />
          </Row>
          <Body>{t('teamTasks.assignee', { name: x.assignee?.name ?? t('common.notAvailable') })}</Body>
          <Row style={{ flexWrap: 'wrap' }}>
            <Body muted>{t('teamTasks.due', { when: formatDateTime(x.dueAt, i18n.language) })}</Body>
            {x.overdue ? <Pill label={t('tasks.overdue')} tone="danger" /> : null}
          </Row>
          {x.customer ? <Body muted>{x.customer.name}</Body> : null}
          {x.description ? <Body>{x.description}</Body> : null}
          {x.positionsHidden ? <Body muted testID="team-task-places-hidden">{t('forms.geo.hidden')}</Body> : null}
        </Card>
        {!online ? <Body muted testID="team-task-offline">{t('team.onlineOnly')}</Body> : null}
        {error ? <Body testID="team-task-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
        {(x.actions.length || (canReassign && !closed)) ? (
          <Row style={{ flexWrap: 'wrap' }} testID="team-task-actions">
            {x.actions.map((a) => {
              const lbl = labelOf(a.labels, i18n.language, a.action);
              return <Button key={a.action} testID={`team-task-action-${a.action}`} variant={a.action === 'cancel' ? 'danger' : 'secondary'} title={lbl} disabled={!online} onPress={() => setPending({ kind: 'transition', action: a.action, label: lbl, reasonRequired: a.reasonRequired })} />;
            })}
            {canReassign && !closed ? <Button testID="team-task-reassign" variant="secondary" icon="person" title={t('teamTasks.reassign')} disabled={!online} onPress={() => setPicking(true)} /> : null}
          </Row>
        ) : null}
        <SectionLabel text={t('teamTasks.history')} />
        {!x.history.length ? <Body muted>{t('teamTasks.noHistory')}</Body> : null}
        {x.history.map((h) => (
          <Card key={h.id || h.at}>
            <Body style={{ fontWeight: '700' }}>{historyText(h)}</Body>
            {h.comment ? <Body>{h.comment}</Body> : null}
            <Body muted>{[h.actorName, h.at ? formatDateTime(h.at, i18n.language) : null].filter(Boolean).join(' · ')}</Body>
          </Card>
        ))}
        <View style={{ gap: spacing.sm }}>
          <TextField testID="team-task-comment" label={t('teamTasks.addComment')} value={comment} onChangeText={setComment} multiline maxLength={2000} />
          <Button testID="team-task-comment-send" icon="chat" title={t('teamTasks.send')} loading={busy} disabled={!online || !comment.trim()} onPress={() => void sendComment()} />
        </View>
      </ScrollView>
    );
  }
  return (
    <Screen testID="team-task-screen" header={header} scroll={false} padded={false}>
      {body}
      {view.data ? (
        <PersonPicker visible={picking} title={t('teamTasks.reassignTo')} exclude={view.data.assignee ? [view.data.assignee.id] : []} testID="team-task-people" onClose={() => setPicking(false)} onPick={(p) => { setPicking(false); setPending({ kind: 'reassign', to: { id: p.userId, name: p.name } }); }} />
      ) : null}
      {pending && view.data ? <DecisionSheet task={view.data} pending={pending} onClose={() => setPending(null)} onDone={() => { setPending(null); void view.reload(); }} /> : null}
    </Screen>
  );
}

function DecisionSheet({ task, pending, onClose, onDone }: { task: TeamTaskDetail; pending: NonNullable<Pending>; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [key, renew] = useOpKey();
  const needReason = pending.kind === 'reassign' || pending.reasonRequired;
  const title = pending.kind === 'reassign' ? t('teamTasks.reassignConfirm', { name: pending.to.name }) : pending.label;
  async function send() {
    if (needReason && !reason.trim()) return setMissing(true);
    setBusy(true);
    setError(null);
    try {
      if (pending.kind === 'reassign') await actions.reassignTeamTask(task.id, { version: task.version, userId: pending.to.id, reason: reason.trim() }, key);
      else await actions.teamTaskTransition(task.id, { action: pending.action, version: task.version, ...(reason.trim() ? { comment: reason.trim() } : {}) }, key);
      renew();
      onDone();
    } catch (e) {
      setError(e);
      if ((e as { code?: string }).code === 'CONFLICT') renew();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet visible title={title} onClose={onClose} testID="team-task-sheet" footer={<Button testID="team-task-sheet-send" icon="check" title={t('common.confirm')} loading={busy} onPress={() => void send()} style={{ flexGrow: 1 }} />}>
      <TextField testID="team-task-sheet-reason" label={needReason ? t('teamTasks.reasonRequired') : t('teamTasks.reasonOptional')} value={reason} onChangeText={setReason} multiline maxLength={2000} error={missing ? t('common.required') : null} />
      {error ? <Body testID="team-task-sheet-error" style={{ color: theme.danger }}>{(error as { code?: string }).code === 'CONFLICT' ? t('teamTasks.conflict') : errorText(error)}</Body> : null}
    </Sheet>
  );
}
