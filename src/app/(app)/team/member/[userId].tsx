import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, repos, useApp, useOrgToday } from '../../../../core/app';
import { hasAnyPermission } from '../../../../core/authz';
import { isModuleEnabled } from '../../../../core/modules';
import type { MemberVisit } from '../../../../core/team/reads';
import { visitStateNamed } from '../../../../core/workflow/visitWorkflow';
import { formatDateValue } from '../../../../ui/forms/pickers';
import { formatTime } from '../../../../i18n';
import { Body, Button, Card, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel } from '../../../../ui/components';
import { AsOfNotice, StatusPill, useCachedRead } from '../../../../ui/fieldwork';
import { useErrorText, useLocalQuery } from '../../../../ui/hooks';
import { LocatingNotice, useLocate } from '../../../../ui/locate';
import { RecordFlags } from '../../../../ui/recordFlags';
import { AttendancePill, goBackOr, TeamGate, usePolling } from '../../../../ui/team';
import { spacing, useTheme } from '../../../../ui/theme';

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

/**
 * Member day (PHASE10 §4 screen 36, MG-02): one person's day — attendance, visits (join a visit as JOINT, queued
 * offline), tasks due, open exceptions — with Timeline, Create task and Mark absent. Each block appears only when
 * the server sends it; a person outside my scope is 404 ("no longer available").
 */
export default function MemberDayRoute() {
  return (
    <TeamGate navKey="team">
      <MemberDay />
    </TeamGate>
  );
}

