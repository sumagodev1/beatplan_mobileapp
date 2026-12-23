import { useMemo, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Alert, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp } from '../../../core/app';
import type { WorkflowTransition } from '../../../core/api/contracts';
import { canExecuteTasks, canViewTasks } from '../../../core/authz';
import { parseWith, taskRecordSchema, type TaskRecord } from '../../../core/fieldwork/contract';
import type { NewFileRef } from '../../../core/fieldwork/files';
import { missingTaskEvidence, taskActionNeedsEvidence, taskActions } from '../../../core/fieldwork/views';
import { getFix } from '../../../core/location';
import { MASTER_LIST } from '../../../core/masterLists';
import { actionLabel } from '../../../core/workflow/workflow';
import { formatDateTime } from '../../../i18n';
import { Body, Button, Card, Empty, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel, TextField } from '../../../ui/components';
import { useMasters } from '../../../ui/customers';
import { EvidenceStrip, Fact, RecordSyncState, StatusPill } from '../../../ui/fieldwork';
import { Sheet } from '../../../ui/forms/pickers';
import { useLocalQuery } from '../../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing } from '../../../ui/theme';

/** At most this many evidence photos per action (FilePurpose TASK_EVIDENCE; the server re-checks). */
const MAX_TASK_PHOTOS = 10;

/**
 * Task detail (PHASE10 §1.2 #22): what, when, where, the evidence rule of its category, and the assignee's workflow
 * actions (accept / start / submit … — tenant workflow `task` in the bootstrap). Actions are queued (sync `task`
 * ACTION) with comment, photos and GPS as the category asks; the progress note is an UPDATE. Comments thread is
 * online and lands with backend N.4 (`/mobile/tasks/:id/comments`).
 */
export default function TaskRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewTasks(s.bootstrap));
  return (
    <ModuleGate module="tasks">
      <AllowedGate allowed={allowed} title={t('tasks.title')}>
        <TaskDetail />
      </AllowedGate>
    </ModuleGate>
  );
}

