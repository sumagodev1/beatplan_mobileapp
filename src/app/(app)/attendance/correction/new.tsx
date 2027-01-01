import { useEffect, useMemo, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, orgClockNow, repos, useApp, useOrgToday } from '../../../../core/app';
import { canRequestCorrection } from '../../../../core/authz';
import type { NewFileRef } from '../../../../core/fieldwork/files';
import { CORRECTION_KINDS, FieldOpError, type CorrectionInput } from '../../../../core/fieldwork/ops';
import { MASTER_LIST, remarkRequired } from '../../../../core/masterLists';
import { nightShiftEnd, parseCalendar, parseOrgSettings, shiftFromYesterday } from '../../../../core/calendar';
import { orgTimeZone, zonedInstant, zonedParts } from '../../../../core/orgTime';
import { formatClock, formatDate } from '../../../../i18n';
import { Body, Button, Choice, Screen, ScreenHeader, TextField } from '../../../../ui/components';
import { useMasters } from '../../../../ui/customers';
import { EvidenceStrip } from '../../../../ui/fieldwork';
import { DatePickerSheet, TimePickerSheet } from '../../../../ui/forms/pickers';
import { useErrorText } from '../../../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../../../ui/moduleGate';
import { AllowedGate } from '../../../../ui/permissionGate';
import { ErrorAnchor, useFirstError } from '../../../../ui/firstError';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../../../ui/theme';

type Kind = (typeof CORRECTION_KINDS)[number];
/** Evidence files per correction (§11.3 `evidenceFileIds` ≤ 5). */
const MAX_EVIDENCE = 5;
/** Parts of a correction whose error is shown at their own place. */
const SHOWN = ['date', 'kind', 'reasonCode', 'remark', 'requestedCheckInAt', 'requestedCheckOutAt', 'workTypeCode'];
/**
 * Simulator round 6 L1: the form picks minutes; when the chosen minute is the one of the phone's own recorded time
 * (`exact`, passed from the Sync card), that exact time is sent — its seconds are not cut off (nor the points in them).
 */
function exactWithin(minute: string | null, exact: unknown): string | null {
  if (!minute || typeof exact !== 'string') return minute;
  const m = Date.parse(minute);
  const e = Date.parse(exact);
  return Number.isFinite(m) && Number.isFinite(e) && e >= m && e < m + 60_000 ? new Date(e).toISOString() : minute;
}
/** The calendar day after `date` (YYYY-MM-DD). */
const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Attendance correction request (PHASE10 §1.2 #15, MB-24): day (today or earlier — the server checks the window),
 * what went wrong (kind), the right time / work type, reason (`attendance_correction_reason`; some need a remark) and
 * evidence. Queued offline (sync `attendance_correction` CREATE); the manager decides.
 */
export default function CorrectionNewRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canRequestCorrection(s.bootstrap));
  return (
    <ModuleGate module="attendance">
      <AllowedGate allowed={allowed} title={t('correction.newTitle')}>
        <CorrectionForm />
      </AllowedGate>
    </ModuleGate>
  );
}

