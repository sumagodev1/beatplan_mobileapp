import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday } from '../../../core/app';
import { hasAnyPermission } from '../../../core/authz';
import { MASTER_LIST } from '../../../core/masterLists';
import { orgTimeZone, zonedInstant } from '../../../core/orgTime';
import { label as labelOf } from '../../../core/workflow/workflow';
import { Body, Button, Choice, Screen, ScreenHeader, TextField } from '../../../ui/components';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { DateButton, goBackOr, PersonPicker, useOpKey } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';

/** Due time of a task picked by date only: end of the working day in the organization's time zone. */
const DUE_TIME = '18:00';

/**
 * New team task (PHASE10 §4 screen 40): title, person (in my scope), category (master `task_category`), due date,
 * description. Online (`POST /mobile/tasks`, idempotent). Self-assignment is refused by the server.
 */
export default function TaskNewRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => hasAnyPermission(s.bootstrap, ['task.record.create']));
  return (
    <ModuleGate module="tasks">
      <AllowedGate allowed={allowed} title={t('teamTasks.create')}>
        <TaskNew />
      </AllowedGate>
    </ModuleGate>
  );
}

function TaskNew() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const tz = useApp((s) => orgTimeZone(s.bootstrap));
  const today = useOrgToday();
  const params = useLocalSearchParams<{ userId?: string; name?: string }>();
  const cats = useLocalQuery(() => repos.masters.list(MASTER_LIST.taskCategory), []);
  const [title, setTitle] = useState('');
  const [person, setPerson] = useState<{ id: string; name: string } | null>(params.userId ? { id: params.userId, name: params.name ?? '' } : null);
  const [picking, setPicking] = useState(false);
  const [category, setCategory] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(today);
  const [description, setDescription] = useState('');
  const [errs, setErrs] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [key, renew] = useOpKey();

  async function save() {
    const e = { title: !title.trim(), person: !person, category: !category, due: !due };
    setErrs(e);
    if (Object.values(e).some(Boolean)) return;
    setBusy(true);
    setError(null);
    try {
      await actions.createTeamTask(
        { title: title.trim(), categoryCode: category!, dueAt: zonedInstant(due!, DUE_TIME, tz), assignees: { userIds: [person!.id] }, ...(description.trim() ? { description: description.trim() } : {}) },
        key,
      );
      renew();
      goBackOr(() => router.replace('/(app)/team/tasks'));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  const need = t('common.required');
  return (
    <Screen testID="task-new-screen" header={<ScreenHeader title={t('teamTasks.create')} onBack={() => goBackOr()} backTestID="task-new-back" />}>
      <TextField testID="task-new-title" label={t('teamTasks.titleField')} value={title} onChangeText={setTitle} maxLength={200} error={errs.title ? need : null} />
      <Button testID="task-new-person" variant="secondary" icon="person" title={person ? person.name || person.id : t('teamTasks.pickPerson')} onPress={() => setPicking(true)} />
      {errs.person ? <Body testID="task-new-person-error" style={{ color: theme.danger }}>{need}</Body> : null}
      <Choice label={t('teamTasks.category')} testIDPrefix="task-new-category" value={category} onChange={setCategory} options={(cats.data ?? []).map((m) => ({ value: m.code, label: labelOf(m.labels, i18n.language, m.code) }))} error={errs.category ? need : null} />
      {cats.data && !cats.data.length ? <Body muted testID="task-new-no-categories">{t('teamTasks.noCategories')}</Body> : null}
      <DateButton testID="task-new-due" label={t('teamTasks.dueDate')} value={due} onChange={setDue} today={today} min={today} error={errs.due ? need : null} />
      <TextField testID="task-new-description" label={t('teamTasks.description')} value={description} onChangeText={setDescription} multiline maxLength={2000} />
      {!online ? <Body testID="task-new-offline" muted>{t('team.onlineOnly')}</Body> : null}
      {error ? <Body testID="task-new-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
      <Button testID="task-new-save" icon="check" title={t('teamTasks.save')} loading={busy} disabled={!online} onPress={() => void save()} style={{ marginTop: spacing.md }} />
      <PersonPicker visible={picking} title={t('teamTasks.pickPerson')} testID="task-new-people" onClose={() => setPicking(false)} onPick={(p) => { setPerson({ id: p.userId, name: p.name }); setPicking(false); }} />
    </Screen>
  );
}
