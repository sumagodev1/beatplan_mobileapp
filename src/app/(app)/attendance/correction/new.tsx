import { useMemo, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp, useOrgToday } from '../../../../core/app';
import { canRequestCorrection } from '../../../../core/authz';
import type { NewFileRef } from '../../../../core/fieldwork/files';
import { CORRECTION_KINDS, FieldOpError, type CorrectionInput } from '../../../../core/fieldwork/ops';
import { MASTER_LIST, remarkRequired } from '../../../../core/masterLists';
import { orgTimeZone, zonedInstant } from '../../../../core/orgTime';
import { formatClock, formatDate } from '../../../../i18n';
import { Body, Button, Choice, Screen, ScreenHeader, TextField } from '../../../../ui/components';
import { useMasters } from '../../../../ui/customers';
import { EvidenceStrip } from '../../../../ui/fieldwork';
import { DatePickerSheet, TimePickerSheet } from '../../../../ui/forms/pickers';
import { useErrorText } from '../../../../ui/hooks';
import { goHome, InfoNotice, ModuleGate } from '../../../../ui/moduleGate';
import { AllowedGate } from '../../../../ui/permissionGate';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../../../ui/theme';

type Kind = (typeof CORRECTION_KINDS)[number];
/** Evidence files per correction (§11.3 `evidenceFileIds` ≤ 5). */
const MAX_EVIDENCE = 5;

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
  const params = useLocalSearchParams<{ date?: string; kind?: string; in?: string; out?: string }>();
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
  const [busy, setBusy] = useState(false);

  const reasonValue = masters.values(MASTER_LIST.attendanceCorrectionReason).find((v) => v.code === reason);
  const needsRemark = remarkRequired(reasonValue);
  const wantsIn = kind === 'MISSED_CHECK_IN' || kind === 'WRONG_TIME' || kind === 'MARK_PRESENT';
  const wantsOut = kind === 'MISSED_CHECK_OUT' || kind === 'WRONG_TIME' || kind === 'MARK_PRESENT';

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!kind) e.kind = t('correction.err.kind');
    if (!reason) e.reasonCode = t('correction.err.reason');
    if (needsRemark && !remark.trim()) e.remark = t('correction.err.remark');
    if (kind === 'MISSED_CHECK_IN' && !inTime) e.requestedCheckInAt = t('correction.err.time');
    if (kind === 'MISSED_CHECK_OUT' && !outTime) e.requestedCheckOutAt = t('correction.err.time');
    if (kind === 'WRONG_TIME' && !inTime && !outTime) e.requestedCheckInAt = t('correction.err.time');
    if (kind === 'WORK_TYPE' && !workType) e.workTypeCode = t('correction.err.workType');
    if (inTime && outTime && outTime <= inTime) e.requestedCheckOutAt = t('correction.err.order');
    setErrors(e);
    if (Object.keys(e).length || !kind || !reason) return;
    const input: CorrectionInput = {
      date, kind, reasonCode: reason, remark,
      ...(wantsIn && inTime ? { requestedCheckInAt: zonedInstant(date, inTime, zone) } : {}),
      ...(wantsOut && outTime ? { requestedCheckOutAt: zonedInstant(date, outTime, zone) } : {}),
      ...(kind === 'WORK_TYPE' && workType ? { workTypeCode: workType } : {}),
    };
    setBusy(true);
    try {
      await actions.requestCorrection(input, files);
      router.back();
    } catch (err) {
      setErrors(err instanceof FieldOpError ? { [err.path]: t('correction.err.invalid') } : { form: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const pickBox = (testID: string, title: string, value: string, onPress: () => void, error?: string) => (
    <View style={{ flex: 1, gap: 4 }}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${title}: ${value}`} onPress={onPress}
        style={{ minHeight: TOUCH_MIN + 6, borderWidth: 1.5, borderColor: error ? theme.danger : theme.border, borderRadius: radius.md, padding: spacing.md, backgroundColor: theme.surface, gap: 2 }}>
        <Text style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{title}</Text>
        <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{value}</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={{ color: theme.danger, fontSize: font.sm }}>{error}</Text> : null}
    </View>
  );

  return (
    <Screen
      testID="correction-new-screen"
      header={<ScreenHeader title={t('correction.newTitle')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="correction-back" />}
      footer={<View style={{ padding: spacing.lg }}><Button testID="correction-submit" title={online ? t('correction.send') : t('correction.queue')} loading={busy} onPress={() => void submit()} /></View>}
    >
      {!online ? <InfoNotice testID="correction-offline" title={t('correction.offlineNote')} /> : null}
      {pickBox('correction-date', t('correction.date'), formatDate(date, i18n.language), () => setPicker('date'))}
      <Choice label={t('correction.kindLabel')} testIDPrefix="correction-kind" value={kind} onChange={(v) => setKind(v as Kind)} error={errors.kind}
        options={CORRECTION_KINDS.map((k) => ({ value: k, label: t(`correction.kind.${k}`) }))} />
      {wantsIn || wantsOut ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          {wantsIn ? pickBox('correction-in', t('correction.inTime'), inTime ? formatClock(inTime, i18n.language) : t('correction.pickTime'), () => setPicker('in'), errors.requestedCheckInAt) : null}
          {wantsOut ? pickBox('correction-out', t('correction.outTime'), outTime ? formatClock(outTime, i18n.language) : t('correction.pickTime'), () => setPicker('out'), errors.requestedCheckOutAt) : null}
        </View>
      ) : null}
      {kind === 'WORK_TYPE' ? (
        <Choice label={t('correction.workType')} testIDPrefix="correction-work-type" value={workType} onChange={setWorkType} options={masters.options(MASTER_LIST.workType)} error={errors.workTypeCode} />
      ) : null}
      <Choice label={t('correction.reason')} testIDPrefix="correction-reason" value={reason} onChange={setReason} options={masters.options(MASTER_LIST.attendanceCorrectionReason)} error={errors.reasonCode} />
      {!masters.options(MASTER_LIST.attendanceCorrectionReason).length && !masters.loading ? <Body muted testID="correction-no-reasons">{t('correction.noReasons')}</Body> : null}
      <TextField testID="correction-remark" label={needsRemark ? t('correction.remarkRequired') : t('correction.remark')} multiline maxLength={1000} value={remark} onChangeText={setRemark} error={errors.remark} />
      <EvidenceStrip testID="correction-evidence" label={t('correction.evidence')} files={files} onChange={setFiles} request={{ purpose: 'CORRECTION_EVIDENCE' }} sources={['camera', 'library', 'document']} max={MAX_EVIDENCE} />
      {errors.form ? <Body testID="correction-err-form">{errors.form}</Body> : null}
      {errors.date ? <Body testID="correction-err-date">{errors.date}</Body> : null}

      <DatePickerSheet testID="correction-date-picker" visible={picker === 'date'} title={t('correction.date')} value={date} today={today} lang={i18n.language} max={today} clearable={false}
        onClose={() => setPicker(null)} onPick={(v) => { if (v) setDate(v); setPicker(null); }} />
      <TimePickerSheet testID="correction-time-picker" visible={picker === 'in' || picker === 'out'} title={picker === 'out' ? t('correction.outTime') : t('correction.inTime')}
        value={picker === 'out' ? outTime : inTime} now={() => new Date().toTimeString().slice(0, 5)} lang={i18n.language} clearable
        onClose={() => setPicker(null)} onPick={(v) => { if (picker === 'out') setOutTime(v); else setInTime(v); setPicker(null); }} />
    </Screen>
  );
}
