import { useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { ApiError } from '../../core/api/types';
import { mobileSchema, validate, withoutField, type FieldErrors } from '../../validation/schemas';
import { Body, Button, Screen, TextField, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { useErrorText, useFieldError } from '../../ui/hooks';
import { routeAuthError } from '../../ui/authFlow';

/** MB-03 step 1: request a reset code. The server answers the same whether or not the number exists. */
export default function ForgotPassword() {
  const { t } = useTranslation();
  const online = useApp((s) => s.online);
  const [mobile, setMobile] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<{ text: string; retryable: boolean } | null>(null);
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
      const r = await actions.forgotPassword(v.data.mobile);
      router.push({
        pathname: '/(auth)/reset-password',
        params: { mobile: v.data.mobile, resend: String(r.resendAfterSeconds), expires: String(r.expiresInSeconds ?? 0) },
      });
    } catch (e) {
      if (!routeAuthError(e)) setServerError({ text: errorText(e), retryable: e instanceof ApiError && e.retryable && e.code !== 'RATE_LIMITED' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen testID="forgot-screen">
      <BrandMark />
      <Title>{t('auth.forgotTitle')}</Title>
      <Body muted>{t('auth.forgotSubtitle')}</Body>
      <TextField
        testID="forgot-mobile-input"
        label={t('auth.mobileLabel')}
        placeholder={t('auth.mobilePlaceholder')}
        keyboardType="phone-pad"
        textContentType="telephoneNumber"
        maxLength={14}
        value={mobile}
        onChangeText={(v) => {
          setMobile(v);
          setErrors((e) => withoutField(e, 'mobile'));
        }}
        onSubmitEditing={submit}
        error={fieldError('mobile')}
      />
      {!online ? <Body muted>{t('auth.needsInternet')}</Body> : null}
      <InlineError message={serverError?.text ?? null} onRetry={serverError?.retryable && online ? submit : null} />
      <Button testID="forgot-send" title={t('auth.sendCode')} onPress={submit} loading={busy} disabled={!online} />
      <Button title={t('common.back')} variant="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