function CorrectionForm() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  // Code review H1 #5: opened from a refused check-in, the request comes filled in with the phone's times.
  const params = useLocalSearchParams<{ date?: string; kind?: string; in?: string; out?: string; inAt?: string; outAt?: string }>();
  const hhmm = (v: unknown) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
  const today = useOrgToday();
  const zone = useApp((s) => orgTimeZone(s.bootstrap, s.me));
  const online = useApp((s) => s.online);
  const masters = useMasters(useMemo(() => [MASTER_LIST.attendanceCorrectionReason, MASTER_LIST.workType], []));
  const [date, setDate] = useState(typeof params.date === 'string' && params.date <= today ? params.date : today);
  const [kind, setKind] = useState<Kind | null>((CORRECTION_KINDS as readonly string[]).includes(String(params.kind)) ? (params.kind as Kind) : null);
  const [inTime, setInTime] = useState<string | null>(hhmm(params.in));
  const [outTime, setOutTime] = useState<string | null>(hhmm(params.out));
  const [workType, setWorkType] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [remark, setRemark] = useState('');
  const [files, setFiles] = useState<NewFileRef[]>([]);
  const [picker, setPicker] = useState<'date' | 'in' | 'out' | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const first = useFirstError();
  const [busy, setBusy] = useState(false);
  /** Simulator round 5 L4: a message about a value goes as soon as that value is changed (checked again on Send). */
  const clearErrors = (...keys: string[]) =>
    setErrors((e) => (keys.some((k) => k in e) ? Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k) && k !== 'form')) : e));
  // Code review re-check P5: a night shift (22:00 → 06:00) — a check-out not later than the check-in is on the next day;
  // with no check-in time in the request, the day's own check-in on the phone decides (by its date too, P11-M130).
  const me = useApp((s) => s.bootstrap?.user.id ?? null);
  const [dayIn, setDayIn] = useState<{ date: string; time: string } | null>(null);
  useEffect(() => {
    let alive = true;
    repos.attendance.forDate(date, me).then(
      (d) => alive && setDayIn(d?.checkInAt ? zonedParts(d.checkInAt, zone) : null),
      () => alive && setDayIn(null),
    );
    return () => {
      alive = false;
    };
  }, [date, me, zone]);

  const reasonValue = masters.values(MASTER_LIST.attendanceCorrectionReason).find((v) => v.code === reason);
  const needsRemark = remarkRequired(reasonValue);
  const wantsIn = kind === 'MISSED_CHECK_IN' || kind === 'WRONG_TIME' || kind === 'MARK_PRESENT';
  const wantsOut = kind === 'MISSED_CHECK_OUT' || kind === 'WRONG_TIME' || kind === 'MARK_PRESENT';
  /** The day of a time the phone itself recorded (`exact`), while the form still shows that minute; else null. */
  const recordedOn = (clock: string | null, exact: unknown) => {
    const p = clock && typeof exact === 'string' ? zonedParts(exact, zone) : null;
    return p && p.time === clock && (p.date === date || p.date === dayAfter(date)) ? p.date : null;
  };
  // P11-M130: a check-in after midnight belongs to the night shift that began on `date`: before the shift's end it is on
  // the next day. Not when no shift began on `date` (a day off), nor when the day's own check-in shows that its work
  // began on the morning of `date` itself.
  const calendar = useApp((s) => s.bootstrap?.calendar);
  const settings = useApp((s) => s.bootstrap?.orgSettings);
  const nightEnd = useMemo(() => {
    const cal = parseCalendar(calendar);
    return shiftFromYesterday(parseOrgSettings(settings), cal, dayAfter(date), zone) ? nightShiftEnd(cal) : null;
  }, [calendar, settings, date, zone]);
  const inTheNight = (clock: string) => !!nightEnd && clock < nightEnd;
  const began = dayIn?.date === date && inTheNight(dayIn.time);
  const inDate = recordedOn(inTime, params.inAt) ?? (inTime && inTheNight(inTime) && !began ? dayAfter(date) : date);
  const start = wantsIn && inTime ? { date: inDate, time: inTime } : dayIn;
  const outDate = recordedOn(outTime, params.outAt) ?? (outTime && start && (start.date > date || outTime <= start.time) ? dayAfter(date) : date);
  const inNextDay = wantsIn && !!inTime && inDate !== date;
  const outNextDay = wantsOut && !!outTime && outDate !== date;

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!kind) e.kind = t('correction.err.kind');
    if (!reason) e.reasonCode = t('correction.err.reason');
    if (needsRemark && !remark.trim()) e.remark = t('correction.err.remark');
    if (kind === 'MISSED_CHECK_IN' && !inTime) e.requestedCheckInAt = t('correction.err.time');
    if (kind === 'MISSED_CHECK_OUT' && !outTime) e.requestedCheckOutAt = t('correction.err.time');
    if (kind === 'WRONG_TIME' && !inTime && !outTime) e.requestedCheckInAt = t('correction.err.time');
    if (kind === 'WORK_TYPE' && !workType) e.workTypeCode = t('correction.err.workType');
    const inAt = exactWithin(wantsIn && inTime ? zonedInstant(inDate, inTime, zone) : null, params.inAt);
    const outAt = exactWithin(wantsOut && outTime ? zonedInstant(outDate, outTime, zone) : null, params.outAt);
    // The server takes no time that has not come yet (a check-out next morning is asked for once the morning came).
    if (inAt && Date.parse(inAt) > Date.now()) e.requestedCheckInAt = t('correction.err.future');
    if (outAt && Date.parse(outAt) > Date.now()) e.requestedCheckOutAt = t('correction.err.future');
    setErrors(e);
    if (Object.keys(e).length || !kind || !reason) return first.show();
    const input: CorrectionInput = {
      date, kind, reasonCode: reason, remark,
      ...(inAt ? { requestedCheckInAt: inAt } : {}),
      ...(outAt ? { requestedCheckOutAt: outAt } : {}),
      ...(kind === 'WORK_TYPE' && workType ? { workTypeCode: workType } : {}),
    };
    setBusy(true);
    try {
      await actions.requestCorrection(input, files);
      router.back();
    } catch (err) {
      // a part that has no place of its own on this form is said below it, never nowhere
      setErrors(err instanceof FieldOpError ? { [SHOWN.includes(err.path) ? err.path : 'form']: t('correction.err.invalid') } : { form: errorText(err) });
      first.show();
    } finally {
      setBusy(false);
    }
  };

  const pickBox = (testID: string, title: string, value: string, onPress: () => void, error?: string, note?: string | null) => (
    <View style={{ flex: 1, gap: 4 }}>
      <ErrorAnchor label={title} error={!!error}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${title}: ${value}${note ? `, ${note}` : ''}`} onPress={onPress}
        style={{ minHeight: TOUCH_MIN + 6, borderWidth: 1.5, borderColor: error ? theme.danger : theme.border, borderRadius: radius.md, padding: spacing.md, backgroundColor: theme.surface, gap: 2 }}>
        <Text style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{title}</Text>
        <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{value}</Text>
        {note ? <Text testID={`${testID}-note`} style={{ color: theme.textMuted, fontSize: font.sm, fontWeight: '600' }}>{note}</Text> : null}
      </Pressable>
      </ErrorAnchor>
      {error ? <Text accessibilityRole="alert" style={{ color: theme.danger, fontSize: font.sm }}>{error}</Text> : null}
    </View>
  );

  return (
    <Screen
      testID="correction-new-screen"
      firstError={first}
      header={<ScreenHeader title={t('correction.newTitle')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="correction-back" />}
      footer={<View style={{ padding: spacing.lg }}><Button testID="correction-submit" title={online ? t('correction.send') : t('correction.queue')} loading={busy} onPress={() => void submit()} /></View>}
    >
      {!online ? <InfoNotice testID="correction-offline" title={t('correction.offlineNote')} /> : null}
      {pickBox('correction-date', t('correction.date'), formatDate(date, i18n.language), () => setPicker('date'), errors.date)}
      <Choice label={t('correction.kindLabel')} testIDPrefix="correction-kind" value={kind} onChange={(v) => { setKind(v as Kind); clearErrors('kind', 'requestedCheckInAt', 'requestedCheckOutAt'); }} error={errors.kind}
        options={CORRECTION_KINDS.map((k) => ({ value: k, label: t(`correction.kind.${k}`) }))} />
      {wantsIn || wantsOut ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          {wantsIn ? pickBox('correction-in', t('correction.inTime'), inTime ? formatClock(inTime, i18n.language) : t('correction.pickTime'), () => setPicker('in'), errors.requestedCheckInAt, inNextDay ? t('correction.nextDay') : null) : null}
          {wantsOut ? pickBox('correction-out', t('correction.outTime'), outTime ? formatClock(outTime, i18n.language) : t('correction.pickTime'), () => setPicker('out'), errors.requestedCheckOutAt, outNextDay ? t('correction.nextDay') : null) : null}
        </View>
      ) : null}
      {kind === 'WORK_TYPE' ? (
        <Choice label={t('correction.workType')} testIDPrefix="correction-work-type" value={workType} onChange={(v) => { setWorkType(v); clearErrors('workTypeCode'); }} options={masters.options(MASTER_LIST.workType)} error={errors.workTypeCode} />
      ) : null}
      <Choice label={t('correction.reason')} testIDPrefix="correction-reason" value={reason} onChange={(v) => { setReason(v); clearErrors('reasonCode', 'remark'); }} options={masters.options(MASTER_LIST.attendanceCorrectionReason)} error={errors.reasonCode} />
      {!masters.options(MASTER_LIST.attendanceCorrectionReason).length && !masters.loading ? <Body muted testID="correction-no-reasons">{t('correction.noReasons')}</Body> : null}
      <TextField testID="correction-remark" label={needsRemark ? t('correction.remarkRequired') : t('correction.remark')} multiline maxLength={1000} value={remark} onChangeText={(v) => { setRemark(v); clearErrors('remark'); }} error={errors.remark} />
      <EvidenceStrip testID="correction-evidence" label={t('correction.evidence')} files={files} onChange={setFiles} request={{ purpose: 'CORRECTION_EVIDENCE' }} sources={['camera', 'library', 'document']} max={MAX_EVIDENCE} />
      <ErrorAnchor plain label={errors.form ?? ''} error={!!errors.form}>
        {errors.form ? <Body testID="correction-err-form">{errors.form}</Body> : null}
      </ErrorAnchor>

      <DatePickerSheet testID="correction-date-picker" visible={picker === 'date'} title={t('correction.date')} value={date} today={today} lang={i18n.language} max={today} clearable={false}
        onClose={() => setPicker(null)} onPick={(v) => { if (v) { setDate(v); clearErrors('date', 'requestedCheckInAt', 'requestedCheckOutAt'); } setPicker(null); }} />
      <TimePickerSheet testID="correction-time-picker" visible={picker === 'in' || picker === 'out'} title={picker === 'out' ? t('correction.outTime') : t('correction.inTime')}
        value={picker === 'out' ? outTime : inTime} now={() => orgClockNow()} lang={i18n.language} clearable
        onClose={() => setPicker(null)} onPick={(v) => { if (picker === 'out') { setOutTime(v); clearErrors('requestedCheckOutAt'); } else { setInTime(v); clearErrors('requestedCheckInAt', 'requestedCheckOutAt'); } setPicker(null); }} />
    </Screen>
  );
}
