import { useEffect, useMemo, useState, type ReactElement } from 'react';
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
import { useErrorText, useLocalQuery } from '../../../ui/hooks';
import { leaveFigure, leavePartInWords, leaveYearLabel } from '../../../ui/leaveParts';
import { goHome, InfoNotice, ModuleGate } from '../../../ui/moduleGate';
import { AllowedGate } from '../../../ui/permissionGate';
import { ErrorAnchor, useFirstError } from '../../../ui/firstError';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../../ui/theme';

type Half = 'FULL' | 'FIRST' | 'SECOND';
/** Parts of a request whose error is shown at their own place. */
const SHOWN = ['typeCode', 'fromDate', 'toDate', 'reason', 'document'];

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
  const first = useFirstError();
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
    ? view.data.types.map((x) => ({ value: x.code, label: label(x.labels, i18n.language, x.code), halfDayAllowed: x.halfDayAllowed, documentAfterDays: x.documentAfterDays, allowNegative: x.allowNegative as boolean | undefined }))
    : masters.values(MASTER_LIST.leaveType).map((v) => ({
        value: v.code, label: label(v.labels, i18n.language, v.code),
        halfDayAllowed: v.metadata?.halfDayAllowed !== false, documentAfterDays: typeof v.metadata?.documentAfterDays === 'number' ? (v.metadata.documentAfterDays as number) : null,
        allowNegative: undefined as boolean | undefined,
      }));
  const type = types.find((x) => x.value === typeCode) ?? null;
  // 82ebd02: the balances say the month the leave year begins in; else the policy
  const startMonth = view.data?.balances.find((b) => b.yearStartMonth)?.yearStartMonth ?? view.data?.policy.yearStartMonth ?? 1;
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
  // Review of 86b1d3c (A2): the server checks each leave year on its own — enough in total is not enough when one year
  // is short. A type (else the policy) that allows a negative balance is never short.
  const negativeOk = type?.allowNegative ?? view.data?.policy.allowNegative ?? false;
  const shortYears = shown?.value?.parts?.filter((p) => p.available < p.requested) ?? [];
  const insufficient = !!shown?.value && !negativeOk && (shown.value.afterApproval < 0 || shortYears.length > 0);
  const docWanted = !!shown?.value?.documentRequired || (type?.documentAfterDays != null && offlineDays > type.documentAfterDays);

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!typeCode) e.typeCode = t('leave.err.type');
    if (from > to) e.toDate = t('leave.err.order');
    if (!reason.trim()) e.reason = t('leave.err.reason');
    if (shown?.value?.documentRequired && !doc.length) e.document = t('leave.err.document');
    setErrors(e);
    if (Object.keys(e).length || !typeCode) return first.show();
    setBusy(true);
    try {
      await actions.requestLeave({ typeCode, fromDate: from, toDate: to, ...halves, reason }, doc);
      await autosave.clear();
      router.back();
    } catch (err) {
      // a part that has no place of its own on this form is said below it, never nowhere
      if (err instanceof FieldOpError) setErrors({ [SHOWN.includes(err.path) ? err.path : 'form']: t('leave.err.invalid') });
      else setErrors({ form: errorText(err) });
      first.show();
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
      style={{ flex: 1, minHeight: TOUCH_MIN + 6, borderWidth: 1.5, borderColor: errors[which === 'to' ? 'toDate' : 'fromDate'] ? theme.danger : theme.border, borderRadius: radius.md, padding: spacing.md, backgroundColor: theme.surface, gap: 2 }}
    >
      <Text style={{ color: theme.textMuted, fontSize: font.xs, fontWeight: '700' }}>{t(`leave.${which}`)}</Text>
      <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '700' }}>{formatDate(value, i18n.language)}</Text>
    </Pressable>
  );

  return (
    <Screen
      testID="leave-new-screen"
      firstError={first}
      header={<ScreenHeader title={t('leave.newTitle')} onBack={() => (router.canGoBack() ? router.back() : goHome())} backTestID="leave-new-back" />}
      footer={<View style={{ padding: spacing.lg }}><Button testID="leave-submit" title={online ? t('leave.send') : t('leave.queue')} loading={busy} onPress={() => void submit()} /></View>}
    >
      {!online ? <InfoNotice testID="leave-offline" title={t('leave.offlineNote')} /> : null}
      {restored ? <InfoNotice testID="leave-draft-restored" title={t('forms.draft.restored')} /> : null}
      <Choice label={t('leave.type')} testIDPrefix="leave-type" value={typeCode} onChange={setTypeCode} options={types.map(({ value, label: l }) => ({ value, label: l }))} error={errors.typeCode} />
      {!types.length ? <Body muted testID="leave-no-types">{t('leave.noTypes')}</Body> : null}
      <ErrorAnchor label={errors.fromDate ? t('leave.from') : t('leave.to')} error={!!errors.fromDate || !!errors.toDate}>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          {dateButton('from', from)}
          {dateButton('to', to)}
        </View>
      </ErrorAnchor>
      {errors.fromDate ? <Body testID="leave-err-from">{errors.fromDate}</Body> : null}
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
            <OfflineBalance balances={view.data?.balances ?? []} typeCode={typeCode} years={leaveYearsOf(from, to, startMonth)} startMonth={startMonth} />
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
            {(shown.value.expected || (shown.value.parts?.length ?? 0) > 1 || shortYears.length > 0) && shown.value.parts?.length
              ? shown.value.parts.map((p) => (
                  <Body muted key={p.year} testID={`leave-preview-part-${p.year}`}>{leavePartInWords(p, t, i18n.language, negativeOk, startMonth)}</Body>
                ))
              : null}
            {insufficient ? (
              <Body testID="leave-preview-insufficient">
                {shortYears.length && shown.value.afterApproval >= 0 ? t('leave.insufficientYear', { years: shortYears.map((p) => leaveYearLabel(p.year, startMonth)).join(', ') }) : t('leave.insufficient')}
              </Body>
            ) : null}
            {shown.value.overlapping ? <Body testID="leave-preview-overlap">{t('leave.overlapping')}</Body> : null}
            {shown.value.plannedVisits ? <Body muted testID="leave-preview-visits">{t('leave.plannedVisits', { count: shown.value.plannedVisits })}</Body> : null}
          </>
        ) : null}
      </Card>

      <TextField testID="leave-reason" label={t('leave.reason')} multiline maxLength={1000} value={reason} onChangeText={setReason} error={errors.reason} />
      {docWanted ? (
        <ErrorAnchor label={t('leave.document')} error={!!errors.document}>
          <EvidenceStrip testID="leave-document" label={t('leave.document')} required={!!shown?.value?.documentRequired} files={doc} onChange={setDoc} request={{ purpose: 'LEAVE_DOCUMENT' }} sources={['camera', 'document']} max={1} />
        </ErrorAnchor>
      ) : null}
      {errors.document ? <Body testID="leave-err-document">{errors.document}</Body> : null}
      <ErrorAnchor plain label={errors.form ?? ''} error={!!errors.form}>
        {errors.form ? <Body testID="leave-err-form">{errors.form}</Body> : null}
      </ErrorAnchor>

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
/** Calendar days of a request per leave year (a half day at the start / end counts 0.5). */
function daysPerLeaveYear(from: string, to: string, fromHalf: boolean, toHalf: boolean, startMonth: number): { year: number; days: number }[] {
  const out = new Map<number, number>();
  const n = Math.min(calendarDays(from, to), 366);
  const d0 = new Date(`${from}T00:00:00Z`);
  for (let i = 0; i < n; i++) {
    const day = new Date(d0.getTime() + i * 86_400_000).toISOString().slice(0, 10);
    const part = (i === 0 && fromHalf) || (i === n - 1 && toHalf) ? 0.5 : 1;
    out.set(leaveYearOf(day, startMonth), (out.get(leaveYearOf(day, startMonth)) ?? 0) + part);
  }
  return [...out].map(([year, days]) => ({ year, days }));
}
/** Review of 86b1d3c (4): every leave year a request touches (one request may cross into the next year). */
function leaveYearsOf(from: string, to: string, startMonth: number): number[] {
  const a = leaveYearOf(from, startMonth);
  const b = Math.max(a, leaveYearOf(to, startMonth));
  return Array.from({ length: Math.min(b - a, 5) + 1 }, (_, i) => a + i);
}

