import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { RefreshControl, ScrollView, useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../core/app';
import { canRequestCorrection } from '../../../core/authz';
import { attendanceCorrectionSchema, parseWith, type AttendanceCorrectionRecord } from '../../../core/fieldwork/contract';
import type { CorrectionRow } from '../../../core/fieldwork/reads';
import { shiftMonth, type LocalSyncInfo } from '../../../core/fieldwork/views';
import { MASTER_LIST } from '../../../core/masterLists';
import { label } from '../../../core/workflow/workflow';
import { formatCount, formatDate, formatMonth, formatTime } from '../../../i18n';
import { Body, Button, Card, Choice, Empty, ErrorView, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel } from '../../../ui/components';
import { useMasters } from '../../../ui/customers';
import { AsOfNotice, RecordSyncState, StatusPill, useCachedRead } from '../../../ui/fieldwork';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { goHome, ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate } from '../../../ui/permissionGate';
import { spacing, useTheme } from '../../../ui/theme';

/** The correction states the owner may cancel (PHASE9 §11.3 workflow `attendance_correction` system state). */
const CORRECTION_PENDING = 'PENDING';

/**
 * Attendance history + corrections (PHASE10 §1.2 #15, MB-24): my days of a month (`GET /mobile/attendance/history`,
 * last copy kept) and my correction requests (server list + the ones queued on this phone) with cancel. "Correct this
 * day" opens the request form for the day.
 */
export default function AttendanceHistoryRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="attendance">
      <PermissionGate capability="attendance.view" title={t('attHistory.title')}>
        <History />
      </PermissionGate>
    </ModuleGate>
  );
}

type Tab = 'days' | 'corrections';

