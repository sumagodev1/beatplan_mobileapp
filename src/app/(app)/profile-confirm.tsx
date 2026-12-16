import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { ApiError } from '../../core/api/types';
import { CORRECTABLE_FIELDS, parseEmployeeProfile, PROFILE_MASTER_LIST, type CorrectableField, type EmployeeProfile } from '../../core/employeeProfile';
import { correctionSchema, profileConfirmSchema, validate, type FieldErrors } from '../../validation/schemas';
import { formatDay } from '../../i18n';
import { Body, Button, Card, Divider, ListRow, Screen, TextField, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { useErrorText, useFieldError } from '../../ui/hooks';
import { useMasters } from '../../ui/customers';
import { Icon } from '../../ui/icons';
import { font, radius, spacing, TOUCH_MIN, useTheme } from '../../ui/theme';

const PROFILE_LISTS = Object.values(PROFILE_MASTER_LIST);

/**
 * MB-05 one-time profile confirmation after the first sign-in (PHASE7 §2): the employee checks the details the
 * organization holds (name and e-mail can be fixed here; the rest is read-only) and either confirms, or confirms and
 * asks the administrator to correct what is wrong (fields + a note).
 * Offline: the confirmation (with the request) is stored on the phone and sent automatically (never blocks field work).
 */
export default function ProfileConfirm() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const me = useApp((s) => s.me);
  const online = useApp((s) => s.online);
  const rawProfile = me?.employeeProfile;
  const profile = useMemo(() => parseEmployeeProfile(rawProfile), [rawProfile]);
  const masters = useMasters(PROFILE_LISTS);
  const [name, setName] = useState(me?.user.name ?? '');
  const [email, setEmail] = useState(me?.user.email ?? '');
  const [correcting, setCorrecting] = useState(false);
  const [fields, setFields] = useState<CorrectableField[]>([]);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  const values: Partial<Record<CorrectableField, string | null>> = {
    mobile: me?.user.mobile ?? null,
    employeeCode: me?.user.employeeCode ?? null,
    ...(profile ? profileValues(profile, (list, code) => masters.labelOf(list, code), (d) => formatDay(`${d}T00:00:00`, i18n.language)) : {}),
  };
  // Only fields this organization actually holds can be flagged (mobile / code always).
  const shownFields = CORRECTABLE_FIELDS.filter((f) => values[f] !== undefined && (values[f] !== null || f === 'mobile' || f === 'employeeCode'));

  async function submit() {
    const v = validate(profileConfirmSchema, { name, email });
    const c = correcting ? validate(correctionSchema, { fields, note }) : null;
    const errs: FieldErrors = { ...(v.ok ? {} : v.errors), ...(c && !c.ok ? c.errors : {}) };
    if (!v.ok || (c && !c.ok)) return setErrors(errs);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      await actions.confirmProfile({
        name: v.data.name,
        ...(v.data.email ? { email: v.data.email } : {}),
        ...(c && c.ok ? { correction: { fields: c.data.fields as CorrectableField[], note: c.data.note } } : {}),
      });
      router.replace(actions.nextRoute());
    } catch (e) {
      // C9: e-mail problems belong next to the e-mail field.
      if (e instanceof ApiError && e.code === 'DUPLICATE') setErrors({ email: { key: 'profileConfirm.emailTaken' } });
      else if (e instanceof ApiError && e.code === 'INVALID_TRANSITION') setErrors({ email: { key: 'profileConfirm.emailLocked' } });
      else setServerError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const toggle = (f: CorrectableField) => setFields((l) => (l.includes(f) ? l.filter((x) => x !== f) : [...l, f]));

  return (
    <Screen
      testID="profile-confirm-screen"
      footer={<Button testID="confirm-profile" title={correcting ? t('profileConfirm.confirmWithCorrection') : t('profileConfirm.confirm')} onPress={submit} loading={busy} />}
    >
      <BrandMark />
      <Title>{t('profileConfirm.title')}</Title>
      <Body muted>{t('profileConfirm.subtitle')}</Body>
      <TextField testID="confirm-name-input" label={t('profileConfirm.name')} value={name} onChangeText={setName} autoCapitalize="words" textContentType="name" error={fieldError('name')} />
      <TextField
        testID="confirm-email-input"
        label={`${t('profileConfirm.email')} (${t('common.optional')})`}
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="emailAddress"
        error={fieldError('email')}
      />
      <Card testID="confirm-profile-details">
        {shownFields.map((f, i) => (
          <View key={f}>
            {i ? <Divider /> : null}
            <ListRow icon={ICON[f]} title={t(`profileConfirm.field.${f}`)} value={values[f] ?? t('common.notAvailable')} testID={`confirm-field-${f}`} />
          </View>
        ))}
      </Card>
      {!profile ? <Body muted testID="confirm-profile-basic">{t('profileConfirm.basicOnly')}</Body> : null}

      <Pressable
        testID="confirm-correction-toggle"
        accessibilityRole="switch"
        accessibilityState={{ checked: correcting }}
        onPress={() => setCorrecting((v) => !v)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: TOUCH_MIN }}
      >
        <Icon name={correcting ? 'checkboxOn' : 'checkboxOff'} size={22} color={correcting ? theme.primary : theme.textMuted} />
        <Text style={{ flex: 1, color: theme.text, fontSize: font.md, fontWeight: '600' }}>{t('profileConfirm.somethingWrong')}</Text>
      </Pressable>
      {correcting ? (
        <View style={{ gap: spacing.md }} testID="confirm-correction">
          <Body muted>{t('profileConfirm.correctionHelp')}</Body>
          <View accessibilityRole="list" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {shownFields.map((f) => {
              const on = fields.includes(f);
              return (
                <Pressable
                  key={f}
                  testID={`correction-field-${f}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(f)}
                  style={{ minHeight: TOUCH_MIN, justifyContent: 'center', paddingHorizontal: spacing.lg, borderRadius: radius.pill, borderWidth: 1.5, borderColor: on ? theme.primary : theme.border, backgroundColor: on ? theme.primary : theme.surface }}
                >
                  <Text style={{ color: on ? theme.onPrimary : theme.text, fontWeight: on ? '700' : '500' }}>{t(`profileConfirm.field.${f}`)}</Text>
                </Pressable>
              );
            })}
          </View>
          {fieldError('fields') ? <Text accessibilityRole="alert" style={{ color: theme.danger, fontSize: font.sm }}>{fieldError('fields')}</Text> : null}
          <TextField testID="correction-note" label={t('profileConfirm.correctionNote')} value={note} onChangeText={setNote} multiline maxLength={500} error={fieldError('note')} />
        </View>
      ) : null}
      {!online ? <Body muted testID="confirm-offline-note">{t('profileConfirm.offlineNote')}</Body> : null}
      <InlineError message={serverError} />
    </Screen>
  );
}

const ICON: Record<CorrectableField, 'phone' | 'person' | 'building' | 'flag' | 'shield' | 'note' | 'calendar' | 'route'> = {
  mobile: 'phone', employeeCode: 'person', departmentCode: 'building', designationCode: 'flag', gradeCode: 'shield', employmentTypeCode: 'note',
  joiningDate: 'calendar', team: 'person', territory: 'route', manager: 'person',
};

/** Profile → display values (master labels, joining date in the user's language). */
function profileValues(p: EmployeeProfile, labelOf: (list: string, code: string | null) => string | null, day: (d: string) => string): Partial<Record<CorrectableField, string | null>> {
  return {
    departmentCode: labelOf(PROFILE_MASTER_LIST.departmentCode, p.departmentCode),
    designationCode: labelOf(PROFILE_MASTER_LIST.designationCode, p.designationCode),
    gradeCode: labelOf(PROFILE_MASTER_LIST.gradeCode, p.gradeCode),
    employmentTypeCode: labelOf(PROFILE_MASTER_LIST.employmentTypeCode, p.employmentTypeCode),
    joiningDate: p.joiningDate ? day(p.joiningDate) : null,
    team: p.team?.name ?? null,
    territory: p.territory?.name ?? null,
    manager: p.manager?.name ?? null,
  };
}