function MemberDay() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const today = useOrgToday();
  const online = useApp((s) => s.online);
  const boot = useApp((s) => s.bootstrap);
  const { userId = '', name, date: asked } = useLocalSearchParams<{ userId: string; name?: string; date?: string }>();
  // P3: the calendar opens a person's past day here (a day ahead has nothing to mirror yet)
  const [date, setDate] = useState(typeof asked === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today ? asked : today);
  const view = useCachedRead(() => actions.memberDay(userId, date), [userId, date]);
  usePolling(view.reload);
  const pending = useLocalQuery(() => actions.technicalVisitOps(), []);
  // Simulator H7: visits on this phone (joined ones arrive as my JOINT copy) open the visit, where I can leave.
  const visitIds = (view.data?.visits ?? []).map((v) => v.visitId).join(',');
  const onPhone = useLocalQuery(() => repos.visits.existing(visitIds ? visitIds.split(',') : []), [visitIds]);
  const locate = useLocate();
  const [joining, setJoining] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<unknown>(null);

  const canTimeline = !!boot && isModuleEnabled(boot.modules, 'gps_tracking') && hasAnyPermission(boot, ['gps.timeline.view']);
  const canTask = !!boot && isModuleEnabled(boot.modules, 'tasks') && hasAnyPermission(boot, ['task.record.create']);
  const canAbsent = !!boot && isModuleEnabled(boot.modules, 'beat_planning') && hasAnyPermission(boot, ['replan.record.manage']);
  const who = view.data?.user.name ?? name ?? '';

  async function join(v: MemberVisit) {
    setJoining(v.visitId);
    setJoinError(null);
    try {
      const loc = await locate.locate(false);
      await actions.joinVisit(v.visitId, loc);
      pending.reload();
    } catch (e) {
      setJoinError(e);
    } finally {
      setJoining(null);
    }
  }

  const header = (
    <ScreenHeader title={who || t('team.day.title')} subtitle={formatDateValue(date, i18n.language)} onBack={() => goBackOr()} backTestID="member-back">
      <Row>
        <Button testID="member-prev" variant="ghost" icon="back" title={t('team.day.prev')} onPress={() => setDate(addDays(date, -1))} />
        <Button testID="member-next" variant="ghost" icon="chevronRight" title={t('team.day.next')} disabled={date >= today} onPress={() => setDate(addDays(date, 1))} />
      </Row>
    </ScreenHeader>
  );

  let body;
  if (view.loading && !view.data) body = <Loading variant="list" count={3} />;
  else if (!view.data && !online) body = <Empty icon="offline" message={t('team.offlineEmpty')} />;
  else if (!view.data && (view.error as { code?: string } | null)?.code === 'NOT_FOUND') body = <Empty icon="lock" message={t('team.notAvailable')} />;
  else if (!view.data) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else {
    const d = view.data;
    const ops = pending.data ?? {};
    body = (
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={view.loading} onRefresh={() => void view.reload()} enabled={online} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        <AsOfNotice testID="member-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <LocatingNotice state={locate.locating} onSkip={locate.skip} testID="member-locating" />
        <Row style={{ flexWrap: 'wrap' }}>
          {canTimeline ? <Button testID="member-timeline" variant="secondary" icon="route" title={t('team.day.timeline')} onPress={() => router.push({ pathname: '/(app)/team/timeline/[userId]', params: { userId, date, name: who } })} /> : null}
          {canTask ? <Button testID="member-task" variant="secondary" icon="add" title={t('team.day.createTask')} disabled={!online} onPress={() => router.push({ pathname: '/(app)/team/task-new', params: { userId, name: who } })} /> : null}
          {canAbsent ? <Button testID="member-absent" variant="secondary" icon="calendar" title={t('team.day.markAbsent')} disabled={!online} onPress={() => router.push({ pathname: '/(app)/team/absent', params: { userId, name: who, date } })} /> : null}
        </Row>
        {d.attendance ? (
          <Card testID="member-attendance">
            <SectionLabel text={t('team.day.attendance')} />
            <Row style={{ flexWrap: 'wrap' }}>
              <AttendancePill state={d.attendance.state} testID="member-att-state" />
            </Row>
            <RecordFlags flags={d.attendance.flags} testID="member-att-flags" />
            {d.attendance.checkInAt ? <Body>{t('team.day.inOut', { in: formatTime(d.attendance.checkInAt, i18n.language), out: d.attendance.checkOutAt ? formatTime(d.attendance.checkOutAt, i18n.language) : '—' })}</Body> : null}
            {d.attendance.selfieFileId ? <Body muted testID="member-selfie">{t('team.day.selfie')}</Body> : null}
          </Card>
        ) : null}
        {d.visits ? (
          <View style={{ gap: spacing.sm }} testID="member-visits">
            <SectionLabel text={t('team.day.visits', { count: d.visits.length })} />
            {!d.visits.length ? <Body muted>{t('team.day.noVisits')}</Body> : null}
            {d.visits.map((v) => {
              const op = ops[v.visitId];
              const st = visitStateNamed(boot, v.statusCode);
              const waiting = op && op.action === 'join' && op.status !== 'FAILED' && op.status !== 'BLOCKED_BY_POLICY';
              const refused = op && op.action === 'join' && (op.status === 'FAILED' || op.status === 'BLOCKED_BY_POLICY');
              return (
                <Card key={v.visitId} testID={`member-visit-${v.visitId}`}>
                  <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <Body style={{ fontWeight: '700' }}>{[v.plannedSequence != null ? `${v.plannedSequence}.` : null, v.customerName ?? t('common.notAvailable')].filter(Boolean).join(' ')}</Body>
                    {st ? <StatusPill testID={`member-visit-${v.visitId}-state`} code={v.statusCode} labels={st.labels} category={st.category} /> : null}
                  </Row>
                  {/* Simulator low: a visit with no check-out time (older server copies of completed visits) shows the check-in only, not "Out —". */}
                  {v.checkInAt ? <Body muted>{v.checkOutAt ? t('team.day.inOut', { in: formatTime(v.checkInAt, i18n.language), out: formatTime(v.checkOutAt, i18n.language) }) : t('team.day.inOnly', { in: formatTime(v.checkInAt, i18n.language) })}</Body> : null}
                  <RecordFlags flags={v.flags} testID={`member-visit-${v.visitId}-flags`} />
                  {waiting ? <Pill testID={`member-visit-${v.visitId}-joining`} icon="pending" tone="info" label={t('team.day.joinWaiting')} /> : null}
                  {refused ? <Body testID={`member-visit-${v.visitId}-refused`} style={{ color: theme.danger }}>{op.reason === 'NOT_JOINABLE' ? t('team.day.notJoinable') : t('team.day.joinRefused')}</Body> : null}
                  {onPhone.data?.has(v.visitId) ? (
                    <Button testID={`member-visit-${v.visitId}-open`} variant="secondary" icon="chevronRight" title={t('team.day.openVisit')} onPress={() => router.push(`/(app)/visit/${v.visitId}`)} />
                  ) : null}
                  {v.joinable && !waiting ? (
                    <Button testID={`member-visit-${v.visitId}-join`} icon="team" title={t('team.day.join')} loading={joining === v.visitId} onPress={() => void join(v)} />
                  ) : null}
                </Card>
              );
            })}
            {joinError ? <Body testID="member-join-error" style={{ color: theme.danger }}>{errorText(joinError)}</Body> : null}
          </View>
        ) : null}
        {d.tasks ? (
          <View style={{ gap: spacing.sm }} testID="member-tasks">
            <SectionLabel text={t('team.day.tasks', { count: d.tasks.length })} />
            {!d.tasks.length ? <Body muted>{t('team.day.noTasks')}</Body> : null}
            {d.tasks.map((x) => {
              const st = boot?.workflows?.task?.states?.find((s) => s.code === x.statusCode);
              return (
              <Card key={x.id} testID={`member-task-${x.id}`} onPress={() => router.push({ pathname: '/(app)/team/task/[id]', params: { id: x.id } })}>
                <Body style={{ fontWeight: '700' }}>{x.title}</Body>
                <Row style={{ flexWrap: 'wrap' }}>
                  <StatusPill testID={`member-task-${x.id}-state`} code={x.statusCode} labels={st?.labels} category={st?.category} />
                  {x.overdue ? <Pill label={t('tasks.overdue')} tone="danger" /> : null}
                </Row>
              </Card>
              );
            })}
          </View>
        ) : null}
        {d.exceptions ? (
          <View style={{ gap: spacing.sm }} testID="member-exceptions">
            <SectionLabel text={t('team.day.exceptions', { count: d.exceptions.length })} />
            {!d.exceptions.length ? <Body muted>{t('team.day.noExceptions')}</Body> : null}
            {d.exceptions.map((x) => (
              <Card key={x.id} testID={`member-exception-${x.id}`} onPress={() => router.push({ pathname: '/(app)/team/exception/[id]', params: { id: x.id } })}>
                <Body style={{ fontWeight: '700' }}>{t(`teamExceptions.kind.${x.kind}`, { defaultValue: t('common.unknownCode') })}</Body>
                <Body muted>{[x.customerName, formatDateValue(x.date, i18n.language)].filter(Boolean).join(' · ')}</Body>
              </Card>
            ))}
          </View>
        ) : null}
      </ScrollView>
    );
  }
  return (
    <Screen testID="member-screen" header={header} scroll={false} padded={false}>
      {body}
    </Screen>
  );
}