function History() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const today = useOrgToday();
  const online = useApp((s) => s.online);
  const canCorrect = useApp((s) => canRequestCorrection(s.bootstrap));
  const [tab, setTab] = useState<Tab>('days');
  const [month, setMonth] = useState(today.slice(0, 7));
  // Simulator round 6 L5: the room of a month button grows with the text size ("Previous" never breaks inside the word);
  // round 7 (4): never wider than the row (at the largest size the two go one under the other, inside the screen).
  const monthButtonBasis = 140 * Math.max(1, useWindowDimensions().fontScale);
  const days = useCachedRead(() => actions.attendanceHistory(month), [month]);
  const server = useCachedRead(() => actions.myCorrections(), []);
  const local = useLocalQuery(() => actions.fieldRecordsWithSync('attendance_correction'), []);
  const masters = useMasters(useMemo(() => [MASTER_LIST.attendanceCorrectionReason], []));
  // Simulator round 4 H1: the day this phone checked in on, not on the server yet (offline, or over a leave / closed-day
  // row of the server): its own times with "waiting", in place of the server's row without a check-in — one day.
  const mine = useLocalQuery(() => actions.workingDay(), []);
  const pendingDay = mine.data?.day && mine.data.day.checkInAt && mine.data.day.syncStatus !== 'SYNCED' && mine.data.day.date.startsWith(month) ? mine.data.day : null;
  const dayRows = useMemo(() => {
    const list = (days.data ?? []).map((d) => ({ d, local: pendingDay && pendingDay.date === d.date && !d.checkInAt ? pendingDay : null }));
    if (pendingDay && !list.some((x) => x.d.date === pendingDay.date)) {
      list.unshift({ d: { id: pendingDay.id, date: pendingDay.date, checkInAt: null, checkOutAt: null, statusCode: null, statusLabels: null, workTypeCode: null, lateMinutes: null, earlyExitMinutes: null, workedMinutes: null, flags: [], autoCheckedOut: false, leaveTypeCode: null, version: 0 }, local: pendingDay });
    }
    return list;
  }, [days.data, pendingDay]);
  const [cancelling, setCancelling] = useState<string | null>(null);

  // Server rows win; a request only on this phone (queued) is shown from its local copy with its sync state.
  const corrections = useMemo(() => {
    const byId = new Map<string, { row: CorrectionRow | null; local: AttendanceCorrectionRecord | null; sync: LocalSyncInfo | null }>();
    for (const r of server.data ?? []) byId.set(r.id, { row: r, local: null, sync: null });
    for (const { row, sync } of local.data ?? []) {
      const prev = byId.get(row.id);
      byId.set(row.id, { row: prev?.row ?? null, local: parseWith(attendanceCorrectionSchema, row.record), sync });
    }
    return [...byId.values()].sort((a, b) => ((a.row?.date ?? a.local?.date ?? '') < (b.row?.date ?? b.local?.date ?? '') ? 1 : -1));
  }, [server.data, local.data]);

  const n = (v: number) => formatCount(v, i18n.language);
  const refresh = () => Promise.all([days.reload(), server.reload()]);

  let daysBody;
  if (days.loading && !days.data) daysBody = <Loading variant="list" />;
  else if (!days.data && !online) daysBody = <Empty icon="offline" message={t('attHistory.offlineEmpty')} />;
  else if (!days.data && days.error) daysBody = <ErrorView message={errorText(days.error)} onRetry={() => void days.reload()} />;
  else if (!dayRows.length) daysBody = <Empty icon="calendar" message={t('attHistory.empty')} />;
  else {
    daysBody = dayRows.map(({ d, local: l }) => (
      <Card key={d.id} testID={`history-day-${d.date}`}>
        <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <Body>{formatDate(d.date, i18n.language)}</Body>
          {d.statusCode ? <StatusPill code={d.statusCode} labels={d.statusLabels} /> : null}
          {l ? <Pill testID={`history-day-${d.date}-waiting`} tone="info" icon="pending" label={t(`status.${l.syncStatus}`)} /> : null}
        </Row>
        <Body muted>
          {(l ?? d).checkInAt
            ? t('attHistory.inOut', { in: formatTime((l ?? d).checkInAt, i18n.language), out: (l ?? d).checkOutAt ? formatTime((l ?? d).checkOutAt, i18n.language) : '—' })
            : t('attHistory.noCheckIn')}
          {d.workedMinutes != null ? ` · ${t('daySummary.hoursMinutes', { h: n(Math.floor(d.workedMinutes / 60)), m: n(d.workedMinutes % 60) })}` : ''}
        </Body>
        <Row style={{ flexWrap: 'wrap' }}>
          {d.lateMinutes ? <Pill tone="warning" label={t('attHistory.late', { m: n(d.lateMinutes) })} /> : null}
          {d.earlyExitMinutes ? <Pill tone="warning" label={t('attHistory.early', { m: n(d.earlyExitMinutes) })} /> : null}
          {d.autoCheckedOut ? <Pill tone="info" label={t('attHistory.autoOut')} /> : null}
        </Row>
        {canCorrect && d.date <= today ? (
          <Button testID={`history-correct-${d.date}`} variant="ghost" title={t('attHistory.correct')} onPress={() => router.push({ pathname: '/(app)/attendance/correction/new', params: { date: d.date } })} />
        ) : null}
      </Card>
    ));
  }

  let corrBody;
  if ((server.loading && !server.data) || (local.loading && !local.data)) corrBody = <Loading variant="list" count={2} />;
  else if (!corrections.length) corrBody = <Empty icon="edit" message={!server.data && !online ? t('correction.offlineEmpty') : t('correction.empty')} />;
  else {
    corrBody = corrections.map(({ row, local: l, sync }) => {
      const id = row?.id ?? l?.id ?? '';
      const status = row?.status ?? l?.status ?? '';
      const kind = row?.kind ?? l?.kind ?? '';
      const reason = row?.reasonCode ?? l?.reasonCode ?? '';
      return (
        <Card key={id} testID={`correction-${id}`}>
          <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <Body>{formatDate(row?.date ?? l?.date ?? '', i18n.language)}</Body>
            {status ? <StatusPill code={status} labels={row?.statusLabels ?? l?.statusLabels} testID={`correction-${id}-status`} /> : null}
          </Row>
          <Body muted>{t(`correction.kind.${kind}`, { defaultValue: t('common.unknownCode') })} · {(row?.reasonLabels && label(row.reasonLabels, i18n.language)) || masters.nameOf(MASTER_LIST.attendanceCorrectionReason, reason) || t('common.unknownCode')}</Body>
          {row?.decisionComment ? <Body muted>{row.decidedByName ? t('correction.decision', { name: row.decidedByName, comment: row.decisionComment }) : row.decisionComment}</Body> : null}
          <RecordSyncState sync={sync} testID={`correction-${id}-sync`} />
          {status === CORRECTION_PENDING && !sync?.status ? (
            <Button
              testID={`correction-cancel-${id}`}
              variant="ghost"
              title={t('correction.cancel')}
              loading={cancelling === id}
              onPress={() => {
                setCancelling(id);
                void actions.cancelCorrection(id).finally(() => setCancelling(null));
              }}
            />
          ) : null}
        </Card>
      );
    });
  }

  return (
    <Screen
      testID="attendance-history-screen"
      scroll={false}
      padded={false}
      header={
        <ScreenHeader title={t('attHistory.title')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="history-back">
          <Choice hideLabel label={t('attHistory.tabs')} testIDPrefix="history-tab" value={tab} onChange={(v) => setTab(v as Tab)} options={[
            { value: 'days', label: t('attHistory.days') }, { value: 'corrections', label: t('attHistory.corrections') },
          ]} />
        </ScreenHeader>
      }
    >
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={days.loading && !!days.data} onRefresh={() => void refresh()} tintColor={theme.primary} colors={[theme.primary]} />}
      >
        {tab === 'days' ? (
          <>
            {/* Simulator round 5 L7: at the largest text the two buttons go one under the other (words stay whole). */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
              <Button testID="history-prev" variant="secondary" icon="back" title={t('attHistory.prev')} onPress={() => setMonth(shiftMonth(month, -1))} style={{ flexGrow: 1, flexShrink: 1, flexBasis: monthButtonBasis, maxWidth: '100%' }} />
              <Button testID="history-next" variant="secondary" title={t('attHistory.next')} disabled={month >= today.slice(0, 7)} onPress={() => setMonth(shiftMonth(month, 1))} style={{ flexGrow: 1, flexShrink: 1, flexBasis: monthButtonBasis, maxWidth: '100%' }} />
            </View>
            <SectionLabel testID="history-month" text={formatMonth(month, i18n.language)} />
            {daysBody}
            <AsOfNotice testID="history-as-of" fetchedAt={days.fetchedAt} error={days.error} />
          </>
        ) : (
          <>
            {canCorrect ? <Button testID="correction-new" icon="add" title={t('correction.newTitle')} onPress={() => router.push('/(app)/attendance/correction/new')} /> : null}
            {corrBody}
            <AsOfNotice testID="corrections-as-of" fetchedAt={server.fetchedAt} error={server.error} />
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
