import { router, useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { formatCount, formatDate, formatDistance, formatMoney, formatTime } from '../../../i18n';
import { Body, Card, Empty, ErrorView, Loading, Screen, ScreenHeader, SectionLabel, StatTile } from '../../../ui/components';
import { AsOfNotice, Fact, useCachedRead } from '../../../ui/fieldwork';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate } from '../../../ui/permissionGate';
import { spacing, useTheme } from '../../../ui/theme';

/**
 * Day summary (PHASE10 §1.2 #14, J.3-10): check-in, worked time, visits planned / done / missed / pending, tasks,
 * distance, open exceptions and today's draft expenses (`GET /mobile/attendance/day-summary`; last copy offline).
 */
export default function DaySummaryRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="attendance">
      <PermissionGate capability="attendance.view" title={t('daySummary.title')}>
        <DaySummaryScreen />
      </PermissionGate>
    </ModuleGate>
  );
}

function DaySummaryScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const today = useOrgToday();
  // Simulator round 3: opened for a day (a decided correction): that day; never one after today.
  const { date } = useLocalSearchParams<{ date?: string }>();
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today ? date : today;
  const online = useApp((s) => s.online);
  const { data, fetchedAt, error, loading, reload } = useCachedRead(() => actions.daySummary(day), [day]);
  // Simulator round 4 L3: the check-out of the day (a corrected one too): the summary's when sent, else the day's row of
  // the attendance history (same server, kept offline), else — today — this phone's own day.
  const hist = useCachedRead(() => actions.attendanceHistory(day.slice(0, 7)), [day]);
  const histDay = hist.data?.find((d) => d.date === day) ?? null;
  const own = useLocalQuery(async () => (day === today ? (await actions.workingDay()).day : null), [day, today]);
  const ownDay = own.data && own.data.date === day ? own.data : null;
  const checkInAt = data?.checkInAt ?? histDay?.checkInAt ?? ownDay?.checkInAt ?? null;
  const checkOutAt = data?.checkOutAt ?? histDay?.checkOutAt ?? ownDay?.checkOutAt ?? null;
  const n = (v: number) => formatCount(v, i18n.language);
  const hours = (m: number) => t('daySummary.hoursMinutes', { h: n(Math.floor(m / 60)), m: n(m % 60) });

  let body;
  if (loading && !data) body = <Loading variant="dashboard" />;
  else if (!data && !online) body = <Empty icon="offline" message={t('daySummary.offlineEmpty')} />;
  else if (!data && error) body = <ErrorView message={errorText(error)} onRetry={() => void reload()} />;
  else if (!data) body = <Empty icon="checklist" message={t(day === today ? 'daySummary.empty' : 'daySummary.emptyDay')} />;
  else {
    body = (
      <>
        <Card testID="day-attendance">
          <Fact label={t('daySummary.checkIn')} value={checkInAt ? formatTime(checkInAt, i18n.language) : t('daySummary.notCheckedIn')} testID="day-check-in" />
          {checkInAt ? <Fact label={t('daySummary.checkOut')} value={checkOutAt ? formatTime(checkOutAt, i18n.language) : t('daySummary.notCheckedOut')} testID="day-check-out" /> : null}
          {data.workedMinutes != null ? <Fact label={t('daySummary.worked')} value={hours(data.workedMinutes)} testID="day-worked" /> : null}
          {data.distanceKm != null ? <Fact label={t('daySummary.distance')} value={formatDistance(data.distanceKm * 1000, i18n.language)} testID="day-distance" /> : null}
        </Card>
        <SectionLabel text={t('daySummary.visitsTitle')} />
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <StatTile testID="day-visits-planned" icon="beat" value={n(data.visits.planned)} label={t('daySummary.planned')} />
          {/* One definition with "visits done" elsewhere: planned ones done beside planned; unplanned apart (+N). */}
          {data.visits.plannedDone != null ? (
            <StatTile testID="day-visits-completed" icon="check" value={n(data.visits.plannedDone)} label={t('daySummary.plannedDone')} />
          ) : (
            <StatTile testID="day-visits-completed" icon="check" value={n(data.visits.completed)} label={t('daySummary.completed')} />
          )}
          <StatTile testID="day-visits-missed" icon="warning" value={n(data.visits.missed)} label={t('daySummary.missed')} tone={data.visits.missed ? 'warning' : 'primary'} />
        </View>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <StatTile testID="day-visits-pending" icon="pending" value={n(data.visits.pending)} label={t('daySummary.pending')} />
          <StatTile testID="day-visits-unplanned" icon="add" value={n(data.visits.unplanned)} label={data.visits.unplannedDone != null ? t('daySummary.unplannedDone', { n: n(data.visits.unplannedDone) }) : t('daySummary.unplanned')} />
          <StatTile testID="day-visits-productive" icon="star" value={n(data.visits.productive)} label={t('daySummary.productive')} />
        </View>
        {data.tasks ? (
          <Card testID="day-tasks">
            <Fact label={t(day === today ? 'daySummary.tasksDue' : 'daySummary.tasksDueDay')} value={n(data.tasks.due)} />
            <Fact label={t('daySummary.tasksDone')} value={n(data.tasks.done)} />
            <Fact label={t('daySummary.tasksOverdue')} value={n(data.tasks.overdue)} />
          </Card>
        ) : null}
        <Card>
          <Fact label={t('daySummary.openExceptions')} value={n(data.openExceptions)} testID="day-exceptions" />
          {data.draftExpenseAmount != null ? <Fact label={t(day === today ? 'daySummary.draftExpenses' : 'daySummary.draftExpensesDay')} value={formatMoney(data.draftExpenseAmount, null, i18n.language)} testID="day-expenses" /> : null}
        </Card>
        <AsOfNotice testID="day-as-of" fetchedAt={fetchedAt} error={error} />
      </>
    );
  }

  return (
    <Screen
      testID="day-summary-screen"
      scroll={false}
      padded={false}
      header={<ScreenHeader title={t('daySummary.title')} subtitle={formatDate(day, i18n.language)} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="day-back" />}
    >
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={loading && !!data} onRefresh={() => void reload()} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        {body}
        <Body muted>{t('daySummary.note')}</Body>
      </ScrollView>
    </Screen>
  );
}
