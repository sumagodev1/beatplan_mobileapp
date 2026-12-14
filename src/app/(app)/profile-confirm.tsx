import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { ApiError } from '../../core/api/types';
import { profileConfirmSchema, validate, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Card, Screen, TextField, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { useErrorText, useFieldError } from '../../ui/hooks';

/**
 * MB-05 one-time profile confirmation after the first sign-in.
 * Offline: the confirmation is stored on the phone and sent automatically (never blocks field work).
 */
export default function ProfileConfirm() {
  const { t } = useTranslation();
  const me = useApp((s) => s.me);
  const online = useApp((s) => s.online);
  const [name, setName] = useState(me?.user.name ?? '');
  const [email, setEmail] = useState(me?.user.email ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  async function submit() {
    const v = validate(profileConfirmSchema, { name, email });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      await actions.confirmProfile({ name: v.data.name, ...(v.data.email ? { email: v.data.email } : {}) });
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

  return (
    <Screen
      testID="profile-confirm-screen"
      footer={<Button testID="confirm-profile" title={t('profileConfirm.confirm')} onPress={submit} loading={busy} />}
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
      <Card>
        <Body muted>{t('profileConfirm.mobile')}: {me?.user.mobile ?? t('common.notAvailable')}</Body>
        <Body muted>{t('profile.employeeCode')}: {me?.user.employeeCode ?? t('common.notAvailable')}</Body>
      </Card>
      {!online ? <Body muted testID="confirm-offline-note">{t('profileConfirm.offlineNote')}</Body> : null}
      <InlineError message={serverError} />
    </Screen>
  );
}
