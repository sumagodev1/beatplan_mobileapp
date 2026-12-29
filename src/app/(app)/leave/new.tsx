import { useEffect, useMemo, useState } from 'react';
import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, draftKey, useApp, useOrgToday } from '../../../core/app';
import { canUseLeave } from '../../../core/authz';
import type { NewFileRef } from '../../../core/fieldwork/files';
import { FieldOpError } from '../../../core/fieldwork/ops';
import type { LeaveBalanceRow, LeavePreview } from '../../../core/fieldwork/reads';
import { calendarDays, earliestLeaveDay } from '../../../core/fieldwork/views';
import { MASTER_LIST } from '../../../core/masterLists';
import { label } from '../../../core/workflow/workflow';
import { formatDate, formatDecimal } from '../../../i18n';
import { Body, Button, Card, Choice, Screen, ScreenHeader, TextField } from '../../../ui/components';
import { useMasters } from '../../../ui/customers';
import { EvidenceStrip, Fact, useCachedRead } from '../../../ui/fieldwork';
import { useDraftAutosave } from '../../../ui/forms/draftAutosave';
import { DatePickerSheet } from '../../../ui/forms/pickers';
import { useErrorText } from '../../../ui/hooks';
import { leaveFigure, leavePartInWords } from '../../../ui/leaveParts';
import { goHome, InfoNotice, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../../ui/theme';

type Half = 'FULL' | 'FIRST' | 'SECOND';

/**
 * Apply for leave (PHASE10 §1.2 #24): type (from `GET /mobile/leave`, else the `leave_type` master), dates (policy
 * `leave.backdateDays`), halves where the type allows, reason, document when the type asks for one. Online the server
 * previews days / balance / overlap; offline the request is queued and "days are counted on sending".
 */
export default function LeaveNewRoute() {
  const { t } = useTranslation();
  const allowed = useApp((s) => canUseLeave(s.bootstrap));
  return (
    <ModuleGate module="attendance">
      <AllowedGate allowed={allowed} title={t('leave.newTitle')}>
        <LeaveForm />
      </AllowedGate>
    </ModuleGate>
  );
}

function LeaveForm() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const today = useOrgToday();
  const online = useApp((s) => s.online);
  const view = useCachedRead(() => actions.myLeave(), []);
  const masters = useMasters(useMemo(() => [MASTER_LIST.leaveType], []));
  const [typeCode, setTypeCode] = useState<string | null>(null);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [fromHalf, setFromHalf] = useState<Half>('FULL');
  const [toHalf, setToHalf] = useState<Half>('FULL');
  const [reason, setReason] = useState('');
  const [doc, setDoc] = useState<NewFileRef[]>([]);
  const [picker, setPicker] = useState<'from' | 'to' | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ key: string; value: LeavePreview | null; error: unknown } | null>(null);
  // Review M5: the request and its document are autosaved (an app kill while the camera is open loses nothing).
  const [loaded, setLoaded] = useState(false);
  const [restored, setRestored] = useState(false);
  const dKey = draftKey('leave', 'request', 'new');
  const snapshot = useMemo(() => ({ values: { typeCode, from, to, fromHalf, toHalf, reason }, files: doc }), [typeCode, from, to, fromHalf, toHalf, reason, doc]);
  const autosave = useDraftAutosave(dKey, snapshot, loaded, { auto: true });
  useEffect(() => {
    let alive = true;
    void actions.loadDraft(dKey).then(
      (d) => {
        if (!alive) return;
        if (d) {
          const v = d.values as { typeCode?: string | null; from?: string; to?: string; fromHalf?: Half; toHalf?: Half; reason?: string };
          if (v.typeCode !== undefined) setTypeCode(v.typeCode);
          if (v.from) setFrom(v.from);
          if (v.to) setTo(v.to);
          if (v.fromHalf) setFromHalf(v.fromHalf);
          if (v.toHalf) setToHalf(v.toHalf);
          if (typeof v.reason === 'string') setReason(v.reason);
          setDoc(d.files);
          setRestored(true);
        }
        setLoaded(true);
      },
      () => alive && setLoaded(true),
    );
    return () => {
      alive = false;
    };
  }, [dKey]);

  const types = view.data?.types.length
    ? view.data.types.map((x) => ({ value: x.code, label: label(x.labels, i18n.language, x.code), halfDayAllowed: x.halfDayAllowed, documentAfterDays: x.documentAfterDays }))
    : masters.values(MASTER_LIST.leaveType).map((v) => ({
        value: v.code, label: label(v.labels, i18n.language, v.code),
        halfDayAllowed: v.metadata?.halfDayAllowed !== false, documentAfterDays: typeof v.metadata?.documentAfterDays === 'number' ? (v.metadata.documentAfterDays as number) : null,
      }));
  const type = types.find((x) => x.value === typeCode) ?? null;
  const minDay = earliestLeaveDay(today, view.data?.policy.backdateDays ?? 0);
  const single = from === to;
  // Halves: one day → whole / first half / second half; several days → start may begin after noon, end before noon.
  const halves = single
    ? { fromHalf: fromHalf === 'FULL' ? null : fromHalf, toHalf: fromHalf === 'FULL' ? null : fromHalf }
    : { fromHalf: fromHalf === 'SECOND' ? ('SECOND' as const) : null, toHalf: toHalf === 'FIRST' ? ('FIRST' as const) : null };
  const query = typeCode && from <= to ? { typeCode, fromDate: from, toDate: to, ...halves } : null;
  const queryKey = JSON.stringify(query);

  useEffect(() => {
    if (!query || !online) return;
    let alive = true;
    const timer = setTimeout(() => {
      actions.leavePreview(query).then(
        (value) => alive && setPreview({ key: queryKey, value, error: null }),
        (error: unknown) => alive && setPreview({ key: queryKey, value: null, error }),
      );
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- queryKey stands for query
  }, [queryKey, online]);
  const shown = preview?.key === queryKey ? preview : null;
  const offlineDays = calendarDays(from, to) - (halves.fromHalf ? 0.5 : 0) - (!single && halves.toHalf ? 0.5 : 0);
  const docWanted = !!shown?.value?.documentRequired || (type?.documentAfterDays != null && offlineDays > type.documentAfterDays);

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!typeCode) e.typeCode = t('leave.err.type');
    if (from > to) e.toDate = t('leave.err.order');
    if (!reason.trim()) e.reason = t('leave.err.reason');
    if (shown?.value?.documentRequired && !doc.length) e.document = t('leave.err.document');
    setErrors(e);
    if (Object.keys(e).length || !typeCode) return;
    setBusy(true);
    try {
      await actions.requestLeave({ typeCode, fromDate: from, toDate: to, ...halves, reason }, doc);
      await autosave.clear();
      router.back();
    } catch (err) {
      if (err instanceof FieldOpError) setErrors({ [err.path]: t('leave.err.invalid') });
      else setErrors({ form: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const dateButton = (which: 'from' | 'to', value: string) => (
    <Pressable
      testID={`leave-${which}`}
      accessibilityRole="button"
      accessibilityLabel={`${t(`leave.${which}`)}: ${formatDate(value, i18n.language)}`}
      onPress={() => setPicker(which)}
      style={{ flex: 1, minHeight: TOUCH_MIN + 6, borderWidth: 1.5, borderColor: errors.toDate && which === 'to' ? theme.danger : theme.border, borderRadius: radius.md, padding: spacing.md, backgroundColor: theme.surface, gap: 2 }}
    >
      <Text style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{t(`leave.${which}`)}</Text>
      <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{formatDate(value, i18n.language)}</Text>
    </Pressable>
  );

  return (
    <Screen
      testID="leave-new-screen"
      header={<ScreenHeader title={t('leave.newTitle')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="leave-new-back" />}
      footer={<View style={{ padding: spacing.lg }}><Button testID="leave-submit" title={online ? t('leave.send') : t('leave.queue')} loading={busy} onPress={() => void submit()} /></View>}
    >
      {!online ? <InfoNotice testID="leave-offline" title={t('leave.offlineNote')} /> : null}
      {restored ? <InfoNotice testID="leave-draft-restored" title={t('forms.draft.restored')} /> : null}
      <Choice label={t('leave.type')} testIDPrefix="leave-type" value={typeCode} onChange={setTypeCode} options={types.map(({ value, label: l }) => ({ value, label: l }))} error={errors.typeCode} />
      {!types.length ? <Body muted testID="leave-no-types">{t('leave.noTypes')}</Body> : null}
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        {dateButton('from', from)}
        {dateButton('to', to)}
      </View>
      {errors.toDate ? <Body testID="leave-err-to">{errors.toDate}</Body> : null}
      {type?.halfDayAllowed !== false ? (
        single ? (
          <Choice label={t('leave.dayPart')} testIDPrefix="leave-half" value={fromHalf} onChange={(v) => setFromHalf(v as Half)} options={[
            { value: 'FULL', label: t('leave.fullDay') }, { value: 'FIRST', label: t('leave.firstHalf') }, { value: 'SECOND', label: t('leave.secondHalf') },
          ]} />
        ) : (
          <>
            <Choice label={t('leave.startDay')} testIDPrefix="leave-from-half" value={fromHalf === 'SECOND' ? 'SECOND' : 'FULL'} onChange={(v) => setFromHalf(v as Half)} options={[
              { value: 'FULL', label: t('leave.fullDay') }, { value: 'SECOND', label: t('leave.fromAfternoon') },
            ]} />
            <Choice label={t('leave.endDay')} testIDPrefix="leave-to-half" value={toHalf === 'FIRST' ? 'FIRST' : 'FULL'} onChange={(v) => setToHalf(v as Half)} options={[
              { value: 'FULL', label: t('leave.fullDay') }, { value: 'FIRST', label: t('leave.tillNoon') },
            ]} />
          </>
        )
      ) : null}

      <Card testID="leave-preview">
        {!query ? (
          <Body muted>{t('leave.previewPick')}</Body>
        ) : !online && !shown?.value ? (
          <>
            <Body muted testID="leave-preview-offline">{t('leave.previewOffline', { n: formatDecimal(Math.max(0, offlineDays), i18n.language) })}</Body>
            <OfflineBalance balances={view.data?.balances ?? []} typeCode={typeCode} year={leaveYearOf(from, view.data?.policy.yearStartMonth ?? 1)} />
          </>
        ) : !shown ? (
          <Body muted>{t('leave.previewLoading')}</Body>
        ) : shown.error ? (
          <Body testID="leave-preview-error">{errorText(shown.error)}</Body>
        ) : shown.value ? (
          <>
            {/* PHASE11 13.L1: offline, the last answer for exactly these days stays, marked as such. */}
            {!online ? <Body muted testID="leave-preview-last">{t('leave.lastPreview')}</Body> : null}
            <Fact testID="leave-preview-days" label={t('leave.previewDays')} value={formatDecimal(shown.value.days, i18n.language)} />
            <Fact testID="leave-preview-available" label={t('leave.previewAvailable')} value={leaveFigure(shown.value.available, t, i18n.language)} />
            <Fact testID="leave-preview-after" label={t('leave.previewAfter')} value={leaveFigure(shown.value.afterApproval, t, i18n.language)} />
            {shown.value.expected ? <Body muted testID="leave-preview-expected">{t('leave.parts.expected')}</Body> : null}
            {(shown.value.expected || (shown.value.parts?.length ?? 0) > 1) && shown.value.parts?.length
              ? shown.value.parts.map((p) => (
                  <Body muted key={p.year} testID={`leave-preview-part-${p.year}`}>{leavePartInWords(p, t, i18n.language)}</Body>
                ))
              : null}
            {shown.value.afterApproval < 0 && !view.data?.policy.allowNegative ? <Body testID="leave-preview-insufficient">{t('leave.insufficient')}</Body> : null}
            {shown.value.overlapping ? <Body testID="leave-preview-overlap">{t('leave.overlapping')}</Body> : null}
            {shown.value.plannedVisits ? <Body muted testID="leave-preview-visits">{t('leave.plannedVisits', { count: shown.value.plannedVisits })}</Body> : null}
          </>
        ) : null}
      </Card>

      <TextField testID="leave-reason" label={t('leave.reason')} multiline maxLength={1000} value={reason} onChangeText={setReason} error={errors.reason} />
      {docWanted ? (
        <EvidenceStrip testID="leave-document" label={t('leave.document')} required={!!shown?.value?.documentRequired} files={doc} onChange={setDoc} request={{ purpose: 'LEAVE_DOCUMENT' }} sources={['camera', 'document']} max={1} />
      ) : null}
      {errors.document ? <Body testID="leave-err-document">{errors.document}</Body> : null}
      {errors.form ? <Body testID="leave-err-form">{errors.form}</Body> : null}

      <DatePickerSheet
        testID="leave-date-picker"
        visible={picker !== null}
        title={picker === 'to' ? t('leave.to') : t('leave.from')}
        value={picker === 'to' ? to : from}
        today={today}
        lang={i18n.language}
        min={picker === 'to' ? from : minDay}
        clearable={false}
        onClose={() => setPicker(null)}
        onPick={(v) => {
          if (v && picker === 'from') {
            setFrom(v);
            if (v > to) setTo(v);
          } else if (v && picker === 'to') setTo(v);
          setPicker(null);
        }}
      />
    </Screen>
  );
}

/** The leave year a day belongs to (the organization's leave year may start in another month than January). */
function leaveYearOf(day: string, startMonth: number): number {
  const y = Number(day.slice(0, 4));
  return Number(day.slice(5, 7)) >= startMonth ? y : y - 1;
}

/**
 * PHASE11 13.L1 offline: the last known balance of this type (the copy of GET /mobile/leave). A request in a leave year
 * the phone has no balance for (the next year, not begun) is counted by the server when it is sent.
 */
function OfflineBalance({ balances, typeCode, year }: { balances: LeaveBalanceRow[]; typeCode: string | null; year: number }) {
  const { t, i18n } = useTranslation();
  if (!typeCode) return null;
  const mine = balances.filter((b) => b.typeCode === typeCode);
  const row = mine.find((b) => b.year === year) ?? null;
  if (row) return <Body muted testID="leave-preview-last-known">{t('leave.lastKnown', { n: leaveFigure(row.available, t, i18n.language), year: row.year })}</Body>;
  const latest = mine.reduce<LeaveBalanceRow | null>((a, b) => (!a || b.year > a.year ? b : a), null);
  return (
    <>
      {latest ? <Body muted testID="leave-preview-last-known">{t('leave.lastKnown', { n: leaveFigure(latest.available, t, i18n.language), year: latest.year })}</Body> : null}
      {latest && year > latest.year ? <Body muted testID="leave-preview-not-opened">{t('leave.notOpenedOffline', { year })}</Body> : null}
    </>
  );
}
