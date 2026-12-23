import { useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../core/app';
import { hasAnyPermission } from '../../../core/authz';
import type { TeamTaskQuery } from '../../../core/team/api';
import { formatDateTime } from '../../../i18n';
import { Body, Card, Choice, CtaBar, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader } from '../../../ui/components';
import { AsOfNotice, ListCutNotice, StatusPill, useCachedRead } from '../../../ui/fieldwork';
import { useErrorText } from '../../../ui/hooks';
import { goBackOr, TeamGate, usePolling } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';

const FILTERS = ['ALL', 'OVERDUE'] as const;

/**
 * Team tasks (PHASE10 §4 screen 40, MG-05): tasks of my team (`scope=team`), overdue filter; create (person, category,
 * due, customer), and per task reassign / close / return / cancel / comment. Online only; last copy offline.
 */
export default function TeamTasksRoute() {
  return (
    <TeamGate navKey="team-tasks">
      <TeamTasks />
    </TeamGate>
  );
}

function TeamTasks() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const canCreate = useApp((s) => hasAnyPermission(s.bootstrap, ['task.record.create']));
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('ALL');
  const q: TeamTaskQuery = { scope: 'team', ...(filter === 'OVERDUE' ? { overdue: true } : {}) };
  const view = useCachedRead(() => actions.teamTasks(q), [filter]);
  usePolling(view.reload);
  const header = (
    <ScreenHeader title={t('teamTasks.title')} onBack={() => goBackOr()} backTestID="team-tasks-back">
      <Choice label={t('teamTasks.filterLabel')} hideLabel testIDPrefix="team-tasks-filter" value={filter} onChange={(v) => setFilter(v as typeof filter)} options={FILTERS.map((f) => ({ value: f, label: t(`teamTasks.filter.${f}`) }))} />
    </ScreenHeader>
  );
  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={3} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else
    body = (
      <FlatList
        testID="team-tasks-list"
        data={view.data}
        keyExtractor={(x) => x.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}
        ListHeaderComponent={<><AsOfNotice testID="team-tasks-as-of" fetchedAt={view.fetchedAt} error={view.error} /><ListCutNotice testID="team-tasks-cut" list={view.data} /></>}
        ListEmptyComponent={<Empty icon="checklist" message={t('teamTasks.empty')} />}
        renderItem={({ item }) => (
          <Card testID={`team-task-${item.id}`} onPress={() => router.push({ pathname: '/(app)/team/task/[id]', params: { id: item.id } })}>
            <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <Body style={{ fontWeight: '700', flexShrink: 1 }}>{item.title}</Body>
              <StatusPill code={item.status} labels={item.statusLabels} category={item.statusCategory} />
            </Row>
            <Body>{item.assignee?.name ?? t('common.notAvailable')}</Body>
            <Row style={{ flexWrap: 'wrap' }}>
              <Body muted>{t('teamTasks.due', { when: formatDateTime(item.dueAt, i18n.language) })}</Body>
              {item.overdue ? <Pill testID={`team-task-${item.id}-overdue`} label={t('tasks.overdue')} tone="danger" /> : null}
            </Row>
          </Card>
        )}
      />
    );
  return (
    <Screen
      testID="team-tasks-screen"
      header={header}
      scroll={false}
      padded={false}
      footer={canCreate ? <CtaBar testID="team-tasks-new" icon="add" title={t('teamTasks.create')} subtitle={online ? null : t('team.onlineOnly')} onPress={() => online && router.push('/(app)/team/task-new')} /> : null}
    >
      {body}
    </Screen>
  );
}
