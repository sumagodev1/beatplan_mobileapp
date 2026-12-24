import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { canViewTasks } from '../../../core/authz';
import { parseWith, taskRecordSchema, type TaskRecord } from '../../../core/fieldwork/contract';
import { sortTasks, taskBucket, TASK_BUCKETS, type LocalSyncInfo, type TaskBucket } from '../../../core/fieldwork/views';
import { orgDayOf, orgTimeZone } from '../../../core/orgTime';
import { formatDateTime } from '../../../i18n';
import { Body, Card, Choice, Empty, ErrorView, IconChip, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel } from '../../../ui/components';
import { RecordSyncState, StatusPill } from '../../../ui/fieldwork';
import { useLocalQuery } from '../../../ui/hooks';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { spacing } from '../../../ui/theme';

/**
 * My tasks (PHASE10 §1.2 #22, MB-17): pulled `tasks` records on the phone, grouped Overdue / Today / Upcoming /
 * No due date / Done. Works offline (the pull keeps them); a queued action shows on the card until the server answers.
 */
export default function TasksRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canViewTasks(s.bootstrap));
  return (
    <ModuleGate module="tasks">
      <AllowedGate allowed={allowed} title={t('tasks.title')}>
        <TaskList />
      </AllowedGate>
    </ModuleGate>
  );
}

type Item = { task: TaskRecord; sync: LocalSyncInfo | null; bucket: TaskBucket };
type Filter = 'open' | 'done';

function TaskList() {
  const { t, i18n } = useTranslation();
  const today = useOrgToday();
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const [filter, setFilter] = useState<Filter>('open');
  const { data, loading, error, reload } = useLocalQuery(() => actions.fieldRecordsWithSync('task'), []);

  const items = useMemo<Item[]>(() => {
    const dayOf = (iso: string) => orgDayOf(zone, new Date(iso));
    return (data ?? [])
      .map(({ row, sync }) => ({ task: parseWith(taskRecordSchema, row.record), sync }))
      .filter((x): x is { task: TaskRecord; sync: LocalSyncInfo | null } => !!x.task)
      .map((x) => ({ ...x, bucket: taskBucket(x.task, today, dayOf) }));
  }, [data, today, zone]);

  const shown = items.filter((x) => (filter === 'done' ? x.bucket === 'done' : x.bucket !== 'done'));
  const sections = TASK_BUCKETS.filter((b) => (filter === 'done' ? b === 'done' : b !== 'done'))
    .map((b) => ({ bucket: b, list: sortTasks(shown.filter((x) => x.bucket === b).map((x) => x.task)).map((task) => shown.find((x) => x.task.id === task.id)!) }))
    .filter((s) => s.list.length);
  const flat: ({ header: TaskBucket } | Item)[] = sections.flatMap((s) => [{ header: s.bucket }, ...s.list]);

  let body;
  if (loading && !data) body = <Loading variant="list" />;
  else if (error && !data) body = <ErrorView message={t('errors.UNKNOWN')} onRetry={reload} />;
  else if (!shown.length) body = <Empty icon="task" message={filter === 'done' ? t('tasks.emptyDone') : t('tasks.empty')} />;
  else {
    body = (
      <FlatList
        testID="tasks-list"
        data={flat}
        keyExtractor={(x) => ('header' in x ? `h-${x.header}` : x.task.id)}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        renderItem={({ item }) =>
          'header' in item ? (
            <SectionLabel testID={`tasks-section-${item.header}`} text={t(`tasks.bucket.${item.header}`)} />
          ) : (
            <Card testID={`task-${item.task.id}`} onPress={() => router.push({ pathname: '/(app)/tasks/[id]', params: { id: item.task.id } })} accessibilityLabel={item.task.title}>
              <Row>
                <IconChip name="task" tone={item.bucket === 'overdue' ? 'danger' : 'primary'} size={40} />
                <View style={{ flex: 1, gap: spacing.xs }}>
                  <Body>{item.task.title || t('tasks.untitled')}</Body>
                  {item.task.dueAt ? <Body muted>{t('tasks.due', { time: formatDateTime(item.task.dueAt, i18n.language) })}</Body> : null}
                </View>
              </Row>
              <Row style={{ flexWrap: 'wrap' }}>
                <StatusPill code={item.task.status} labels={item.task.statusLabels} category={item.task.statusCategory} testID={`task-${item.task.id}-status`} />
                {item.bucket === 'overdue' ? <Pill tone="danger" icon="warning" label={t('tasks.overdue')} /> : null}
              </Row>
              <RecordSyncState sync={item.sync} testID={`task-${item.task.id}-sync`} />
            </Card>
          )
        }
      />
    );
  }

  return (
    <Screen
      testID="tasks-screen"
      scroll={false}
      padded={false}
      header={
        <ScreenHeader title={t('tasks.title')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="tasks-back">
          <Choice
            hideLabel
            label={t('tasks.filter')}
            testIDPrefix="tasks-filter"
            value={filter}
            onChange={(v) => setFilter(v as Filter)}
            options={[
              { value: 'open', label: t('tasks.filterOpen') },
              { value: 'done', label: t('tasks.filterDone') },
            ]}
          />
        </ScreenHeader>
      }
    >
      {body}
    </Screen>
  );
}
