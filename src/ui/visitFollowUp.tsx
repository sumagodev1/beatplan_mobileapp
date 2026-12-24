import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatDay } from '../i18n';
import type { FollowUpDraft, FollowUpKind, FollowUpResult } from '../core/fieldwork/followUp';
import { Body, Choice, TextField } from './components';
import { DatePickerSheet } from './forms/pickers';
import { font, radius, spacing, TOUCH_MIN, useTheme } from './theme';

/**
 * P10-B2 — optional follow-up inside Complete: none / a follow-up visit / a follow-up task (only the kinds the
 * organization's modules allow), its day (today or later), a note and the visit purpose / task category (tenant
 * masters). Sent with the completion; the server places it (see core/fieldwork/followUp).
 */
export function FollowUpSection({ value, onChange, kinds, today, purposeOptions, categoryOptions, errors }: {
  value: FollowUpDraft;
  onChange: (next: FollowUpDraft) => void;
  kinds: readonly FollowUpKind[];
  today: string;
  purposeOptions: { value: string; label: string }[];
  categoryOptions: { value: string; label: string }[];
  errors: Record<string, string>;
}) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const [picking, setPicking] = useState(false);
  if (!kinds.length) return null;
  const set = (patch: Partial<FollowUpDraft>) => onChange({ ...value, ...patch });
  const options = [{ value: 'NONE', label: t('followUp.none') }, ...kinds.map((k) => ({ value: k, label: t(k === 'VISIT' ? 'followUp.kindVisit' : 'followUp.kindTask') }))];
  const dateErr = errors.date ? t(errors.date) : null;
  return (
    <View testID="visit-follow-up-section" style={{ gap: spacing.sm }}>
      <Choice label={t('followUp.title')} testIDPrefix="visit-follow-up-kind" options={options} value={value.kind ?? 'NONE'} onChange={(k) => set({ kind: k === 'NONE' ? null : (k as FollowUpKind) })} />
      {value.kind ? (
        <>
          <View style={{ gap: spacing.xs }}>
            <Text style={{ fontSize: font.sm, fontWeight: '700', color: theme.text }}>{t('followUp.date')}</Text>
            <Pressable
              testID="visit-follow-up-date"
              accessibilityRole="button"
              accessibilityLabel={`${t('followUp.date')}: ${value.date ? formatDay(value.date, i18n.language) : t('followUp.pickDate')}`}
              onPress={() => setPicking(true)}
              style={{ minHeight: TOUCH_MIN, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: dateErr ? theme.danger : theme.border, backgroundColor: theme.surface }}
            >
              <Text style={{ color: value.date ? theme.text : theme.textMuted }}>{value.date ? formatDay(value.date, i18n.language) : t('followUp.pickDate')}</Text>
            </Pressable>
            {dateErr ? <Text testID="visit-follow-up-date-error" accessibilityRole="alert" style={{ color: theme.danger, fontSize: font.sm }}>{dateErr}</Text> : null}
          </View>
          {value.kind === 'VISIT' && purposeOptions.length ? (
            <Choice label={t('followUp.purpose')} testIDPrefix="visit-follow-up-purpose" options={purposeOptions} value={value.purposeCode} onChange={(c) => set({ purposeCode: c === value.purposeCode ? null : c })} />
          ) : null}
          {value.kind === 'TASK' && categoryOptions.length ? (
            <Choice label={t('followUp.category')} testIDPrefix="visit-follow-up-category" options={categoryOptions} value={value.taskCategoryCode} onChange={(c) => set({ taskCategoryCode: c === value.taskCategoryCode ? null : c })} />
          ) : null}
          <TextField testID="visit-follow-up-note" label={t('followUp.note')} value={value.note} onChangeText={(note) => set({ note })} multiline maxLength={1000} error={errors.note ? t(errors.note) : null} />
          <Body muted>{t(value.kind === 'VISIT' ? 'followUp.helpVisit' : 'followUp.helpTask')}</Body>
          <DatePickerSheet
            testID="visit-follow-up-date-picker"
            visible={picking}
            title={t('followUp.date')}
            value={value.date}
            today={today}
            lang={i18n.language}
            min={today}
            clearable={false}
            onClose={() => setPicking(false)}
            onPick={(d) => {
              if (d) set({ date: d });
              setPicking(false);
            }}
          />
        </>
      ) : null}
    </View>
  );
}

/** What became of the follow-up (on the visit after Complete). */
export function FollowUpResultLine({ result }: { result: FollowUpResult | null }) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  if (!result) return null;
  const day = (d: string) => formatDay(d, i18n.language);
  const kind = t(result.kind === 'VISIT' ? 'followUp.kindVisit' : 'followUp.kindTask');
  if (result.state === 'WAITING') return <Body testID="visit-follow-up-waiting" muted>{t('followUp.waiting', { kind, day: day(result.date) })}</Body>;
  if (result.state === 'NOT_ON_PHONE') return <Body testID="visit-follow-up-sent" muted>{t('followUp.sent', { kind, day: day(result.date) })}</Body>;
  return (
    <View style={{ gap: 2 }}>
      <Body testID="visit-follow-up-created">{t('followUp.created', { kind, day: day(result.date) })}</Body>
      {result.adjusted ? (
        <Body testID="visit-follow-up-adjusted" style={{ color: theme.warning }}>{t('followUp.adjusted', { requested: day(result.requested), day: day(result.date) })}</Body>
      ) : null}
    </View>
  );
}
