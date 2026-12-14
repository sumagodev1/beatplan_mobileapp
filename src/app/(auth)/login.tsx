import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { mobileSchema, validate, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Screen, TextField, Title } from '../../ui/components';
import { useErrorText, useFieldError } from '../../ui/hooks';

export default function Login() {
  const { t } = useTranslation();
  const orgCode = useApp((s) => s.orgCode);
  const online = useApp((s) => s.online);
  const [mobile, setMobile] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldError = useFieldError(errors);
  const errorText = useErrorText();

  async function submit() {
    const v = validate(mobileSchema, { mobile });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setServerError(null);
    setBusy(true);
    try {
      const res = await actions.requestOtp(v.data.mobile);
      router.push({ pathname: '/(auth)/otp', params: { mobile: v.data.mobile, resend: String(res.resendAfterSeconds) } });
    } catch (e) {
      setServerError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen testID="login-screen">
      <Title>{t('auth.loginTitle', { org: orgCode ?? '' })}</Title>
      <TextField
        testID="mobile-input"
        label={t('auth.mobileLabel')}
        placeholder={t('auth.mobilePlaceholder')}
        keyboardType="phone-pad"
        textContentType="telephoneNumber"
        maxLength={14}
        value={mobile}
        onChangeText={setMobile}
        onSubmitEditing={submit}
        error={fieldError('mobile') ?? serverError}
      />
      {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
      <Button testID="send-otp" title={t('auth.sendOtp')} onPress={submit} loading={busy} disabled={!online} />
      <Button title={t('auth.changeOrg')} variant="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
