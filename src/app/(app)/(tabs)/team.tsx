import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { countsOf, visitCountsText } from '../../../ui/visitCounts';
import { actions, useApp } from '../../../core/app';
import { TEAM_FILTERS, matchesTeamFilter, type TeamFilter, type TeamPerson } from '../../../core/team/reads';
import { formatTime } from '../../../i18n';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader } from '../../../ui/components';
import { AsOfNotice, ListCutNotice, useCachedRead } from '../../../ui/fieldwork';
import { useErrorText } from '../../../ui/hooks';
import { isNavScreenAllowed } from '../../../ui/navItems';
import { AttendancePill, TeamGate, TrackingPill, usePolling, useSeenText } from '../../../ui/team';
import { spacing, useTheme } from '../../../ui/theme';
import { hasAnyPermission } from '../../../core/authz';
import { isModuleEnabled } from '../../../core/modules';

/**
 * Team live (PHASE10 §4 screen 35, MG-01): my people now — attendance, tracking (battery, last seen), visits planned /
 * done / missed / in progress, overdue tasks, open exceptions. Each block shows only when the server sends it (it
 * filters by permission, module and scope). Status chips; pull to refresh; every 60 s while open (D-10). Tap → day.
 */
export default function TeamTab() {
  return (
    <TeamGate navKey="team">
      <TeamLive />
    </TeamGate>
  );
}

function TeamLive() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const boot = useApp((s) => s.bootstrap);
  const [filter, setFilter] = useState<TeamFilter>('ALL');
  // PHASE10 §5 hint team.changed bumps teamVersion: the list reloads.
  const teamVersion = useApp((s) => s.teamVersion);
  const view = useCachedRead(() => actions.teamLive(), [teamVersion]);
  usePolling(view.reload);
  const people = useMemo(() => (view.data?.people ?? []).filter((p) => matchesTeamFilter(p, filter)), [view.data, filter]);
  const counts = useMemo(() => Object.fromEntries(TEAM_FILTERS.map((f) => [f, (view.data?.people ?? []).filter((p) => matchesTeamFilter(p, f)).length])), [view.data]);
  const canMap = !!boot && isModuleEnabled(boot.modules, 'gps_tracking') && hasAnyPermission(boot, ['gps.live.view']);
  const links = [
    canMap ? { key: 'map', icon: 'map' as const, title: t('team.map.title'), go: () => router.push('/(app)/team/map') } : null,
    isNavScreenAllowed('team-exceptions', boot) ? { key: 'exceptions', icon: 'issue' as const, title: t('teamExceptions.title'), go: () => router.push('/(app)/team/exceptions') } : null,
    isNavScreenAllowed('team-tasks', boot) ? { key: 'tasks', icon: 'checklist' as const, title: t('teamTasks.title'), go: () => router.push('/(app)/team/tasks') } : null,
  ].filter((x) => !!x);

  const header = (
    <ScreenHeader
      title={t('tabs.team')}
      subtitle={view.data ? t('team.subtitle', { count: view.data.total, time: formatTime(view.data.generatedAt || view.fetchedAt, i18n.language) }) : null}
      menu
    >
      <Choice
        label={t('team.filterLabel')}
        hideLabel
        testIDPrefix="team-filter"
        value={filter}
        onChange={(v) => setFilter(v as TeamFilter)}
        options={TEAM_FILTERS.map((f) => ({ value: f, label: t(`team.filter.${f}`, { count: counts[f] ?? 0 }) }))}
      />
    </ScreenHeader>
  );

  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={4} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data && view.error) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else
    body = (
      <FlatList
        testID="team-list"
        data={people}
        keyExtractor={(p) => p.userId}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={view.loading && !!view.data} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <AsOfNotice testID="team-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <ListCutNotice testID="team-cut" list={view.data} />
            {links.length ? (
              <Row style={{ flexWrap: 'wrap' }}>
                {links.map((l) => (
                  <Button key={l.key} testID={`team-link-${l.key}`} variant="secondary" icon={l.icon} title={l.title} onPress={l.go} />
                ))}
              </Row>
            ) : null}
          </View>
        }
        ListEmptyComponent={<Empty icon="team" message={filter === 'ALL' ? t('team.empty') : t('team.emptyFilter')} />}
        renderItem={({ item }) => <PersonCard p={item} />}
      />
    );
  return (
    <Screen testID="team-screen" header={header} scroll={false} padded={false}>
      {body}
    </Screen>
  );
}

function PersonCard({ p }: { p: TeamPerson }) {
  const { t, i18n } = useTranslation();
  const seen = useSeenText();
  const facts = [
    p.visits ? t('team.visitsDone', { counts: visitCountsText(t, countsOf(p.visits), i18n.language) }) : null,
    p.visits?.inProgress ? t('team.inProgress', { count: p.visits.inProgress }) : null,
    p.visits?.missed ? t('team.missed', { count: p.visits.missed }) : null,
  ].filter(Boolean);
  return (
    <Card
      testID={`team-person-${p.userId}`}
      onPress={() => router.push({ pathname: '/(app)/team/member/[userId]', params: { userId: p.userId, name: p.name } })}
      accessibilityLabel={[p.name, p.employeeCode, ...facts].filter(Boolean).join(', ')}
      accessibilityHint={t('team.openDay')}
    >
      <Body style={{ fontWeight: '700', marginLeft: p.depth * spacing.md }}>{p.name}</Body>
      <Body muted>{[p.employeeCode, p.levelName].filter(Boolean).join(' · ')}</Body>
      <Row style={{ flexWrap: 'wrap' }}>
        {p.attendance ? <AttendancePill state={p.attendance.state} testID={`team-person-${p.userId}-att`} /> : null}
        {p.attendance?.lateMinutes ? <Pill label={t('team.late', { count: p.attendance.lateMinutes })} tone="warning" /> : null}
        {p.tracking ? <TrackingPill status={p.tracking.status} testID={`team-person-${p.userId}-track`} /> : null}
        {p.tracking?.batteryPct != null ? <Pill icon="battery" label={t('team.battery', { pct: p.tracking.batteryPct })} tone={p.tracking.batteryPct < 20 ? 'danger' : 'neutral'} /> : null}
        {p.flags.includes('MOCK_LOCATION') ? <Pill icon="warning" label={seen.mock(p.tracking?.lastSeenAt)} tone="danger" /> : null}
      </Row>
      {facts.length ? <Body testID={`team-person-${p.userId}-visits`}>{facts.join(' · ')}</Body> : null}
      <Row style={{ flexWrap: 'wrap' }}>
        {p.tasks?.overdue ? <Pill testID={`team-person-${p.userId}-overdue`} icon="checklist" label={t('team.overdue', { count: p.tasks.overdue })} tone="danger" /> : null}
        {p.exceptions?.open ? <Pill testID={`team-person-${p.userId}-exceptions`} icon="issue" label={t('team.exceptions', { count: p.exceptions.open })} tone="warning" /> : null}
      </Row>
      {p.tracking?.lastSeenAt ? <Body muted testID={`team-person-${p.userId}-seen`}>{seen.lastSeen(p.tracking.lastSeenAt)}</Body> : null}
    </Card>
  );
}
