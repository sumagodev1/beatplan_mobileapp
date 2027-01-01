import { useEffect, useState } from 'react';
import { Alert, AppState, Linking, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, engine, repos, todayStr, trackBreaks, useApp } from '../../../core/app';
import { closedDayOp, earlyCheckOut } from '../../../core/fieldwork/breaks';
import { ApiError } from '../../../core/api/types';
import { BreaksCard, ClosedDayNotice } from '../../../ui/attendanceBreaks';
import { getLocation, locationPermission } from '../../../core/location';
import { formatDay, formatTime, keepTogether } from '../../../i18n';
import { Body, Button, Card, CtaBar, Divider, ErrorView, IconChip, ListRow, Loading, Row, Screen, ScreenHeader, SyncBadge } from '../../../ui/components';
import { font, headingLineHeight, radius, shadow, spacing, useTheme } from '../../../ui/theme';
import { InlineError } from '../../../ui/authComponents';
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { InfoNotice, ModuleGate } from '../../../ui/moduleGate';
import { PermissionGate, useCan, useFieldAction } from '../../../ui/permissionGate';
import { attendanceOfflineAllowed, canRequestCorrection, policyValue } from '../../../core/authz';
import { clockSkewMinutes, clockToleranceMin } from '../../../core/fieldwork/clock';
import { flagsOf } from '../../../core/fieldwork/flags';
import { useCapture } from '../../../ui/fieldwork';
import { useBackgroundOffer, useTrackingNoticeAsk } from '../../../ui/devicePermission';
import { RecordFlags } from '../../../ui/recordFlags';
import { codeWords, hasLabel, label as labelOf } from '../../../core/workflow/workflow';
import { visitCategory } from '../../../core/workflow/visitWorkflow';
import { MASTER_LIST } from '../../../core/masterLists';

type Perm = 'granted' | 'denied' | 'undetermined';

/** Needs the `attendance` module (PHASE3_CONTRACT §4). */
export default function AttendanceScreenRoute() {
  const { t } = useTranslation();
  return (
    <ModuleGate module="attendance">
      <PermissionGate capability="attendance.view" title={t('attendance.title')}>
        <AttendanceScreen />
      </PermissionGate>
    </ModuleGate>
  );
}

function AttendanceScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const online = useApp((s) => s.online);
  // Effective policy (PHASE4 §6: Organization → Role → Employee); Phase 1–3 tenant flag when the server has none.
  const allowOffline = useApp((s) => attendanceOfflineAllowed(s.bootstrap));
  // Check-in / out need att.record.mark (PHASE4 §7) and the accepted location disclosure (field action).
  const canMark = useCan('attendance.mark');
  const fieldAction = useFieldAction();
  const errorText = useErrorText();
  // P10-S1: the day the actions work on — an earlier day still open (night shift / left open past midnight) first.
  const { data: work, loading, error: loadError, reload } = useLocalQuery(async () => ({ ...(await actions.workingDay()), late: await actions.lateShift() }));
  // P11-M128: after midnight, for a night shift that began yesterday and has no check-in: its day, not today's.
  const late = work?.late ?? null;
  const lateUntil = late?.until ?? null;
  // left open past the end of that shift: a check-in is then today's again
  useEffect(() => {
    if (lateUntil === null) return;
    const timer = setTimeout(reload, Math.max(0, lateUntil - Date.now()) + 1000);
    return () => clearTimeout(timer);
  }, [lateUntil, reload]);
  const att = late ? null : (work?.day ?? null);
  const carried = !!work?.carried;
  const dayLabel = formatDay(late?.date ?? att?.date ?? new Date(), i18n.language);
  // §11.12: server flags of today's day (CLOCK_SKEW, NO_DEVICE_TIME, AUTO_CHECKOUT_CAPPED …) — shown only, never decided here.
  const { data: flags } = useLocalQuery(async () => (att?.id ? flagsOf(await repos.attendance.extras(att.id)) : []), [att?.id, att?.version, att?.syncStatus, att?.checkOutAt]);
  // Simulator round 4 H1: leave recorded for the day (a half-day leave, or leave and the person works anyway) stays in
  // view, also once this phone's check-in replaced the server's leave row.
  const { data: leaveName } = useLocalQuery(async () => {
    const code = att?.id ? (await repos.attendance.extras(att.id)).leaveTypeCode : null;
    if (typeof code !== 'string' || !code) return null;
    const m = (await repos.masters.list(MASTER_LIST.leaveType, { includeInactive: true })).find((x) => x.code === code);
    return m && hasLabel(m.labels, i18n.language) ? labelOf(m.labels, i18n.language, code) : codeWords(code);
  }, [att?.id, att?.version, att?.syncStatus, i18n.language]);
  // PHASE9 §3.3: breaks of the open day (only when policy attendance.trackBreaks is on).
  const breaksOn = useApp((s) => trackBreaks(s.bootstrap));
  const dayDeps = [att?.id, att?.version, att?.syncStatus, att?.checkOutAt];
  const { data: breaks } = useLocalQuery(async () => (breaksOn && att?.checkInAt ? actions.dayBreaks() : null), [breaksOn, ...dayDeps, att?.checkInAt]);
  // A check-out / break sent for a day the server had already closed: said plainly, with a way to clear it.
  // Review 2 #2: any of my days (also an earlier one after today's check-in), not only the working day.
  const { data: closedOps } = useLocalQuery(async () => (await engine.listOperations()).filter((o) => !!closedDayOp(o)), dayDeps);
  // Security audit 3 A2: a check-out refused as earlier than something already recorded for the day: said with the times;
  // the day is open again and the person checks out again.
  const { data: earlyOuts } = useLocalQuery(async () => (await engine.listOperations()).filter((o) => earlyCheckOut(o)), dayDeps);
  const [perm, setPerm] = useState<Perm | null>(null);
  const [busy, setBusy] = useState(false);
  /** Location notice (no fix / permission denied) — kept separate so other messages never overwrite it. */
  const [locationMsg, setLocationMsg] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What Retry repeats: the last action that failed (check in / out, or a break). */
  const [retryKind, setRetryKind] = useState<'in' | 'out' | 'start' | 'end' | null>(null);
  // PHASE10 N.9: check-in selfie by policy (front camera, never the gallery).
  const attPolicy = useApp((s) => s.bootstrap?.policy?.attendance as { selfieRequired?: unknown; selfieMissingAction?: unknown } | undefined);
  const selfieRequired = attPolicy?.selfieRequired === true;
  const selfieBlocks = selfieRequired && attPolicy?.selfieMissingAction === 'BLOCK';
  const { capture, sheet: captureSheet } = useCapture();
  const backgroundOffer = useBackgroundOffer();
  const trackingNotice = useTrackingNoticeAsk();

  useEffect(() => {
    const check = () => locationPermission().then(setPerm, () => setPerm('undetermined'));
    void check();
    // Coming back from the OS settings: pick up a permission granted there.
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') void check();
    });
    return () => sub.remove();
  }, []);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)'));
  const header = <ScreenHeader title={t('attendance.title')} subtitle={t('attendance.subtitle')} onBack={goBack} backTestID="attendance-back" />;
  if (loading || perm === null) {
    return (
      <Screen testID="attendance-screen" header={header} scroll={false} padded={false}>
        <Loading />
      </Screen>
    );
  }
  if (loadError) {
    return (
      <Screen testID="attendance-screen" header={header} scroll={false} padded={false}>
        <ErrorView message={t('common.loadFailed')} onRetry={reload} />
      </Screen>
    );
  }
  const blockedOffline = !online && !allowOffline;

  /**
   * Simulator M12: ending the day is asked first, and says how many of today's visits are still in progress (they stay
   * open; the server decides on them).
   */
  async function confirmCheckOut() {
    const meId = useApp.getState().bootstrap?.user.id;
    const visits = await repos.visits.listForDate(att?.date ?? todayStr(), meId ? { mine: meId } : undefined).catch(() => []);
    const open = visits.filter((v) => visitCategory(useApp.getState().bootstrap, v) === 'IN_PROGRESS').length;
    // The server ends a running break with the check-out (its minutes count as break time).
    const onBreak = breaksOn && !!(await actions.dayBreaks().catch(() => null))?.onBreakSince;
    // Sim run 2 L5: a day left open from an earlier date is named by its date, never "today".
    const earlier = !!att?.date && att.date !== todayStr();
    const date = earlier ? formatDay(att!.date, i18n.language) : '';
    const body = [
      onBreak ? t('attendance.checkOutConfirmOnBreak') : null,
      open ? (earlier ? t('attendance.checkOutConfirmOpenDay', { count: open, date }) : t('attendance.checkOutConfirmOpen', { count: open })) : onBreak ? null : earlier ? t('attendance.checkOutConfirmBodyDay', { date }) : t('attendance.checkOutConfirmBody'),
    ].filter(Boolean).join('\n\n');
    Alert.alert(t('attendance.checkOutConfirmTitle'), body, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('attendance.checkOut'), style: 'destructive', onPress: () => void mark('out') },
    ]);
  }

  /** Start / end a break: one action at a time (double taps), location when it comes (optional for the server). */
  async function markBreak(kind: 'start' | 'end') {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSavedMsg(null);
    try {
      const loc = perm === 'granted' ? await getLocation(false).catch(() => null) : null;
      setRetryKind(kind);
      await actions.attendanceBreak(kind, loc);
      if (!online) setSavedMsg(t('attendance.savedOffline'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function mark(kind: 'in' | 'out') {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSavedMsg(null);
    setLocationMsg(null);
    setRetryKind(kind);
    try {
      if (kind === 'in') await trackingNotice.ask().catch(() => undefined);
      const loc = await getLocation(true);
      const nextPerm = await locationPermission().catch(() => perm);
      setPerm(nextPerm);
      if (!loc) setLocationMsg(nextPerm === 'granted' ? t('attendance.locationUnavailable') : t('attendance.locationDenied'));
      let selfie = null;
      if (kind === 'in' && selfieRequired) {
        selfie = await capture({ purpose: 'ATTENDANCE_SELFIE', source: 'camera', facing: 'front', parentType: 'attendance_day', position: loc ? { lat: loc.lat, lng: loc.lng } : null });
        if (!selfie && selfieBlocks) {
          setError(t('attendance.selfieNeeded'));
          return;
        }
      }
      if (kind === 'in') await actions.attendanceCheckIn(loc, selfie);
      else await actions.attendanceCheckOut(loc);
      if (!online) setSavedMsg(t('attendance.savedOffline'));
      // Android report 1 K9: background location offered once, after the check-in is saved (never in its way)
      if (kind === 'in') void backgroundOffer.offer().catch(() => false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // Round 8 T1: a check-out the server did not take as it is (refused, in conflict, blocked) stays the day's end here
  const outNotSent = !!att?.checkOutAt && (['FAILED', 'CONFLICT', 'BLOCKED_BY_POLICY'] as string[]).includes(att.syncStatus);
  const action = !canMark ? undefined : !att?.checkInAt ? (
    <CtaBar testID="attendance-check-in" icon="location" title={t('attendance.checkIn')} subtitle={dayLabel} loading={busy} disabled={blockedOffline} onPress={() => fieldAction(() => mark('in'))} />
  ) : !att.checkOutAt ? (
    <CtaBar testID="attendance-check-out" icon="logout" title={t('attendance.checkOut')} subtitle={dayLabel} loading={busy} disabled={blockedOffline} onPress={() => fieldAction(() => void confirmCheckOut())} />
  ) : undefined;

  return (
    <Screen testID="attendance-screen" header={header} footer={action}>
      <ClockSkewNotice />
      <View style={{ backgroundColor: theme.hero, borderRadius: radius.xl, padding: spacing.xl, gap: spacing.lg, ...shadow(theme, 'float') }}>
        {/* Sim run 2 L6: at the largest text sizes the sync badge wraps below the date instead of running off the card. */}
        <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap', rowGap: spacing.sm }}>
          <View style={{ gap: 2, flexShrink: 1 }}>
            <Text style={{ color: theme.onHeroMuted, fontSize: font.sm }}>{carried ? t('attendance.openDayLabel') : late ? t('attendance.lateShift.label') : t('common.today')}</Text>
            <Text testID="attendance-day" style={{ color: theme.onHero, fontSize: font.xxl, lineHeight: headingLineHeight(font.xxl, i18n.language), fontWeight: '800' }}>{keepTogether(dayLabel)}</Text>
          </View>
          {att ? <SyncBadge status={att.syncStatus} /> : null}
        </Row>
        <Row style={{ gap: spacing.sm, alignItems: 'stretch' }}>
          <TimeTile label={t('attendance.checkInLabel')} value={att?.checkInAt ? formatTime(att.checkInAt, i18n.language) : '—'} />
          <TimeTile label={t('attendance.checkOutLabel')} value={att?.checkOutAt ? formatTime(att.checkOutAt, i18n.language) : '—'} />
        </Row>
      </View>
      {leaveName ? <InfoNotice testID="attendance-leave" title={t('attendance.leaveOnDay', { type: leaveName })} /> : null}
      <RecordFlags flags={flags ?? []} testID="attendance-flags" />
      {late ? <InfoNotice testID="attendance-late-shift" title={t('attendance.lateShift.title', { date: dayLabel })} body={t('attendance.lateShift.body', { time: formatTime(new Date(late.until).toISOString(), i18n.language), date: dayLabel })} /> : null}
      {carried && att?.checkInAt ? (
        <InfoNotice testID="attendance-open-earlier" title={t('attendance.openEarlierTitle', { date: dayLabel })} body={t('attendance.openEarlierBody', { time: formatTime(att.checkInAt, i18n.language), date: formatDay(new Date(att.checkInAt), i18n.language) })} />
      ) : null}
      {att?.checkOutAt && (flags ?? []).includes('AUTO_CHECKOUT') ? (
        <InfoNotice testID="attendance-auto-checkout" title={t('attendance.autoCheckoutTitle')} body={t('attendance.autoCheckoutBody', { time: formatTime(att.checkOutAt, i18n.language) })} />
      ) : null}
      {earlyOuts?.length ? (
        <Card testID="attendance-checkout-early">
          {earlyOuts.map((o) => (
            <Body key={o.operationId}>{errorText(new ApiError('VALIDATION_FAILED', '', false, (o.lastErrorDetails ?? undefined) as never))}</Body>
          ))}
        </Card>
      ) : null}
      {closedOps?.length ? (
        <Card testID="attendance-closed-day">
          <Body style={{ fontWeight: '700' }}>{t('attendance.closedDayTitle')}</Body>
          {closedOps.map((o) => <ClosedDayNotice key={o.operationId} op={o} testID={`attendance-closed-day-${o.op === 'UPDATE' ? 'checkout' : 'break'}`} />)}
        </Card>
      ) : att?.checkOutAt && outNotSent ? (
        // Simulator round 8 T1: the check-out is on this phone only (refused or held): the day is not open again here
        <Card testID="attendance-checkout-not-on-server">
          <Body>{t('attendance.checkOutNotOnServer', { time: formatTime(att.checkOutAt, i18n.language) })}</Body>
          <Button testID="attendance-checkout-issues" icon="sync" variant="secondary" title={t('attendance.checkOutNotOnServerOpen')} onPress={() => router.navigate({ pathname: '/(app)/(tabs)/sync', params: { tab: 'failed', at: String(Date.now()) } })} />
        </Card>
      ) : att?.checkOutAt && att.syncStatus !== 'SYNCED' ? (
        <Body muted testID="attendance-checkout-waiting">{t('attendance.checkOutWaiting')}</Body>
      ) : null}
      {breaksOn && att?.checkInAt && breaks ? (
        <BreaksCard state={breaks} canAct={canMark && !att.checkOutAt} checkedOut={!!att.checkOutAt} busy={busy} disabled={blockedOffline} onStart={() => fieldAction(() => markBreak('start'))} onEnd={() => fieldAction(() => markBreak('end'))} />
      ) : null}
      {selfieRequired && !att?.checkInAt ? <Body muted testID="attendance-selfie-note">{selfieBlocks ? t('attendance.selfieRequiredNote') : t('attendance.selfieOptionalNote')}</Body> : null}
      {captureSheet}
      {backgroundOffer.sheet}
      {trackingNotice.sheet}
      {perm === 'undetermined' ? (
        <Card>
          <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
            <IconChip name="location" size={40} />
            <View style={{ flex: 1, gap: 4 }}>
              <Body style={{ fontWeight: '700' }}>{t('attendance.locationRationaleTitle')}</Body>
              <Body muted>{t('attendance.locationRationale')}</Body>
            </View>
          </Row>
        </Card>
      ) : null}
      {perm === 'denied' ? (
        <Card testID="attendance-location-denied">
          <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
            <IconChip name="location" size={40} tone="warning" />
            <View style={{ flex: 1, gap: 4 }}>
              <Body style={{ fontWeight: '700' }}>{t('attendance.locationOffTitle')}</Body>
              <Body muted>{t('attendance.locationOffBody')}</Body>
            </View>
          </Row>
          <Button testID="attendance-open-settings" title={t('attendance.openSettings')} variant="secondary" icon="location" onPress={() => void Linking.openSettings()} />
        </Card>
      ) : null}
      {blockedOffline && canMark ? <Body muted>{t('attendance.offlineNotAllowed')}</Body> : null}
      {!canMark && !(att?.checkInAt && att.checkOutAt) ? <Body testID="attendance-view-only" muted>{t('authz.viewOnly')}</Body> : null}
      {att?.checkInAt && att.checkOutAt && !outNotSent ? (
        <Card>
          <Row style={{ gap: spacing.md }}>
            <IconChip name="check" size={40} tone="success" />
            <Body testID="attendance-done" style={{ flex: 1, fontWeight: '700' }}>{t('attendance.done')}</Body>
          </Row>
        </Card>
      ) : null}
      {locationMsg ? (
        <Body muted testID="attendance-location-msg">
          {locationMsg}
        </Body>
      ) : null}
      {/* "Will upload when online" no longer applies once the record is synced (mobile test P6). */}
      {savedMsg && att?.syncStatus !== 'SYNCED' ? (
        <Body muted testID="attendance-saved-msg">
          {savedMsg}
        </Body>
      ) : null}
      <InlineError testID="attendance-error" message={error} onRetry={error ? () => (retryKind === 'start' || retryKind === 'end' ? markBreak(retryKind) : mark(retryKind ?? (att?.checkInAt ? 'out' : 'in'))) : null} />
      <AttendanceLinks />
    </Screen>
  );
}

function TimeTile({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={{ flex: 1, backgroundColor: theme.heroButton, borderRadius: radius.md, padding: spacing.md, gap: 2 }}>
      <Text style={{ color: theme.onHeroMuted, fontSize: font.xs, fontWeight: '600' }}>{label}</Text>
      {/* Sim run 2 L6: a time never breaks mid-number ("15:4 / 2"); it shrinks to fit its tile instead. */}
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.4} style={{ color: theme.onHero, fontSize: font.xl, fontWeight: '800' }}>{value}</Text>
    </View>
  );
}

/**
 * PHASE9 §3.2: the phone clock is off by more than policy `attendance.clockSkewToleranceMin` (default 10) from the
 * server's (last heartbeat). The phone still records its own time; the server uses its time + a CLOCK_SKEW flag.
 */
function ClockSkewNotice() {
  const { t } = useTranslation();
  const theme = useTheme();
  const offset = useApp((s) => s.clockOffsetMs);
  const tolerance = useApp((s) => clockToleranceMin(policyValue(s.bootstrap, 'attendance.clockSkewToleranceMin')));
  const minutes = clockSkewMinutes(offset, tolerance);
  if (minutes === null) return null;
  return (
    <Card testID="attendance-clock-skew" style={{ borderWidth: 1, borderColor: theme.warning }}>
      <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
        <IconChip name="clock" size={36} tone="warning" />
        <View style={{ flex: 1, gap: spacing.xs }}>
          <Body>{t(minutes > 0 ? 'attendance.clockAhead' : 'attendance.clockBehind', { count: Math.abs(minutes) })}</Body>
          {/* UI review L8: how to fix it. */}
          <Body muted testID="attendance-clock-fix">{t('attendance.clockFix')}</Body>
        </View>
      </Row>
    </Card>
  );
}

/** PHASE10 §1.2 #14 / #15: day summary, history and correction requests. */
function AttendanceLinks() {
  const { t } = useTranslation();
  const canCorrect = useApp((s) => canRequestCorrection(s.bootstrap));
  return (
    <Card testID="attendance-links">
      <ListRow testID="attendance-link-day" icon="checklist" title={t('daySummary.title')} onPress={() => router.push('/(app)/attendance/day')} />
      <Divider />
      <ListRow testID="attendance-link-history" icon="history" title={t('attHistory.title')} onPress={() => router.push('/(app)/attendance/history')} />
      {canCorrect ? (
        <>
          <Divider />
          <ListRow testID="attendance-link-correction" icon="edit" title={t('correction.newTitle')} onPress={() => router.push('/(app)/attendance/correction/new')} />
        </>
      ) : null}
    </Card>
  );
}