/**
 * PHASE11 13.L1 offline: the last known balance of this type per leave year the request touches (the copy of
 * GET /mobile/leave), less the requests of this type still on this phone (counted in calendar days; the server counts
 * them again). A year the phone has no balance for (not begun) is counted by the server when the request is sent.
 */
function OfflineBalance({ balances, typeCode, years, startMonth }: { balances: LeaveBalanceRow[]; typeCode: string | null; years: number[]; startMonth: number }) {
  const { t, i18n } = useTranslation();
  const queued = useLocalQuery(async () => {
    if (!typeCode) return [] as { year: number; days: number }[];
    const rows = await actions.fieldRecordsWithSync('leave_request').catch(() => []);
    return rows
      // Review of dc7fe09 (2): a request the server refused takes nothing off
      .filter((r) => r.sync?.localOnly && r.sync.status !== 'FAILED' && r.row.record.typeCode === typeCode && typeof r.row.record.fromDate === 'string' && typeof r.row.record.toDate === 'string')
      // Review of dc7fe09 (3): a request over two leave years takes off each year its own days
      .flatMap((r) => {
        const rec = r.row.record as { fromDate: string; toDate: string; fromHalf?: unknown; toHalf?: unknown };
        return daysPerLeaveYear(rec.fromDate, rec.toDate, !!rec.fromHalf, rec.fromDate !== rec.toDate && !!rec.toHalf, startMonth);
      });
  }, [typeCode, startMonth]);
  if (!typeCode) return null;
  const mine = balances.filter((b) => b.typeCode === typeCode);
  const latest = mine.reduce<LeaveBalanceRow | null>((a, b) => (!a || b.year > a.year ? b : a), null);
  const latestLine = (b: LeaveBalanceRow) => (
    <Body muted key="latest" testID="leave-preview-last-known">
      {b.available < 0 ? t('leave.lastKnownShort', { n: formatDecimal(-b.available, i18n.language), year: leaveYearLabel(b.year, startMonth) }) : t('leave.lastKnown', { n: formatDecimal(b.available, i18n.language), year: leaveYearLabel(b.year, startMonth) })}
    </Body>
  );
  const lines: ReactElement[] = [];
  for (const year of years) {
    const row = mine.find((b) => b.year === year) ?? null;
    if (row) {
      const onPhone = (queued.data ?? []).filter((q) => q.year === year).reduce((n, q) => n + q.days, 0);
      const left = row.available - onPhone;
      lines.push(
        <Body muted key={`k-${year}`} testID="leave-preview-last-known">
          {left < 0 ? t('leave.lastKnownShort', { n: formatDecimal(-left, i18n.language), year: leaveYearLabel(year, startMonth) }) : t('leave.lastKnown', { n: formatDecimal(left, i18n.language), year: leaveYearLabel(year, startMonth) })}
        </Body>,
      );
      if (onPhone > 0) lines.push(<Body muted key={`q-${year}`} testID={`leave-preview-queued-${year}`}>{t('leave.queuedTakenOff', { n: formatDecimal(onPhone, i18n.language) })}</Body>);
    } else if (latest && year > latest.year) {
      // the newest balance the phone knows is said once, then that this year has not begun
      if (!years.includes(latest.year) && !lines.some((l) => l.key === 'latest')) lines.push(latestLine(latest));
      lines.push(<Body muted key={`n-${year}`} testID="leave-preview-not-opened">{t('leave.notOpenedOffline', { year: leaveYearLabel(year, startMonth) })}</Body>);
    }
  }
  if (!lines.length && latest) lines.push(latestLine(latest));
  return <>{lines}</>;
}