function TaskDetail() {
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const boot = useApp((s) => s.bootstrap);
  const wf = boot?.workflows?.task;
  const canAct = canExecuteTasks(boot);
  const { data, loading } = useLocalQuery(() => actions.fieldRecordWithSync('task', String(id)), [id]);
  const customer = useLocalQuery(async () => {
    const cid = data?.row?.record.customerId;
    return typeof cid === 'string' ? repos.customers.get(cid) : null;
  }, [data?.row?.record.customerId]);
  const masters = useMasters(useMemo(() => [MASTER_LIST.taskCategory, MASTER_LIST.priority], []));
  const task = data?.row ? parseWith(taskRecordSchema, data.row.record) : null;
  const description = typeof data?.row?.record.description === 'string' ? data.row.record.description : null;
  const [sheet, setSheet] = useState<WorkflowTransition | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const goBack = () => (router.canGoBack() ? router.back() : goHome());
  const header = <ScreenHeader title={t('tasks.detailTitle')} onBack={goBack} backTestID="task-back" />;

  if (loading && !data) return <Screen header={header}><Loading /></Screen>;
  if (!task) return <Screen header={header} testID="task-missing"><Empty icon="task" message={t('tasks.notOnPhone')} /></Screen>;

  // Simulator M10 (contract 1.2 #22): a queued action moved the local copy to its target state, so the next step can be
  // chained offline; the ops go in order and the server's answers replace the copy. A refused / conflicting action
  // stops the chain until it is resolved in the Sync centre.
  const stuck = data?.sync?.status === 'FAILED' || data?.sync?.status === 'CONFLICT' || data?.sync?.status === 'BLOCKED_BY_POLICY';
  const transitions = canAct && !stuck ? taskActions(wf, task.status, boot) : [];
  const nameOf = (a: string) => (wf ? actionLabel(wf, a, i18n.language, task.status) : null) ?? t(`tasks.action.${a}`, { defaultValue: a });
  const done = task.statusCategory === 'DONE' || task.statusCategory === 'CANCELLED';

  const saveNote = async () => {
    if (!note?.trim()) return;
    setSavingNote(true);
    try {
      await actions.taskProgress(task.id, note);
      setNote(null);
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <Screen testID="task-screen" header={header}>
      <Card testID="task-card">
        <Body>{task.title || t('tasks.untitled')}</Body>
        <Row style={{ flexWrap: 'wrap' }}>
          <StatusPill code={task.status} labels={task.statusLabels} category={task.statusCategory} testID="task-status" />
          {task.overdue && !done ? <Pill tone="danger" icon="warning" label={t('tasks.overdue')} /> : null}
        </Row>
        {description ? <Body muted testID="task-description">{description}</Body> : null}
        {task.dueAt ? <Fact label={t('tasks.dueLabel')} value={formatDateTime(task.dueAt, i18n.language)} testID="task-due" /> : null}
        {task.categoryCode ? <Fact label={t('tasks.category')} value={masters.labelOf(MASTER_LIST.taskCategory, task.categoryCode) ?? task.categoryCode} /> : null}
        {task.priorityCode ? <Fact label={t('tasks.priority')} value={masters.labelOf(MASTER_LIST.priority, task.priorityCode) ?? task.priorityCode} /> : null}
        {customer.data ? (
          <Fact label={t('tasks.customer')} value={customer.data.name} testID="task-customer" />
        ) : null}
        {task.escalation ? <Fact label={t('tasks.escalatedTo')} value={task.escalation.escalatedToName ?? '—'} testID="task-escalation" /> : null}
        <RecordSyncState sync={data?.sync ?? null} actionLabel={nameOf} testID="task-sync" />
      </Card>

      {task.evidenceRule && (task.evidenceRule.photo || task.evidenceRule.gps || task.evidenceRule.comment) ? (
        <InfoNotice
          testID="task-evidence-rule"
          title={t('tasks.evidenceTitle')}
          body={[
            task.evidenceRule.photo ? t('tasks.evidencePhotos', { count: task.evidenceRule.minPhotos || 1 }) : null,
            task.evidenceRule.gps ? t('tasks.evidenceGps') : null,
            task.evidenceRule.comment ? t('tasks.evidenceComment') : null,
          ].filter(Boolean).join(' · ')}
        />
      ) : null}

      {task.lastComment ? (
        <Card testID="task-last-comment">
          <SectionLabel text={t('tasks.lastComment')} />
          <Body>{task.lastComment}</Body>
        </Card>
      ) : null}

      {transitions.length ? (
        <View style={{ gap: spacing.sm }}>
          {transitions.map((tr, i) => (
            <Button key={tr.action} testID={`task-action-${tr.action}`} variant={i === 0 ? 'primary' : 'secondary'} title={nameOf(tr.action)} onPress={() => setSheet(tr)} />
          ))}
        </View>
      ) : !canAct ? (
        <InfoNotice testID="task-read-only" title={t('tasks.readOnly')} />
      ) : null}

      {!done && canAct ? (
        <Card testID="task-progress">
          <TextField
            testID="task-progress-input"
            label={t('tasks.progressNote')}
            multiline
            maxLength={2000}
            value={note ?? task.progressNote ?? ''}
            onChangeText={setNote}
          />
          <Button testID="task-progress-save" variant="secondary" title={t('tasks.saveNote')} disabled={!note?.trim() || note === task.progressNote} loading={savingNote} onPress={() => void saveNote()} />
        </Card>
      ) : null}

      {sheet ? <ActionSheet taskId={task.id} rule={task.evidenceRule} tr={sheet} title={nameOf(sheet.action)} needsEvidence={taskActionNeedsEvidence(wf, sheet)} onClose={() => setSheet(null)} /> : null}
    </Screen>
  );
}

function ActionSheet({ taskId, rule, tr, title, needsEvidence, onClose }: {
  taskId: string; rule: TaskRecord['evidenceRule'];
  tr: WorkflowTransition; title: string; needsEvidence: boolean; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [comment, setComment] = useState('');
  const [files, setFiles] = useState<NewFileRef[]>([]);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const evidenceRule = needsEvidence ? rule : null;
  const wantsGps = !!(evidenceRule?.gps || tr.evidence?.gps);
  const wantsPhotos = !!(evidenceRule && (evidenceRule.photo || evidenceRule.minPhotos > 0));

  const send = async () => {
    setBusy(true);
    try {
      const fix = wantsGps ? await getFix(true) : null;
      const lack = missingTaskEvidence(evidenceRule, tr, { photos: files.length, gps: !!fix, comment });
      if (lack.length) {
        setMissing(lack);
        return;
      }
      await actions.taskAction(taskId, tr.action, { comment, ...(fix ? { lat: fix.lat, lng: fix.lng, accuracyM: fix.accuracyM } : {}) }, files.map((f) => ({ ...f, parentType: 'task', parentId: taskId })));
      onClose();
    } catch {
      Alert.alert(title, t('tasks.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const commentRequired = !!(tr.reasonRequired || tr.evidence?.comment || evidenceRule?.comment);
  return (
    <Sheet
      visible
      title={title}
      onClose={onClose}
      testID="task-action-sheet"
      footer={<Button testID="task-action-send" title={t('tasks.queueAction', { action: title })} loading={busy} onPress={() => void send()} style={{ flexGrow: 1 }} />}
    >
      <TextField
        testID="task-action-comment"
        label={commentRequired ? t('tasks.commentRequired') : t('tasks.commentOptional')}
        multiline
        maxLength={2000}
        value={comment}
        onChangeText={setComment}
        error={missing.includes('comment') ? t('tasks.missing.comment') : null}
      />
      {wantsPhotos ? (
        <EvidenceStrip
          testID="task-action-photos"
          label={t('tasks.photos')}
          required
          files={files}
          onChange={setFiles}
          request={{ purpose: 'TASK_EVIDENCE', parentType: 'task', parentId: taskId }}
          sources={['camera', 'library']}
          max={MAX_TASK_PHOTOS}
        />
      ) : null}
      {missing.includes('photo') ? <Body testID="task-missing-photo">{t('tasks.missing.photo', { count: evidenceRule?.minPhotos || 1 })}</Body> : null}
      {wantsGps ? <InfoNotice testID="task-action-gps" title={missing.includes('gps') ? t('tasks.missing.gps') : t('tasks.gpsAttached')} /> : null}
      <Body muted>{t('tasks.queuedNote')}</Body>
    </Sheet>
  );
}

